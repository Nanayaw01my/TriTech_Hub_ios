const { validationResult } = require('express-validator');
const bcrypt = require('bcryptjs');
const User = require('../models/User');
const Customer = require('../models/Customer');
const Device = require('../models/Device');
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const AuditLog = require('../models/AuditLog');
const LocationPing = require('../models/LocationPing');
const Settings = require('../models/Settings');
const crypto = require('crypto');
const CommissionPayout = require('../models/CommissionPayout');
const {
  createTransferRecipient, initiateTransfer,
  listBanks, createSubaccount, updateSubaccount, createSplit, setSplitShare, paystackErrorMessage,
} = require('../utils/paystack');
const { generateStaffId } = require('../utils/accountGenerator');
const { sendSMS, sendStaffWelcomeSMS, sendPaymentReminderSMS,sendDeviceLockedSMS, sendDeviceUnlockedSMS, sendDeviceLockedWhatsApp, sendDeviceUnlockedWhatsApp } = require('../utils/sms');
const { sendLockNotificationEmail, sendDeviceUnlockedEmail } = require('../utils/email');
const agent = require('../utils/androidAgent');
const { uploadBase64 } = require('../utils/cloudinary');
const { writeCustomerFile } = require('../utils/customerFilePdf');
const { activatePlanNow } = require('../utils/planActivation');
const { mergeAllDuplicates } = require('../utils/deviceMerge');
const logger = require('../utils/logger');

// ─── DASHBOARD ───────────────────────────────────────────────────────────────

/**
 * GET /api/admin/dashboard
 * Returns aggregate stats: counts, revenue, recent transactions.
 */
