/**
 * Staff phones: company phones used by staff (not for sale). Enrolled with
 * their own QR / .bat, kept out of stock and sales, tracked, logo wallpaper,
 * SIM alerts, remote lock (shared /devices/:id/lock|unlock) and remote wipe.
 */
const crypto = require('crypto');
const Device = require('../models/Device');
const User = require('../models/User');
const Settings = require('../models/Settings');
const AuditLog = require('../models/AuditLog');
const agent = require('../utils/androidAgent');
const logger = require('../utils/logger');

const ONLINE_MS = 20 * 60 * 1000;

async function staffToken() {
  const settings = await Settings.getSingleton();
  if (!settings.staff_enrollment_token) {
    settings.staff_enrollment_token = 'sfp_' + crypto.randomBytes(18).toString('hex');
    await settings.save();
  }
  return settings.staff_enrollment_token;
}

/** "1.141" → 1141; unknown → 0. */
function appNumber(v) {
  const m = String(v || '').match(/^(\d+)\.(\d+)/);
  return m ? Number(m[1]) * 1000 + Number(m[2]) : 0;
}
const canWipe = (d) => appNumber(d.agent?.app_version) >= 1141;

function view(d) {
  const a = d.agent || {};
  return {
    _id: d._id,
    model: d.model,
    imei: d.imei || '',
    device_code: a.device_id ? String(a.device_id).slice(-6) : '',
    used_by: d.used_by ? { _id: d.used_by._id, name: d.used_by.name, staff_id: d.used_by.staff_id || '', phone: d.used_by.phone || '' } : null,
    used_since: d.used_since || null,
    note: d.staff_note || '',
    enrolled: !!a.enrolled,
    online: !!a.last_heartbeat && Date.now() - new Date(a.last_heartbeat).getTime() < ONLINE_MS,
    last_seen: a.last_heartbeat || null,
    lock_status: d.lock_status,
    desired: a.desired_lock_state || 'unlocked',
    applied_state: a.applied_state || null,
    app_version: a.app_version || null,
    can_wipe: canWipe(d),
    apps_open: !!d.staff_apps_open,
    status: a.status?.at ? a.status : null,
    sim_changed_at: a.sim_changed_at || null,
    sim_history: (a.sim_history || []).slice(-5).reverse(),
    location: a.location?.lat != null ? a.location : null,
    wipe_requested_at: a.wipe_requested_at || null,
    wiped: a.applied_state === 'wiped',
    frp_status: a.frp_status || null,
    enrolled_at: d.createdAt,
  };
}

