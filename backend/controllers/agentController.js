/**
 * Device-facing endpoints for the Android lock agent (Device Owner app).
 * These are NOT behind the normal JWT auth — the phone authenticates with a
 * one-time enrollment token (to enroll) and then a per-device secret.
 */
const crypto = require('crypto');
const Device = require('../models/Device');
const Customer = require('../models/Customer');
const InstallmentPlan = require('../models/InstallmentPlan');
const AuditLog = require('../models/AuditLog');
const LocationPing = require('../models/LocationPing');
const Settings = require('../models/Settings');
const logger = require('../utils/logger');
const agent = require('../utils/androidAgent');
const { mergeDevicesByImei } = require('../utils/deviceMerge');
const { noteBackOnline, handleDeviceEvent, noteStatus } = require('../utils/tamperWatch');

const POLL_INTERVAL_SECONDS = Number(process.env.AGENT_POLL_SECONDS || 900);

function safeEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Self-heal the phone's state from its real sale. If the phone is still on the
 * "Awaiting Activation" page (or held as stock) but one of its sales is
 * already ACTIVE (deposit paid) — e.g. after duplicate sales were made and
 * deleted — show the right state now: unlocked, or locked if overdue.
 */
async function reconcileWithSale(device) {
  try {
    if (device.kind === 'staff') return false;
    if (device.agent?.desired_lock_state !== 'pending_activation') return false;
    // A sale may point at a plain copy of this phone (same IMEI) made by
    // duplicate sales — move it onto this real phone first.
    if (device.imei && !(await InstallmentPlan.exists({ device_id: device._id, status: { $in: ['active', 'defaulted'] } }))) {
      const copies = await Device.find({ _id: { $ne: device._id }, imei: device.imei, 'agent.enrolled': { $ne: true } }).select('_id').lean();
      if (copies.length) {
        const copyPlan = await InstallmentPlan.findOne({ device_id: { $in: copies.map((c) => c._id) }, status: { $in: ['active', 'defaulted'] } })
          .sort({ activated_at: -1 });
        if (copyPlan && await Customer.exists({ _id: copyPlan.customer_id, deleted_at: null })) {
          await require('../utils/deviceMerge').relinkSaleToEnrolledPhone(copyPlan, device);
        }
      }
    }
    const plan = await InstallmentPlan.findOne({
      device_id: device._id,
      status: { $in: ['active', 'defaulted'] },
    }).sort({ activated_at: -1, createdAt: -1 });
    if (!plan) return false;
    const customer = await Customer.findOne({ _id: plan.customer_id, deleted_at: null }).select('_id').lean();
    if (!customer) return false;
    const overdue = plan.status === 'defaulted' || (plan.next_due_date && new Date(plan.next_due_date) < new Date());
    device.assigned_to = customer._id;
    device.sold_status = 'sold';
    device.agent.desired_lock_state = overdue ? 'locked' : 'unlocked';
    device.agent.paid_until = agent.computePaidUntil(plan.next_due_date);
    if (overdue) device.lock_status = 'locked';
    logger.info('[agent] Reconciled device %s with active plan %s -> %s', device._id, plan._id, device.agent.desired_lock_state);
    return true;
  } catch (err) {
    logger.warn('[agent] reconcile failed for %s: %s', device._id, err.message);
    return false;
  }
}

