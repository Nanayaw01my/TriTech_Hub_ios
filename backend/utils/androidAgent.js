/**
 * Android lock agent engine.
 *
 * Replaces the old iOS SimpleMDM/Lost Mode integration. Each sold Android
 * phone runs the Dan & Dor Solar lock agent as a **Device Owner** app. The
 * backend never talks to a third-party MDM — it stores the *desired* lock
 * state on the Device document and the agent converges to it:
 *
 *   - Instantly, when a Firebase Cloud Messaging (FCM) push can be delivered.
 *   - Otherwise on the agent's next heartbeat/poll (default every ~15 min).
 *
 * FCM is optional: if no Firebase credentials are configured the engine still
 * works (poll-only). This keeps the whole thing runnable before Firebase is
 * set up.
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const logger = require('./logger');

// ── Config (deploy-time) ──────────────────────────────────────────────────
const AGENT_PACKAGE = process.env.AGENT_PACKAGE || 'com.dandorsolar.lockagent';
// MUST match the receiver class actually declared in the agent's
// AndroidManifest.xml (com.dandorsolar.lockagent.LockDeviceAdminReceiver). If
// this names a class the APK doesn't contain, the phone downloads the APK fine
// but reports "Can't use the admin app. It's missing components or corrupted."
const AGENT_RECEIVER =
  process.env.AGENT_RECEIVER || `${AGENT_PACKAGE}/.LockDeviceAdminReceiver`;
const BACKEND_URL =
  process.env.PUBLIC_BACKEND_URL || process.env.APP_BASE_URL || 'https://dandorsolar.site';
// The signed agent APK is served from this app's own /downloads folder by
// default, so no external host is needed. Override AGENT_APK_URL to point
// elsewhere (e.g. a GitHub Release).
const APK_FILENAME = process.env.AGENT_APK_FILENAME || 'dandorsolar-lock-agent.apk';
const AGENT_REPO = process.env.AGENT_GITHUB_REPO || 'Nanayaw01my/TriTech_Hub_ios';
// Download URL for the agent APK, used in the provisioning QR. It MUST serve the
// SAME APK that agent-checksum.txt describes, or the phone reports "missing
// components or corrupted". The bulletproof way: build a raw GitHub URL pinned
// to THIS deployment's own commit SHA (Render exposes it as RENDER_GIT_COMMIT),
// because that commit holds both the APK and its matching checksum. A raw URL
// with a commit SHA has no slash (branch names with slashes break raw) and is
// immutable, so it's cache-safe and never drifts. Falls back to the moving
// "agent-latest" tag when no deploy SHA is available (local/dev).
const DEPLOY_SHA = (
  process.env.RENDER_GIT_COMMIT ||
  process.env.GIT_COMMIT ||
  process.env.SOURCE_VERSION ||
  process.env.COMMIT_SHA ||
  ''
).trim();
function agentApkUrl() {
  if (process.env.AGENT_APK_URL) return process.env.AGENT_APK_URL.trim();
  // Served from this server's own /downloads (the same deploy that holds the
  // matching checksum), so downloads show in our logs. Set AGENT_APK_SOURCE=github
  // to use the commit-pinned GitHub raw URL instead.
  if (process.env.AGENT_APK_SOURCE !== 'github') {
    return `${BACKEND_URL.replace(/\/$/, '')}/downloads/${APK_FILENAME}`;
  }
  const ref = DEPLOY_SHA || 'agent-latest';
  return `https://raw.githubusercontent.com/${AGENT_REPO}/${ref}/backend/downloads/${APK_FILENAME}`;
}
const AGENT_APK_URL = agentApkUrl();
// base64url SHA-256 of the APK's signing certificate. Read from env, else from
// the committed downloads/agent-checksum.txt that the build writes next to the
// APK. Until a checksum is available the provisioning QR is not "ready".
let _checksumCache;
function agentApkChecksum() {
  if (process.env.AGENT_APK_CHECKSUM) return process.env.AGENT_APK_CHECKSUM.trim();
  if (_checksumCache !== undefined) return _checksumCache;
  try {
    const p = path.join(__dirname, '..', 'downloads', 'agent-checksum.txt');
    _checksumCache = fs.existsSync(p) ? fs.readFileSync(p, 'utf8').trim() : '';
  } catch {
    _checksumCache = '';
  }
  return _checksumCache;
}
const BUSINESS_NAME = process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.';
const BUSINESS_PHONE = process.env.BUSINESS_PHONE || '';
// A phone is "online" if it has checked in within this window.
const ONLINE_WINDOW_MS = 20 * 60 * 1000;
// Grace after a missed due date before locking — the same value is used by the
// server's hourly auto-lock (scheduler) and the phone's offline self-lock, so
// online and offline enforcement agree.
// Default 0: the phone locks AT the due date — no grace period. (Read so that
// an explicit OFFLINE_GRACE_HOURS=0 isn't mistaken for "unset".)
const GRACE_HOURS = process.env.OFFLINE_GRACE_HOURS !== undefined && process.env.OFFLINE_GRACE_HOURS !== ''
  ? Math.max(0, Number(process.env.OFFLINE_GRACE_HOURS) || 0)
  : 0;
const OFFLINE_GRACE_MS = GRACE_HOURS * 60 * 60 * 1000;
// A manual admin unlock keeps the phone unlocked offline for this long before
// the deadline failsafe can re-assert (gives a clear override window).
const MANUAL_UNLOCK_MS = (Number(process.env.MANUAL_UNLOCK_DAYS) || 7) * 24 * 60 * 60 * 1000;

/** The offline self-lock deadline for a due date: due date + grace window. */
function computePaidUntil(nextDueDate) {
  if (!nextDueDate) return null;
  return new Date(new Date(nextDueDate).getTime() + OFFLINE_GRACE_MS);
}

