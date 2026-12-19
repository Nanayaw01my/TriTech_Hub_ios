/**
 * "Join as a DSR / staff" applications.
 *
 * Public (no login):
 *   GET  /api/apply/info    — is the form open? which branches exist?
 *   POST /api/apply/staff   — send an application (photos + chosen password)
 *
 * Admin / superadmin only (routes/admin.js; collectors are blocked there):
 *   GET  /api/admin/staff-applications?status=pending|approved|rejected
 *   POST /api/admin/staff-applications/:id/approve  — creates the staff account
 *   POST /api/admin/staff-applications/:id/reject   — { reason }
 *   PUT  /api/admin/staff-applications/settings     — { open }
 *
 * Nothing is added to the staff list until an admin approves.
 */
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const StaffApplication = require('../models/StaffApplication');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const Settings = require('../models/Settings');
const { uploadBase64 } = require('../utils/cloudinary');
const { generateStaffId } = require('../utils/accountGenerator');
const { normCard, cardHash } = require('../utils/idChecks');
const { normalizeBranch } = require('../utils/branch');
const sms = require('../utils/sms');
const { sendCompanyAlert } = require('../utils/companyAlert');
const logger = require('../utils/logger');

const MAX_PENDING = 300; // stops the form being used to fill the database
const MAX_IMAGE_CHARS = 8 * 1024 * 1024; // ~6 MB per photo once decoded

const fail = (res, code, message, extra = {}) => res.status(code).json({ success: false, message, ...extra });
const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || 'there';
const prettyCard = (v) => {
  const n = normCard(v);
  return /^GHA\d{10}$/.test(n) ? `GHA-${n.slice(3, 12)}-${n.slice(12)}` : String(v || '').trim().toUpperCase();
};

async function isOpen() {
  const s = await Settings.getSingleton();
  return s.staff_applications_open !== false;
}

/** Check and clean the form. Returns { error } or { data }. */
function cleanForm(body = {}) {
  const name = String(body.name || '').replace(/\s+/g, ' ').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const phoneRaw = String(body.phone || '').trim();
  const phone = sms.formatPhone(phoneRaw);
  const card = normCard(body.ghana_card_id);
  const password = String(body.password || '');
  const branch = normalizeBranch(String(body.branch || '').slice(0, 60)) || null;
  const note = String(body.note || '').trim().slice(0, 500);

  if (name.length < 3 || !/\s/.test(name)) return { error: 'Enter your full name (first and last name).' };
  if (name.length > 100) return { error: 'Your name is too long.' };
  if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 120) return { error: 'Enter a valid email address.' };
  if (!/^233\d{9}$/.test(phone || '')) return { error: 'Enter a valid Ghana phone number, e.g. 0244123456.' };
  if (!/^GHA\d{10}$/.test(card)) return { error: 'Enter your full Ghana Card number, e.g. GHA-123456789-0.' };
  if (password.length < 6) return { error: 'Choose a password of at least 6 characters.' };
  if (password.length > 100) return { error: 'That password is too long.' };

  const isImage = (v) => typeof v === 'string' && /^data:image\/(jpeg|jpg|png|webp|heic|heif);base64,/i.test(v);
  const missing = [
    ['ghana_card_front', 'the front of your Ghana Card'],
    ['ghana_card_back', 'the back of your Ghana Card'],
    ['photo', 'a clear photo of your face'],
  ].filter(([f]) => !isImage(body[f])).map(([, l]) => l);
  if (missing.length) return { error: `Please add a photo of ${missing.join(', ')}.` };
  if (['ghana_card_front', 'ghana_card_back', 'photo'].some((f) => body[f].length > MAX_IMAGE_CHARS)) {
    return { error: 'One of the photos is too large. Take it again with the camera.' };
  }

  return {
    data: {
      name, email, phone, branch, note, password,
      ghana_card_id: prettyCard(card),
      card_hash: cardHash(card),
      images: { ghana_card_front: body.ghana_card_front, ghana_card_back: body.ghana_card_back, photo: body.photo },
    },
  };
}

// ── Public ───────────────────────────────────────────────────────────────────

