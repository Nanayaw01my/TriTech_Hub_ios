/**
 * SmartLock unlock codes: the office side of the formula the controller
 * (ESP32) checks. Must stay exactly as it is, or devices reject the codes.
 *
 *   message = deviceId + "|" + counter + "|" + type + "|" + value   (ASCII)
 *   hash    = HMAC-SHA256(key, message)
 *   number  = first 4 bytes of hash, unsigned 32-bit big-endian
 *   code    = number mod 1,000,000,000, as 9 digits with leading zeros
 *
 * Types: D = add days (1-365), M = add minutes (1-60, tests), L = lock now (0),
 * F = paid off (0).
 */
const crypto = require('crypto');

const TYPES = { D: [1, 365], M: [1, 60], L: [0, 0], F: [0, 0] };

class CodeError extends Error {}

function checkInput({ deviceId, keyHex, counter, type, value }) {
  if (typeof deviceId !== 'string' || !/^[\x21-\x7e]{1,32}$/.test(deviceId) || deviceId.includes('|')) throw new CodeError('Bad device id.');
  if (!/^[0-9a-fA-F]{32}$/.test(String(keyHex || ''))) throw new CodeError('The device key must be 32 hex characters.');
  if (!Number.isInteger(counter) || counter < 1) throw new CodeError('The counter must be a whole number from 1.');
  if (!TYPES[type]) throw new CodeError('The code type must be D, M, L or F.');
  const [min, max] = TYPES[type];
  if (!Number.isInteger(value) || value < min || value > max) throw new CodeError(`A ${type} code takes a value from ${min} to ${max}.`);
}

/** The 9-digit code (string, leading zeros kept). */
function makeCode({ deviceId, keyHex, counter, type, value }) {
  checkInput({ deviceId, keyHex, counter, type, value });
  const message = `${deviceId}|${counter}|${type}|${value}`;
  const hash = crypto.createHmac('sha256', Buffer.from(keyHex, 'hex')).update(message, 'ascii').digest();
  return String(hash.readUInt32BE(0) % 1000000000).padStart(9, '0');
}

/** "519017276" -> "519 017 276" */
const formatCode = (code) => String(code || '').replace(/^(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3');

module.exports = { makeCode, formatCode, checkInput, CodeError, TYPES };
