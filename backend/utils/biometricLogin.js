/**
 * Fingerprint / face login for staff (DSRs) on the Android app.
 *
 * Turning it on (logged in): the server makes a random key for that phone and
 * keeps only its SHA-256. The app stores the key in the phone's
 * biometric-protected storage. Logging in: the phone's fingerprint/face scan
 * unlocks the key, the app sends it, the server checks it and logs the DSR in.
 *
 * A key stops working when: the password changes, the DSR is deactivated or
 * no longer staff, the DSR turns it off, or an admin turns it off.
 */
const crypto = require('crypto');

const MAX_KEYS = 3; // phones per DSR
const sha = (s) => crypto.createHash('sha256').update(String(s || '')).digest('hex');
const sameHash = (a, b) => {
  const x = Buffer.from(String(a || ''), 'hex');
  const y = Buffer.from(String(b || ''), 'hex');
  return x.length === 32 && x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** A new key for this phone: returns { key_id, secret, record }. */
function newKey(device = '') {
  const key_id = crypto.randomBytes(12).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  return { key_id, secret, record: { key_id, secret_hash: sha(secret), device: String(device || '').slice(0, 80), created_at: new Date() } };
}

/** Keep at most MAX_KEYS (newest), adding this one. */
function withKey(keys = [], record) {
  return [...keys.filter((k) => k.key_id !== record.key_id), record]
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    .slice(-MAX_KEYS);
}

/** Does this key match one of the user's? Returns the matching record or null. */
function match(keys = [], keyId, secret) {
  const k = keys.find((x) => x.key_id === String(keyId || ''));
  return k && sameHash(sha(secret), k.secret_hash) ? k : null;
}

module.exports = { MAX_KEYS, sha, newKey, withKey, match };