const applyInfo = async (req, res) => {
  try {
    const open = await isOpen();
    const branches = open
      ? (await User.distinct('branch', { role: 'staff', branch: { $nin: [null, ''] } })).filter(Boolean).sort()
      : [];
    return res.json({ success: true, data: { open, branches } });
  } catch (e) {
    logger.error('applyInfo: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const submitApplication = async (req, res) => {
  try {
    // Honeypot: a hidden field people never see; bots fill it in.
    if (req.body?.website) return res.status(201).json({ success: true, message: 'Application received.' });

    if (!(await isOpen())) return fail(res, 403, 'We are not taking new applications right now.');

    const { error, data } = cleanForm(req.body);
    if (error) return fail(res, 400, error);

    if (await User.exists({ email: data.email })) {
      return fail(res, 409, 'This email already has an account. Log in, or use "Forgot password".');
    }
    const pendingSame = await StaffApplication.findOne({
      status: 'pending',
      $or: [{ email: data.email }, ...(data.card_hash ? [{ card_hash: data.card_hash }] : [])],
    }).select('_id').lean();
    if (pendingSame) {
      return fail(res, 409, 'You have already applied. Please wait — we will text you when it is reviewed.');
    }
    if ((await StaffApplication.countDocuments({ status: 'pending' })) >= MAX_PENDING) {
      return fail(res, 503, 'We have too many applications waiting. Please try again in a few days.');
    }

    const folder = `dandorsolar/applications/${Date.now().toString(36)}`;
    const [front, back, photo] = await Promise.all([
      uploadBase64(data.images.ghana_card_front, folder),
      uploadBase64(data.images.ghana_card_back, folder),
      uploadBase64(data.images.photo, folder),
    ]);
    if (!front || !back || !photo) {
      return fail(res, 502, 'Could not upload the photos. Check your connection and try again.');
    }

    const app = await StaffApplication.create({
      name: data.name,
      email: data.email,
      phone: data.phone,
      branch: data.branch,
      note: data.note,
      ghana_card_id: data.ghana_card_id,
      card_hash: data.card_hash,
      password_hash: await bcrypt.hash(data.password, 10),
      ghana_card_front: front,
      ghana_card_back: back,
      photo,
      ip_address: req.ip,
    });

    // Let the company know there's someone to review (best effort).
    sendCompanyAlert(
      `New DSR application: ${data.name}${data.branch ? ` (${data.branch})` : ''}. Review it in Staff > Applications. -Dan & Dor Solar`,
      { tag: 'staff-apply' }
    ).catch((e) => logger.warn('[staff-apply] alert failed: %s', e.message));

    return res.status(201).json({
      success: true,
      message: 'Application received. We will text you on your phone when it is reviewed.',
      data: { id: app._id },
    });
  } catch (e) {
    logger.error('submitApplication: %s', e.message);
    return fail(res, 500, 'Server error. Please try again.');
  }
};

// ── Admin ────────────────────────────────────────────────────────────────────

const listApplications = async (req, res) => {
  try {
    const status = ['pending', 'approved', 'rejected'].includes(req.query.status) ? req.query.status : 'pending';
    const docs = await StaffApplication.find({ status })
      .sort(status === 'pending' ? { createdAt: 1 } : { reviewed_at: -1 })
      .limit(200)
      .populate('reviewed_by', 'name')
      .populate('user_id', 'staff_id name');
    const counts = await StaffApplication.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]);
    return res.json({
      success: true,
      data: {
        applications: docs.map((d) => d.toPlain()),
        counts: Object.fromEntries(counts.map((c) => [c._id, c.n])),
        open: await isOpen(),
      },
    });
  } catch (e) {
    logger.error('listApplications: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const setApplicationsOpen = async (req, res) => {
  try {
    const s = await Settings.getSingleton();
    s.staff_applications_open = !!req.body?.open;
    await s.save();
    return res.json({
      success: true,
      message: s.staff_applications_open ? 'The join link is open.' : 'The join link is closed. New applications are turned away.',
      data: { open: s.staff_applications_open },
    });
  } catch (e) {
    logger.error('setApplicationsOpen: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const approveApplication = async (req, res) => {
  let claimed = null;
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Application not found.');
  try {
    // Claim it first so two admins clicking at once can't make two accounts.
    claimed = await StaffApplication.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'approved', reviewed_by: req.user._id, reviewed_at: new Date() } },
      { new: true }
    ).select('+password_hash');
    if (!claimed) return fail(res, 409, 'This application was already reviewed.');
    const a = claimed.toPlain();

    if (await User.exists({ email: a.email })) {
      await StaffApplication.updateOne({ _id: claimed._id }, { $set: { status: 'pending', reviewed_by: null, reviewed_at: null } });
      claimed = null;
      return fail(res, 409, `${a.email} already has an account. Reject this application, or change that account's email first.`);
    }

    const branch = req.body?.branch !== undefined ? normalizeBranch(String(req.body.branch || '')) : a.branch;
    const staffId = await generateStaffId();
    // The account starts with a throwaway password; the applicant's chosen one
    // (already hashed) is then written straight in so it isn't hashed twice.
    const user = await User.create({
      name: a.name,
      email: a.email,
      password: require('crypto').randomBytes(24).toString('hex'),
      phone: a.phone,
      branch: branch || null,
      role: 'staff',
      staff_id: staffId,
      identity: {
        ghana_card_id: a.ghana_card_id,
        ghana_card_front: a.ghana_card_front,
        ghana_card_back: a.ghana_card_back,
        photo: a.photo,
      },
    });
    await User.updateOne({ _id: user._id }, { $set: { password: claimed.password_hash } });
    await StaffApplication.updateOne({ _id: claimed._id }, { $set: { user_id: user._id } });

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_application_approved',
      target_user_id: user._id,
      details: { staff_id: staffId, name: a.name, email: a.email, application_id: String(claimed._id) },
      ip_address: req.ip,
    });

    let smsSent = false;
    try {
      const host = String(require('../utils/androidAgent').config.BACKEND_URL || 'dandorsolar.site')
        .replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const r = await sms.sendSMS(
        a.phone,
        `Congratulations ${firstName(a.name)}! Your Dan & Dor Solar DSR account is approved. Login at ${host} with Staff ID ${staffId} (or ${a.email}) and the password you chose. -Dan & Dor Solar`
      );
      smsSent = !!(r && r.ok);
    } catch (e) {
      logger.warn('[staff-apply] approval SMS failed: %s', e.message);
    }

    return res.json({
      success: true,
      message: smsSent
        ? `${a.name} is now staff with Staff ID ${staffId}. They were texted and can log in with the password they chose.`
        : `${a.name} is now staff with Staff ID ${staffId}. The SMS didn't go through — tell them to log in with their Staff ID and the password they chose.`,
      data: { staff_id: staffId, user_id: user._id, sms_sent: smsSent },
    });
  } catch (e) {
    logger.error('approveApplication: %s', e.message);
    if (claimed) {
      await StaffApplication.updateOne({ _id: claimed._id, user_id: null }, { $set: { status: 'pending', reviewed_by: null, reviewed_at: null } })
        .catch(() => {});
    }
    return fail(res, 500, 'Could not create the account. Try again.');
  }
};

