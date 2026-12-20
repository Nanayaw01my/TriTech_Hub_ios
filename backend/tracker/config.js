/**
 * Dan & Dor Tracker switches (GPS trackers sold to customers).
 *
 * The module is off unless TRACKER_ENABLED is "true" (or "1"); every tracker
 * route then answers 404 and nothing runs.
 *
 *   TRACKER_ENABLED          true / false
 *   TRACKER_HISTORY_DAYS     how long route points are kept (default 60)
 *   TRACKER_OFFLINE_MINUTES  no report for this long = "Offline" (default 25;
 *                            a parked board reports every 10 minutes)
 */
const enabled = () => /^(1|true|yes|on)$/i.test(String(process.env.TRACKER_ENABLED || '').trim());
const num = (v, d, min, max) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d;
};
const historyDays = () => num(process.env.TRACKER_HISTORY_DAYS, 60, 1, 730);
const offlineMinutes = () => num(process.env.TRACKER_OFFLINE_MINUTES, 25, 2, 24 * 60);

module.exports = { enabled, historyDays, offlineMinutes };
