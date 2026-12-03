/**
 * SmartLock migrations. MongoDB has no schema files, so each migration is a
 * numbered step run once at start-up (only when SMARTLOCK_ENABLED is on) and
 * recorded in smartlock_meta { _id: 'migrations', applied: [...] }.
 *
 * Add a new step at the end of STEPS; never edit or reorder applied ones.
 */
const logger = require('../../utils/logger');
const M = require('../models');

const STEPS = [
  {
    id: '001_create_collections',
    run: async () => {
      for (const m of [M.Customer, M.Device, M.Plan, M.Payment, M.Code, M.Audit, M.Member, M.Meta]) {
        await m.createCollection().catch((e) => { if (e.codeName !== 'NamespaceExists') throw e; });
        await m.syncIndexes();
      }
      await M.Meta.updateOne({ _id: 'device_serial' }, { $setOnInsert: { seq: 0 } }, { upsert: true });
    },
  },
];

async function runMigrations() {
  const done = new Set(((await M.Meta.findById('migrations').lean()) || {}).applied || []);
  for (const step of STEPS) {
    if (done.has(step.id)) continue;
    await step.run();
    await M.Meta.updateOne({ _id: 'migrations' }, { $addToSet: { applied: step.id } }, { upsert: true });
    logger.info('[smartlock] migration %s applied', step.id);
  }
}

module.exports = { runMigrations, STEPS };