const rejectApplication = async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Application not found.');
  try {
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    const doc = await StaffApplication.findOneAndUpdate(
      { _id: req.params.id, status: 'pending' },
      { $set: { status: 'rejected', reject_reason: reason, reviewed_by: req.user._id, reviewed_at: new Date() } },
      { new: true }
    );
    if (!doc) return fail(res, 409, 'This application was already reviewed.');
    const a = doc.toPlain();

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_application_rejected',
      details: { name: a.name, email: a.email, reason, application_id: String(doc._id) },
      ip_address: req.ip,
    });

    let smsSent = false;
    if (req.body?.notify !== false) {
      try {
        const r = await sms.sendSMS(
          a.phone,
          `Hi ${firstName(a.name)}, thank you for applying to Dan & Dor Solar. We can't take your application right now${reason ? `: ${reason}` : '.'} -Dan & Dor Solar`
        );
        smsSent = !!(r && r.ok);
      } catch (e) {
        logger.warn('[staff-apply] reject SMS failed: %s', e.message);
      }
    }

    return res.json({
      success: true,
      message: smsSent ? `Rejected. ${a.name} was told by SMS.` : `Rejected.${req.body?.notify === false ? ' No SMS sent.' : ' The SMS didn\'t go through.'}`,
      data: { sms_sent: smsSent },
    });
  } catch (e) {
    logger.error('rejectApplication: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

module.exports = {
  applyInfo, submitApplication,
  listApplications, setApplicationsOpen, approveApplication, rejectApplication,
  _cleanForm: cleanForm,
};
