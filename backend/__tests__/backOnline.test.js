/**
 * "Back online" is texted once, even when the phone sends several check-ins
 * at the same moment (the database flag can only be cleared by one of them).
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/companyAlert', () => ({ sendCompanyAlert: jest.fn(async () => 1) }));

const mongoose = require('mongoose');
const Device = require('../models/Device');
const { sendCompanyAlert } = require('../utils/companyAlert');
const { noteBackOnline } = require('../utils/tamperWatch');

test('four check-ins at once: one text', async () => {
  let flag = new Date(); // in the "database"
  jest.spyOn(Device, 'updateOne').mockImplementation(async (filter) => {
    await new Promise((r) => setTimeout(r, Math.random() * 5));
    if (filter['agent.silent_alert_at'] && flag) { flag = null; return { modifiedCount: 1 }; }
    return { modifiedCount: 0 };
  });
  const id = new mongoose.Types.ObjectId();
  // Each request loaded its own copy of the phone, all still marked silent.
  const copies = [1, 2, 3, 4].map(() => ({ _id: id, kind: 'staff', model: 'TECNO KN4', agent: { silent_alert_at: new Date(), last_heartbeat: new Date() } }));
  await Promise.all(copies.map((d) => noteBackOnline(d)));
  expect(sendCompanyAlert).toHaveBeenCalledTimes(1);
  for (const d of copies) expect(d.agent.silent_alert_at).toBe(null);
});