const getDashboard = async (req, res) => {
  try {
    const [
      totalStaff,
      totalCustomers,
      totalDevices,
      overduePayments,
      lockedPhones,
      activeInstallmentPlans,
      recentTransactions,
      totalRevenue,
      monthlyRevenue,
    ] = await Promise.all([
      User.countDocuments({ role: 'staff', is_active: true }),
      Customer.countDocuments({ deleted_at: null }),
      Device.countDocuments(),
      InstallmentPlan.countDocuments({ status: 'defaulted' }),
      Device.countDocuments({ lock_status: 'locked' }),
      InstallmentPlan.countDocuments({ status: 'active' }),
      Payment.find()
        .sort({ createdAt: -1 })
        .limit(10)
        .populate({ path: 'customer_id', select: 'full_name email' })
        .populate({ path: 'installment_plan_id', select: 'device_id' })
        .lean(),
      Payment.aggregate([
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      Payment.aggregate([
        {
          $match: {
            createdAt: {
              $gte: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
            },
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
    ]);

    const totalRevenueAmount = totalRevenue[0]?.total || 0;
    const monthlyRevenueAmount = monthlyRevenue[0]?.total || 0;

    return res.status(200).json({
      success: true,
      message: 'Dashboard data retrieved.',
      data: {
        stats: {
          totalStaff,
          totalCustomers,
          totalDevices,
          overduePayments,
          lockedPhones,
          activeInstallmentPlans,
          totalRevenue: totalRevenueAmount,
          monthlyRevenue: monthlyRevenueAmount,
        },
        recentTransactions,
      },
    });
  } catch (error) {
    logger.error('Admin getDashboard error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── CUSTOMERS ────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/customers
 * Paginated list with search and filter.
 */
const getCustomers = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;
    const { search, region } = req.query;

    const filter = { deleted_at: null }; // deleted customers are hidden

    if (search) {
      const searchRegex = new RegExp(search, 'i');
      // Find user IDs matching email or account_number
      const matchingUsers = await User.find({
        $or: [
          { email: searchRegex },
          { account_number: searchRegex },
          { phone: searchRegex },
        ],
      }).select('_id');

      const userIds = matchingUsers.map((u) => u._id);

      filter.$or = [
        { full_name: searchRegex },
        { email: searchRegex },
        { phone: searchRegex },
        { ghana_card_id: searchRegex },
        { user_id: { $in: userIds } },
      ];
    }

    if (region) {
      filter['location.region'] = new RegExp(region, 'i');
    }

    const [customers, total] = await Promise.all([
      Customer.find(filter)
        .populate({ path: 'user_id', select: 'account_number email is_active' })
        .populate({ path: 'created_by', select: 'name email staff_id' })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Customer.countDocuments(filter),
    ]);

    // Attach installment plan data (device, status, next due) to each customer
    const customerIds = customers.map(c => c._id);
    const plans = await InstallmentPlan.find({ customer_id: { $in: customerIds } })
      .populate({ path: 'device_id', select: 'model lock_status' })
      .lean();

    const planByCustomer = {};
    plans.forEach(p => {
      const cid = p.customer_id?.toString();
      if (cid && (!planByCustomer[cid] || p.status === 'active')) {
        planByCustomer[cid] = p;
      }
    });

    const enriched = customers.map(c => {
      const plan = planByCustomer[c._id?.toString()];
      return {
        ...c,
        device_model: plan?.device_id?.model || null,
        plan_status: plan?.status || null,
        next_due_date: plan?.next_due_date || null,
        lock_status: plan?.device_id?.lock_status || null,
      };
    });

    return res.status(200).json({
      success: true,
      message: 'Customers retrieved.',
      data: {
        customers: enriched,
        total,
        pagination: {
          page,
          limit,
          total,
          pages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    logger.error('Admin getCustomers error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/customers/:id
 * Full customer detail with plan, payments, device.
 */
const getCustomerDetail = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id)
      .populate({ path: 'user_id', select: '-password' })
      .populate({ path: 'created_by', select: 'name email staff_id' })
      .lean();

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const [plan, payments] = await Promise.all([
      InstallmentPlan.findOne({ customer_id: customer._id })
        // Everything about the phone except its secrets.
        .populate({ path: 'device_id', select: '-agent.device_secret -agent.enrollment_token' })
        .lean(),
      Payment.find({ customer_id: customer._id })
        .setOptions({ includeVoided: true }) // show cancelled ones too (marked)
        .sort({ createdAt: -1 })
        .limit(50)
        .populate({ path: 'voided_by', select: 'name' })
        .lean(),
    ]);

    return res.status(200).json({
      success: true,
      message: 'Customer detail retrieved.',
      data: { customer, plan, payments },
    });
  } catch (error) {
    logger.error('Admin getCustomerDetail error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/admin/customers/:id
 *
 * Correct a customer's details: name, phone, email, Ghana Card, work, income,
 * location and guarantor. Saved through the document (not a raw update) so
 * phone and Ghana Card numbers stay encrypted and the card fingerprint used
 * for duplicate and do-not-sell checks is remade. The login account's name,
 * phone and email follow, so SMS login codes and receipts go to the new number.
 *
 * Warnings (e.g. the card is already on another customer) come back as 409
 * with needs_confirm; sending again with confirm: true saves anyway.
 */
const updateCustomer = async (req, res) => {
  try {
    const { normCard, normPhone, checkIdentity } = require('../utils/idChecks');
    const { placeholderEmail, isPlaceholderEmail } = require('../utils/customerEmail');
    const customer = await Customer.findOne({ _id: req.params.id, deleted_at: null });
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });
    const user = customer.user_id ? await User.findById(customer.user_id) : null;

    const b = req.body || {};
    const str = (v, max = 120) => (v === undefined ? undefined : String(v ?? '').trim().slice(0, max));
    const next = {
      full_name: str(b.full_name, 100),
      phone: str(b.phone, 20),
      email: str(b.email, 120),
      ghana_card_id: str(b.ghana_card_id, 20),
      occupation: str(b.occupation),
      income_amount: b.income?.amount,
      income_source: str(b.income?.source),
      location: b.location && typeof b.location === 'object' ? b.location : undefined,
      guarantor: b.guarantor && typeof b.guarantor === 'object' ? b.guarantor : undefined,
    };

    // ── Check what was sent ──
    if (next.full_name !== undefined && next.full_name.length < 2) {
      return res.status(400).json({ success: false, message: 'Enter the customer\'s full name.' });
    }
    if (next.phone !== undefined && normPhone(next.phone).length !== 9) {
      return res.status(400).json({ success: false, message: 'Enter a valid phone number, e.g. 0244123456.' });
    }
    if (next.guarantor?.phone && normPhone(next.guarantor.phone).length !== 9) {
      return res.status(400).json({ success: false, message: 'Enter a valid phone number for the guarantor.' });
    }
    if (next.ghana_card_id && normCard(next.ghana_card_id).length < 10) {
      return res.status(400).json({ success: false, message: 'Enter the full Ghana Card number, e.g. GHA-123456789-0.' });
    }
    if (next.income_amount !== undefined && next.income_amount !== '' && !(Number(next.income_amount) >= 0)) {
      return res.status(400).json({ success: false, message: 'Income must be a number.' });
    }
    let emailOut;
    if (next.email !== undefined) {
      const clean = next.email.toLowerCase();
      if (clean && !/^\S+@\S+\.\S+$/.test(clean)) {
        return res.status(400).json({ success: false, message: 'Enter a valid email or leave it blank.' });
      }
      const account = user?.account_number || customer._id;
      emailOut = clean || (isPlaceholderEmail(user?.email || customer.email) ? (user?.email || customer.email) : placeholderEmail(account));
      if (clean && user && clean !== String(user.email || '').toLowerCase()) {
        const taken = await User.findOne({ email: clean, _id: { $ne: user._id } }).select('_id').lean();
        if (taken) return res.status(409).json({ success: false, message: 'Another account already uses this email.' });
      }
    }

    // ── What changes ──
    const g0 = customer.guarantor || {};
    const l0 = customer.location || {};
    const before = {
      full_name: customer.full_name, phone: customer.phone, email: customer.email, ghana_card_id: customer.ghana_card_id,
      occupation: customer.occupation, income_amount: customer.income?.amount, income_source: customer.income?.source,
      region: l0.region, district: l0.district, town: l0.town, landmark: l0.landmark, gps_address: l0.gps_address,
      guarantor_name: g0.full_name, guarantor_phone: g0.phone, guarantor_ghana_card_id: g0.ghana_card_id, guarantor_relationship: g0.relationship,
    };
    const after = { ...before };
    if (next.full_name !== undefined) after.full_name = next.full_name;
    if (next.phone !== undefined) after.phone = next.phone;
    if (emailOut !== undefined) after.email = emailOut;
    if (next.ghana_card_id !== undefined) after.ghana_card_id = next.ghana_card_id.toUpperCase();
    if (next.occupation !== undefined) after.occupation = next.occupation;
    if (next.income_amount !== undefined) after.income_amount = next.income_amount === '' ? 0 : Number(next.income_amount);
    if (next.income_source !== undefined) after.income_source = next.income_source;
    for (const k of ['region', 'district', 'town', 'landmark', 'gps_address']) {
      if (next.location && next.location[k] !== undefined) after[k] = str(next.location[k]);
    }
    const G = { full_name: 'guarantor_name', phone: 'guarantor_phone', ghana_card_id: 'guarantor_ghana_card_id', relationship: 'guarantor_relationship' };
    for (const [k, out] of Object.entries(G)) {
      if (next.guarantor && next.guarantor[k] !== undefined) after[out] = k === 'ghana_card_id' ? str(next.guarantor[k], 20).toUpperCase() : str(next.guarantor[k]);
    }
    const same = (a, c) => String(a ?? '') === String(c ?? '');
    const changed = Object.keys(after).filter((k) => !same(before[k], after[k]));
    if (!changed.length) return res.status(200).json({ success: true, message: 'Nothing changed.', data: { changed: [] } });

    // ── Same checks as at registration ──
    const idFields = ['phone', 'ghana_card_id', 'guarantor_phone', 'guarantor_ghana_card_id'];
    if (changed.some((k) => idFields.includes(k))) {
      const { blocks, warns } = await checkIdentity({
        ghana_card_id: after.ghana_card_id, guarantor_ghana_card_id: after.guarantor_ghana_card_id,
        phone: after.phone, guarantor_phone: after.guarantor_phone, excludeCustomerId: customer._id,
      });
      // A card that was already on the do-not-sell list is not news; only block a new one.
      const realBlocks = blocks.filter((m) => !/do-not-sell/.test(m) || changed.includes('ghana_card_id'));
      if (realBlocks.length) return res.status(400).json({ success: false, message: realBlocks[0] });
      if (warns.length && !b.confirm) {
        return res.status(409).json({ success: false, needs_confirm: true, message: warns.map((w) => w.message).join(' '), data: { warnings: warns.map((w) => w.message) } });
      }
    }

    // ── Save ──
    customer.full_name = after.full_name;
    customer.phone = after.phone;
    if (emailOut !== undefined) customer.email = after.email;
    customer.ghana_card_id = after.ghana_card_id || null;
    if (!after.ghana_card_id) { customer.ghana_card_hash = null; }
    customer.occupation = after.occupation;
    customer.set('income', { amount: Number(after.income_amount) || 0, source: after.income_source });
    customer.set('location', { region: after.region, district: after.district, town: after.town, landmark: after.landmark, gps_address: after.gps_address });
    customer.set('guarantor', { full_name: after.guarantor_name, phone: after.guarantor_phone, ghana_card_id: after.guarantor_ghana_card_id, relationship: after.guarantor_relationship });
    await customer.save();

    if (user && (changed.includes('full_name') || changed.includes('phone') || changed.includes('email'))) {
      user.name = after.full_name;
      user.phone = after.phone;
      if (emailOut !== undefined) user.email = after.email;
      await user.save();
    }

    // Before and after for the history. Ghana Card numbers only by their last 4.
    const shown = (k, v) => {
      if (v == null || v === '') return '';
      if (/ghana_card_id$/.test(k)) return `…${String(v).slice(-4)}`;
      if (k === 'email' && isPlaceholderEmail(v)) return '';
      return v;
    };
    await AuditLog.create({
      user_id: req.user._id,
      action: 'customer_updated',
      target_user_id: customer.user_id,
      details: {
        customer_id: customer._id,
        customer: after.full_name,
        updated_fields: changed,
        changes: changed.map((k) => ({ field: k, from: shown(k, before[k]), to: shown(k, after[k]) })),
      },
      ip_address: req.ip,
    }).catch(() => {});

    return res.status(200).json({ success: true, message: 'Customer details saved.', data: { changed } });
  } catch (error) {
    if (error?.code === 11000) return res.status(409).json({ success: false, message: 'Another account already uses this email.' });
    logger.error('Admin updateCustomer error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * DELETE /api/admin/customers/:id
 */
const deleteCustomer = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }
    if (customer.deleted_at) {
      return res.status(400).json({ success: false, message: 'This customer was already deleted.' });
    }

    const userId = customer.user_id;

    // Cancel any open plan and put an enrolled phone back into stock (it shows
    // "Awaiting Activation" until it's sold again).
    const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).sort({ createdAt: -1 });
    let phoneToStock = false;
    if (plan) {
      if (['pending', 'returned', 'approved', 'active', 'defaulted', 'repossessed'].includes(plan.status)) {
        plan.written_off = ['active', 'defaulted', 'repossessed'].includes(plan.status) ? Math.max(0, plan.remaining_balance || 0) : 0;
        plan.status = 'cancelled';
        plan.closed_at = new Date();
        plan.close_reason = 'customer_deleted';
        await plan.save();

        const device = await Device.findById(plan.device_id);
        // Another open sale uses the same phone (e.g. a duplicate made on a bad
        // network)? Then the phone stays sold — it moves to that other sale.
        const otherSale = device ? await InstallmentPlan.findOne({
          _id: { $ne: plan._id },
          device_id: device._id,
          status: { $in: ['pending', 'returned', 'approved', 'active', 'defaulted'] },
        }).sort({ createdAt: 1 }) : null;
        let otherCustomer = null;
        if (otherSale) {
          otherCustomer = await Customer.findOne({ _id: otherSale.customer_id, deleted_at: null }).select('_id').lean();
        }
        if (device && otherCustomer) {
          if (String(device.assigned_to) === String(customer._id)) {
            device.assigned_to = otherCustomer._id;
            await device.save();
          }
        } else if (device && String(device.assigned_to) === String(customer._id)) {
          device.assigned_to = null;
          device.held_by = null;
          device.held_since = null;
          device.sold_status = 'available';
          device.lock_status = 'unlocked';
          if (device.agent?.enrolled) {
            device.agent.desired_lock_state = 'pending_activation';
            device.agent.paid_until = null;
            phoneToStock = true;
          }
          await device.save();
          if (phoneToStock) { try { await agent.pushCommand(device); } catch { /* next check-in */ } }
        }
      }
    }

    // Hide from lists and disable their login; the record stays for the audit trail.
    await Customer.updateOne({ _id: customer._id }, { $set: { deleted_at: new Date() } });
    await User.findByIdAndUpdate(userId, { is_active: false });

    await AuditLog.create({
      user_id: req.user._id,
      action: 'customer_deleted',
      target_user_id: userId,
      details: { customer_id: customer._id, customer_name: customer.full_name, plan_id: plan?._id || null, phone_to_stock: phoneToStock },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: phoneToStock
        ? 'Customer deleted. Their phone is back in stock (it shows "Awaiting Activation" until sold again).'
        : 'Customer deleted.',
      data: null,
    });
  } catch (error) {
    logger.error('Admin deleteCustomer error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── STAFF ────────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/staff
 */
const getStaff = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    const filter = { role: 'staff', is_active: true };
    if (req.query.search) {
      const r = new RegExp(req.query.search, 'i');
      filter.$or = [{ name: r }, { email: r }, { staff_id: r }];
    }
    if (req.query.is_active !== undefined) {
      filter.is_active = req.query.is_active === 'true';
    }

    const [staff, total] = await Promise.all([
      User.find(filter).select('-password +biometric_keys').sort({ created_at: -1 }).skip(skip).limit(limit).lean(),
      User.countDocuments(filter),
    ]);

    // Enrich with customer count (and how many phones have fingerprint/face login, never the keys)
    const enriched = await Promise.all(
      staff.map(async ({ biometric_keys: bio, ...s }) => {
        const customerCount = await Customer.countDocuments({ created_by: s._id, deleted_at: null });
        return { ...s, customer_count: customerCount, biometric_phones: (bio || []).length };
      })
    );

    return res.status(200).json({
      success: true,
      message: 'Staff list retrieved.',
      data: {
        staff: enriched,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    logger.error('Admin getStaff error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/staff
 * Create a new staff member.
 */
const addStaff = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    }

    const { name, email, password, phone, branch, ghana_card_id } = req.body;

    // Ghana Card details + photos are required for every staff member.
    const isImage = (v) => typeof v === 'string' && v.startsWith('data:');
    const missing = [
      ['ghana_card_front', 'Ghana Card front photo'],
      ['ghana_card_back', 'Ghana Card back photo'],
      ['photo', 'staff photo'],
    ].filter(([f]) => !isImage(req.body[f])).map(([, l]) => l);
    if (!ghana_card_id || !String(ghana_card_id).trim()) missing.unshift('Ghana Card number');
    if (missing.length) {
      return res.status(400).json({ success: false, message: `Please add the ${missing.join(', ')}.` });
    }

    // Check if email already exists
    const existingUser = await User.findOne({ email: email.toLowerCase().trim() });
    if (existingUser) {
      return res.status(409).json({ success: false, message: 'Email is already in use.' });
    }

    const staffId = await generateStaffId();

    // Upload the ID photos first — if that fails, nothing is created.
    const folder = `dandorsolar/staff/${staffId}`;
    const [front, back, photo] = await Promise.all([
      uploadBase64(req.body.ghana_card_front, folder),
      uploadBase64(req.body.ghana_card_back, folder),
      uploadBase64(req.body.photo, folder),
    ]);
    if (!front || !back || !photo) {
      return res.status(502).json({ success: false, message: 'Could not upload the photos. Check your connection and try again.' });
    }

    const newStaff = await User.create({
      name: name.trim(),
      email: email.toLowerCase().trim(),
      password,
      phone: phone?.trim(),
      branch: branch?.trim() || null,
      role: 'staff',
      staff_id: staffId,
      identity: {
        ghana_card_id: String(ghana_card_id).trim().toUpperCase(),
        ghana_card_front: front,
        ghana_card_back: back,
        photo,
      },
    });

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_added',
      target_user_id: newStaff._id,
      details: { staff_id: staffId, name: newStaff.name, email: newStaff.email },
      ip_address: req.ip,
    });

    const staffData = await User.findById(newStaff._id).select('-password');

    // Text the DSR their login (Staff ID + email; never the password).
    let smsSent = false;
    if (newStaff.phone) {
      try {
        const r = await sendStaffWelcomeSMS(newStaff.phone, newStaff.name, {
          staffId, email: newStaff.email, host: agent.config.BACKEND_URL,
        });
        smsSent = !!(r && r.ok);
      } catch (e) {
        logger.warn('[SMS] Staff welcome SMS failed for %s: %s', staffId, e.message);
      }
    }

    return res.status(201).json({
      success: true,
      message: smsSent
        ? `Staff member created. Staff ID ${staffId} sent by SMS to ${newStaff.phone}. Give them the password yourself.`
        : newStaff.phone
          ? `Staff member created, but the SMS to ${newStaff.phone} didn't go through. Give them their Staff ID (${staffId}) and password yourself.`
          : `Staff member created. No phone number, so no SMS was sent. Their Staff ID is ${staffId}.`,
      data: { staff: staffData, sms_sent: smsSent },
    });
  } catch (error) {
    logger.error('Admin addStaff error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/admin/staff/:id
 */
const updateStaff = async (req, res) => {
  try {
    const allowedFields = ['name', 'phone', 'is_active', 'branch'];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    // Don't allow changing role or email via this endpoint
    const staffMember = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'staff' },
      { $set: updates },
      { new: true, runValidators: true }
    ).select('-password');

    if (!staffMember) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_updated',
      target_user_id: staffMember._id,
      details: { updated_fields: Object.keys(updates) },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Staff member updated.',
      data: { staff: staffMember },
    });
  } catch (error) {
    logger.error('Admin updateStaff error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * DELETE /api/admin/staff/:id
 * Soft delete - set is_active=false.
 */
const deleteStaff = async (req, res) => {
  try {
    const staffMember = await User.findOneAndUpdate(
      { _id: req.params.id, role: 'staff' },
      { is_active: false },
      { new: true }
    ).select('-password');

    if (!staffMember) {
      return res.status(404).json({ success: false, message: 'Staff member not found.' });
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_deleted',
      target_user_id: staffMember._id,
      details: { name: staffMember.name, email: staffMember.email },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Staff member deactivated successfully.',
      data: null,
    });
  } catch (error) {
    logger.error('Admin deleteStaff error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── DEVICES ──────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/devices
 */
const getDevices = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    // Catalog = devices not assigned to any customer
    const filter = { assigned_to: null };
    if (req.query.lock_status) filter.lock_status = req.query.lock_status;
    if (req.query.search) {
      const r = new RegExp(req.query.search, 'i');
      filter.$or = [{ model: r }, { serial_number: r }, { udid: r }, { imei: r }];
    }

    const [devices, total] = await Promise.all([
      Device.find(filter)
        .populate({
          path: 'assigned_to',
          select: 'full_name phone email',
          populate: { path: 'user_id', select: 'account_number' },
        })
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Device.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      message: 'Devices retrieved.',
      data: {
        devices,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    logger.error('Admin getDevices error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/device-sales
 * Returns all installment plans with customer + device info for the Sales tab.
 */
const getDeviceSales = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 25);
    const skip = (page - 1) * limit;
    const statusFilter = req.query.status;
    const search = req.query.search;

    const filter = {};
    if (statusFilter) filter.status = statusFilter;

    let plans = await InstallmentPlan.find(filter)
      .populate({ path: 'customer_id', select: 'full_name phone email photos' })
      .populate({ path: 'device_id', select: 'model color storage price serial_number udid imei lock_status agent' })
      .populate({ path: 'created_by', select: 'name full_name staff_id' })
      .sort({ createdAt: -1 })
      .lean();

    // Apply search filter after populate (customer name / phone / device model)
    if (search) {
      const re = new RegExp(search, 'i');
      plans = plans.filter(p =>
        re.test(p.customer_id?.full_name) ||
        re.test(p.customer_id?.phone) ||
        re.test(p.device_id?.model)
      );
    }

    const total = plans.length;
    const paginated = plans.slice(skip, skip + limit);

    const sales = paginated.map(p => {
      const amountPaid = (p.down_payment || 0) + ((p.payments_made || 0) * (p.installment_amount || 0));
      return {
        _id: p._id,
        customer_id: p.customer_id?._id,
        customer_name: p.customer_id?.full_name || 'Unknown',
        customer_phone: p.customer_id?.phone || '',
        customer_photo: p.customer_id?.photos?.customer_photo || null,
        device_id: p.device_id?._id,
        lock_status: p.device_id?.lock_status || 'unlocked',
        agent_enrolled: !!p.device_id?.agent?.enrolled,
        agent_online: !!p.device_id?.agent?.last_heartbeat &&
          (Date.now() - new Date(p.device_id.agent.last_heartbeat).getTime() < 20 * 60 * 1000),
        last_seen: p.device_id?.agent?.last_heartbeat || null,
        location: p.device_id?.agent?.location?.lat != null ? p.device_id.agent.location : null,
        device_model: p.device_id?.model || 'Unknown',
        device_color: p.device_id?.color || '',
        device_storage: p.device_id?.storage || '',
        device_serial: p.device_id?.serial_number || '',
        total_price: p.total_price || 0,
        down_payment: p.down_payment || 0,
        installment_amount: p.installment_amount || 0,
        payments_made: p.payments_made || 0,
        total_payments: p.total_payments || 0,
        amount_paid: amountPaid,
        remaining_balance: p.remaining_balance || 0,
        frequency: p.frequency,
        status: p.status,
        next_due_date: p.next_due_date,
        start_date: p.start_date || p.createdAt,
        staff_name: p.created_by?.full_name || p.created_by?.name || 'Staff',
        staff_id: p.created_by?.staff_id || '',
      };
    });

    return res.status(200).json({
      success: true,
      data: { sales, total, page, totalPages: Math.ceil(total / limit) },
    });
  } catch (error) {
    logger.error('getDeviceSales error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices
 */
const addDevice = async (req, res) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: errors.array() });
    }

    const { model, color, storage, price, serial_number, udid, imei } = req.body;

    const device = await Device.create({ model, color, storage, price, serial_number, udid, imei });

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_added',
      device_udid: udid,
      details: { model, price, serial_number, device_id: device._id },
      ip_address: req.ip,
    });

    return res.status(201).json({
      success: true,
      message: 'Device added successfully.',
      data: { device },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'A device with that serial number or UDID already exists.' });
    }
    logger.error('Admin addDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/admin/devices/:id
 */
const updateDevice = async (req, res) => {
  try {
    const allowedFields = ['model', 'color', 'storage', 'price', 'serial_number', 'udid', 'imei'];
    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) updates[field] = req.body[field];
    }

    const device = await Device.findByIdAndUpdate(
      req.params.id,
      { $set: updates },
      { new: true, runValidators: true }
    );

    if (!device) {
      return res.status(404).json({ success: false, message: 'Device not found.' });
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_updated',
      device_udid: device.udid,
      details: { device_id: device._id, updated_fields: Object.keys(updates) },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Device updated.',
      data: { device },
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ success: false, message: 'A device with that serial number or UDID already exists.' });
    }
    logger.error('Admin updateDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * DELETE /api/admin/devices/:id
 */
const deleteDevice = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) {
      return res.status(404).json({ success: false, message: 'Device not found.' });
    }

    if (device.sold_status === 'sold') {
      return res.status(400).json({
        success: false,
        message: 'Cannot delete a device that is currently sold/assigned to a customer.',
      });
    }

    await Device.findByIdAndDelete(req.params.id);

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_deleted',
      device_udid: device.udid,
      details: { model: device.model, serial_number: device.serial_number },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Device deleted successfully.',
      data: null,
    });
  } catch (error) {
    logger.error('Admin deleteDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/:id/lock
 */
const lockDeviceHandler = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });
    if (device.lock_status === 'locked') {
      return res.status(400).json({ success: false, message: 'Device is already marked as locked.' });
    }
    if (!device.agent?.enrolled) {
      return res.status(400).json({
        success: false,
        message: 'This phone is not enrolled with the Dan & Dor Solar lock agent yet. Provision it at point of sale (factory reset → scan the enrollment QR) before it can be locked remotely.',
      });
    }

    const r = await agent.lockDevice(device);
    device.lock_status = 'locked';
    await device.save();
    logger.info('[agent] Lock queued for device %s (delivered: %s)', device._id, r.delivered);

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_lock',
      device_udid: device.agent?.device_id || device.imei || '',
      details: {
        device_id: device._id,
        model: device.model,
        reason: req.body.reason || 'Manual lock by admin',
        delivered: r.delivered,
      },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: r.delivered
        ? 'Lock sent — the phone is applying it now.'
        : 'Lock queued — it will apply the next time the phone is online (usually within ~15 minutes).',
      data: { device },
    });
  } catch (error) {
    logger.error('Admin lockDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/:id/unlock
 */
const unlockDeviceHandler = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });
    if (device.lock_status === 'unlocked') {
      return res.status(400).json({ success: false, message: 'Device is already marked as unlocked.' });
    }
    if (!device.agent?.enrolled) {
      return res.status(400).json({
        success: false,
        message: 'This phone is not enrolled with the Dan & Dor Solar lock agent yet, so there is nothing to unlock remotely.',
      });
    }

    const r = await agent.unlockDevice(device);
    device.lock_status = 'unlocked';
    await device.save();
    logger.info('[agent] Unlock queued for device %s (delivered: %s)', device._id, r.delivered);

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_unlock',
      device_udid: device.agent?.device_id || device.imei || '',
      details: {
        device_id: device._id,
        model: device.model,
        reason: req.body.reason || 'Manual unlock by admin',
        delivered: r.delivered,
      },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: r.delivered
        ? 'Unlock sent — the phone is applying it now.'
        : 'Unlock queued — it will apply the next time the phone is online (usually within ~15 minutes).',
      data: { device },
    });
  } catch (error) {
    logger.error('Admin unlockDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/devices/:id/provision
 * Returns the Device Owner provisioning QR (data URL) + payload used to enroll
 * this phone with the Dan & Dor Solar lock agent at point of sale (factory reset →
 * tap welcome screen 6× → scan).
 */
const getDeviceProvisioning = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    if (!device.agent) device.agent = {};
    // Mint a fresh enrollment token if there isn't a usable one yet.
    if (!device.agent.enrollment_token || device.agent.enrollment_status === 'revoked') {
      device.agent.enrollment_token = agent.generateEnrollmentToken();
      device.agent.enrollment_status = 'pending';
      device.agent.enrolled = false;
      await device.save();
    }

    // Point the QR at the domain the admin is actually using, so the phone can
    // reach the APK + backend even if PUBLIC_BACKEND_URL isn't set.
    const baseUrl = process.env.PUBLIC_BACKEND_URL || `${req.protocol}://${req.get('host')}`;
    const payload = agent.buildProvisioningPayload(device.agent.enrollment_token, { baseUrl });
    const apkUrl = payload['android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION'];
    let qr = null;
    try {
      const QRCode = require('qrcode');
      qr = await QRCode.toDataURL(JSON.stringify(payload), { errorCorrectionLevel: 'M', margin: 1, width: 360 });
    } catch (e) {
      logger.warn('[agent] QR generation unavailable: %s', e.message);
    }

    return res.status(200).json({
      success: true,
      data: {
        enrollment_token: device.agent.enrollment_token,
        enrollment_status: device.agent.enrollment_status,
        enrolled: !!device.agent.enrolled,
        // false until the agent APK + checksum are published (build workflow)
        ready: agent.provisioningReady(),
        apk_url: apkUrl,
        checksum: payload['android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM'],
        package: agent.config.AGENT_PACKAGE,
        payload,
        qr,
      },
    });
  } catch (error) {
    logger.error('getDeviceProvisioning error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/devices/:id/locations
 * Last-known location + recent trail for a phone.
 */
const getDeviceLocations = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id).select('agent model').lean();
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    const limit = Math.min(Number(req.query.limit) || 100, 500);
    const history = await LocationPing.find({ device_id: req.params.id })
      .sort({ at: -1 })
      .limit(limit)
      .select('lat lng accuracy at')
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        current: device.agent?.location?.lat != null ? device.agent.location : null,
        last_seen: device.agent?.last_heartbeat || null,
        online: !!device.agent?.last_heartbeat &&
          (Date.now() - new Date(device.agent.last_heartbeat).getTime() < 20 * 60 * 1000),
        history,
      },
    });
  } catch (error) {
    logger.error('getDeviceLocations error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/stock-enrollment
 * The reusable "Stock Enrollment" QR — scan it on any factory-reset phone to
 * enrol it into the unassigned inventory pool.
 */
const getStockEnrollment = async (req, res) => {
  try {
    const settings = await Settings.getSingleton();
    if (!settings.stock_enrollment_token) {
      settings.stock_enrollment_token = 'stk_' + crypto.randomBytes(18).toString('hex');
      await settings.save();
    }
    const baseUrl = process.env.PUBLIC_BACKEND_URL || `${req.protocol}://${req.get('host')}`;
    const payload = agent.buildProvisioningPayload(settings.stock_enrollment_token, { baseUrl });
    let qr = null;
    try {
      const QRCode = require('qrcode');
      qr = await QRCode.toDataURL(JSON.stringify(payload), { errorCorrectionLevel: 'M', margin: 1, width: 360 });
    } catch (e) {
      logger.warn('[agent] stock QR unavailable: %s', e.message);
    }
    const available = await Device.countDocuments({ 'agent.enrolled': true, assigned_to: null });
    const enrolledTotal = await Device.countDocuments({ 'agent.enrolled': true });
    // Recent enrollment steps reported by phones (to see where a setup failed).
    const traces = await require('../models/AgentTrace').find().sort({ createdAt: -1 }).limit(30).lean().catch(() => []);
    return res.status(200).json({
      success: true,
      data: {
        ready: agent.provisioningReady(),
        checksum: payload['android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM'],
        apk_url: payload['android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION'],
        qr,
        traces,
        available_count: available,
        enrolled_total: enrolledTotal,
      },
    });
  } catch (error) {
    logger.error('getStockEnrollment error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/enrolled-devices?available=1
 * Enrolled phones. With available=1, only unassigned stock (for selling).
 */
const getEnrolledDevices = async (req, res) => {
  try {
    const onlyAvailable = req.query.available === '1' || req.query.available === 'true';
    const filter = { 'agent.enrolled': true };
    if (onlyAvailable) filter.assigned_to = null;
    const devices = await Device.find(filter)
      .select('model imei serial_number price price_set_by_admin cost_price agent assigned_to held_by lock_status createdAt')
      .populate({ path: 'assigned_to', select: 'full_name' })
      .populate({ path: 'held_by', select: 'name staff_id' })
      .sort({ createdAt: -1 })
      .lean();
    const mapped = devices.map((d) => ({
      _id: d._id,
      model: d.model,
      imei: d.imei || '',
      serial_number: d.serial_number || '',
      online: !!d.agent?.last_heartbeat && (Date.now() - new Date(d.agent.last_heartbeat).getTime() < 20 * 60 * 1000),
      last_seen: d.agent?.last_heartbeat || null,
      assigned: !!d.assigned_to,
      customer_name: d.assigned_to?.full_name || null,
      lock_status: d.lock_status,
      app_version: d.agent?.app_version || null,
      frp_status: d.agent?.frp_status || null,
      awaiting_activation: d.agent?.desired_lock_state === 'pending_activation',
      // Online but its check-ins are refused (key mismatch) → offer Reconnect.
      rejected: !!d.agent?.rejected_at && (!d.agent?.last_heartbeat || new Date(d.agent.rejected_at) > new Date(d.agent.last_heartbeat)),
      rejected_at: d.agent?.rejected_at || null,
      reconnect_pending: !!d.agent?.rekey_until && new Date(d.agent.rekey_until) > new Date(),
      // Same ID the Dan & Dor Solar app shows on the phone — tells phones apart
      // when the IMEI isn't known.
      device_code: d.agent?.device_id ? String(d.agent.device_id).slice(-6) : '',
      held_by: d.held_by ? { _id: d.held_by._id, name: d.held_by.name, staff_id: d.held_by.staff_id || '' } : null,
      price: d.price_set_by_admin ? d.price || 0 : 0,
      cost_price: d.cost_price ?? null,
      enrolled_at: d.createdAt,
    }));
    return res.status(200).json({ success: true, data: { devices: mapped, total: mapped.length } });
  } catch (error) {
    logger.error('getEnrolledDevices error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/customers/:id/release
 * Free a phone: tell the agent to relinquish Device Owner (full payoff / manual).
 */
const releaseCustomerDevice = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });
    const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).lean();
    if (!plan || !plan.device_id) return res.status(404).json({ success: false, message: 'No device found for this customer.' });
    const device = await Device.findById(plan.device_id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });
    if (!device.agent?.enrolled) {
      // Phone already freed (e.g. released before plans were closed on
      // release) — still close the plan so it leaves the active lists.
      if (['completed', 'closed', 'cancelled'].includes(plan.status)) {
        return res.status(400).json({ success: false, message: 'This phone is already released and the plan is closed.' });
      }
      const writtenOff = Math.max(0, plan.remaining_balance || 0);
      await InstallmentPlan.updateOne({ _id: plan._id }, {
        $set: { status: 'closed', closed_at: new Date(), close_reason: 'phone_released', written_off: writtenOff },
      });
      return res.status(200).json({
        success: true,
        message: `Plan closed (the phone was already released).${writtenOff > 0 ? ` Unpaid balance written off: GHS ${writtenOff.toLocaleString()}.` : ''}`,
      });
    }

    const r = await agent.releaseDevice(device);
    device.lock_status = 'unlocked';
    await device.save();

    // Releasing ends the sale: close the plan (stops reminders and auto-lock,
    // leaves the active/overdue lists). Any unpaid balance is written off.
    let writtenOff = 0;
    if (!['completed', 'closed', 'cancelled'].includes(plan.status)) {
      writtenOff = Math.max(0, plan.remaining_balance || 0);
      await InstallmentPlan.updateOne({ _id: plan._id }, {
        $set: { status: 'closed', closed_at: new Date(), close_reason: 'phone_released', written_off: writtenOff },
      });
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_released',
      device_udid: device.agent?.device_id || device.imei || '',
      target_user_id: customer.user_id,
      details: { device_id: device._id, customer_id: customer._id, delivered: r.delivered, plan_closed: true, written_off: writtenOff },
    }).catch(() => {});

    const freed = r.delivered
      ? 'The phone is being freed now and becomes fully the customer’s.'
      : 'The phone is freed the next time it is online.';
    return res.status(200).json({
      success: true,
      message: `Plan closed. ${freed}${writtenOff > 0 ? ` Unpaid balance written off: GHS ${writtenOff.toLocaleString()}.` : ''}`,
    });
  } catch (error) {
    logger.error('releaseCustomerDevice error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── ACTIVATIONS ──────────────────────────────────────────────────────────────

/**
 * GET /api/admin/activations
 * Sales awaiting the admin's review ('pending') and approved sales waiting for
 * the DSR to collect the deposit ('approved').
 */
const getPendingActivations = async (req, res) => {
  try {
    const plans = await InstallmentPlan.find({ status: { $in: ['pending', 'returned', 'approved'] } })
      .populate({
        path: 'customer_id',
        select: 'full_name phone email ghana_card_id occupation guarantor photos proof_of_income location income user_id createdAt review_flags',
        populate: { path: 'user_id', select: 'account_number' },
      })
      .populate({ path: 'device_id', select: 'model imei serial_number price agent lock_status' })
      .populate({ path: 'created_by', select: 'name staff_id' })
      .sort({ createdAt: -1 })
      .lean();

    const items = plans.map((p) => ({
      plan_id: p._id,
      status: p.status,
      approved_at: p.approved_at || null,
      review_note: p.review_note || null,
      returned_at: p.returned_at || null,
      account_number: p.customer_id?.user_id?.account_number || '',
      proof_of_income: p.customer_id?.proof_of_income || null,
      end_date: p.end_date || null,
      customer_id: p.customer_id?._id,
      customer_name: p.customer_id?.full_name || 'Unknown',
      phone: p.customer_id?.phone || '',
      email: p.customer_id?.email || '',
      ghana_card_id: p.customer_id?.ghana_card_id || '',
      occupation: p.customer_id?.occupation || '',
      guarantor: p.customer_id?.guarantor || null,
      photos: p.customer_id?.photos || null,
      location: p.customer_id?.location || null,
      income: p.customer_id?.income || null,
      review_flags: p.customer_id?.review_flags || [],
      device_model: p.device_id?.model || 'Unknown',
      device_price: p.device_id?.price || 0,
      imei: p.device_id?.imei || '',
      serial_number: p.device_id?.serial_number || '',
      agent_enrolled: !!p.device_id?.agent?.enrolled,
      down_payment: p.down_payment,
      total_price: p.total_price,
      remaining_balance: p.remaining_balance,
      installment_amount: p.installment_amount,
      frequency: p.frequency,
      total_payments: p.total_payments,
      created_by: p.created_by?.name || '',
      created_at: p.createdAt,
    }));

    return res.status(200).json({ success: true, data: { activations: items, total: items.length } });
  } catch (error) {
    logger.error('getPendingActivations error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/plans/:id/approve
 * Approve a reviewed sale. The DSR then collects the deposit via Paystack, and
 * that payment starts the plan and unlocks the phone (see utils/planActivation).
 * Sales registered before this flow already recorded their deposit at sign-up,
 * so those start immediately on approval.
 */
const approvePlan = async (req, res) => {
  try {
    const plan = await InstallmentPlan.findById(req.params.id);
    if (!plan) return res.status(404).json({ success: false, message: 'Sale not found.' });
    if (plan.status !== 'pending') {
      return res.status(400).json({ success: false, message: `This sale is already ${plan.status}.` });
    }

    plan.status = 'approved';
    plan.approved_at = new Date();

    const legacyDeposit = await Payment.findOne({
      installment_plan_id: plan._id,
      notes: /down payment/i,
    }).lean();
    if (legacyDeposit || !(plan.down_payment > 0)) {
      plan.down_payment_paid = true;
      await plan.save();
      await activatePlanNow(plan, { userId: req.user._id, ip: req.ip });
      return res.status(200).json({
        success: true,
        message: 'Approved. Its deposit was already recorded, so the plan has started and the phone is unlocking.',
        data: { plan_id: plan._id, status: 'active' },
      });
    }

    await plan.save();
    await AuditLog.create({
      user_id: req.user._id,
      action: 'customer_updated',
      details: { plan_id: plan._id, customer_id: plan.customer_id, approved: true },
      ip_address: req.ip,
    }).catch(() => {});

    // Let the DSR know they can collect the deposit (fire-and-forget).
    ;(async () => {
      try {
        const [dsr, customer] = await Promise.all([
          User.findById(plan.created_by).select('phone name'),
          Customer.findById(plan.customer_id).select('full_name'),
        ]);
        if (dsr?.phone) {
          await sendSMS(dsr.phone,
            `Sale approved: ${customer?.full_name || 'your customer'}. Open the customer in the Dan & Dor Solar app and collect the GHS ${Number(plan.down_payment).toLocaleString()} deposit via Paystack to unlock the phone.`
          ).catch(() => {});
        }
      } catch { /* ignore */ }
    })();

    return res.status(200).json({
      success: true,
      message: 'Approved. The DSR can now collect the deposit — the phone unlocks once it is paid.',
      data: { plan_id: plan._id, status: 'approved' },
    });
  } catch (error) {
    logger.error('approvePlan error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/plans/:id/return   body: { note }
 * Send a sale back to the DSR to correct (from review, or after approval while
 * the deposit is still unpaid). The DSR sees the note, edits and resubmits.
 */
const returnPlan = async (req, res) => {
  try {
    const note = String(req.body?.note || '').trim();
    if (note.length < 3) {
      return res.status(400).json({ success: false, message: 'Tell the DSR what needs fixing.' });
    }
    const plan = await InstallmentPlan.findById(req.params.id);
    if (!plan) return res.status(404).json({ success: false, message: 'Sale not found.' });
    const canReturn = plan.status === 'pending' || (plan.status === 'approved' && !plan.down_payment_paid);
    if (!canReturn) {
      return res.status(400).json({ success: false, message: `This sale is ${plan.status} and can't be sent back.` });
    }

    plan.status = 'returned';
    plan.review_note = note;
    plan.returned_at = new Date();
    plan.approved_at = null;
    await plan.save();

    await AuditLog.create({
      user_id: req.user._id,
      action: 'customer_updated',
      details: { plan_id: plan._id, customer_id: plan.customer_id, returned_for_correction: true, note },
      ip_address: req.ip,
    }).catch(() => {});

    // Tell the DSR what to fix (fire-and-forget).
    ;(async () => {
      try {
        const [dsr, customer] = await Promise.all([
          User.findById(plan.created_by).select('phone'),
          Customer.findById(plan.customer_id).select('full_name'),
        ]);
        if (dsr?.phone) {
          await sendSMS(dsr.phone,
            `Sale sent back: ${customer?.full_name || 'your customer'}. Fix: ${note.slice(0, 100)}. Open the customer in the Dan & Dor Solar app, tap Edit & resubmit.`
          ).catch(() => {});
        }
      } catch { /* ignore */ }
    })();

    return res.status(200).json({ success: true, message: 'Sent back to the DSR for correction.', data: { plan_id: plan._id, status: 'returned' } });
  } catch (error) {
    logger.error('returnPlan error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── UNENROLL ─────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/devices/:id/unenroll
 * Take a phone off the system: it is removed from the enrolled list now, and
 * told to RELEASE (lock app gives up Device Owner, phone becomes a normal phone)
 * the next time it checks in. The record is kept (hidden) so a phone that's
 * offline today still receives the release later — deleting it would leave a
 * phone on the "Awaiting Activation" page locked forever.
 */
const unenrollDevice = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    if (device.assigned_to) {
      const plan = await InstallmentPlan.findOne({ device_id: device._id }).sort({ createdAt: -1 }).lean();
      if (plan && ['pending', 'returned', 'approved', 'active', 'defaulted'].includes(plan.status)) {
        return res.status(400).json({
          success: false,
          message: "This phone is sold to a customer with an open plan. Use Release (paid off) or Repossess on the customer's page instead.",
        });
      }
    }

    const wasEnrolled = !!device.agent?.enrolled;
    device.lock_status = 'unlocked';
    if (device.agent) {
      await agent.releaseDevice(device); // desired = released, deadline cleared, push attempted
      device.agent.enrolled = false;
      device.agent.enrollment_status = 'released';
    }
    device.held_by = null;
    device.held_since = null;
    await device.save();

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_released',
      details: { device_id: device._id, model: device.model, imei: device.imei, unenrolled: true, was_enrolled: wasEnrolled },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Phone unenrolled. It is removed from your list and will be released the next time it is online.',
    });
  } catch (error) {
    logger.error('unenrollDevice error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/assign   body: { device_ids: [...], staff_id | null }
 * Hand unsold enrolled phones to a DSR (only they can sell them), or take them
 * back to the office with staff_id = null.
 */
const assignStock = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.device_ids) ? req.body.device_ids.filter(Boolean) : [];
    if (!ids.length) return res.status(400).json({ success: false, message: 'Select at least one phone.' });
    let staff = null;
    if (req.body.staff_id) {
      staff = await User.findOne({ _id: req.body.staff_id, role: 'staff', is_active: true }).select('name staff_id');
      if (!staff) return res.status(404).json({ success: false, message: 'DSR not found.' });
    }
    const r = await Device.updateMany(
      { _id: { $in: ids }, 'agent.enrolled': true, assigned_to: null },
      { $set: { held_by: staff ? staff._id : null, held_since: staff ? new Date() : null } }
    );
    const moved = r.modifiedCount || 0;
    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_updated',
      details: { stock_assigned_to: staff ? staff._id : null, device_ids: ids, moved },
      ip_address: req.ip,
    }).catch(() => {});
    const skipped = ids.length - (r.matchedCount || 0);
    return res.status(200).json({
      success: true,
      message: `${moved} phone(s) ${staff ? `given to ${staff.name}` : 'taken back to the office'}.${skipped > 0 ? ` ${skipped} skipped (already sold).` : ''}`,
      data: { moved },
    });
  } catch (error) {
    logger.error('assignStock error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/price  { device_ids: [...], price }
 * Set the selling price on enrolled stock phones. DSRs selling these phones
 * get this price filled in and can't change it. price 0 = let the DSR enter it.
 */
const setStockPrice = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.device_ids) ? req.body.device_ids.filter(Boolean) : [];
    const price = Number(req.body?.price);
    if (!ids.length) return res.status(400).json({ success: false, message: 'Select at least one phone.' });
    if (!Number.isFinite(price) || price < 0) return res.status(400).json({ success: false, message: 'Enter a valid price.' });
    const r = await Device.updateMany(
      { _id: { $in: ids }, 'agent.enrolled': true, assigned_to: null },
      { $set: { price, price_set_by_admin: price > 0 } }
    );
    const updated = r.matchedCount || 0;
    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_updated',
      details: { stock_price: price, device_ids: ids, updated },
      ip_address: req.ip,
    }).catch(() => {});
    const skipped = ids.length - updated;
    return res.status(200).json({
      success: true,
      message: `${price > 0 ? `Price GH₵${price.toLocaleString()} set on` : 'Price cleared on'} ${updated} phone(s).${skipped > 0 ? ` ${skipped} skipped (already sold).` : ''}`,
      data: { updated },
    });
  } catch (error) {
    logger.error('setStockPrice error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── ADMIN ACCOUNTS ───────────────────────────────────────────────────────────
// Full admins. Any active admin can add admins, switch others off/on and reset
// their passwords. Nobody can switch themselves off, and at least one admin
// always stays active.

const requireMainAdmin = async (req, res) => {
  if (!['admin', 'superadmin'].includes(req.user?.role)) {
    res.status(403).json({ success: false, message: 'Only admins can manage admin accounts.' });
    return null;
  }
  return { _id: req.user._id };
};
const mainAdmin = async () => null;

/** GET /api/admin/admins */
const getAdmins = async (req, res) => {
  try {
    const main = await mainAdmin();
    const admins = await User.find({ role: { $in: ['admin', 'superadmin', 'collector'] } })
      .select('name email phone role is_active createdAt').sort({ createdAt: 1 }).lean();
    return res.status(200).json({
      success: true,
      data: {
        admins: admins.map((a) => ({ ...a, is_main: false, is_you: String(a._id) === String(req.user._id) })),
        can_manage: ['admin', 'superadmin'].includes(req.user.role),
      },
    });
  } catch (error) {
    logger.error('getAdmins error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/admins  { name, email, phone, password } */
const addAdmin = async (req, res) => {
  try {
    if (!(await requireMainAdmin(req, res))) return;
    const name = String(req.body?.name || '').trim();
    const email = String(req.body?.email || '').trim().toLowerCase();
    const phone = String(req.body?.phone || '').trim();
    const password = String(req.body?.password || '');
    if (!name) return res.status(400).json({ success: false, message: 'Enter their name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ success: false, message: 'Enter a valid email — they log in with it.' });
    if (password.length < 8) return res.status(400).json({ success: false, message: 'The password must be at least 8 characters.' });
    if (await User.findOne({ email })) return res.status(409).json({ success: false, message: 'That email is already used by another account.' });
    const role = req.body?.role === 'collector' ? 'collector' : 'admin';
    const admin = await User.create({ name, email, phone: phone || undefined, password, role, is_active: true });
    await AuditLog.create({
      user_id: req.user._id, action: 'staff_added', target_user_id: admin._id,
      details: { admin_added: email, name }, ip_address: req.ip,
    }).catch(() => {});
    return res.status(201).json({ success: true, message: `${name} can now log in as ${role === 'collector' ? 'a collector' : 'an admin'} with ${email}.`, data: { id: admin._id } });
  } catch (error) {
    logger.error('addAdmin error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** PUT /api/admin/admins/:id  { is_active?, password? } — switch on/off, reset password. */
const updateAdmin = async (req, res) => {
  try {
    const main = await requireMainAdmin(req, res);
    if (!main) return;
    const admin = await User.findOne({ _id: req.params.id, role: { $in: ['admin', 'superadmin', 'collector'] } }).select('+password');
    if (!admin) return res.status(404).json({ success: false, message: 'Admin not found.' });
    const changes = {};
    if (typeof req.body?.is_active === 'boolean') {
      if (String(admin._id) === String(req.user._id) && req.body.is_active === false) {
        return res.status(400).json({ success: false, message: "You can't switch off your own account." });
      }
      if (req.body.is_active === false && admin.role !== 'collector') {
        const others = await User.countDocuments({ _id: { $ne: admin._id }, role: { $in: ['admin', 'superadmin'] }, is_active: true });
        if (others < 1) return res.status(400).json({ success: false, message: 'At least one admin must stay active.' });
      }
      admin.is_active = req.body.is_active;
      changes.is_active = req.body.is_active;
    }
    if (req.body?.password !== undefined) {
      const pw = String(req.body.password);
      if (pw.length < 8) return res.status(400).json({ success: false, message: 'The password must be at least 8 characters.' });
      admin.password = pw;
      changes.password_reset = true;
    }
    if (!Object.keys(changes).length) return res.status(400).json({ success: false, message: 'Nothing to change.' });
    await admin.save();
    await AuditLog.create({
      user_id: req.user._id, action: 'staff_updated', target_user_id: admin._id,
      details: { admin: admin.email, ...changes }, ip_address: req.ip,
    }).catch(() => {});
    const msg = changes.password_reset ? `Password changed for ${admin.name}.`
      : changes.is_active ? `${admin.name} can log in again.` : `${admin.name} can no longer log in.`;
    return res.status(200).json({ success: true, message: msg });
  } catch (error) {
    logger.error('updateAdmin error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── RECORD A PAYMENT (admin) ─────────────────────────────────────────────────

/**
 * POST /api/admin/customers/:id/record-payment  { amount, method, note }
 * The admin records money received outside Paystack — cash at the office,
 * Mobile Money sent to the company number, or a bank transfer — for ANY
 * customer. Applied exactly like an online payment: late fees first, then
 * installments; the due date moves and the phone unlocks once caught up.
 */
const ADMIN_PAYMENT_METHODS = { manual_cash: 'Cash', manual_momo: 'Mobile Money', manual_bank: 'Bank transfer' };
const recordAdminPayment = async (req, res) => {
  try {
    const amt = Math.round(Number(req.body?.amount) * 100) / 100;
    const method = ADMIN_PAYMENT_METHODS[req.body?.method] ? req.body.method : 'manual_cash';
    const note = String(req.body?.note || '').trim().slice(0, 200);
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ success: false, message: 'Enter a valid amount.' });
    }
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer || customer.deleted_at) return res.status(404).json({ success: false, message: 'Customer not found.' });
    const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).sort({ createdAt: -1 }).lean();
    if (!plan) return res.status(404).json({ success: false, message: 'This customer has no plan.' });
    if (['pending', 'returned', 'approved'].includes(plan.status)) {
      return res.status(400).json({
        success: false,
        message: plan.status === 'approved'
          ? 'The deposit must be paid through Paystack first (it starts the plan). Installments can be recorded after that.'
          : 'This sale is still waiting for approval — no payments can be recorded yet.',
      });
    }
    if (!['active', 'defaulted'].includes(plan.status) || plan.remaining_balance <= 0) {
      return res.status(400).json({ success: false, message: 'This plan has nothing left to pay.' });
    }
    const maxPay = (plan.remaining_balance || 0) + (plan.penalty_balance || 0);
    if (amt > maxPay + 0.009) {
      return res.status(400).json({ success: false, message: `That's more than they owe (GHS ${maxPay.toLocaleString()} including late fees).` });
    }

    const device = plan.device_id ? await Device.findById(plan.device_id).lean() : null;
    const { processSuccessfulPayment } = require('./paymentController');
    const result = await processSuccessfulPayment({
      paystackData: { amount: Math.round(amt * 100), paid_at: Date.now(), reference: null, status: method },
      customer,
      plan,
      device,
      paidBy: { user_id: req.user._id, user_role: req.user.role, name: req.user.name },
      recordedBy: req.user._id,
      notes: `${ADMIN_PAYMENT_METHODS[method]} recorded by ${req.user.name || 'admin'}${note ? ` — ${note}` : ''}`,
      method,
    });
    await AuditLog.create({
      user_id: req.user._id,
      action: 'manual_payment',
      target_user_id: customer.user_id,
      details: { customer_id: customer._id, plan_id: plan._id, amount: amt, method, note: note || undefined },
      ip_address: req.ip,
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: result.isCompleted
        ? `GHS ${amt.toLocaleString()} recorded — the phone is fully paid and will be released.`
        : result.deviceUnlocked
          ? `GHS ${amt.toLocaleString()} recorded — the phone is being unlocked.`
          : result.caughtUp === false
            ? `GHS ${amt.toLocaleString()} recorded. They still owe money, so the phone stays locked.`
            : `GHS ${amt.toLocaleString()} recorded.`,
      data: {
        remaining_balance: result.newRemainingBalance,
        next_due_date: result.nextDueDate,
        completed: result.isCompleted,
        unlocked: result.deviceUnlocked,
      },
    });
  } catch (error) {
    logger.error('recordAdminPayment error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── SMS CHECK ────────────────────────────────────────────────────────────────

/**
 * POST /api/admin/sms/test  { phone }
 * Sends one test SMS and returns each provider's exact answer.
 */
const testSms = async (req, res) => {
  try {
    const phone = String(req.body?.phone || req.user?.phone || '').trim();
    if (!phone) return res.status(400).json({ success: false, message: 'Enter a phone number.' });
    const { diagnoseSMS } = require('../utils/sms');
    const only = ['arkesel', 'nkomo'].includes(req.body?.provider) ? req.body.provider : null;
    const via = only === 'arkesel' ? ' (via Arkesel)' : only === 'nkomo' ? ' (via NkomoSMS)' : '';

    // Optional: include a customer's Pay-now link (find them by phone or account number).
    let payLink = null;
    let linkFor = null;
    const who = String(req.body?.customer || '').trim();
    if (who) {
      let cust = null;
      const acct = await User.findOne({ account_number: who.toUpperCase() }).select('_id').lean();
      if (acct) cust = await Customer.findOne({ user_id: acct._id, deleted_at: null }).lean();
      if (!cust) {
        const digits = who.replace(/\D/g, '');
        const local = digits.startsWith('233') ? '0' + digits.slice(3) : digits;
        cust = await Customer.findOne({ phone: { $in: [who, local, digits, '+' + digits] }, deleted_at: null }).lean();
      }
      if (!cust) return res.status(404).json({ success: false, message: 'No customer found with that phone or account number.' });
      const plan = await InstallmentPlan.findOne({ customer_id: cust._id, status: { $in: ['active', 'defaulted'] } });
      if (!plan) return res.status(400).json({ success: false, message: `${cust.full_name} has no active plan to pay.` });
      payLink = await require('../utils/payLink').ensurePayLink(plan);
      linkFor = cust.full_name;
    }
    // No customer given: include the sample Pay-now page so the link can be checked.
    if (!payLink) {
      payLink = `${require('../utils/payLink').shortHost()}/p/demo`;
      linkFor = 'a sample customer (no money is taken)';
    }
    const text = linkFor.startsWith('a sample')
      ? `Test SMS from Dan & Dor Solar${via}. SMS is working. Sample Pay-now link: ${payLink}`
      : `Test SMS from Dan & Dor Solar${via}. Pay-now link for ${linkFor.split(' ')[0]}: ${payLink}`;
    const result = await diagnoseSMS(phone, text, only);
    if (payLink) { result.pay_link = `https://${payLink}`; result.link_for = linkFor; }
    return res.status(200).json({
      success: true,
      message: result.ok ? `Sent via ${result.provider}. Check the phone.` : 'SMS was NOT sent — see the details.',
      data: result,
    });
  } catch (error) {
    logger.error('testSms error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** GET /api/admin/sms/balance — check the Arkesel SMS credit now. */
const getSmsBalance = async (req, res) => {
  try {
    const r = await require('../utils/smsCredit').checkSmsCredit({ alert: false });
    return res.status(200).json({ success: true, data: r });
  } catch (error) {
    logger.error('getSmsBalance error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Could not check the SMS credit.' });
  }
};

/** GET /api/admin/business-report?period=month|last_month|year|all */
const getBusinessReport = async (req, res) => {
  try {
    const period = ['month', 'last_month', 'year', 'all'].includes(req.query.period) ? req.query.period : 'month';
    const data = await require('../utils/businessReport').businessReport(period);
    return res.status(200).json({ success: true, data });
  } catch (error) {
    logger.error('getBusinessReport error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/devices/cost { device_ids, cost } — what the company paid for the phones. */
const setDeviceCost = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.device_ids) ? req.body.device_ids.filter(Boolean) : [];
    const raw = req.body?.cost;
    const cost = raw === '' || raw === null || raw === undefined ? null : Number(raw);
    if (!ids.length) return res.status(400).json({ success: false, message: 'Select at least one phone.' });
    if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return res.status(400).json({ success: false, message: 'Enter a valid cost.' });
    const r = await Device.updateMany({ _id: { $in: ids } }, { $set: { cost_price: cost } });
    await AuditLog.create({ user_id: req.user._id, action: 'device_updated', details: { cost_price: cost, device_ids: ids }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: cost === null ? `Cost cleared on ${r.matchedCount} phone(s).` : `Cost GH₵${cost.toLocaleString()} saved on ${r.matchedCount} phone(s).` });
  } catch (error) {
    logger.error('setDeviceCost error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── API KEYS (for other systems) ─────────────────────────────────────────────
const ApiKey = require('../models/ApiKey');
const { hashKey } = require('../middleware/apiKey');

/** GET /api/admin/api-keys */
const listApiKeys = async (req, res) => {
  try {
    const keys = await ApiKey.find().sort({ createdAt: -1 }).populate({ path: 'created_by', select: 'name' }).select('-key_hash').lean();
    return res.status(200).json({ success: true, data: { keys, scopes: ApiKey.SCOPES } });
  } catch (error) {
    logger.error('listApiKeys error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/api-keys { name, scopes } — the key is shown ONCE in the answer. */
const createApiKey = async (req, res) => {
  try {
    const name = String(req.body?.name || '').trim().slice(0, 60);
    const scopes = (Array.isArray(req.body?.scopes) ? req.body.scopes : []).filter((x) => ApiKey.SCOPES.includes(x));
    if (!name) return res.status(400).json({ success: false, message: 'Give the key a name (e.g. "Shop system").' });
    if (!scopes.length) return res.status(400).json({ success: false, message: 'Tick at least one thing this key may do.' });
    const raw = 'ddsk_' + crypto.randomBytes(24).toString('base64url');
    const key = await ApiKey.create({ name, scopes, key_hash: hashKey(raw), prefix: raw.slice(0, 12), created_by: req.user._id });
    await AuditLog.create({ user_id: req.user._id, action: 'api_key_updated', details: { created: name, scopes }, ip_address: req.ip }).catch(() => {});
    return res.status(201).json({ success: true, message: 'API key created. Copy it now — it will not be shown again.', data: { key: raw, id: key._id } });
  } catch (error) {
    logger.error('createApiKey error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** PUT /api/admin/api-keys/:id { active } — switch a key off (or on again). */
const updateApiKey = async (req, res) => {
  try {
    const key = await ApiKey.findById(req.params.id);
    if (!key) return res.status(404).json({ success: false, message: 'Key not found.' });
    // Permissions can change without a new key, so the other system keeps working.
    if (Array.isArray(req.body?.scopes)) {
      const scopes = [...new Set(req.body.scopes.filter((s) => ApiKey.SCOPES.includes(s)))];
      if (!scopes.length) return res.status(400).json({ success: false, message: 'Tick at least one permission.' });
      const before = key.scopes;
      key.scopes = scopes;
      await key.save();
      await AuditLog.create({ user_id: req.user._id, action: 'api_key_updated', details: { key: key.name, scopes_before: before, scopes }, ip_address: req.ip }).catch(() => {});
      return res.status(200).json({ success: true, message: `${key.name}: permissions saved.` });
    }
    key.active = !!req.body?.active;
    await key.save();
    await AuditLog.create({ user_id: req.user._id, action: 'api_key_updated', details: { key: key.name, active: key.active }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: key.active ? `${key.name} switched on.` : `${key.name} switched off — it can no longer be used.` });
  } catch (error) {
    logger.error('updateApiKey error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── PHONES THE SYSTEM DOESN'T KNOW ───────────────────────────────────────────
const UnknownPhone = require('../models/UnknownPhone');

/** GET /api/admin/unknown-phones — phones checking in with an id we don't have. */
const getUnknownPhones = async (req, res) => {
  try {
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const list = await UnknownPhone.find({ last_at: { $gte: since } }).sort({ last_at: -1 }).limit(50).lean();
    // Skip ids that have a record again (already reconnected).
    const known = new Set((await Device.find({ 'agent.device_id': { $in: list.map((u) => u.device_id) } }).select('agent.device_id').lean())
      .map((d) => d.agent.device_id));
    return res.status(200).json({
      success: true,
      data: { phones: list.filter((u) => !known.has(u.device_id)).map((u) => ({ ...u, device_code: String(u.device_id).slice(-6) })) },
    });
  } catch (error) {
    logger.error('getUnknownPhones error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/unknown-phones/:id/reconnect { action: 'release' | 'stock' }
 * Give the phone a record again. Its next check-in is accepted with the key it
 * has (like "Reconnect phone"); then it's either released (lock removed, app
 * lets go of the phone) or kept as stock awaiting a sale.
 */
const reconnectUnknownPhone = async (req, res) => {
  try {
    const u = await UnknownPhone.findById(req.params.id);
    if (!u) return res.status(404).json({ success: false, message: 'Not found.' });
    if (await Device.exists({ 'agent.device_id': u.device_id })) {
      await u.deleteOne();
      return res.status(200).json({ success: true, message: 'This phone already has a record again.' });
    }
    const release = req.body?.action === 'release';
    const device = await Device.create({
      model: 'Phone (reconnected)',
      price: 0,
      imei: u.imei ? `${u.imei}` : undefined,
      sold_status: 'available',
      assigned_to: null,
      lock_status: 'unlocked',
      agent: {
        enrolled: true,
        enrollment_status: 'enrolled',
        device_id: u.device_id,
        device_secret: null,
        rekey_until: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        desired_lock_state: release ? 'released' : 'pending_activation',
        app_version: u.app_version || null,
      },
    });
    await u.deleteOne();
    await AuditLog.create({
      user_id: req.user._id, action: 'device_updated', ip_address: req.ip,
      details: { event: 'unknown_phone_reconnected', device_id: device._id, imei: u.imei, release },
    }).catch(() => {});
    return res.status(200).json({
      success: true,
      message: release
        ? 'Done. At its next check-in (needs internet; tap Check status on it to hurry) the phone is released: the activation screen goes away and our app lets go of it.'
        : 'Done. At its next check-in the phone reconnects and shows in your stock list.',
    });
  } catch (error) {
    logger.error('reconnectUnknownPhone error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── MONEY CHECKS (cash-up, Paystack check) ───────────────────────────────────
const money = require('../utils/moneyCheck');
const moneyErr = (res, e, where) => {
  if (/Bad dates|2 months/.test(e.message)) return res.status(400).json({ success: false, message: e.message });
  logger.error(`${where} error: %s`, e.message);
  return res.status(500).json({ success: false, message: 'Server error.' });
};
/** GET /api/admin/cash-up?from=YYYY-MM-DD&to=YYYY-MM-DD */
const getCashUp = async (req, res) => {
  try { return res.status(200).json({ success: true, data: await money.cashUp(req.query) }); } catch (e) { return moneyErr(res, e, 'getCashUp'); }
};
/** POST /api/admin/cash-up/receive { payment_ids, undo } */
const receiveCash = async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.payment_ids) ? req.body.payment_ids.filter(Boolean) : [];
    if (!ids.length) return res.status(400).json({ success: false, message: 'Choose the payments.' });
    const n = await money.markHandedIn({ ids, user: req.user, undo: !!req.body?.undo });
    await AuditLog.create({ user_id: req.user._id, action: 'cash_received', details: { payment_ids: ids, undo: !!req.body?.undo, updated: n }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: req.body?.undo ? `${n} payment(s) marked not handed in.` : `${n} payment(s) marked handed in.` });
  } catch (e) { return moneyErr(res, e, 'receiveCash'); }
};
/** GET /api/admin/paystack-check?from&to */
const getPaystackCheck = async (req, res) => {
  try { return res.status(200).json({ success: true, data: await money.paystackCheck(req.query) }); } catch (e) { return moneyErr(res, e, 'getPaystackCheck'); }
};
/** POST /api/admin/paystack-check/record { reference } */
const recordMissedPaystack = async (req, res) => {
  try {
    const ref = String(req.body?.reference || '').trim();
    if (!ref) return res.status(400).json({ success: false, message: 'No reference.' });
    const r = await money.recordMissed(ref);
    return res.status(r.ok ? 200 : 400).json({ success: !!r.ok, message: r.message });
  } catch (e) {
    return res.status(502).json({ success: false, message: e.response?.data?.message || 'Could not check this payment with Paystack.' });
  }
};

// ─── DO-NOT-SELL LIST ─────────────────────────────────────────────────────────
const Blacklist = require('../models/Blacklist');

/** GET /api/admin/blacklist */
const getBlacklist = async (req, res) => {
  try {
    const list = await Blacklist.find().sort({ createdAt: -1 }).populate({ path: 'added_by', select: 'name' }).lean();
    return res.status(200).json({ success: true, data: { list } });
  } catch (error) {
    logger.error('getBlacklist error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/customers/:id/blacklist { reason, guarantor_too } */
const blacklistCustomer = async (req, res) => {
  try {
    const { cardHash } = require('../utils/idChecks');
    const c = await Customer.findById(req.params.id).select('full_name ghana_card_id guarantor').lean();
    if (!c) return res.status(404).json({ success: false, message: 'Customer not found.' });
    const reason = String(req.body?.reason || '').trim().slice(0, 300);
    const added = [];
    const add = async (card, name, role) => {
      const h = cardHash(card);
      if (!h) return;
      await Blacklist.updateOne({ card_hash: h },
        { $set: { name, role, reason, customer_id: c._id, added_by: req.user._id } }, { upsert: true });
      added.push(`${name} (${role})`);
    };
    await add(c.ghana_card_id, c.full_name, 'customer');
    if (req.body?.guarantor_too && c.guarantor?.ghana_card_id) await add(c.guarantor.ghana_card_id, c.guarantor.full_name, 'guarantor');
    if (!added.length) return res.status(400).json({ success: false, message: 'This customer has no Ghana Card number on file.' });
    await AuditLog.create({ user_id: req.user._id, action: 'blacklist_updated', details: { customer_id: c._id, added, reason }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: `Added to the do-not-sell list: ${added.join(', ')}.` });
  } catch (error) {
    logger.error('blacklistCustomer error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** DELETE /api/admin/blacklist/:id */
const removeBlacklist = async (req, res) => {
  try {
    const b = await Blacklist.findByIdAndDelete(req.params.id);
    if (!b) return res.status(404).json({ success: false, message: 'Not found.' });
    await AuditLog.create({ user_id: req.user._id, action: 'blacklist_updated', details: { removed: b.name, role: b.role }, ip_address: req.ip }).catch(() => {});
    return res.status(200).json({ success: true, message: `${b.name || 'Entry'} removed from the do-not-sell list.` });
  } catch (error) {
    logger.error('removeBlacklist error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── CUSTOMER NOTES, FOLLOW-UPS, TIMELINE ─────────────────────────────────────
const notesApi = require('../utils/customerNotes');
const listNotes = (req, res) => notesApi.listHandler(req, res);
const addNote = (req, res) => notesApi.addHandler(req, res);
const updateNote = (req, res) => notesApi.updateHandler(req, res);
const getFollowUps = (req, res) => notesApi.followUpsHandler(req, res);
const getTimeline = (req, res) => notesApi.timelineHandler(req, res);

// ─── PLAN CORRECTIONS (void payment, waive late fees, extra days) ─────────────

const adjustHandler = (fn, pick) => async (req, res) => {
  try {
    const out = await fn({ ...pick(req), user: req.user, ip: req.ip });
    return res.status(200).json({ success: true, message: out.message });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    logger.error('plan adjust error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};
const { voidPayment, waiveLateFees, giveExtraDays, refundSale, changePrice } = require('../utils/planAdjust');
/**
 * POST /api/admin/plans/:id/change-price
 * { total_price, down_payment?, reason, notify, fix_device, dry_run }
 * dry_run: just the new figures for the preview.
 */
const changePriceHandler = async (req, res) => {
  try {
    const b = req.body || {};
    const out = await changePrice({
      planId: req.params.id, totalPrice: b.total_price, downPayment: b.down_payment, reason: b.reason,
      notify: b.notify !== false, fixDevice: b.fix_device !== false, dryRun: !!b.dry_run, user: req.user, ip: req.ip,
    });
    return res.status(200).json({ success: true, message: out.message, data: { before: out.before, after: out.after } });
  } catch (error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    logger.error('change price error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};
/** POST /api/admin/customers/:id/refund-sale { reason, remove_customer } */
const refundSaleHandler = adjustHandler(refundSale, (req) => ({ customerId: req.params.id, reason: req.body?.reason, removeCustomer: !!req.body?.remove_customer }));
/** POST /api/admin/payments/:id/void { reason } */
const voidPaymentHandler = adjustHandler(voidPayment, (req) => ({ paymentId: req.params.id, reason: req.body?.reason }));
/** POST /api/admin/plans/:id/waive-late-fees { amount?, reason } */
const waiveLateFeesHandler = adjustHandler(waiveLateFees, (req) => ({ planId: req.params.id, amount: req.body?.amount, reason: req.body?.reason }));
/** POST /api/admin/plans/:id/extra-days { days, reason } */
const extraDaysHandler = adjustHandler(giveExtraDays, (req) => ({ planId: req.params.id, days: req.body?.days, reason: req.body?.reason }));

/**
 * GET /api/admin/customers/:id/pay-link
 * The customer's Pay-now page, so the admin can take a payment through
 * Paystack (MoMo prompt to the customer's phone, or card) instead of
 * recording it by hand. Same page the customer gets by SMS.
 */
const getAdminPayLink = async (req, res) => {
  try {
    const plan = await InstallmentPlan.findOne({ customer_id: req.params.id, status: { $in: ['active', 'defaulted'] } })
      .sort({ createdAt: -1 });
    if (!plan) {
      return res.status(400).json({ success: false, message: 'This customer has no active plan to pay. (A new sale is paid with its deposit first.)' });
    }
    const { ensurePayLink, amountDue } = require('../utils/payLink');
    const link = await ensurePayLink(plan);
    if (!link) return res.status(500).json({ success: false, message: 'Could not make the payment link. Try again.' });
    return res.status(200).json({
      success: true,
      data: { token: plan.pay_token, url: `https://${link}`, amount_due: amountDue(plan) },
    });
  } catch (error) {
    logger.error('getAdminPayLink error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/sms/test-company-alert
 * Send a test alert to every company alert number (Settings number + silent
 * backup numbers) and report what happened to each one.
 */
const testCompanyAlert = async (req, res) => {
  try {
    const { companyAlertTargets, mask } = require('../utils/companyAlert');
    const { diagnoseSMS } = require('../utils/sms');
    const targets = await companyAlertTargets();
    if (!targets.length) {
      return res.status(400).json({ success: false, message: 'No company number set. Add one in Settings → Business Information.' });
    }
    const text = 'Test alert from Dan & Dor Solar: company alert texts reach this number.';
    const results = [];
    for (const t of targets) {
      // The backup number is kept private: show it partly hidden.
      const shown = t.role === 'main' ? t.number : mask(t.number);
      if (!t.valid) {
        results.push({ role: t.role, number: shown, ok: false, error: 'Not a valid Ghana phone number. Write one number per box, like 0244000000.' });
        continue;
      }
      const r = await diagnoseSMS(t.number, text);
      results.push({
        role: t.role, number: shown, ok: r.ok, provider: r.provider,
        detail: r.ok ? null : (r.arkesel?.response || r.arkesel?.error || r.nkomo?.response || r.nkomo?.error || null),
      });
    }
    const hasMain = targets.some((t) => t.role === 'main');
    const okCount = results.filter((r) => r.ok).length;
    return res.status(200).json({
      success: true,
      message: !hasMain ? 'No business number in Settings — only the backup number gets alerts.'
        : `Sent to ${okCount} of ${results.length} number(s).`,
      data: { results, has_main: hasMain },
    });
  } catch (error) {
    logger.error('testCompanyAlert error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/:id/reconnect
 * The phone is online but its check-ins are refused (its key doesn't match
 * the saved one). For the next 48 hours, accept this phone's next check-in
 * with the key it has and save that key.
 */
const reconnectDevice = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device || !device.agent?.device_id) {
      return res.status(404).json({ success: false, message: 'Phone not found or not enrolled.' });
    }
    device.agent.rekey_until = new Date(Date.now() + 48 * 60 * 60 * 1000);
    await device.save();
    await AuditLog.create({
      user_id: req.user._id, action: 'device_updated',
      details: { event: 'reconnect_allowed', device_id: device._id, imei: device.imei },
      ip_address: req.ip,
    }).catch(() => {});
    return res.status(200).json({
      success: true,
      message: 'Done. The phone reconnects at its next check-in (usually within 15 minutes, sooner if someone taps Check on its screen). It must have internet.',
    });
  } catch (error) {
    logger.error('reconnectDevice error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── COMPUTER (USB) ENROLLMENT ────────────────────────────────────────────────

/**
 * GET /api/admin/stock-enrollment/computer-script
 * Windows .bat that enrolls a USB-connected phone into stock (for new phones
 * where Google Play Protect blocks QR setup). Carries the stock enrollment
 * token, so it's admin-only.
 */
const getComputerEnrollScript = async (req, res) => {
  try {
    const settings = await Settings.getSingleton();
    if (!settings.stock_enrollment_token) {
      settings.stock_enrollment_token = 'stk_' + crypto.randomBytes(18).toString('hex');
      await settings.save();
    }
    const base = (process.env.PUBLIC_BACKEND_URL || agent.config.BACKEND_URL).replace(/\/+$/, '').replace(/^http:/i, 'https:');
    const { buildEnrollScript } = require('../utils/computerEnroll');
    const script = buildEnrollScript({
      token: settings.stock_enrollment_token,
      backend: base,
      apkUrl: `${base}/downloads/dandorsolar-lock-agent.apk`,
      sha256: agent.agentUpdateInfo()?.update_sha256 || '',
    });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="enroll-phone.bat"');
    return res.status(200).send(script);
  } catch (error) {
    logger.error('getComputerEnrollScript error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── FACTORY RESET PROTECTION ─────────────────────────────────────────────────

/** Accept "1234…", "people/1234…" or the API explorer's JSON; return the digits. */
function parseGoogleId(input) {
  const s = String(input || '');
  const m = s.match(/people\/(\d{10,30})/) || s.match(/\b(\d{10,30})\b/);
  return m ? m[1] : null;
}

async function frpOverview() {
  const settings = await Settings.getSingleton();
  const phones = await Device.find({ 'agent.enrolled': true }).select('agent.frp_status agent.version_code').lean();
  const count = (fn) => phones.filter(fn).length;
  return {
    accounts: (settings.frp_accounts || []).map((a) => ({ google_id: a.google_id, email: a.email, added_at: a.added_at })),
    phones: {
      total: phones.length,
      protected: count((d) => ['on', 'on_legacy'].includes(d.agent?.frp_status)),
      failed: count((d) => ['failed', 'unsupported'].includes(d.agent?.frp_status)),
      // Old app (no FRP support) — needs the updated app (re-enroll if it can't self-update).
      old_app: count((d) => !d.agent?.frp_status),
    },
  };
}

/** GET /api/admin/frp — FRP accounts + how many phones have it applied. */
const getFrp = async (req, res) => {
  try {
    return res.status(200).json({ success: true, data: await frpOverview() });
  } catch (error) {
    logger.error('getFrp error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/frp  { google_id, email } — add a company FRP account. */
const addFrpAccount = async (req, res) => {
  try {
    const googleId = parseGoogleId(req.body?.google_id);
    if (!googleId) {
      return res.status(400).json({ success: false, message: 'Enter the Google account ID (the long number after "people/").' });
    }
    const email = String(req.body?.email || '').trim().toLowerCase();
    const settings = await Settings.getSingleton();
    if ((settings.frp_accounts || []).some((a) => a.google_id === googleId)) {
      return res.status(409).json({ success: false, message: 'That account is already added.' });
    }
    if ((settings.frp_accounts || []).length >= 5) {
      return res.status(400).json({ success: false, message: 'You can add up to 5 FRP accounts.' });
    }
    settings.frp_accounts.push({ google_id: googleId, email });
    await settings.save();
    await AuditLog.create({
      user_id: req.user._id, action: 'settings_updated',
      details: { frp_account_added: email || googleId }, ip_address: req.ip,
    }).catch(() => {});
    agent.pushAll(Device).catch(() => {});
    return res.status(200).json({ success: true, message: 'FRP account added. Phones apply it on their next check-in.', data: await frpOverview() });
  } catch (error) {
    logger.error('addFrpAccount error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** DELETE /api/admin/frp/:googleId — remove a company FRP account. */
const removeFrpAccount = async (req, res) => {
  try {
    const settings = await Settings.getSingleton();
    const before = (settings.frp_accounts || []).length;
    settings.frp_accounts = (settings.frp_accounts || []).filter((a) => a.google_id !== req.params.googleId);
    if (settings.frp_accounts.length === before) {
      return res.status(404).json({ success: false, message: 'Account not found.' });
    }
    await settings.save();
    await AuditLog.create({
      user_id: req.user._id, action: 'settings_updated',
      details: { frp_account_removed: req.params.googleId }, ip_address: req.ip,
    }).catch(() => {});
    agent.pushAll(Device).catch(() => {});
    return res.status(200).json({ success: true, message: 'FRP account removed.', data: await frpOverview() });
  } catch (error) {
    logger.error('removeFrpAccount error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/admin/devices/merge-duplicates
 * Merge enrolled records that are the same phone (same IMEI) into one.
 */
const mergeDuplicateDevices = async (req, res) => {
  try {
    const { groups, removed } = await mergeAllDuplicates();
    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_updated',
      details: { merged_duplicates: removed, imei_groups: groups },
      ip_address: req.ip,
    }).catch(() => {});
    return res.status(200).json({
      success: true,
      message: removed > 0 ? `Merged ${removed} duplicate record(s) across ${groups} phone(s).` : 'No duplicate phones found.',
      data: { groups, removed },
    });
  } catch (error) {
    logger.error('mergeDuplicateDevices error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── RETURN TO STOCK (post-repossession recovery) ─────────────────────────────

/**
 * POST /api/admin/devices/:id/return-to-stock
 * Put a recovered phone back into the enrolled-stock pool so it can be resold.
 * Clears the customer link and lock, keeps the agent enrollment.
 */
const returnDeviceToStock = async (req, res) => {
  try {
    const device = await Device.findById(req.params.id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    device.assigned_to = null;
    device.held_by = null; // back with the office
    device.held_since = null;
    device.sold_status = 'available';
    device.lock_status = 'unlocked';
    if (!device.agent) device.agent = {};
    // Back in stock → shows the "Awaiting Activation" page until its next sale
    // is activated (same as a freshly enrolled stock phone).
    device.agent.desired_lock_state = 'pending_activation';
    device.agent.paid_until = null; // no deadline while back in stock
    await device.save();
    if (device.agent?.enrolled) {
      try { await agent.pushCommand(device); } catch { /* applies on next check-in */ }
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_updated',
      details: { device_id: device._id, returned_to_stock: true },
      ip_address: req.ip,
    });

    return res.status(200).json({ success: true, message: 'Phone returned to stock — it can be sold again.' });
  } catch (error) {
    logger.error('returnDeviceToStock error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── TRANSACTIONS ─────────────────────────────────────────────────────────────

/**
 * GET /api/admin/transactions
 */
const getTransactions = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    const filter = {};
    if (req.query.payment_method) filter.payment_method = req.query.payment_method;

    // Accept both from/to and from_date/to_date
    const fromDate = req.query.from || req.query.from_date;
    const toDate = req.query.to || req.query.to_date;
    if (fromDate || toDate) {
      filter.payment_date = {};
      if (fromDate) filter.payment_date.$gte = new Date(fromDate);
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        filter.payment_date.$lte = end;
      }
    }

    // Only the customers of one DSR (the DSR who registered the sale).
    if (req.query.staff_id && /^[0-9a-fA-F]{24}$/.test(String(req.query.staff_id))) {
      const planIds = await InstallmentPlan.find({ created_by: req.query.staff_id }).distinct('_id');
      filter.installment_plan_id = { $in: planIds };
    }

    // Totals per DSR for the same dates (who brought in the money).
    const byDsrAgg = Payment.aggregate([
      { $match: (() => { const f = { ...filter }; delete f.installment_plan_id; return f; })() },
      { $lookup: { from: 'installmentplans', localField: 'installment_plan_id', foreignField: '_id', as: 'plan' } },
      { $unwind: '$plan' },
      { $group: { _id: '$plan.created_by', total: { $sum: '$amount' }, count: { $sum: 1 }, customers: { $addToSet: '$customer_id' } } },
      { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'u' } },
      { $unwind: { path: '$u', preserveNullAndEmptyArrays: true } },
      { $project: { _id: 1, total: 1, count: 1, customers: { $size: '$customers' }, name: '$u.name', role: '$u.role', staff_id: '$u.staff_id' } },
      { $sort: { total: -1 } },
    ]);

    const [payments, total, amountAgg, byDsr] = await Promise.all([
      Payment.find(filter)
        .populate({ path: 'customer_id', select: 'full_name email phone' })
        .populate({ path: 'installment_plan_id', select: 'frequency created_by', populate: { path: 'created_by', select: 'name role' } })
        .sort({ payment_date: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Payment.countDocuments(filter),
      Payment.aggregate([{ $match: filter }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      byDsrAgg.catch(() => []),
    ]);

    const totalAmount = amountAgg[0]?.total || 0;
    const totalPages = Math.ceil(total / limit);

    const transactions = payments.map(p => ({
      _id: p._id,
      id: p._id,
      customer_name: p.customer_id?.full_name || 'Unknown',
      customer_email: p.customer_id?.email || '',
      customer_phone: p.customer_id?.phone || '',
      amount: p.amount,
      payment_method: p.payment_method,
      method: p.payment_method,
      reference: p.paystack_reference || p.reference || '',
      status: p.paystack_status === 'success' ? 'paid' : (p.paystack_status || 'paid'),
      payment_date: p.payment_date,
      created_at: p.payment_date || p.createdAt,
      notes: p.notes || '',
      dsr_name: p.installment_plan_id?.created_by?.role === 'staff' ? p.installment_plan_id.created_by.name : (p.installment_plan_id?.created_by ? 'Office' : ''),
    }));

    return res.status(200).json({
      success: true,
      message: 'Transactions retrieved.',
      data: {
        transactions,
        by_dsr: byDsr.map((d) => ({ staff_id: d._id, name: d.role === 'staff' ? d.name : 'Office (admin sales)', is_staff: d.role === 'staff', total: Math.round(d.total * 100) / 100, count: d.count, customers: d.customers })),
        total,
        totalPages,
        total_amount: totalAmount,
        pagination: { page, limit, total, pages: totalPages },
      },
    });
  } catch (error) {
    logger.error('Admin getTransactions error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── REPORTS ──────────────────────────────────────────────────────────────────

/**
 * GET /api/admin/reports
 * Aggregate data for daily/weekly/monthly reports.
 */
const getReports = async (req, res) => {
  try {
    const { period = 'monthly', year, month } = req.query;
    const now = new Date();
    let startDate, endDate, groupBy;

    if (period === 'daily') {
      // Last 30 days
      startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
      endDate = now;
      groupBy = { $dateToString: { format: '%Y-%m-%d', date: '$payment_date' } };
    } else if (period === 'weekly') {
      // Last 12 weeks
      startDate = new Date(now.getTime() - 12 * 7 * 24 * 60 * 60 * 1000);
      endDate = now;
      groupBy = {
        $concat: [
          { $toString: { $isoWeekYear: '$payment_date' } },
          '-W',
          { $toString: { $isoWeek: '$payment_date' } },
        ],
      };
    } else {
      // Monthly: last 12 months
      startDate = new Date(now.getFullYear(), now.getMonth() - 11, 1);
      endDate = now;
      groupBy = { $dateToString: { format: '%Y-%m', date: '$payment_date' } };
    }

    const [revenueData, paymentMethodSplit, newCustomers, deviceStats] = await Promise.all([
      Payment.aggregate([
        { $match: { payment_date: { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: groupBy,
            total_revenue: { $sum: '$amount' },
            transaction_count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Payment.aggregate([
        { $match: { payment_date: { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: '$payment_method',
            total: { $sum: '$amount' },
            count: { $sum: 1 },
          },
        },
      ]),
      Customer.aggregate([
        { $match: { createdAt: { $gte: startDate, $lte: endDate } } },
        {
          $group: {
            _id: { $dateToString: { format: period === 'daily' ? '%Y-%m-%d' : '%Y-%m', date: '$createdAt' } },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      Device.aggregate([
        {
          $group: {
            _id: '$sold_status',
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const totalRevenue = revenueData.reduce((sum, r) => sum + r.total_revenue, 0);
    const totalTransactions = revenueData.reduce((sum, r) => sum + r.transaction_count, 0);

    return res.status(200).json({
      success: true,
      message: 'Reports retrieved.',
      data: {
        period,
        summary: {
          totalRevenue,
          totalTransactions,
          avgTransactionValue: totalTransactions > 0 ? totalRevenue / totalTransactions : 0,
        },
        revenueData,
        paymentMethodSplit,
        newCustomers,
        deviceStats,
      },
    });
  } catch (error) {
    logger.error('Admin getReports error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── AUDIT LOGS ───────────────────────────────────────────────────────────────

/**
 * GET /api/admin/audit-logs
 */
const getAuditLogs = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, parseInt(req.query.limit) || 20);
    const skip = (page - 1) * limit;

    const filter = {};
    if (req.query.action) filter.action = req.query.action;
    if (req.query.user_id) filter.user_id = req.query.user_id;

    const [logs, total] = await Promise.all([
      AuditLog.find(filter)
        .populate({ path: 'user_id', select: 'name email role' })
        .populate({ path: 'target_user_id', select: 'name email role account_number staff_id' })
        .sort({ created_at: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      AuditLog.countDocuments(filter),
    ]);

    return res.status(200).json({
      success: true,
      message: 'Audit logs retrieved.',
      data: {
        logs,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) {
    logger.error('Admin getAuditLogs error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── RESET CUSTOMER PASSWORD ──────────────────────────────────────────────────

/**
 * POST /api/admin/reset-customer-password/:id
 * Admin resets a customer's password directly.
 */
const resetCustomerPassword = async (req, res) => {
  try {
    let { new_password } = req.body;

    // If the admin didn't specify one, generate a simple 5-digit PIN
    // (customers use short numeric passwords).
    if (!new_password) {
      new_password = String(Math.floor(10000 + Math.random() * 90000));
    }

    // Customers have max 5 char passwords
    if (new_password.length > 5) {
      return res.status(400).json({
        success: false,
        message: 'Customer password must be at most 5 characters.',
      });
    }

    // Find the customer to get their user_id
    const customer = await Customer.findById(req.params.id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const user = await User.findById(customer.user_id).select('+password');
    if (!user) {
      return res.status(404).json({ success: false, message: 'Customer user account not found.' });
    }

    user.password = new_password;
    await user.save();

    // Send the new password to the customer by SMS (best-effort).
    let smsStatus = 'not sent';
    if (customer.phone) {
      try {

        await sendSMS(
          customer.phone,
          `Hi ${customer.full_name}, your Dan & Dor Solar password has been reset. New password: ${new_password}. Login at dandorsolar.site -Dan & Dor Solar`
        );
        smsStatus = 'sent';
      } catch (smsErr) {
        smsStatus = 'failed';
        logger.error('Reset-password SMS failed: %s', smsErr.message);
      }
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'password_reset',
      target_user_id: user._id,
      details: { event: 'admin_reset_customer_password', customer_id: customer._id, sms: smsStatus },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: 'Customer password reset successfully.',
      // Return the new password so the admin can relay it to the customer.
      data: { new_password, sms: smsStatus },
    });
  } catch (error) {
    logger.error('Admin resetCustomerPassword error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── SETTINGS ─────────────────────────────────────────────────────────────────

const SETTINGS_ALLOWED_KEYS = [
  'business_name', 'contact_email', 'contact_phone', 'contact_address', 'sms_low_balance',
  'whatsapp_number', 'lock_grace_period_hours', 'installment_frequencies', 'currency',
  'late_fee_per_day', 'silent_phone_alerts',
];

const getSettings = async (req, res) => {
  try {
    const settings = await Settings.getSingleton();
    return res.status(200).json({
      success: true,
      message: 'Settings retrieved.',
      data: { settings },
    });
  } catch (error) {
    logger.error('Admin getSettings error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const updateSettings = async (req, res) => {
  try {
    const updates = {};
    for (const key of SETTINGS_ALLOWED_KEYS) {
      if (req.body[key] !== undefined) updates[key] = req.body[key];
    }
    if ('sms_low_balance' in updates) {
      const v = Number(updates.sms_low_balance);
      if (updates.sms_low_balance === '' || !Number.isFinite(v) || v < 0) delete updates.sms_low_balance;
      else updates.sms_low_balance = Math.round(v);
    }
    if ('silent_phone_alerts' in updates) updates.silent_phone_alerts = updates.silent_phone_alerts === true || updates.silent_phone_alerts === 'true';
    if ('late_fee_per_day' in updates) {
      const fee = Number(updates.late_fee_per_day);
      if (updates.late_fee_per_day === '' || !Number.isFinite(fee) || fee < 0) delete updates.late_fee_per_day;
      else updates.late_fee_per_day = Math.round(fee * 100) / 100;
    }

    // Company logo: `logo` is a new image (data: URL) to upload; `logo_url: null`
    // removes it (falls back to the built-in logo).
    if (typeof req.body.logo === 'string' && req.body.logo.startsWith('data:image/')) {
      const url = await uploadBase64(req.body.logo, 'dandorsolar/branding');
      if (!url) return res.status(502).json({ success: false, message: 'Could not upload the logo. Try a smaller image.' });
      updates.logo_url = url;
    } else if (req.body.logo_url === null) {
      updates.logo_url = null;
    }

    const settings = await Settings.findOneAndUpdate(
      {},
      { $set: updates },
      { upsert: true, new: true, runValidators: true }
    );

    logger.info('Settings updated by admin %s', req.user?.id);
    return res.status(200).json({
      success: true,
      message: 'Settings updated.',
      data: { settings },
    });
  } catch (error) {
    logger.error('Admin updateSettings error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const getStaffSales = async (req, res) => {
  try {
    const { period = 'month' } = req.query;
    const now = new Date();
    let periodStart;
    if (period === 'week') {
      periodStart = new Date(now);
      periodStart.setDate(now.getDate() - now.getDay());
      periodStart.setHours(0, 0, 0, 0);
    } else if (period === 'all') {
      periodStart = new Date(0);
    } else {
      periodStart = new Date(now.getFullYear(), now.getMonth(), 1);
    }

    const staffUsers = await User.find({ role: 'staff', is_active: true })
      .select('name email staff_id phone branch commission_per_sale')
      .sort({ created_at: -1 });

    const salesData = await Promise.all(
      staffUsers.map(async (s) => {
        // Commission is earned on ACTIVATED sales (deposit paid). Sales whose
        // commission Paystack already paid by split are shown, but not owed.
        const NOT_ACTIVE = ['pending', 'returned', 'approved', 'cancelled'];
        const inPeriod = {
          $or: [
            { activated_at: { $gte: periodStart } },
            { activated_at: null, createdAt: { $gte: periodStart } },
          ],
        };
        const [registered, awaiting, periodSales, splitPaid] = await Promise.all([
          InstallmentPlan.countDocuments({ created_by: s._id, status: { $ne: 'cancelled' } }),
          InstallmentPlan.countDocuments({ created_by: s._id, status: { $in: ['pending', 'returned', 'approved'] } }),
          InstallmentPlan.countDocuments({ created_by: s._id, status: { $nin: NOT_ACTIVE }, ...inPeriod }),
          InstallmentPlan.countDocuments({ created_by: s._id, status: { $nin: NOT_ACTIVE }, commission_split_paid: true, ...inPeriod }),
        ]);
        const owedSales = Math.max(0, periodSales - splitPaid);
        const totalSales = registered;
        const rate = s.commission_per_sale || 85;
        return {
          _id: s._id,
          name: s.name,
          email: s.email,
          staff_id: s.staff_id,
          phone: s.phone,
          branch: s.branch || null,
          commission_per_sale: rate,
          total_sales: totalSales,        // customers registered (all time, not cancelled)
          awaiting_sales: awaiting,       // registered, deposit not paid yet
          period_sales: periodSales,      // activated sales this period
          split_paid_sales: splitPaid,    // of those, commission paid by Paystack split
          owed_sales: owedSales,          // of those, commission to pay by hand
          commission_owed: owedSales * rate,
        };
      })
    );

    return res.status(200).json({ success: true, data: { salesData, period } });
  } catch (error) {
    logger.error('Admin getStaffSales error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const updateStaffCommissionRate = async (req, res) => {
  try {
    const { id } = req.params;
    const rate = Number(req.body.commission_per_sale);
    if (isNaN(rate) || rate < 0) {
      return res.status(400).json({ success: false, message: 'Valid commission rate required.' });
    }
    const user = await User.findOneAndUpdate(
      { _id: id, role: 'staff' },
      { commission_per_sale: rate },
      { new: true }
    ).select('name email staff_id commission_per_sale payout');
    if (!user) return res.status(404).json({ success: false, message: 'Staff not found.' });

    // Keep their automatic Paystack split paying the new amount.
    if (user.payout?.active && user.payout.split_id && user.payout.split_share !== rate) {
      try {
        await setSplitShare({ splitId: user.payout.split_id, subaccount: user.payout.subaccount_code, shareGHS: rate });
        user.payout.split_share = rate;
        user.payout.updated_at = new Date();
        await user.save();
      } catch (err) {
        return res.status(200).json({
          success: true, data: { user },
          message: `Rate saved, but Paystack could not update their split: ${paystackErrorMessage(err)}. Re-save their payout details to retry.`,
        });
      }
    }
    return res.status(200).json({ success: true, data: { user }, message: 'Commission rate updated.' });
  } catch (error) {
    logger.error('Admin updateStaffCommissionRate error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── CLEAR ALL DATA ──────────────────────────────────────────────────────────

const clearAllData = async (req, res) => {
  try {
    const PasswordReset = require('../models/PasswordReset');

    const [customers, devices, plans, payments, logs, resets] = await Promise.all([
      Customer.deleteMany({}),
      Device.deleteMany({}),
      InstallmentPlan.deleteMany({}),
      Payment.deleteMany({}),
      AuditLog.deleteMany({}),
      PasswordReset.deleteMany({}),
    ]);

    // Delete customer user accounts (role: 'customer') but keep admin and staff
    await User.deleteMany({ role: 'customer' });

    return res.status(200).json({
      success: true,
      message: 'All data cleared successfully. Admin and staff accounts preserved.',
      data: {
        deleted: {
          customers: customers.deletedCount,
          devices: devices.deletedCount,
          installmentPlans: plans.deletedCount,
          payments: payments.deletedCount,
          auditLogs: logs.deletedCount,
          passwordResets: resets.deletedCount,
        },
      },
    });
  } catch (error) {
    logger.error('Admin clearAllData error:', error);
    return res.status(500).json({ success: false, message: 'Server error while clearing data.' });
  }
};

// ─── NOTIFICATIONS ───────────────────────────────────────────────────────────

const getNotifications = async (req, res) => {
  try {
    const since = req.query.since ? new Date(req.query.since) : new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);

    const logs = await AuditLog.find({
      action: 'customer_registered',
      createdAt: { $gte: since },
    })
      .sort({ createdAt: -1 })
      .limit(20)
      .populate({ path: 'user_id', select: 'name' })
      .lean();

    const unreadCount = logs.length;

    const items = logs.map(log => ({
      id: log._id,
      staffName: log.user_id?.name || 'Staff',
      customerName: log.details?.customer_id ? null : null,
      deviceModel: log.details?.device_model || '',
      accountNumber: log.details?.account_number || '',
      createdAt: log.createdAt,
    }));

    return res.status(200).json({ success: true, data: { unreadCount, items } });
  } catch (error) {
    logger.error('getNotifications error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── OVERDUE ACCOUNTS ────────────────────────────────────────────────────────

const getOverdueAccounts = async (req, res) => {
  try {
    const now = new Date();
    const plans = await InstallmentPlan.find({
      $or: [
        { status: 'defaulted' },
        { status: 'active', next_due_date: { $lt: now } },
      ],
    })
      .populate({ path: 'customer_id', select: 'full_name phone email' })
      .populate({ path: 'device_id', select: 'model lock_status serial_number' })
      .sort({ next_due_date: 1 })
      .lean();

    const accounts = plans.map(plan => {
      const dueDate = plan.next_due_date ? new Date(plan.next_due_date) : null;
      const daysOverdue = dueDate ? Math.floor((now - dueDate) / (1000 * 60 * 60 * 24)) : null;
      return {
        plan_id: plan._id,
        customer_id: plan.customer_id?._id,
        customer_name: plan.customer_id?.full_name || 'Unknown',
        customer_phone: plan.customer_id?.phone || '',
        customer_email: plan.customer_id?.email || '',
        device_model: plan.device_id?.model || 'iPhone',
        device_id: plan.device_id?._id,
        lock_status: plan.device_id?.lock_status || 'unlocked',
        serial_number: plan.device_id?.serial_number || '',
        installment_amount: plan.installment_amount || 0,
        remaining_balance: plan.remaining_balance || 0,
        next_due_date: plan.next_due_date,
        days_overdue: daysOverdue,
        plan_status: plan.status,
      };
    });

    return res.status(200).json({
      success: true,
      data: { accounts, total: accounts.length },
    });
  } catch (error) {
    logger.error('getOverdueAccounts error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── REVENUE FORECAST ────────────────────────────────────────────────────────

const getRevenueForecast = async (req, res) => {
  try {
    const now = new Date();
    const sixMonthsLater = new Date(now);
    sixMonthsLater.setMonth(sixMonthsLater.getMonth() + 6);

    const plans = await InstallmentPlan.find({
      status: { $in: ['active', 'defaulted'] },
    }).lean();

    // Build 6-month buckets
    const forecast = {};
    for (let i = 0; i < 6; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      const label = d.toLocaleDateString('en-GH', { month: 'short', year: 'numeric' });
      forecast[key] = { month: key, label, projected_revenue: 0, payment_count: 0 };
    }

    for (const plan of plans) {
      const items = plan.schedule || [];
      for (const item of items) {
        if (item.paid || !item.due_date) continue;
        const dueDate = new Date(item.due_date);
        if (dueDate < now || dueDate > sixMonthsLater) continue;
        const key = `${dueDate.getFullYear()}-${String(dueDate.getMonth() + 1).padStart(2, '0')}`;
        if (forecast[key]) {
          forecast[key].projected_revenue += item.amount || plan.installment_amount || 0;
          forecast[key].payment_count += 1;
        }
      }
    }

    const forecastData = Object.values(forecast);
    const totalProjected = forecastData.reduce((s, m) => s + m.projected_revenue, 0);

    return res.status(200).json({
      success: true,
      data: { forecast: forecastData, total_projected: totalProjected },
    });
  } catch (error) {
    logger.error('getRevenueForecast error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── SEND PAYMENT REMINDER ────────────────────────────────────────────────────

const sendCustomerReminder = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found.' });
    }

    const plan = await InstallmentPlan.findOne({
      customer_id: customer._id,
      status: { $in: ['active', 'defaulted'] },
    })
      .populate({ path: 'device_id', select: 'model' })
      .lean();

    if (!plan) {
      return res.status(404).json({ success: false, message: 'No active plan found for this customer.' });
    }

    const reminderDetails = {
      deviceModel: plan.device_id?.model || 'iPhone',
      installmentAmount: plan.installment_amount,
      remainingBalance: plan.remaining_balance,
      nextDueDate: plan.next_due_date,
      isOverdue: plan.status === 'defaulted' || new Date(plan.next_due_date) < new Date(),
    };

    let emailSent = false;
    let smsSent = false;

    try {
      const { sendPaymentReminderEmail } = require('../utils/email');
      await sendPaymentReminderEmail(customer.email, customer.full_name, reminderDetails);
      emailSent = true;
    } catch (emailErr) {
      logger.error('sendCustomerReminder email error:', emailErr.message);
    }

    if (customer.phone) {
      try {
        reminderDetails.link = await require('../utils/payLink').ensurePayLink(plan).catch(() => null);
        await sendPaymentReminderSMS(customer.phone, customer.full_name, reminderDetails);
        smsSent = true;
      } catch (smsErr) {
        logger.error('sendCustomerReminder SMS error:', smsErr.message);
      }
    }

    await AuditLog.create({
      user_id: req.user._id,
      action: 'payment_reminder_sent',
      target_user_id: customer.user_id,
      details: { customer_id: customer._id, plan_id: plan._id, email_sent: emailSent, sms_sent: smsSent },
    });

    const channels = [emailSent && 'email', smsSent && 'SMS'].filter(Boolean).join(' & ');
    const message = channels
      ? `Payment reminder sent via ${channels}.`
      : 'Reminder logged, but notification could not be sent. Check server settings.';
    return res.status(200).json({ success: true, message });
  } catch (error) {
    logger.error('sendCustomerReminder error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── EXPORT TRANSACTIONS CSV ─────────────────────────────────────────────────

const exportTransactions = async (req, res) => {
  try {
    const filter = {};
    const fromDate = req.query.from || req.query.from_date;
    const toDate = req.query.to || req.query.to_date;
    if (fromDate || toDate) {
      filter.payment_date = {};
      if (fromDate) filter.payment_date.$gte = new Date(fromDate);
      if (toDate) {
        const end = new Date(toDate);
        end.setHours(23, 59, 59, 999);
        filter.payment_date.$lte = end;
      }
    }

    const payments = await Payment.find(filter)
      .populate({ path: 'customer_id', select: 'full_name phone email' })
      .sort({ payment_date: -1 })
      .lean();

    const rows = payments.map(p => [
      p.payment_date ? new Date(p.payment_date).toLocaleDateString('en-GH') : '',
      `"${p.customer_id?.full_name || ''}"`,
      `"${p.customer_id?.phone || ''}"`,
      p.amount || 0,
      `"${p.payment_method || ''}"`,
      `"${p.paystack_reference || ''}"`,
      p.paystack_status === 'success' ? 'Paid' : (p.paystack_status || 'Paid'),
    ].join(','));

    const csv = ['Date,Customer,Phone,Amount (GHS),Method,Reference,Status', ...rows].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="transactions_export.csv"`);
    return res.send(csv);
  } catch (error) {
    logger.error('exportTransactions error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── EXPORT CUSTOMERS CSV ────────────────────────────────────────────────────

/**
 * GET /api/admin/contacts/export?format=vcf|csv&who=all|customers|guarantors
 * Customer and guarantor phone contacts (admins only), from phone and product
 * sales. Recorded in the audit log.
 */
const exportContacts = async (req, res) => {
  try {
    const { buildContacts, toCsv, toVcf } = require('../utils/contactsExport');
    const format = req.query.format === 'csv' ? 'csv' : 'vcf';
    const who = ['customers', 'guarantors'].includes(req.query.who) ? req.query.who : 'all';
    const ProductSale = require('../models/ProductSale');
    const [customers, plans, productSales] = await Promise.all([
      Customer.find({ deleted_at: null }).select('full_name phone guarantor user_id created_by')
        .populate({ path: 'user_id', select: 'account_number' }).populate({ path: 'created_by', select: 'name' }).lean(),
      InstallmentPlan.find({}).select('customer_id status createdAt').lean(),
      ProductSale.find({ status: { $ne: 'cancelled' } }).select('sale_no customer product_name status staff_id')
        .populate({ path: 'staff_id', select: 'name' }).lean(),
    ]);
    const contacts = buildContacts({ customers, plans, productSales }, who);
    await AuditLog.create({ user_id: req.user._id, action: 'contacts_exported', ip_address: req.ip, details: { format, who, count: contacts.length } }).catch(() => {});
    const day = new Date().toISOString().slice(0, 10);
    const name = `dan-dor-${who === 'all' ? 'contacts' : who}-${day}.${format}`;
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('X-Contact-Count', String(contacts.length));
    if (format === 'csv') return res.type('text/csv; charset=utf-8').send(toCsv(contacts));
    return res.type('text/vcard; charset=utf-8').send(toVcf(contacts));
  } catch (error) {
    logger.error('exportContacts error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const exportCustomers = async (req, res) => {
  try {
    const customers = await Customer.find({ deleted_at: null })
      .populate({ path: 'user_id', select: 'account_number email' })
      .lean();

    const plans = await InstallmentPlan.find({}).lean();
    const planMap = {};
    for (const p of plans) {
      planMap[p.customer_id.toString()] = p;
    }

    const rows = customers.map(c => {
      const plan = planMap[c._id.toString()];
      return [
        `"${c.full_name || ''}"`,
        `"${c.user_id?.account_number || ''}"`,
        `"${c.email || ''}"`,
        `"${c.phone || ''}"`,
        `"${c.location || ''}"`,
        `"${c.district || ''}"`,
        `"${c.region || ''}"`,
        plan ? Number(plan.remaining_balance || 0).toFixed(2) : '0.00',
        plan ? (plan.status || 'active') : 'no plan',
        plan?.next_due_date ? new Date(plan.next_due_date).toLocaleDateString('en-GH') : '',
      ].join(',');
    });

    const csv = ['Name,Account No,Email,Phone,Location,District,Region,Remaining Balance (GHS),Plan Status,Next Due Date', ...rows].join('\n');

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="customers_export.csv"');
    return res.send(csv);
  } catch (error) {
    logger.error('exportCustomers error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── LOCK/UNLOCK CUSTOMER DEVICE ─────────────────────────────────────────────

const lockCustomerDevice = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).lean();
    if (!plan || !plan.device_id) return res.status(404).json({ success: false, message: 'No device found for this customer.' });

    const device = await Device.findById(plan.device_id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    // A remote lock is only real if the phone is enrolled with the lock agent.
    if (!device.agent?.enrolled) {
      return res.status(400).json({
        success: false,
        message: 'This phone is not enrolled with the Dan & Dor Solar lock agent yet. Provision it at point of sale (factory reset → scan the enrollment QR) before it can be locked remotely.',
      });
    }

    const r = await agent.lockDevice(device);
    device.lock_status = 'locked';
    await device.save();
    logger.info('[agent] Lock queued for customer %s device %s (delivered: %s)', customer._id, device._id, r.delivered);

    const mdmResult = r.delivered ? 'sent' : 'queued';
    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_lock',
      device_udid: device.agent?.device_id || device.imei || '',
      target_user_id: customer.user_id,
      details: { device_id: device._id, customer_id: customer._id, reason: req.body.reason || 'Manual lock by admin', delivered: r.delivered },
    });

    if (customer.phone) {
      const linkPlan = await InstallmentPlan.findOne({ customer_id: customer._id, status: { $in: ['active', 'defaulted'] } }).catch(() => null);
      const payLink = linkPlan ? await require('../utils/payLink').ensurePayLink(linkPlan).catch(() => null) : null;
      const lateFee = (await Settings.getSingleton().catch(() => null))?.late_fee_per_day;
      const help = linkPlan ? await require('../utils/helpContact').helpContactFor(linkPlan) : '';
      sendDeviceLockedSMS(customer.phone, customer.full_name, device.model, payLink, lateFee, help).catch(e =>
        logger.error('[SMS] Lock notification failed:', e.message)
      );
      sendDeviceLockedWhatsApp(customer.phone, customer.full_name, device.model).catch(e =>
        logger.error('[WhatsApp] Lock notification failed:', e.message)
      );
    }
    if (customer.email) {
      sendLockNotificationEmail(customer.email, customer.full_name, device.model).catch(e =>
        logger.error('[Email] Lock notification failed:', e.message)
      );
    }

    return res.status(200).json({
      success: true,
      message: r.delivered
        ? 'Lock sent — the phone is applying it now. The customer has been notified.'
        : 'Lock queued — it will apply the next time the phone is online (usually within ~15 minutes). The customer has been notified.',
      mdm: mdmResult,
    });
  } catch (error) {
    logger.error('lockCustomerDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const unlockCustomerDevice = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id).lean();
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).lean();
    if (!plan || !plan.device_id) return res.status(404).json({ success: false, message: 'No device found for this customer.' });

    const device = await Device.findById(plan.device_id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    if (!device.agent?.enrolled) {
      return res.status(400).json({
        success: false,
        message: 'This phone is not enrolled with the Dan & Dor Solar lock agent yet, so there is nothing to unlock remotely.',
      });
    }

    const r = await agent.unlockDevice(device);
    device.lock_status = 'unlocked';
    await device.save();
    logger.info('[agent] Unlock queued for customer %s device %s (delivered: %s)', customer._id, device._id, r.delivered);

    const mdmResult = r.delivered ? 'sent' : 'queued';
    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_unlock',
      device_udid: device.agent?.device_id || device.imei || '',
      target_user_id: customer.user_id,
      details: { device_id: device._id, customer_id: customer._id, reason: req.body.reason || 'Manual unlock by admin', delivered: r.delivered },
    });

    if (customer.phone) {
      sendDeviceUnlockedSMS(customer.phone, customer.full_name, device.model).catch(e =>
        logger.error('[SMS] Unlock notification failed:', e.message)
      );
      sendDeviceUnlockedWhatsApp(customer.phone, customer.full_name, device.model).catch(e =>
        logger.error('[WhatsApp] Unlock notification failed:', e.message)
      );
    }
    if (customer.email) {
      sendDeviceUnlockedEmail(customer.email, customer.full_name, device.model).catch(e =>
        logger.error('[Email] Unlock notification failed:', e.message)
      );
    }

    return res.status(200).json({
      success: true,
      message: r.delivered
        ? 'Unlock sent — the phone is applying it now. The customer has been notified.'
        : 'Unlock queued — it will apply the next time the phone is online (usually within ~15 minutes). The customer has been notified.',
      mdm: mdmResult,
    });
  } catch (error) {
    logger.error('unlockCustomerDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// Public business info (no login needed — the login page uses the logo).
// This previously read an undefined `appSettings` and always threw.
const getPublicSettings = async () => {
  const s = await Settings.getSingleton();
  return {
    business_name: s.business_name,
    contact_phone: s.contact_phone,
    contact_email: s.contact_email,
    whatsapp_number: s.whatsapp_number,
    contact_address: s.contact_address,
    logo_url: s.logo_url || null,
    // Shown on the sale form, Terms and Pay page so the fee is never hidden.
    late_fee_per_day: s.late_fee_per_day ?? 10,
  };
};

// ─── BACKUP ──────────────────────────────────────────────────────────────────
const downloadBackup = async (req, res) => {
  try {
    const [customers, devices, plans, payments, staff] = await Promise.all([
      Customer.find().select('-photos').lean(),
      Device.find().lean(),
      InstallmentPlan.find().lean(),
      Payment.find().lean(),
      User.find({ role: { $in: ['admin', 'staff'] } }).select('-password').lean(),
    ]);

    const backup = {
      exported_at: new Date().toISOString(),
      exported_by: req.user?.email || 'admin',
      counts: {
        customers: customers.length,
        devices: devices.length,
        installment_plans: plans.length,
        payments: payments.length,
        staff: staff.length,
      },
      data: { customers, devices, installment_plans: plans, payments, staff },
    };

    const filename = `dandor-solar-backup-${new Date().toISOString().slice(0, 10)}.json`;
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.status(200).json(backup);
  } catch (error) {
    logger.error('downloadBackup error:', error);
    res.status(500).json({ success: false, message: 'Failed to generate backup.' });
  }
};

// ─── GLOBAL SEARCH ───────────────────────────────────────────────────────────

const globalSearch = async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (q.length < 2) {
      return res.status(200).json({ success: true, data: { customers: [], devices: [], payments: [] } });
    }

    const regex = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

    const [customers, devices, payments] = await Promise.all([
      Customer.find({
        deleted_at: null,
        $or: [{ full_name: regex }, { phone: regex }, { email: regex }, { ghana_card_id: regex }],
      })
        .select('full_name phone email ghana_card_id createdAt')
        .limit(8).lean(),

      Device.find({
        $or: [{ model: regex }, { serial_number: regex }, { imei: regex }],
      })
        .select('model serial_number imei lock_status sold_status')
        .limit(8).lean(),

      Payment.find({ paystack_reference: regex })
        .populate({ path: 'customer_id', select: 'full_name' })
        .select('amount payment_date paystack_reference payment_method')
        .limit(8).lean(),
    ]);

    return res.status(200).json({ success: true, data: { customers, devices, payments } });
  } catch (error) {
    logger.error('globalSearch error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── CUSTOMER FILE PDF ───────────────────────────────────────────────────────

/**
 * GET /api/admin/customers/:id/file
 * One PDF with everything recorded for the customer, photos included.
 */
const downloadCustomerFile = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id)
      .populate({ path: 'user_id', select: 'account_number email is_active' })
      .populate({ path: 'created_by', select: 'name email staff_id branch' })
      .lean();
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const [plan, payments, settings] = await Promise.all([
      InstallmentPlan.findOne({ customer_id: customer._id })
        .sort({ createdAt: -1 })
        .populate({ path: 'device_id', select: 'model serial_number imei lock_status agent.app_version agent.last_heartbeat' })
        .lean(),
      Payment.find({ customer_id: customer._id }).sort({ payment_date: 1 }).lean(),
      Settings.getSingleton(),
    ]);

    logger.info('[customer-file] %s downloaded the file for customer %s', req.user?.email, customer._id);
    await writeCustomerFile(res, { customer, plan, payments, settings });
  } catch (error) {
    logger.error('downloadCustomerFile error:', error);
    if (!res.headersSent) {
      return res.status(500).json({ success: false, message: 'Could not make the PDF.' });
    }
    res.end();
  }
};

// ─── PDF RECEIPT ─────────────────────────────────────────────────────────────

const generateReceipt = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id)
      .populate({ path: 'user_id', select: 'account_number email' })
      .populate({ path: 'created_by', select: 'name staff_id' })
      .lean();

    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const [plan, payments] = await Promise.all([
      InstallmentPlan.findOne({ customer_id: customer._id })
        .populate({ path: 'device_id', select: 'model price serial_number imei' })
        .lean(),
      Payment.find({ customer_id: customer._id }).sort({ payment_date: 1 }).lean(),
    ]);

    const settings = await Settings.getSingleton();
    const PDFDocument = require('pdfkit');
    const doc = new PDFDocument({ margin: 50, size: 'A4' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="receipt-${customer.full_name.replace(/\s+/g, '-')}.pdf"`);
    doc.pipe(res);

    const primaryColor = '#EA580C';
    const lightGray = '#f3f4f6';
    const darkText = '#111827';
    const mutedText = '#6b7280';

    // ── Header ──
    doc.rect(0, 0, doc.page.width, 80).fill(primaryColor);
    doc.fillColor('white').fontSize(22).font('Helvetica-Bold')
      .text(settings.business_name || 'Dan & Dor Solar Company Ltd.', 50, 25);
    doc.fontSize(10).font('Helvetica')
      .text('Installment Agreement & Receipt', 50, 52);
    if (settings.contact_phone) {
      doc.text(`Tel: ${settings.contact_phone}`, doc.page.width - 180, 35, { width: 130, align: 'right' });
    }
    doc.moveDown(3);

    // ── Customer Info ──
    doc.fillColor(darkText).fontSize(13).font('Helvetica-Bold').text('Customer Information', 50, 100);
    doc.moveTo(50, 116).lineTo(doc.page.width - 50, 116).strokeColor(primaryColor).lineWidth(1.5).stroke();

    const infoY = 125;
    doc.fontSize(10).font('Helvetica');
    const col2 = doc.page.width / 2 + 10;

    const drawRow = (label, value, x, y) => {
      doc.fillColor(mutedText).text(label, x, y, { width: 120 });
      doc.fillColor(darkText).text(value || '—', x + 125, y, { width: 170 });
    };

    drawRow('Full Name', customer.full_name, 50, infoY);
    drawRow('Phone', customer.phone, 50, infoY + 18);
    drawRow('Email', customer.email || '—', 50, infoY + 36);
    drawRow('Ghana Card ID', customer.ghana_card_id || '—', 50, infoY + 54);
    drawRow('Account Number', customer.user_id?.account_number || '—', col2, infoY);
    drawRow('Registered', customer.createdAt ? new Date(customer.createdAt).toLocaleDateString('en-GH') : '—', col2, infoY + 18);
    drawRow('By Staff', customer.created_by?.name || '—', col2, infoY + 36);

    // ── Device & Plan ──
    if (plan) {
      const device = plan.device_id;
      doc.moveDown(4);
      doc.fillColor(darkText).fontSize(13).font('Helvetica-Bold').text('Device & Installment Plan');
      doc.moveTo(50, doc.y + 2).lineTo(doc.page.width - 50, doc.y + 2).strokeColor(primaryColor).lineWidth(1.5).stroke();
      doc.moveDown(0.5);

      const py = doc.y;
      doc.fontSize(10).font('Helvetica');
      drawRow('Device Model', device?.model || '—', 50, py);
      drawRow('Serial Number', device?.serial_number || '—', 50, py + 18);
      drawRow('IMEI', device?.imei || '—', 50, py + 36);
      drawRow('Device Price', `GHS ${Number(plan.total_price).toLocaleString()}`, col2, py);
      drawRow('Down Payment', `GHS ${Number(plan.down_payment).toLocaleString()}`, col2, py + 18);
      drawRow('Installment Amount', `GHS ${Number(plan.installment_amount).toLocaleString()}`, col2, py + 36);
      drawRow('Frequency', (plan.frequency || '').charAt(0).toUpperCase() + (plan.frequency || '').slice(1), 50, py + 54);
      drawRow('Total Payments', `${plan.total_payments}`, col2, py + 54);
      drawRow('Plan Status', (plan.status || '').toUpperCase(), 50, py + 72);
      drawRow('Remaining Balance', `GHS ${Number(plan.remaining_balance).toLocaleString()}`, col2, py + 72);
    }

    // ── Payment History ──
    if (payments.length > 0) {
      doc.moveDown(5);
      doc.fillColor(darkText).fontSize(13).font('Helvetica-Bold').text('Payment History');
      doc.moveTo(50, doc.y + 2).lineTo(doc.page.width - 50, doc.y + 2).strokeColor(primaryColor).lineWidth(1.5).stroke();
      doc.moveDown(0.5);

      const tableTop = doc.y;
      const cols = [50, 160, 280, 380, 480];
      const headers = ['Date', 'Amount (GHS)', 'Method', 'Reference', 'Status'];

      // Table header
      doc.rect(50, tableTop, doc.page.width - 100, 20).fill(lightGray);
      doc.fillColor(darkText).fontSize(9).font('Helvetica-Bold');
      headers.forEach((h, i) => doc.text(h, cols[i], tableTop + 5, { width: 100 }));

      let rowY = tableTop + 22;
      doc.font('Helvetica').fontSize(9);
      payments.forEach((p, idx) => {
        if (idx % 2 === 0) doc.rect(50, rowY - 2, doc.page.width - 100, 16).fill('#f9fafb');
        doc.fillColor(darkText);
        doc.text(p.payment_date ? new Date(p.payment_date).toLocaleDateString('en-GH') : '—', cols[0], rowY, { width: 105 });
        doc.text(`GHS ${Number(p.amount).toLocaleString()}`, cols[1], rowY, { width: 115 });
        doc.text({ manual_cash: 'Cash', manual_momo: 'MoMo (office)', manual_bank: 'Bank transfer' }[p.payment_method] || 'Paystack', cols[2], rowY, { width: 95 });
        doc.text(p.paystack_reference || '—', cols[3], rowY, { width: 95 });
        doc.text('Paid', cols[4], rowY, { width: 60 });
        rowY += 18;

        if (rowY > doc.page.height - 100) { doc.addPage(); rowY = 50; }
      });

      const totalPaid = payments.reduce((s, p) => s + (p.amount || 0), 0);
      doc.moveDown(1);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(primaryColor)
        .text(`Total Paid: GHS ${totalPaid.toLocaleString()}`, { align: 'right' });
    }

    // ── Footer ──
    doc.moveDown(3);
    doc.moveTo(50, doc.y).lineTo(doc.page.width - 50, doc.y).strokeColor('#e5e7eb').lineWidth(1).stroke();
    doc.moveDown(0.5);
    doc.fontSize(8).fillColor(mutedText).font('Helvetica')
      .text(`Generated by ${settings.business_name || 'Dan & Dor Solar Company Ltd.'} on ${new Date().toLocaleString('en-GH')}`, { align: 'center' })
      .text('This document is system-generated and serves as an official record.', { align: 'center' });

    doc.end();
  } catch (error) {
    logger.error('generateReceipt error:', error);
    if (!res.headersSent) {
      res.status(500).json({ success: false, message: 'Failed to generate receipt.' });
    }
  }
};

// ─── REPOSSESS DEVICE ────────────────────────────────────────────────────────

const repossessDevice = async (req, res) => {
  try {
    const customer = await Customer.findById(req.params.id);
    if (!customer) return res.status(404).json({ success: false, message: 'Customer not found.' });

    const plan = await InstallmentPlan.findOne({ customer_id: customer._id });
    if (!plan) return res.status(404).json({ success: false, message: 'No installment plan found for this customer.' });

    // Repossession is an admin action guarded by a confirmation. Block it only
    // for plans that are already finished — otherwise let the admin repossess
    // any account that is behind (active/overdue/defaulted or a locked device),
    // since the scheduler that sets 'defaulted' may not have run.
    if (plan.status === 'completed') {
      return res.status(400).json({ success: false, message: 'This plan is fully paid — the device cannot be repossessed.' });
    }
    if (plan.status === 'repossessed') {
      return res.status(400).json({ success: false, message: 'This device has already been repossessed.' });
    }

    const device = await Device.findById(plan.device_id);
    if (!device) return res.status(404).json({ success: false, message: 'Device not found.' });

    // LOCK the phone to pressure the customer to surrender it — don't free it
    // yet. It stays assigned to the customer's record until physically
    // recovered, then "Return to stock" clears it for resale.
    let lockResult = null;
    device.lock_status = 'locked';
    if (device.agent?.enrolled) lockResult = await agent.lockDevice(device);
    else await device.save();

    plan.status = 'repossessed';
    await plan.save();

    await AuditLog.create({
      user_id: req.user._id,
      action: 'device_repossessed',
      details: {
        customer_id: customer._id,
        customer_name: customer.full_name,
        device_id: device._id,
        device_model: device.model,
        plan_id: plan._id,
      },
      ip_address: req.ip,
    });

    logger.info(`Device repossessed (locked): ${device.model} from ${customer.full_name}`);

    return res.status(200).json({
      success: true,
      message: lockResult && !lockResult.delivered
        ? 'Marked repossessed. The phone will lock on its next check-in; use "Return to stock" once you recover it.'
        : 'Marked repossessed and the phone is being locked. Use "Return to stock" once you recover it.',
    });
  } catch (error) {
    logger.error('repossessDevice error:', error);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * PUT /api/admin/staff/:id/identity
 * Add or replace a staff member's Ghana Card number and photos (for staff
 * registered before these were required). Photo fields: a new data: URL
 * replaces the stored image; omitted fields are kept.
 */
const updateStaffIdentity = async (req, res) => {
  try {
    const staff = await User.findOne({ _id: req.params.id, role: 'staff' });
    if (!staff) return res.status(404).json({ success: false, message: 'Staff member not found.' });
    const id = { ...(staff.identity?.toObject ? staff.identity.toObject() : staff.identity || {}) };
    if (req.body.ghana_card_id !== undefined && String(req.body.ghana_card_id).trim()) {
      id.ghana_card_id = String(req.body.ghana_card_id).trim().toUpperCase();
    }
    const folder = `dandorsolar/staff/${staff.staff_id || staff._id}`;
    for (const f of ['ghana_card_front', 'ghana_card_back', 'photo']) {
      if (typeof req.body[f] === 'string' && req.body[f].startsWith('data:')) {
        const url = await uploadBase64(req.body[f], folder);
        if (!url) return res.status(502).json({ success: false, message: 'Could not upload the photo. Try again.' });
        id[f] = url;
      }
    }
    staff.identity = id;
    await staff.save();
    await AuditLog.create({
      user_id: req.user._id, action: 'staff_updated', target_user_id: staff._id,
      details: { identity_updated: true }, ip_address: req.ip,
    }).catch(() => {});
    const fresh = await User.findById(staff._id).select('identity').lean();
    return res.status(200).json({ success: true, message: 'ID details saved.', data: { identity: fresh.identity } });
  } catch (error) {
    logger.error('updateStaffIdentity error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── DSR PAYOUT (automatic Paystack split) ───────────────────────────────────

let _banksCache = { at: 0, list: [] };

/**
 * GET /api/admin/paystack/banks
 * Ghana banks and mobile-money providers a DSR's commission can settle to.
 */
const getPaystackBanks = async (req, res) => {
  try {
    if (Date.now() - _banksCache.at > 60 * 60 * 1000 || !_banksCache.list.length) {
      const banks = await listBanks();
      _banksCache = {
        at: Date.now(),
        list: banks.map((b) => ({ code: b.code, name: b.name, type: b.type === 'mobile_money' ? 'mobile_money' : 'bank' })),
      };
    }
    return res.status(200).json({ success: true, data: { banks: _banksCache.list } });
  } catch (err) {
    logger.error('getPaystackBanks error: %s', paystackErrorMessage(err));
    return res.status(502).json({ success: false, message: `Could not load banks from Paystack: ${paystackErrorMessage(err)}` });
  }
};

/**
 * PUT /api/admin/staff/:id/payout   body: { bank_code, account_number, account_name }
 * Save a DSR's payout details and set up (or update) their Paystack
 * subaccount + flat split, so their commission is paid automatically from
 * each deposit they collect.
 */
const setStaffPayout = async (req, res) => {
  try {
    const staff = await User.findOne({ _id: req.params.id, role: 'staff' });
    if (!staff) return res.status(404).json({ success: false, message: 'Staff member not found.' });

    const bankCode = String(req.body.bank_code || '').trim();
    const accountNumber = String(req.body.account_number || '').replace(/\s+/g, '');
    const accountName = String(req.body.account_name || '').trim();
    if (!bankCode || !accountNumber || !accountName) {
      return res.status(400).json({ success: false, message: 'Choose the bank or network, and enter the account number and name.' });
    }

    if (!_banksCache.list.length) {
      try { _banksCache = { at: Date.now(), list: (await listBanks()).map((b) => ({ code: b.code, name: b.name, type: b.type === 'mobile_money' ? 'mobile_money' : 'bank' })) }; } catch { /* validated by Paystack below */ }
    }
    const bank = _banksCache.list.find((b) => b.code === bankCode);
    const share = Number(staff.commission_per_sale) || 85;
    const label = `${staff.name}${staff.staff_id ? ` (${staff.staff_id})` : ''}`;
    const p = staff.payout || {};

    let subaccountCode = p.subaccount_code;
    let splitId = p.split_id;
    let splitCode = p.split_code;
    try {
      const details = { business_name: label, settlement_bank: bankCode, account_number: accountNumber };
      if (subaccountCode) {
        await updateSubaccount(subaccountCode, details);
      } else {
        const sub = await createSubaccount({ ...details, description: `DSR commission — ${label}` });
        subaccountCode = sub?.subaccount_code;
        if (!subaccountCode) throw new Error('Paystack did not return a subaccount code');
      }
      if (!splitId) {
        const split = await createSplit({ name: `DSR commission — ${label}`, subaccount: subaccountCode, shareGHS: share });
        splitId = String(split?.id || '');
        splitCode = split?.split_code;
        if (!splitCode) throw new Error('Paystack did not return a split code');
      } else if (p.split_share !== share) {
        await setSplitShare({ splitId, subaccount: subaccountCode, shareGHS: share });
      }
    } catch (err) {
      logger.error('setStaffPayout Paystack error for %s: %s', staff._id, paystackErrorMessage(err));
      return res.status(400).json({ success: false, message: `Paystack: ${paystackErrorMessage(err)}` });
    }

    staff.payout = {
      method: bank?.type || p.method || null,
      bank_code: bankCode,
      bank_name: bank?.name || p.bank_name || bankCode,
      account_number: accountNumber,
      account_name: accountName,
      subaccount_code: subaccountCode,
      split_id: splitId,
      split_code: splitCode,
      split_share: share,
      active: true,
      updated_at: new Date(),
    };
    await staff.save();

    await AuditLog.create({
      user_id: req.user._id,
      action: 'staff_updated',
      target_user_id: staff._id,
      details: { payout_set: true, bank_code: bankCode, subaccount_code: subaccountCode, split_code: splitCode, share },
      ip_address: req.ip,
    }).catch(() => {});

    return res.status(200).json({
      success: true,
      message: `Split active: ${staff.name} gets GHS ${share} automatically from each deposit they collect.`,
      data: { payout: staff.payout },
    });
  } catch (error) {
    logger.error('setStaffPayout error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * DELETE /api/admin/staff/:id/payout
 * Stop the automatic split for a DSR (their commission goes back to the
 * manual payout). Paystack records are kept so it can be re-enabled.
 */
const removeStaffPayout = async (req, res) => {
  try {
    const staff = await User.findOne({ _id: req.params.id, role: 'staff' });
    if (!staff) return res.status(404).json({ success: false, message: 'Staff member not found.' });
    if (staff.payout) {
      staff.payout.active = false;
      staff.payout.updated_at = new Date();
      await staff.save();
    }
    return res.status(200).json({ success: true, message: 'Automatic split turned off — commission goes back to manual payout.' });
  } catch (error) {
    logger.error('removeStaffPayout error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

// ─── STAFF COMMISSIONS ───────────────────────────────────────────────────────
// Commission = (phones a staff sold − phones already paid for) × rate per phone.

const getCommissions = async (req, res) => {
  try {
    const staff = await User.find({ role: 'staff' })
      .select('name staff_id phone email commission_per_sale').lean();

    const rows = await Promise.all(staff.map(async (s) => {
      const rate = Number(s.commission_per_sale) || 85;
      // Only activated (approved) sales count toward commission.
      const totalSales = await InstallmentPlan.countDocuments({ created_by: s._id, status: { $nin: ['pending', 'returned', 'approved', 'cancelled'] }, commission_split_paid: { $ne: true } });
      const paidAgg = await CommissionPayout.aggregate([
        { $match: { staff_id: s._id, status: 'success' } },
        { $group: { _id: null, paidCount: { $sum: '$sales_count' }, paidAmount: { $sum: '$amount' } } },
      ]);
      const paidCount = paidAgg[0]?.paidCount || 0;
      const paidAmount = paidAgg[0]?.paidAmount || 0;
      const owedCount = Math.max(0, totalSales - paidCount);
      return {
        staff_id: s._id,
        name: s.name,
        staff_code: s.staff_id,
        phone: s.phone || '',
        rate,
        total_sales: totalSales,
        paid_count: paidCount,
        paid_amount: paidAmount,
        owed_count: owedCount,
        owed_amount: owedCount * rate,
      };
    }));

    return res.status(200).json({ success: true, data: { commissions: rows } });
  } catch (error) {
    logger.error('getCommissions error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

const payCommission = async (req, res) => {
  try {
    const { staffId } = req.params;
    const { momo_number, network } = req.body;

    if (!momo_number || !network) {
      return res.status(400).json({ success: false, message: 'MoMo number and network are required.' });
    }

    const staff = await User.findOne({ _id: staffId, role: 'staff' }).select('name staff_id commission_per_sale');
    if (!staff) return res.status(404).json({ success: false, message: 'Staff member not found.' });

    const rate = Number(staff.commission_per_sale) || 85;

    // Only activated (approved) sales count toward commission.
    const totalSales = await InstallmentPlan.countDocuments({ created_by: staff._id, status: { $nin: ['pending', 'returned', 'approved', 'cancelled'] }, commission_split_paid: { $ne: true } });
    const paidAgg = await CommissionPayout.aggregate([
      { $match: { staff_id: staff._id, status: 'success' } },
      { $group: { _id: null, paidCount: { $sum: '$sales_count' } } },
    ]);
    const paidCount = paidAgg[0]?.paidCount || 0;
    const owedCount = Math.max(0, totalSales - paidCount);
    const amount = owedCount * rate;

    if (owedCount <= 0 || amount <= 0) {
      return res.status(400).json({ success: false, message: 'No commission is owed to this staff member.' });
    }

    const reference = `COMM-${staff._id}-${Date.now()}`;

    // Auto-send via Paystack Transfers only works on a REGISTERED Paystack
    // business (starter accounts can't do third-party payouts). Enable it with
    // ENABLE_PAYSTACK_PAYOUTS=true once your Paystack business is verified.
    // Otherwise this records the commission as paid and you send it via MoMo.
    const autoSend = process.env.ENABLE_PAYSTACK_PAYOUTS === 'true';
    let recipientCode = null, transferCode = null, payoutStatus = 'success';

    if (autoSend) {
      let transfer;
      try {
        recipientCode = await createTransferRecipient({
          name: staff.name,
          account_number: String(momo_number).trim(),
          bank_code: String(network).trim(),
        });
        transfer = await initiateTransfer({ amount, recipient: recipientCode, reason: `Commission: ${owedCount} phone(s)`, reference });
      } catch (err) {
        const pmsg = err?.response?.data?.message || err.message;
        logger.error('payCommission transfer error for staff %s: %s', staff._id, pmsg);
        // Nothing is recorded, so the commission stays owed and can be retried.
        return res.status(502).json({
          success: false,
          message: `Payout failed: ${pmsg}. Your Paystack account may need to be a registered business with Transfers enabled and OTP off.`,
        });
      }
      const st = transfer?.data?.status;
      if (st === 'otp') {
        return res.status(400).json({
          success: false,
          message: 'Your Paystack account requires OTP for transfers. Disable "OTP for transfers" in Paystack settings to auto-send, then try again.',
        });
      }
      transferCode = transfer?.data?.transfer_code;
      payoutStatus = st === 'failed' ? 'failed' : (st === 'success' ? 'success' : 'pending');
    }

    const payout = await CommissionPayout.create({
      staff_id: staff._id,
      amount,
      sales_count: owedCount,
      rate,
      status: payoutStatus,
      momo_number: String(momo_number).trim(),
      network: String(network).trim(),
      paystack_transfer_code: transferCode,
      paystack_reference: reference,
      recipient_code: recipientCode,
      paid_by: req.user._id,
      notes: autoSend ? undefined : 'Recorded as paid — sent manually via MoMo',
    });

    await AuditLog.create({
      user_id: req.user._id,
      action: 'commission_paid',
      target_user_id: staff._id,
      details: { amount, sales_count: owedCount, rate, status: payout.status, reference },
      ip_address: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: autoSend
        ? (payout.status === 'success'
            ? `Sent GHS ${amount.toLocaleString()} to ${staff.name}.`
            : `Payout of GHS ${amount.toLocaleString()} is processing (${payout.status}).`)
        : `Recorded GHS ${amount.toLocaleString()} as paid to ${staff.name}. Send it to ${String(momo_number).trim()} via MoMo.`,
      data: { payout },
    });
  } catch (error) {
    logger.error('payCommission error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = {
  getPublicSettings,
  getDashboard,
  getCustomers,
  getCustomerDetail,
  downloadCustomerFile,
  updateCustomer,
  exportContacts,
  deleteCustomer,
  getStaff,
  addStaff,
  updateStaff,
  deleteStaff,
  getStaffSales,
  updateStaffCommissionRate,
  getCommissions,
  payCommission,
  getDevices,
  getDeviceSales,
  addDevice,
  updateDevice,
  deleteDevice,
  lockDevice: lockDeviceHandler,
  unlockDevice: unlockDeviceHandler,
  getDeviceProvisioning,
  getDeviceLocations,
  getStockEnrollment,
  getEnrolledDevices,
  releaseCustomerDevice,
  getPendingActivations,
  approvePlan,
  updateStaffIdentity,
  assignStock,
  setStockPrice,
  reconnectDevice,
  mergeDuplicateDevices,
  getFrp,
  addFrpAccount,
  removeFrpAccount,
  getComputerEnrollScript,
  testSms,
  testCompanyAlert,
  getAdminPayLink,
  listApiKeys,
  createApiKey,
  updateApiKey,
  getUnknownPhones,
  reconnectUnknownPhone,
  getCashUp,
  receiveCash,
  getPaystackCheck,
  recordMissedPaystack,
  getBlacklist,
  blacklistCustomer,
  removeBlacklist,
  getBusinessReport,
  setDeviceCost,
  getSmsBalance,
  listNotes,
  addNote,
  updateNote,
  getFollowUps,
  getTimeline,
  voidPaymentHandler,
  refundSaleHandler,
  waiveLateFeesHandler,
  extraDaysHandler,
  changePriceHandler,
  recordAdminPayment,
  getAdmins,
  addAdmin,
  updateAdmin,
  getPaystackBanks,
  setStaffPayout,
  removeStaffPayout,
  returnPlan,
  unenrollDevice,
  returnDeviceToStock,
  getTransactions,
  getReports,
  getAuditLogs,
  resetCustomerPassword,
  getSettings,
  updateSettings,
  clearAllData,
  getNotifications,
  getOverdueAccounts,
  getRevenueForecast,
  sendCustomerReminder,
  exportTransactions,
  exportCustomers,
  lockCustomerDevice,
  unlockCustomerDevice,
  downloadBackup,
  globalSearch,
  generateReceipt,
  repossessDevice,
};
