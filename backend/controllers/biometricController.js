/**
 * Fingerprint / face login for staff (see utils/biometricLogin.js).
 *
 *   POST   /api/auth/biometric/enroll   (logged in, staff)  { device } → { key_id, secret }
 *   POST   /api/auth/biometric/login    { key_id, secret } → { token, user }
 *   GET    /api/auth/biometric          (logged in) this DSR's phones
 *   DELETE /api/auth/biometric/:keyId   (logged in) turn it off on one phone
 *   DELETE /api/admin/staff/:id/biometric  (admin) turn it off on all their phones
 */
const mongoose = require('mongoose');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const BIO = require('../utils/biometricLogin');
const logger = require('../utils/logger');

const fail = (res, code, message, extra = {}) => res.status(code).json({ success: false, message, ...extra });
const GONE = 'Fingerprint / face login is not set up on this phone any more. Log in with your password, then turn it on again.';

const enroll = async (req, res) => {
  try {
    if (req.user?.role !== 'staff') return fail(res, 403, 'Fingerprint / face login is for staff (DSRs).');
    const user = await User.findById(req.user._id).select('+biometric_keys');
    if (!user) return fail(res, 404, 'Account not found.');
    const { key_id, secret, record } = BIO.newKey(req.body?.device);
    await User.updateOne({ _id: user._id }, { $set: { biometric_keys: BIO.withKey(user.biometric_keys || [], record) } });
    await AuditLog.create({ user_id: user._id, action: 'biometric_enabled', target_user_id: user._id, ip_address: req.ip, details: { device: record.device } }).catch(() => {});
    return res.status(201).json({ success: true, data: { key_id, secret } });
  } catch (e) {
    logger.error('[biometric] enroll: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const login = async (req, res) => {
  try {
    const keyId = String(req.body?.key_id || '');
    const secret = String(req.body?.secret || '');
    if (!/^[0-9a-f]{24}$/.test(keyId) || secret.length < 20) return fail(res, 401, GONE, { code: 'bio_invalid' });
    const user = await User.findOne({ 'biometric_keys.key_id': keyId }).select('+biometric_keys');
    if (!user || user.role !== 'staff' || !BIO.match(user.biometric_keys, keyId, secret)) return fail(res, 401, GONE, { code: 'bio_invalid' });
    if (!user.is_active) return fail(res, 403, 'Your account has been deactivated. Please contact an administrator.');
    await User.updateOne({ _id: user._id, 'biometric_keys.key_id': keyId }, { $set: { 'biometric_keys.$.last_used_at': new Date() } }).catch(() => {});
    const token = user.generateAuthToken();
    return res.status(200).json({
      success: true,
      message: 'Login successful.',
      data: {
        token,
        user: {
          _id: user._id, name: user.name, email: user.email, phone: user.phone, role: user.role,
          staff_id: user.staff_id, account_number: user.account_number, is_active: user.is_active, created_at: user.created_at,
        },
      },
    });
  } catch (e) {
    logger.error('[biometric] login: %s', e.message);
    return fail(res, 500, 'Server error during login.');
  }
};

const list = async (req, res) => {
  try {
    const user = await User.findById(req.user._id).select('+biometric_keys').lean();
    const keys = (user?.biometric_keys || []).map((k) => ({ key_id: k.key_id, device: k.device, created_at: k.created_at, last_used_at: k.last_used_at }));
    return res.json({ success: true, data: { keys } });
  } catch (e) {
    logger.error('[biometric] list: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const remove = async (req, res) => {
  try {
    const r = await User.updateOne({ _id: req.user._id }, { $pull: { biometric_keys: { key_id: String(req.params.keyId || '') } } });
    if (r.modifiedCount) {
      await AuditLog.create({ user_id: req.user._id, action: 'biometric_disabled', target_user_id: req.user._id, ip_address: req.ip, details: { by: 'self' } }).catch(() => {});
    }
    return res.json({ success: true, message: 'Fingerprint / face login is off on this phone.' });
  } catch (e) {
    logger.error('[biometric] remove: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

const adminClear = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return fail(res, 404, 'Staff member not found.');
    const user = await User.findOne({ _id: req.params.id, role: 'staff' }).select('+biometric_keys name');
    if (!user) return fail(res, 404, 'Staff member not found.');
    const n = (user.biometric_keys || []).length;
    await User.updateOne({ _id: user._id }, { $set: { biometric_keys: [] } });
    await AuditLog.create({ user_id: req.user._id, action: 'biometric_disabled', target_user_id: user._id, ip_address: req.ip, details: { by: 'admin', phones: n } }).catch(() => {});
    return res.json({ success: true, message: n ? `Fingerprint / face login turned off for ${user.name} (${n} phone${n === 1 ? '' : 's'}). They log in with their password now.` : `${user.name} had no fingerprint / face login set up.` });
  } catch (e) {
    logger.error('[biometric] admin clear: %s', e.message);
    return fail(res, 500, 'Server error.');
  }
};

module.exports = { enroll, login, list, remove, adminClear };