/** Resolve the unlock contact + a tailored lock message for a device. */
async function lockInfoFor(device) {
  let contact = agent.config.BUSINESS_PHONE;
  try {
    if (device.assigned_to) {
      const c = await Customer.findById(device.assigned_to).select('full_name').lean();
      if (c) { /* reserved for future personalization */ }
    }
  } catch { /* ignore */ }
  const released = device.agent?.desired_lock_state === 'released' || device.agent?.enrollment_status === 'released';
  // FRP accounts for the phone to enforce ([] = switch FRP off, e.g. on release).
  let frpAccounts = [];
  let settings = null;
  try { settings = await Settings.getSingleton(); } catch { /* defaults */ }
  if (!released && settings) {
    frpAccounts = (settings.frp_accounts || []).map((a) => a.google_id).filter(Boolean);
  }
  // Number shown on the lock screen ("Call us"): BUSINESS_PHONE on the server,
  // else the first company number in Settings → Business Information.
  if (!contact && settings?.contact_phone) {
    contact = String(settings.contact_phone).split(/\s*(?:[\/,;|&]|\bor\b|\band\b)\s*/i)[0].trim();
  }
  // Company phone used by staff: no payments, no deadlines, logo wallpaper.
  if (device.kind === 'staff') {
    const base = String(process.env.PUBLIC_BACKEND_URL || agent.config.BACKEND_URL || 'https://dandorsolar.site').replace(/\/+$/, '');
    const logo = settings?.logo_url && /^https:\/\//i.test(settings.logo_url) ? settings.logo_url : `${base}/logo.png`;
    const desired = device.agent?.desired_lock_state || 'unlocked';
    return {
      ...(agent.agentUpdateInfo() || {}),
      phone_kind: 'staff',
      brand_logo_url: logo,
      // The Dan & Dor sales app, installed and kept up to date on staff phones.
      companion_app: agent.companionAppInfo(),
      // Only these apps work on the phone; everything else is hidden and new
      // installs are blocked (our two apps always stay).
      app_policy: (() => {
        const sa = settings?.staff_apps || {};
        const restrict = sa.restrict !== false && !device.staff_apps_open;
        const allow = sa.allow || {};
        const roles = ['phone', 'messages', 'camera', 'settings', 'whatsapp', 'browser'].filter((k) => (allow[k] === undefined ? ['phone', 'messages', 'camera', 'settings'].includes(k) : !!allow[k]));
        const rules = device.staff_app_rules || {};
        return {
          restrict, roles, extra: (sa.extra || []).filter(Boolean).slice(0, 30),
          // This phone's own switches: allow wins over the rule, block hides it
          // (block applies even when the rule is off or the phone is open).
          allow: (rules.allow || []).filter(Boolean).slice(0, 100),
          block: (rules.block || []).filter(Boolean).slice(0, 100),
        };
      })(),
      // Ask for the app list when we have none or it's more than 6 hours old.
      send_apps: !device.agent?.apps_at || Date.now() - new Date(device.agent.apps_at).getTime() > 6 * 60 * 60 * 1000,
      pay_url: '',
      amount_due: 0,
      frp_accounts: frpAccounts,
      desired_lock_state: desired,
      lock_message: `This company phone has been locked by ${agent.config.BUSINESS_NAME}.${contact ? ` Call ${contact} or` : ' Please'} bring it to the office.`,
      business_name: agent.config.BUSINESS_NAME,
      unlock_contact: contact,
      poll_interval: POLL_INTERVAL_SECONDS,
      // No payment deadline on a staff phone (0 clears any old one). A locked
      // phone keeps its past deadline so it stays locked offline too.
      paid_until: desired === 'locked' && device.agent?.paid_until ? new Date(device.agent.paid_until).getTime() : 0,
      deadman_days: 0,
    };
  }

  // Pay from the lock screen: the customer's Pay-now page and what's due now.
  let payUrl = '';
  let amountDueNow = 0;
  let planInfo = {};
  if (!released && device.agent?.desired_lock_state !== 'pending_activation') {
    try {
      const plan = await InstallmentPlan.findOne({ device_id: device._id, status: { $in: ['active', 'defaulted'] } }).sort({ createdAt: -1 });
      if (plan) {
        const { ensurePayLink, amountDue } = require('../utils/payLink');
        const link = await ensurePayLink(plan);
        if (link) payUrl = `https://${link}`;
        amountDueNow = amountDue(plan);
        // For the app's Pay screen and payment reminders on the phone.
        planInfo = {
          next_due_at: plan.next_due_date ? new Date(plan.next_due_date).getTime() : 0,
          installment_amount: Number(plan.installment_amount) || 0,
          balance: Math.round(((Number(plan.remaining_balance) || 0) + (Number(plan.penalty_balance) || 0)) * 100) / 100,
          frequency: plan.frequency || '',
          overdue: plan.status === 'defaulted' || (plan.next_due_date && new Date(plan.next_due_date) < new Date()),
        };
      }
    } catch { /* no pay button this time */ }
  }
  return {
    ...(agent.agentUpdateInfo() || {}),
    pay_url: payUrl,
    amount_due: amountDueNow,
    next_due_at: planInfo.next_due_at || 0,
    installment_amount: planInfo.installment_amount || 0,
    balance: planInfo.balance || 0,
    frequency: planInfo.frequency || '',
    overdue: !!planInfo.overdue,
    frp_accounts: frpAccounts,
    desired_lock_state: device.agent?.desired_lock_state || 'unlocked',
    lock_message: agent.lockMessage('', contact),
    business_name: agent.config.BUSINESS_NAME,
    unlock_contact: contact,
    poll_interval: POLL_INTERVAL_SECONDS,
    // Offline self-lock deadline as epoch millis (0 = no deadline). The phone
    // stores this and locks itself once its own clock passes it, even with no
    // internet.
    paid_until: device.agent?.paid_until ? new Date(device.agent.paid_until).getTime() : 0,
    // Dead-man switch: if the phone (on an active plan) can't check in for this
    // many days, it locks itself — stops a customer from dodging commands by
    // keeping the phone permanently offline. 0 disables it.
    deadman_days: Number(process.env.DEADMAN_DAYS) || 7,
  };
}

