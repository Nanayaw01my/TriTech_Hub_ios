/**
 * SmartLock module switches. The module is off unless SMARTLOCK_ENABLED is
 * "true" (or "1"); every SmartLock route then answers 404 and nothing runs.
 */
const enabled = () => /^(1|true|yes|on)$/i.test(String(process.env.SMARTLOCK_ENABLED || '').trim());

/**
 * The master key that encrypts every device's secret key (AES-256-GCM).
 * 64 hex characters, from the environment only. No default: without it the
 * module will not create devices or generate codes.
 */
function masterKey() {
  const k = String(process.env.SMARTLOCK_MASTER_KEY || '').trim();
  return /^[0-9a-fA-F]{64}$/.test(k) ? Buffer.from(k, 'hex') : null;
}

module.exports = { enabled, masterKey };
