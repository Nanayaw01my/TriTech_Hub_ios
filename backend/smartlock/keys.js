/**
 * Device secret keys: 16 random bytes (32 hex), encrypted at rest with
 * AES-256-GCM under SMARTLOCK_MASTER_KEY. Stored as "v1:<iv>:<tag>:<data>"
 * (base64). Never logged.
 */
const crypto = require('crypto');
const { masterKey } = require('./config');

class KeyError extends Error {}

const need = () => {
  const k = masterKey();
  if (!k) throw new KeyError('SmartLock is not set up: SMARTLOCK_MASTER_KEY (64 hex characters) is missing on the server.');
  return k;
};

const newKeyHex = () => crypto.randomBytes(16).toString('hex');

function seal(keyHex) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', need(), iv);
  const data = Buffer.concat([c.update(Buffer.from(keyHex, 'hex')), c.final()]);
  return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${data.toString('base64')}`;
}

function open(sealed) {
  const [v, iv, tag, data] = String(sealed || '').split(':');
  if (v !== 'v1' || !iv || !tag || !data) throw new KeyError('This device key is damaged.');
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', need(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('hex');
  } catch (e) {
    if (e instanceof KeyError) throw e;
    throw new KeyError('Could not open the device key: SMARTLOCK_MASTER_KEY is not the one it was made with.');
  }
}

module.exports = { newKeyHex, seal, open, KeyError, ready: () => !!masterKey() };