// ── Firebase (lazy, optional) ──────────────────────────────────────────────
let _fcm = null;
let _fcmTried = false;
function getFcm() {
  if (_fcmTried) return _fcm;
  _fcmTried = true;
  try {
    const admin = require('firebase-admin');
    let credential;
    if (process.env.FIREBASE_SERVICE_ACCOUNT) {
      credential = admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT));
    } else if (
      process.env.FIREBASE_PROJECT_ID &&
      process.env.FIREBASE_CLIENT_EMAIL &&
      process.env.FIREBASE_PRIVATE_KEY
    ) {
      credential = admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      });
    } else {
      logger.info('[agent] Firebase not configured — lock commands will apply on next poll (no instant push).');
      return null;
    }
    if (!admin.apps.length) admin.initializeApp({ credential });
    _fcm = admin.messaging();
    logger.info('[agent] Firebase Cloud Messaging ready.');
  } catch (err) {
    logger.warn('[agent] Firebase init failed (%s) — falling back to poll-only.', err.message);
    _fcm = null;
  }
  return _fcm;
}

// ── Tokens ─────────────────────────────────────────────────────────────────
const generateEnrollmentToken = () => 'enr_' + crypto.randomBytes(18).toString('hex');
const generateDeviceSecret = () => crypto.randomBytes(32).toString('hex');

// ── Messaging ────────────────────────────────────────────────────────────
/** The text shown on the phone's full-screen lock. */
function lockMessage(extra = '', phone = null) {
  const num = phone || BUSINESS_PHONE;
  const call = num ? ` Call ${num} or ` : ' ';
  return (
    `This device is locked by ${BUSINESS_NAME} due to an overdue installment payment.` +
    `${call}make your payment to unlock it automatically.${extra ? ' ' + extra : ''}`
  );
}

function isOnline(device) {
  const hb = device?.agent?.last_heartbeat;
  return !!hb && Date.now() - new Date(hb).getTime() < ONLINE_WINDOW_MS;
}

/** Push a "sync now" data message to one device. Returns { pushed, reason }. */
async function pushCommand(device) {
  const token = device?.agent?.fcm_token;
  if (!token) return { pushed: false, reason: 'no_fcm_token' };
  const fcm = getFcm();
  if (!fcm) return { pushed: false, reason: 'fcm_not_configured' };
  try {
    await fcm.send({
      token,
      data: {
        command: 'sync',
        desired_lock_state: device.agent.desired_lock_state || 'unlocked',
        ts: String(Date.now()),
      },
      android: { priority: 'high', ttl: 60 * 60 * 1000 },
    });
    return { pushed: true };
  } catch (err) {
    logger.warn('[agent] FCM push failed for device %s: %s', device._id, err.message);
    return { pushed: false, reason: err.code || err.message };
  }
}

