/**
 * Per-app switches on a staff phone: the list the phone reported, each app's
 * switch, and the rules saved for the phone. No database (finds are stubbed).
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/androidAgent', () => ({ pushCommand: jest.fn(async () => true) }));

const mongoose = require('mongoose');
const Device = require('../models/Device');
const Settings = require('../models/Settings');
const AuditLog = require('../models/AuditLog');
const agent = require('../utils/androidAgent');
const { getPhoneApps, setPhoneApp } = require('../controllers/staffPhonesController');

const apps = [
  { p: 'com.whatsapp', l: 'WhatsApp', s: false, h: true, k: false },
  { p: 'com.android.calculator2', l: 'Calculator', s: true, h: true, k: false },
  { p: 'com.android.launcher3', l: 'Home', s: true, h: false, k: true },
];
let phone;
beforeEach(() => {
  phone = { _id: new mongoose.Types.ObjectId(), kind: 'staff', model: 'OB-627', agent: { apps, apps_at: new Date() }, staff_app_rules: { allow: [], block: ['com.old.game'] } };
  phone.save = jest.fn(async () => phone);
  phone.markModified = jest.fn();
  jest.spyOn(Device, 'findOne').mockImplementation(() => {
    const q = Promise.resolve(phone);
    q.select = () => ({ lean: () => Promise.resolve(phone) });
    return q;
  });
  jest.spyOn(Settings, 'getSingleton').mockResolvedValue({ staff_apps: { restrict: true } });
  jest.spyOn(AuditLog, 'create').mockResolvedValue({});
});
afterEach(() => jest.restoreAllMocks());

const call = async (fn, body) => {
  const res = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await fn({ params: { id: String(phone._id) }, body, user: { _id: 'admin' }, ip: '1.1.1.1' }, res);
  return res;
};

test('the list shows every reported app with its switch, plus switched apps no longer on the phone', async () => {
  const res = await call(getPhoneApps);
  const list = res.body.data.apps;
  expect(list.map((a) => a.package)).toEqual(['com.whatsapp', 'com.android.calculator2', 'com.android.launcher3', 'com.old.game']);
  expect(list[0]).toMatchObject({ name: 'WhatsApp', hidden: true, rule: 'default' });
  expect(list[3]).toMatchObject({ rule: 'block', missing: true });
  expect(res.body.data.restrict).toBe(true);
});

test('switching an app on saves it for this phone and tells the phone', async () => {
  const res = await call(setPhoneApp, { package: 'com.whatsapp', rule: 'allow' });
  expect(res.statusCode).toBe(200);
  expect(phone.staff_app_rules.allow).toEqual(['com.whatsapp']);
  expect(agent.pushCommand).toHaveBeenCalled();
});

test('switching off moves it from allow to block; default clears it', async () => {
  phone.staff_app_rules.allow = ['com.android.calculator2'];
  await call(setPhoneApp, { package: 'com.android.calculator2', rule: 'block' });
  expect(phone.staff_app_rules.allow).toEqual([]);
  expect(phone.staff_app_rules.block).toEqual(['com.old.game', 'com.android.calculator2']);
  await call(setPhoneApp, { package: 'com.android.calculator2', rule: 'default' });
  expect(phone.staff_app_rules.block).toEqual(['com.old.game']);
});

test('an app the phone needs cannot be switched off; junk is refused', async () => {
  expect((await call(setPhoneApp, { package: 'com.android.launcher3', rule: 'block' })).statusCode).toBe(400);
  expect((await call(setPhoneApp, { package: 'not a package', rule: 'block' })).statusCode).toBe(400);
  expect((await call(setPhoneApp, { package: 'com.whatsapp', rule: 'maybe' })).statusCode).toBe(400);
  expect(phone.save).not.toHaveBeenCalled();
});
