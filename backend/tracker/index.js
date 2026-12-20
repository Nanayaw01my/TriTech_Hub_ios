/**
 * Dan & Dor Tracker start-up: the 5-minute offline check and the daily
 * subscription reminders. Nothing runs when TRACKER_ENABLED is off.
 */
const cron = require('node-cron');
const logger = require('../utils/logger');
const { enabled } = require('./config');

async function startTracker() {
  if (!enabled()) return;
  const { checkOffline } = require('./alerts');
  const { sendReminders } = require('./billing');
  cron.schedule('*/5 * * * *', () => checkOffline()
    .then((n) => { if (n) logger.info('[tracker] %d offline alert(s).', n); })
    .catch((e) => logger.error('[tracker] offline check: %s', e.message)));
  // 10:07 Accra (UTC) every day.
  cron.schedule('7 10 * * *', () => sendReminders()
    .then((n) => logger.info('[tracker] %d subscription reminder(s) sent.', n))
    .catch((e) => logger.error('[tracker] reminders: %s', e.message)));
  if (!String(process.env.TOMTOM_API_KEY || '').trim()) logger.warn('[tracker] TOMTOM_API_KEY is not set: maps use OpenStreetMap instead.');
  logger.info('[tracker] module on.');
}

module.exports = { startTracker };