// ── Lock / unlock (drop-in for the old SimpleMDM calls) ─────────────────────
/**
 * Queue a lock for a device and try to deliver it instantly.
 * Accepts the Device mongoose document. Returns a plain result object; it does
 * not throw for an offline phone (the command simply waits for the next poll).
 */
async function lockDevice(device, opts = {}) {
  if (!device.agent) device.agent = {};
  device.agent.desired_lock_state = 'locked';
  // Keep the phone locked offline too: deadline is now (already passed).
  device.agent.paid_until = new Date();
  await device.save();
  const { pushed, reason } = await pushCommand(device);
  const online = isOnline(device);
  return {
    ok: true,
    enrolled: !!device.agent.enrolled,
    pushed,
    reason,
    online,
    delivered: pushed || online,
    message: lockMessage(opts.extra),
  };
}

async function unlockDevice(device, opts = {}) {
  if (!device.agent) device.agent = {};
  device.agent.desired_lock_state = 'unlocked';
  // Extend the offline deadline so the phone doesn't immediately re-lock when
  // offline. Callers that know the plan pass opts.paidUntil (next due + grace);
  // a bare manual unlock gets a fixed override window.
  device.agent.paid_until = opts.paidUntil
    ? new Date(opts.paidUntil)
    : new Date(Date.now() + MANUAL_UNLOCK_MS);
  await device.save();
  const { pushed, reason } = await pushCommand(device);
  const online = isOnline(device);
  return {
    ok: true,
    enrolled: !!device.agent.enrolled,
    pushed,
    reason,
    online,
    delivered: pushed || online,
  };
}

/**
 * Set/refresh the phone's offline self-lock deadline without changing the
 * desired lock state. Used on activation and after each payment: while the
 * customer is paid up, the deadline sits in the future; the phone locks itself
 * offline only once it passes. Tries to push the new deadline instantly.
 */
async function setDeadline(device, nextDueDate) {
  if (!device.agent) device.agent = {};
  device.agent.paid_until = computePaidUntil(nextDueDate);
  // Activation lifts the "Awaiting Activation" first page.
  if (['released', 'pending_activation'].includes(device.agent.desired_lock_state)) {
    device.agent.desired_lock_state = 'unlocked';
  }
  await device.save();
  const { pushed, reason } = await pushCommand(device);
  return { ok: true, pushed, reason, online: isOnline(device), paid_until: device.agent.paid_until };
}

/** Tell the phone to relinquish Device Owner and become fully the customer's. */
async function releaseDevice(device) {
  if (!device.agent) device.agent = {};
  device.agent.desired_lock_state = 'released';
  device.agent.paid_until = null; // no more enforcement — phone is the customer's
  await device.save();
  const { pushed, reason } = await pushCommand(device);
  const online = isOnline(device);
  return {
    ok: true,
    enrolled: !!device.agent.enrolled,
    pushed,
    reason,
    online,
    delivered: pushed || online,
  };
}

// ── Provisioning QR payload ────────────────────────────────────────────────
/**
 * Build the Android Device Owner provisioning JSON that a factory-reset phone
 * scans (tap the welcome screen 6 times → camera opens). Installs the agent
 * APK and makes it Device Owner, passing the enrollment token + backend URL
 * through to the app.
 */