/**
 * POST /api/agent/enroll
 * Called once, right after Device Owner provisioning. Body carries the
 * enrollment token (from the provisioning QR) plus device facts.
 */
// One enrollment at a time per phone: an old app could send two at once,
// which created two records for the same phone (same IMEI).
const enrollQueue = new Map();
function onePerPhone(key, fn) {
  const prev = enrollQueue.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  enrollQueue.set(key, run);
  run.finally(() => { if (enrollQueue.get(key) === run) enrollQueue.delete(key); }).catch(() => {});
  return run;
}

const enroll = (req, res) => {
  const key = String(req.body?.device_id || req.body?.imei || Math.random());
  return onePerPhone(key, () => enrollOnce(req, res));
};

const enrollOnce = async (req, res) => {
  try {
    const { enrollment_token, device_id, imei, fcm_token, android_version, app_version, model } = req.body || {};
    if (!enrollment_token || !device_id) {
      return res.status(400).json({ success: false, message: 'enrollment_token and device_id are required.' });
    }

    // Two enrollment paths:
    //  - STOCK: the reusable stock token enrols any phone into the unassigned
    //    inventory pool (creating a Device record keyed by the phone's id).
    //  - PER-SALE: a one-time token already attached to a specific Device.
    const settings = await Settings.getSingleton();
    const isStock = settings.stock_enrollment_token && enrollment_token === settings.stock_enrollment_token;
    // STAFF: the "Staff phone" QR / .bat — a company phone for staff, kept
    // apart from stock and sales.
    const isStaff = !isStock && settings.staff_enrollment_token && enrollment_token === settings.staff_enrollment_token;

    let device;
    if (isStaff) {
      device = await Device.findOne({ 'agent.device_id': device_id });
      if (device && device.kind !== 'staff' && device.assigned_to) {
        return res.status(409).json({ success: false, message: 'This phone is sold to a customer; it cannot become a staff phone.' });
      }
      if (!device && imei) {
        const same = await Device.findOne({ kind: 'staff', imei: String(imei).trim() }).sort({ 'agent.last_heartbeat': -1 });
        const quiet = !same?.agent?.last_heartbeat || !same.agent.enrolled ||
          Date.now() - new Date(same.agent.last_heartbeat).getTime() > 24 * 60 * 60 * 1000;
        if (same && quiet) device = same;
      }
      if (!device) {
        device = new Device({ model: model || 'Android phone', price: 0, imei: imei || undefined, sold_status: 'available', agent: {} });
      }
      device.kind = 'staff';
      device.held_by = null;
      device.held_since = null;
      if (!device.agent) device.agent = {};
      device.agent.wipe_requested_at = null;
      device.agent.wipe_requested_by = null;
      if (device.agent.desired_lock_state !== 'locked') {
        device.agent.desired_lock_state = 'unlocked';
        device.agent.paid_until = null;
        device.lock_status = 'unlocked';
      }
    } else if (isStock) {
      device = await Device.findOne({ 'agent.device_id': device_id });
      // A factory reset gives the phone a new id, but the IMEI is the same:
      // reuse its existing record instead of creating a duplicate.
      if (!device && imei) {
        const same = await Device.findOne({ imei: String(imei).trim(), 'agent.enrolled': true })
          .sort({ assigned_to: -1, 'agent.last_heartbeat': -1 });
        // Only if that record's phone has gone quiet (it's this phone, reset).
        // If it is still checking in, it's ANOTHER phone with the same IMEI:
        // give this one its own record instead of taking over the other's.
        const quiet = !same?.agent?.last_heartbeat || Date.now() - new Date(same.agent.last_heartbeat).getTime() > 24 * 60 * 60 * 1000;
        if (same && quiet) device = same;
        else if (same) logger.warn('[agent] IMEI %s is already used by another active phone (%s) — new record for this one.', imei, same._id);
      }
      if (!device) {
        device = new Device({
          model: model || 'Android phone',
          price: 0,
          imei: imei || undefined,
          sold_status: 'available',
          assigned_to: null,
          agent: {},
        });
      }
    } else {
      device = await Device.findOne({ 'agent.enrollment_token': enrollment_token });
      if (!device) {
        return res.status(404).json({ success: false, message: 'Invalid or expired enrollment token.' });
      }
      if (device.agent?.enrollment_status === 'revoked') {
        return res.status(403).json({ success: false, message: 'This enrollment has been revoked.' });
      }
    }
    if (!device.agent) device.agent = {};

    const device_secret = agent.generateDeviceSecret();
    device.agent.enrolled = true;
    device.agent.enrollment_status = 'enrolled';
    device.agent.device_id = device_id;
    device.agent.device_secret = device_secret;
    device.agent.rejected_at = null;
    device.agent.rekey_until = null;
    if (fcm_token) device.agent.fcm_token = fcm_token;
    if (android_version) device.agent.android_version = android_version;
    if (app_version) device.agent.app_version = app_version;
    if (model) device.agent.model_reported = model;
    if (imei && !device.imei) device.imei = imei;
    device.agent.last_heartbeat = new Date();

    // Until the admin activates a sale for this phone it shows the "Awaiting
    // Activation" first page: stock phones (unassigned) and phones whose sale
    // is still pending. Activation (activatePlan) releases it.
    // An active (deposit-paid) sale on this phone always wins — a newer
    // duplicate sale still awaiting approval must not put it back on hold.
    let awaiting = !isStaff && device.kind !== 'staff' && !device.assigned_to;
    if (!awaiting && !isStaff && device.kind !== 'staff') {
      const activePlan = await InstallmentPlan.exists({ device_id: device._id, status: { $in: ['active', 'defaulted'] } });
      if (!activePlan) {
        const plan = await InstallmentPlan.findOne({ device_id: device._id }).sort({ createdAt: -1 }).lean();
        awaiting = ['pending', 'returned', 'approved'].includes(plan?.status);
      }
    }
    if (awaiting) {
      device.agent.desired_lock_state = 'pending_activation';
      device.agent.paid_until = null;
    }
    await device.save();

    await AuditLog.create({
      action: 'agent_enroll',
      details: { device_id: device._id, agent_device_id: device_id, model: device.model, imei, kind: device.kind || 'stock' },
      ip_address: req.ip,
    }).catch(() => {});

    // Fold any older records of this same phone (same IMEI) into one.
    if (device.imei && device.kind !== 'staff') {
      const kept = await mergeDevicesByImei(device.imei);
      if (kept) device = kept;
    }

    logger.info('[agent] Enrolled device %s (agent id %s)', device._id, device_id);
    const info = await lockInfoFor(device);
    return res.status(200).json({ success: true, device_secret, ...info });
  } catch (error) {
    logger.error('[agent] enroll error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** Shared auth for post-enrollment calls: x-device-id + x-device-secret. */
async function authDevice(req, res) {
  const id = req.headers['x-device-id'];
  const secret = req.headers['x-device-secret'];
  if (!id || !secret) {
    res.status(401).json({ success: false, message: 'Missing device credentials.' });
    return null;
  }
  const device = await Device.findOne({ 'agent.device_id': id });
  if (device && !safeEqual(device.agent?.device_secret, secret)) {
    // The admin pressed "Reconnect phone": take the key this phone has.
    if (device.agent?.rekey_until && new Date(device.agent.rekey_until) > new Date() && String(secret).length >= 16) {
      device.agent.device_secret = String(secret);
      device.agent.rekey_until = null;
      device.agent.rejected_at = null;
      await device.save();
      logger.info('[agent] Phone %s reconnected (record %s) — its key is now the saved one.', String(id).slice(-6), device._id);
      AuditLog.create({ action: 'agent_enroll', details: { event: 'reconnected', device_id: device._id }, ip_address: req.ip }).catch(() => {});
      return device;
    }
    // Remember it, so the customer page can offer "Reconnect phone".
    Device.updateOne({ _id: device._id }, { $set: { 'agent.rejected_at': new Date() } }).catch(() => {});
  }
  if (!device) {
    // Remember it, so the admin can reconnect it from Enroll Stock.
    const b = req.body || {};
    require('../models/UnknownPhone').updateOne(
      { device_id: String(id).slice(0, 100) },
      {
        $set: {
          last_at: new Date(),
          ...(b.imei ? { imei: String(b.imei).slice(0, 30) } : {}),
          ...(b.app_version ? { app_version: String(b.app_version).slice(0, 20) } : {}),
          ...(b.android_version ? { android_version: String(b.android_version).slice(0, 20) } : {}),
          ...(b.lock_state ? { lock_state: String(b.lock_state).slice(0, 20) } : {}),
        },
        $inc: { tries: 1 },
        $setOnInsert: { first_at: new Date() },
      },
      { upsert: true },
    ).catch(() => {});
  }
  if (!device || !safeEqual(device.agent?.device_secret, secret)) {
    // A phone that is online but can't check in shows up here.
    logger.warn('[agent] Rejected check-in from phone %s: %s', String(id).slice(-6),
      device ? `wrong secret (record ${device._id}, ${device.model || ''} ${device.imei || ''})` : 'no phone record with this id');
    res.status(401).json({ success: false, message: 'Invalid device credentials.' });
    return null;
  }
  if (device.agent?.rejected_at) device.agent.rejected_at = null;
  return device;
}

/**
 * POST /api/agent/heartbeat
 * The agent checks in, reports its applied state + fcm token, and receives the
 * desired state back. This is also the poll fallback when FCM is unavailable.
 */
const heartbeat = async (req, res) => {
  try {
    const device = await authDevice(req, res);
    if (!device) return;
    const { fcm_token, lock_state, android_version, app_version, lat, lng, accuracy, loc_at, imei,
      version_code, frp_status, update_error, status } = req.body || {};
    if (Number(version_code) > 0) device.agent.version_code = Number(version_code);
    if (typeof frp_status === 'string') device.agent.frp_status = frp_status.slice(0, 40);
    if (update_error !== undefined) device.agent.update_error = update_error ? String(update_error).slice(0, 200) : null;
    const newImei = imei && !device.imei ? String(imei).trim() : null;
    if (newImei) device.imei = newImei;
    await noteBackOnline(device);
    device.agent.last_heartbeat = new Date();
    try { await noteStatus(device, status); } catch (e) { logger.warn('[agent] status: %s', e.message); }
    // Staff phones: the list of apps (sent when it changes or when asked).
    if (Array.isArray(status?.apps)) {
      const PKG = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
      device.agent.apps = status.apps.slice(0, 200).filter((a) => a && PKG.test(String(a.p || ''))).map((a) => ({
        p: String(a.p).slice(0, 120), l: String(a.l || a.p).slice(0, 40), s: !!a.s, h: !!a.h, k: !!a.k,
      }));
      device.agent.apps_at = new Date();
      device.markModified('agent.apps');
    }
    if (fcm_token && fcm_token !== device.agent.fcm_token) device.agent.fcm_token = fcm_token;
    if (android_version) device.agent.android_version = android_version;
    if (app_version) device.agent.app_version = app_version;
    // Trust the agent's report of what it actually applied.
    if (lock_state === 'locked' || lock_state === 'unlocked') device.lock_status = lock_state;
    if (['pending', 'locked', 'unlocked', 'released', 'release_pending', 'wiping'].includes(lock_state)) {
      device.agent.applied_state = lock_state;
    }

    // Store the phone's location (last-known on the device + a history ping).
    const latN = Number(lat);
    const lngN = Number(lng);
    if (Number.isFinite(latN) && Number.isFinite(lngN) && Math.abs(latN) <= 90 && Math.abs(lngN) <= 180) {
      const at = loc_at ? new Date(Number(loc_at)) : new Date();
      device.agent.location = { lat: latN, lng: lngN, accuracy: Number(accuracy) || null, at };
      LocationPing.create({
        device_id: device._id,
        customer_id: device.assigned_to || null,
        lat: latN, lng: lngN, accuracy: Number(accuracy) || null, at,
      }).catch(() => {});
    }
    await reconcileWithSale(device);
    await device.save();
    // First time this phone reports its IMEI: fold any duplicate records into one.
    let current = device;
    if (newImei && device.kind !== 'staff') {
      const kept = await mergeDevicesByImei(newImei);
      if (kept && String(kept._id) !== String(device._id)) current = kept;
    }
    const info = await lockInfoFor(current);
    return res.status(200).json({ success: true, ...info });
  } catch (error) {
    logger.error('[agent] heartbeat error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/** GET /api/agent/commands — lightweight poll, same auth as heartbeat. */
const commands = async (req, res) => {
  try {
    const device = await authDevice(req, res);
    if (!device) return;
    await noteBackOnline(device);
    device.agent.last_heartbeat = new Date();
    await reconcileWithSale(device);
    await device.save();
    const info = await lockInfoFor(device);
    return res.status(200).json({ success: true, ...info });
  } catch (error) {
    logger.error('[agent] commands error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/agent/ack — the agent confirms it applied a state.
 * Body: { applied_state: 'locked' | 'unlocked' }
 */
const ack = async (req, res) => {
  try {
    const device = await authDevice(req, res);
    if (!device) return;
    const { applied_state } = req.body || {};
    if (applied_state === 'locked' || applied_state === 'unlocked') {
      device.lock_status = applied_state;
      device.agent.applied_state = applied_state;
      device.agent.last_heartbeat = new Date();
      await device.save();
    } else if (applied_state === 'wiping') {
      // A staff phone is erasing itself (remote wipe). Our app goes with it.
      device.lock_status = 'locked';
      device.agent.applied_state = 'wiped';
      device.agent.enrolled = false;
      device.agent.enrollment_status = 'released';
      device.agent.last_heartbeat = new Date();
      await device.save();
      await AuditLog.create({ action: 'staff_phone_wipe', details: { device_id: device._id, model: device.model, imei: device.imei, confirmed: true } }).catch(() => {});
    } else if (applied_state === 'released') {
      // The phone relinquished Device Owner — it's the customer's now.
      device.lock_status = 'unlocked';
      device.agent.applied_state = 'released';
      device.agent.enrolled = false;
      device.agent.enrollment_status = 'released';
      device.agent.last_heartbeat = new Date();
      await device.save();
    }
    return res.status(200).json({ success: true });
  } catch (error) {
    logger.error('[agent] ack error: %s', error.message);
    return res.status(500).json({ success: false, message: 'Server error.' });
  }
};

/**
 * POST /api/agent/event — the phone reports something worth knowing:
 * { type: 'shutdown' | 'admin_disable_attempt', detail, at }.
 * Tamper events are texted to the company numbers.
 */
const deviceEvent = async (req, res) => {
  try {
    const device = await authDevice(req, res);
    if (!device) return;
    const { type, detail, at } = req.body || {};
    const texted = await handleDeviceEvent(device, type, detail, at);
    await device.save();
    logger.info('[agent] event %s from %s%s', type, device.model || device._id, texted ? ' (company texted)' : '');
    return res.status(200).json({ success: true });
  } catch (error) {
    logger.error('[agent] event error: %s', error.message);
    return res.status(500).json({ success: false });
  }
};

/**
 * POST /api/agent/trace — enrollment breadcrumb from a phone during QR setup
 * (before it has a device secret). Only accepted with a valid enrollment token.
 */
const trace = async (req, res) => {
  try {
    const b = req.body || {};
    const token = String(b.enrollment_token || '');
    const settings = await Settings.getSingleton();
    // A phone reports its very first step before it has the QR's token, so a
    // missing token is accepted (rate-limited, auto-deleted); a wrong one isn't.
    const valid = !token || token === settings.stock_enrollment_token || token === settings.staff_enrollment_token ||
      await Device.exists({ 'agent.enrollment_token': token });
    if (!valid) return res.status(403).json({ success: false });
    const AgentTrace = require('../models/AgentTrace');
    await AgentTrace.create({
      stage: String(b.stage || '').slice(0, 60),
      detail: (String(b.detail || '') + (token ? '' : ' (no token yet)')).slice(0, 300),
      model: String(b.model || '').slice(0, 80),
      android_version: String(b.android_version || '').slice(0, 20),
      app_version: String(b.app_version || '').slice(0, 20),
      device_ref: String(b.device_id || '').slice(-6),
    });
    logger.info('[agent] trace %s %s: %s', b.model, b.stage, b.detail || '');
    return res.status(200).json({ success: true });
  } catch (error) {
    logger.error('[agent] trace error: %s', error.message);
    return res.status(500).json({ success: false });
  }
};

module.exports = { enroll, heartbeat, commands, ack, trace, deviceEvent };
