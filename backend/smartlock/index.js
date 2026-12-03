/**
 * SmartLock start-up: migrations and the nightly backup. Nothing runs when
 * SMARTLOCK_ENABLED is off.
 */
const cron = require('node-cron');
const logger = require('../utils/logger');
const { enabled, masterKey } = require('./config');

async function backupNow() {
  const M = require('./models');
  const zlib = require('zlib');
  const dump = { made_at: new Date().toISOString(), note: 'SmartLock backup. Device keys stay encrypted: they need the same SMARTLOCK_MASTER_KEY.' };
  for (const [name, m] of Object.entries({ customers: M.Customer, devices: M.Device, plans: M.Plan, payments: M.Payment, codes: M.Code, members: M.Member, meta: M.Meta })) {
    dump[name] = await (name === 'devices' ? m.find().select('+secret_key_encrypted') : m.find()).lean();
  }
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(dump)));
  const Settings = require('../models/Settings');
  const s = await Settings.getSingleton().catch(() => null);
  const to = s?.ceo_report_email || process.env.ADMIN_EMAIL || process.env.MAIL_FROM;
  const { send, emailConfigured } = require('../utils/email');
  if (!to || !emailConfigured()) { logger.warn('[smartlock] backup made but not emailed: no email set up.'); return { emailed: false, bytes: gz.length }; }
  const day = new Date().toISOString().slice(0, 10);
  await send({
    to, toName: 'CEO', subject: `SmartLock backup ${day}`,
    attachments: [{ filename: `smartlock-backup-${day}.json.gz`, content: gz }],
    html: `<p>SmartLock daily backup: ${dump.devices.length} devices, ${dump.payments.length} payments, ${dump.codes.length} codes.</p><p>Keep these emails. The device keys inside are encrypted and only open with the server's SMARTLOCK_MASTER_KEY, so keep that key written down safely too.</p>`,
    text: `SmartLock daily backup: ${dump.devices.length} devices, ${dump.payments.length} payments, ${dump.codes.length} codes. Keep this email.`,
  });
  return { emailed: true, bytes: gz.length };
}

async function startSmartlock() {
  if (!enabled()) return;
  if (!masterKey()) logger.warn('[smartlock] SMARTLOCK_ENABLED is on but SMARTLOCK_MASTER_KEY is missing: devices and codes are blocked until it is set.');
  await require('./migrations').runMigrations().catch((e) => logger.error('[smartlock] migrations failed: %s', e.message));
  // 02:30 Accra (UTC) every night.
  cron.schedule('30 2 * * *', () => backupNow().then((r) => logger.info('[smartlock] backup %s (%d bytes)', r.emailed ? 'emailed' : 'made', r.bytes)).catch((e) => logger.error('[smartlock] backup failed: %s', e.message)));
  logger.info('[smartlock] module on.');
}

module.exports = { startSmartlock, backupNow };