/** GET /api/admin/staff-phones — the staff QR + every staff phone. */
const listStaffPhones = async (req, res) => {
  try {
    const token = await staffToken();
    const baseUrl = process.env.PUBLIC_BACKEND_URL || `${req.protocol}://${req.get('host')}`;
    const payload = agent.buildProvisioningPayload(token, { baseUrl });
    let qr = null;
    try {
      const QRCode = require('qrcode');
      qr = await QRCode.toDataURL(JSON.stringify(payload), { errorCorrectionLevel: 'M', margin: 1, width: 360 });
    } catch (e) { logger.warn('[staff-phones] QR unavailable: %s', e.message); }
    const phones = await Device.find({ kind: 'staff', 'agent.enrollment_status': { $ne: 'released' } })
      .populate({ path: 'used_by', select: 'name staff_id phone' })
      .sort({ createdAt: -1 })
      .lean();
    const wiped = await Device.find({ kind: 'staff', 'agent.applied_state': 'wiped' })
      .populate({ path: 'used_by', select: 'name staff_id phone' })
      .sort({ updatedAt: -1 }).limit(20).lean();
    return res.status(200).json({
      success: true,
      data: {
        ready: agent.provisioningReady(),
        checksum: payload['android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM'],
        qr,
        phones: phones.map(view),
        wiped: wiped.map(view),
      },
    });
  } catch (error) {
    logger.error('listStaffPhones error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** GET /api/admin/staff-phones/computer-script — enroll-staff-phone.bat */
const staffComputerScript = async (req, res) => {
  try {
    const token = await staffToken();
    const base = (process.env.PUBLIC_BACKEND_URL || agent.config.BACKEND_URL).replace(/\/+$/, '').replace(/^http:/i, 'https:');
    const { buildEnrollScript } = require('../utils/computerEnroll');
    const script = buildEnrollScript({ token, backend: base, apkUrl: `${base}/downloads/dandorsolar-lock-agent.apk`, sha256: agent.agentUpdateInfo()?.update_sha256 || '' });
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', 'attachment; filename="enroll-staff-phone.bat"');
    return res.status(200).send(script);
  } catch (error) {
    logger.error('staffComputerScript error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

async function findStaffPhone(id) {
  return Device.findOne({ _id: id, kind: 'staff' });
}

/** PUT /api/admin/staff-phones/:id { user_id | null, note } — who uses it. */
const updateStaffPhone = async (req, res) => {
  try {
    const d = await findStaffPhone(req.params.id);
    if (!d) return res.status(404).json({ success: false, message: 'Staff phone not found.' });
    const b = req.body || {};
    if (b.user_id !== undefined) {
      if (b.user_id) {
        const u = await User.findOne({ _id: b.user_id, role: { $in: ['staff', 'admin', 'superadmin', 'collector'] } }).select('_id');
        if (!u) return res.status(400).json({ success: false, message: 'Choose a staff member.' });
        if (String(d.used_by) !== String(u._id)) { d.used_by = u._id; d.used_since = new Date(); }
      } else {
        d.used_by = null;
        d.used_since = null;
      }
    }
    if (b.note !== undefined) d.staff_note = String(b.note || '').trim().slice(0, 120) || null;
    if (b.apps_open !== undefined) d.staff_apps_open = !!b.apps_open;
    await d.save();
    if (b.apps_open !== undefined) { try { await agent.pushCommand(d); } catch { /* next check-in */ } }
    await AuditLog.create({
      user_id: req.user._id, action: 'staff_phone_updated', ip_address: req.ip,
      details: { device_id: d._id, model: d.model, imei: d.imei, used_by: d.used_by, note: d.staff_note, apps_open: d.staff_apps_open },
    }).catch(() => {});
    return res.status(200).json({ success: true, message: 'Saved.' });
  } catch (error) {
    logger.error('updateStaffPhone error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/staff-phones/:id/wipe { confirm: 'WIPE' } — erase the phone. */
const wipeStaffPhone = async (req, res) => {
  try {
    if (String(req.body?.confirm || '').trim().toUpperCase() !== 'WIPE') {
      return res.status(400).json({ success: false, message: 'Type WIPE to confirm.' });
    }
    const d = await findStaffPhone(req.params.id);
    if (!d || !d.agent?.enrolled) return res.status(404).json({ success: false, message: 'Staff phone not found or no longer managed.' });
    if (!canWipe(d)) {
      return res.status(400).json({ success: false, message: 'This phone has an older app that cannot wipe. Lock it instead; it updates itself to the new app when online.' });
    }
    d.agent.desired_lock_state = 'wipe';
    d.agent.wipe_requested_at = new Date();
    d.agent.wipe_requested_by = req.user._id;
    d.lock_status = 'locked';
    await d.save();
    let delivered = false;
    try { const r = await agent.pushCommand(d); delivered = !!r?.pushed; } catch { /* next check-in */ }
    await AuditLog.create({
      user_id: req.user._id, action: 'staff_phone_wipe', ip_address: req.ip,
      details: { device_id: d._id, model: d.model, imei: d.imei, used_by: d.used_by, requested: true, reason: String(req.body?.reason || '').slice(0, 200) },
    }).catch(() => {});
    return res.status(200).json({
      success: true,
      message: delivered
        ? 'Wipe sent. The phone erases everything as soon as it gets it.'
        : 'Wipe queued. The phone erases everything the next time it is online. You can still cancel until then.',
    });
  } catch (error) {
    logger.error('wipeStaffPhone error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** POST /api/admin/staff-phones/:id/cancel-wipe — only before the phone got it. */
const cancelWipeStaffPhone = async (req, res) => {
  try {
    const d = await findStaffPhone(req.params.id);
    if (!d) return res.status(404).json({ success: false, message: 'Staff phone not found.' });
    if (d.agent?.desired_lock_state !== 'wipe') return res.status(400).json({ success: false, message: 'No wipe is waiting.' });
    if (d.agent?.applied_state === 'wiped') return res.status(400).json({ success: false, message: 'Too late: the phone has already been wiped.' });
    d.agent.desired_lock_state = 'locked';
    d.agent.wipe_requested_at = null;
    d.agent.wipe_requested_by = null;
    await d.save();
    try { await agent.pushCommand(d); } catch { /* next check-in */ }
    return res.status(200).json({ success: true, message: 'Wipe cancelled. The phone stays locked.' });
  } catch (error) {
    logger.error('cancelWipeStaffPhone error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** GET / PUT /api/admin/staff-phones/app-policy: which apps staff phones may use. */
const PKG_RE = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const getAppPolicy = async (req, res) => {
  const s = await Settings.getSingleton();
  const sa = s.staff_apps || {};
  return res.json({ success: true, data: { restrict: sa.restrict !== false, allow: sa.allow || {}, extra: sa.extra || [] } });
};
const setAppPolicy = async (req, res) => {
  try {
    const b = req.body || {};
    const s = await Settings.getSingleton();
    const cur = s.staff_apps || {};
    const allow = { ...(cur.allow?.toObject ? cur.allow.toObject() : cur.allow || {}) };
    for (const k of ['phone', 'messages', 'camera', 'settings', 'whatsapp', 'browser']) if (b.allow && b.allow[k] !== undefined) allow[k] = !!b.allow[k];
    let extra = cur.extra || [];
    if (b.extra !== undefined) {
      extra = String(Array.isArray(b.extra) ? b.extra.join(',') : b.extra).split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
      const bad = extra.filter((x) => !PKG_RE.test(x));
      if (bad.length) return res.status(400).json({ success: false, message: `Not an app package name: ${bad.join(', ')}` });
    }
    s.staff_apps = { restrict: b.restrict !== undefined ? !!b.restrict : cur.restrict !== false, allow, extra: [...new Set(extra)].slice(0, 30) };
    s.markModified('staff_apps');
    await s.save();
    const phones = await Device.find({ kind: 'staff', 'agent.enrolled': true });
    for (const d of phones) { try { await agent.pushCommand(d); } catch { /* next check-in */ } }
    await AuditLog.create({ user_id: req.user._id, action: 'settings_updated', ip_address: req.ip, details: { staff_apps: s.staff_apps } }).catch(() => {});
    return res.json({ success: true, message: s.staff_apps.restrict ? 'Saved. Staff phones apply it at their next check-in (usually within a few minutes).' : 'Saved. Staff phones can use all apps again.' });
  } catch (error) {
    logger.error('setAppPolicy error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * GET /api/admin/staff-phones/:id/apps: the apps on this phone, each with the
 * admin's switch for it (allow / block / default = follow the company rule).
 */
const getPhoneApps = async (req, res) => {
  try {
    const d = await Device.findOne({ _id: req.params.id, kind: 'staff' }).select('model imei agent.apps agent.apps_at agent.last_heartbeat staff_app_rules staff_apps_open').lean();
    if (!d) return res.status(404).json({ success: false, message: 'Staff phone not found.' });
    const s = await Settings.getSingleton();
    const rules = d.staff_app_rules || {};
    const allow = new Set(rules.allow || []);
    const block = new Set(rules.block || []);
    const apps = (d.agent?.apps || []).map((a) => ({
      package: a.p, name: a.l, system: !!a.s, hidden: !!a.h, kept: !!a.k,
      rule: allow.has(a.p) ? 'allow' : block.has(a.p) ? 'block' : 'default',
    }));
    // Switched but not on the list (e.g. uninstalled since): still shown so it can be cleared.
    for (const p of [...allow, ...block]) {
      if (!apps.some((a) => a.package === p)) apps.push({ package: p, name: p, system: false, hidden: block.has(p), kept: false, rule: allow.has(p) ? 'allow' : 'block', missing: true });
    }
    return res.json({ success: true, data: {
      apps, reported_at: d.agent?.apps_at || null, last_check_in: d.agent?.last_heartbeat || null,
      restrict: (s.staff_apps?.restrict !== false) && !d.staff_apps_open,
    } });
  } catch (error) {
    logger.error('getPhoneApps error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** PUT /api/admin/staff-phones/:id/apps { package, rule: allow|block|default } */
const setPhoneApp = async (req, res) => {
  try {
    const pkg = String(req.body?.package || '').trim();
    const rule = String(req.body?.rule || '');
    if (!PKG_RE.test(pkg)) return res.status(400).json({ success: false, message: 'Not an app package name.' });
    if (!['allow', 'block', 'default'].includes(rule)) return res.status(400).json({ success: false, message: 'Choose allow, block or default.' });
    const d = await Device.findOne({ _id: req.params.id, kind: 'staff' });
    if (!d) return res.status(404).json({ success: false, message: 'Staff phone not found.' });
    const app = (d.agent?.apps || []).find((a) => a.p === pkg);
    if (app?.k && rule === 'block') return res.status(400).json({ success: false, message: `${app.l} is needed for the phone to work and can't be switched off.` });
    const allow = new Set((d.staff_app_rules?.allow || []).filter((x) => x !== pkg));
    const block = new Set((d.staff_app_rules?.block || []).filter((x) => x !== pkg));
    if (rule === 'allow') allow.add(pkg);
    if (rule === 'block') block.add(pkg);
    d.staff_app_rules = { allow: [...allow].slice(0, 100), block: [...block].slice(0, 100) };
    d.markModified('staff_app_rules');
    await d.save();
    try { await agent.pushCommand(d); } catch { /* next check-in */ }
    await AuditLog.create({ user_id: req.user._id, action: 'staff_phone_updated', ip_address: req.ip,
      details: { device_id: d._id, model: d.model, imei: d.imei, app: pkg, app_name: app?.l || pkg, rule } }).catch(() => {});
    const name = app?.l || pkg;
    return res.json({ success: true, message: rule === 'block' ? `${name} will be switched off on this phone.` : rule === 'allow' ? `${name} will be switched on on this phone.` : `${name} follows the company rule again.` });
  } catch (error) {
    logger.error('setPhoneApp error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

module.exports = { getPhoneApps, setPhoneApp, getAppPolicy, setAppPolicy, listStaffPhones, staffComputerScript, updateStaffPhone, wipeStaffPhone, cancelWipeStaffPhone, appNumber };