function buildProvisioningPayload(enrollmentToken, opts = {}) {
  // Prefer the domain the admin is actually on (passed as opts.baseUrl), so the
  // phone downloads the agent + talks to the backend at a URL that really works,
  // even if PUBLIC_BACKEND_URL isn't set. AGENT_APK_URL env still overrides.
  let base = (opts.baseUrl || BACKEND_URL).replace(/\/+$/, '');
  // Behind Render's proxy the request can look like plain http; Android apps
  // can't use cleartext http, so always hand the phone https (except localhost).
  if (/^http:\/\//i.test(base) && !/localhost|127\.0\.0\.1/.test(base)) base = base.replace(/^http:/i, 'https:');
  const apkUrl = agentApkUrl(); // commit-pinned raw URL written by CI
  return {
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_COMPONENT_NAME': AGENT_RECEIVER,
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_PACKAGE_DOWNLOAD_LOCATION': apkUrl,
    'android.app.extra.PROVISIONING_DEVICE_ADMIN_SIGNATURE_CHECKSUM': agentApkChecksum(),
    'android.app.extra.PROVISIONING_SKIP_ENCRYPTION': true,
    'android.app.extra.PROVISIONING_LEAVE_ALL_SYSTEM_APPS_ENABLED': true,
    'android.app.extra.PROVISIONING_ADMIN_EXTRAS_BUNDLE': {
      enrollment_token: enrollmentToken,
      backend_url: base,
      business_name: BUSINESS_NAME,
      unlock_contact: BUSINESS_PHONE,
      ...(opts.wifiSsid && { wifi_ssid: opts.wifiSsid }),
    },
    ...(opts.wifiSsid && {
      'android.app.extra.PROVISIONING_WIFI_SSID': opts.wifiSsid,
      ...(opts.wifiPassword && { 'android.app.extra.PROVISIONING_WIFI_PASSWORD': opts.wifiPassword }),
    }),
  };
}

// ── Self-update ──────────────────────────────────────────────────────────────
// CI writes the build number + file hash next to the APK. Phones on an older
// build download /downloads/<apk> from this server, check the hash, and install.
let _updateCache;
function agentUpdateInfo() {
  if (_updateCache !== undefined) return _updateCache;
  _updateCache = null;
  try {
    const dir = path.join(__dirname, '..', 'downloads');
    const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8').trim() : '');
    const code = parseInt(read('agent-version.txt'), 10);
    const sha = read('agent-apk-sha256.txt').toLowerCase();
    if (code > 0 && /^[0-9a-f]{64}$/.test(sha)) {
      _updateCache = {
        latest_version_code: code,
        update_url: `${BACKEND_URL.replace(/\/$/, '')}/downloads/${APK_FILENAME}?v=${code}`,
        update_sha256: sha,
      };
    }
  } catch (err) {
    logger.warn('[agent] could not read update info: %s', err.message);
  }
  return _updateCache;
}

/**
 * The Dan & Dor sales app (downloads/dandorsolar-app.apk) that staff phones
 * install automatically: package, download address, version and SHA-256.
 */
let _companion = { mtime: 0, info: null };
function companionAppInfo() {
  try {
    const dir = path.join(__dirname, '..', 'downloads');
    const apk = path.join(dir, 'dandorsolar-app.apk');
    if (!fs.existsSync(apk)) return null;
    const mtime = fs.statSync(apk).mtimeMs;
    if (_companion.mtime === mtime) return _companion.info;
    const ver = fs.existsSync(path.join(dir, 'dandorsolar-app-version.txt')) ? fs.readFileSync(path.join(dir, 'dandorsolar-app-version.txt'), 'utf8').trim() : '';
    const code = parseInt(String(ver).split('.').pop(), 10) || 1;
    const sha = require('crypto').createHash('sha256').update(fs.readFileSync(apk)).digest('hex');
    _companion = { mtime, info: { package: 'com.dandorsolar.app', version_code: code, version: ver || String(code), url: `${BACKEND_URL.replace(/\/$/, '')}/downloads/dandorsolar-app.apk?v=${code}`, sha256: sha } };
    return _companion.info;
  } catch (err) {
    logger.warn('[agent] sales app info unavailable: %s', err.message);
    return null;
  }
}

/** Ask every enrolled phone to check in now (e.g. after FRP accounts change). */
async function pushAll(DeviceModel) {
  const devices = await DeviceModel.find({ 'agent.enrolled': true, 'agent.fcm_token': { $ne: null } })
    .select('agent.fcm_token agent.desired_lock_state');
  let pushed = 0;
  for (const d of devices) {
    const r = await pushCommand(d);
    if (r.pushed) pushed++;
  }
  return { total: devices.length, pushed };
}

function provisioningReady() {
  return !!(agentApkUrl() && agentApkChecksum());
}

module.exports = {
  lockDevice,
  unlockDevice,
  releaseDevice,
  setDeadline,
  computePaidUntil,
  OFFLINE_GRACE_MS,
  pushCommand,
  isOnline,
  lockMessage,
  generateEnrollmentToken,
  generateDeviceSecret,
  buildProvisioningPayload,
  provisioningReady,
  agentUpdateInfo,
  companionAppInfo,
  pushAll,
  ONLINE_WINDOW_MS,
  config: { AGENT_PACKAGE, AGENT_RECEIVER, AGENT_APK_URL, BACKEND_URL, BUSINESS_NAME, BUSINESS_PHONE },
};
