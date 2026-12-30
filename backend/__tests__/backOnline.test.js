/**
 * "Back online" is texted once, even when the phone sends several check-ins
 * at the same moment (the database flag can only be cleared by one of them).
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/companyAlert', () => ({ sendCompanyAlert: jest.fn(async () => 1) }));
let mockAlertsOn = true;
jest.mock('../models/Settings', () => ({ getSingleton: jest.fn(async () => ({ silent_phone_alerts: mockAlertsOn })) }));

const mongoose = require('mongoose');
const Device = require('../models/Device');
const { sendCompanyAlert } = require('../utils/companyAlert');
const { noteBackOnline, checkSilentPhones } = require('../utils/tamperWatch');
const InstallmentPlan = require('../models/InstallmentPlan');

afterEach(() => { jest.restoreAllMocks(); sendCompanyAlert.mockClear(); mockAlertsOn = true; });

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

test('paused in Settings: back online clears the flag but sends no text', async () => {
  mockAlertsOn = false;
  const set = jest.spyOn(Device, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
  const d = { _id: new mongoose.Types.ObjectId(), kind: 'staff', agent: { silent_alert_at: new Date(), last_heartbeat: new Date() } };
  await noteBackOnline(d);
  expect(set).toHaveBeenCalled();
  expect(d.agent.silent_alert_at).toBe(null);
  expect(sendCompanyAlert).not.toHaveBeenCalled();
});

test('paused in Settings: silent phones are noted but no "not checked in" text', async () => {
  mockAlertsOn = false;
  const realNow = Date.now;
  Date.now = () => realNow() + 2 * 3600e3; // past the first hour after start-up
  try {
    jest.spyOn(InstallmentPlan, 'find').mockReturnValue({ select: () => ({ lean: async () => [] }) });
    const save = jest.fn();
    const dev = { _id: new mongoose.Types.ObjectId(), kind: 'staff', agent: { last_heartbeat: new Date(0), silent_alert_at: null }, save };
    jest.spyOn(Device, 'find').mockReturnValue({ setOptions: async () => [dev] });
    const upd = jest.spyOn(Device, 'updateOne').mockResolvedValue({});
    expect(await checkSilentPhones()).toBe(0);
    expect(sendCompanyAlert).not.toHaveBeenCalled();
    expect(upd.mock.calls[0][1].$set['agent.silent_alert_at']).toBeInstanceOf(Date);
  } finally { Date.now = realNow; }
});
