/**
 * Dan & Dor Tracker, phases 3–5: alerts (what triggers, told once, SMS rules),
 * subscriptions (months, grace, Paystack, idempotent), and the customer login
 * (PIN, lockout, token, paid-only map).
 */
process.env.TRACKER_ENABLED = 'true';
process.env.JWT_SECRET = 'test-secret';
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));
jest.mock('../utils/androidAgent', () => ({ config: { BACKEND_URL: 'https://dandorsolar.site' } }));
jest.mock('../utils/sms', () => ({ sendSMS: jest.fn(async () => ({ ok: true })), formatPhone: (p) => p }));
jest.mock('../utils/companyAlert', () => ({ sendCompanyAlert: jest.fn(async () => ({})) }));
jest.mock('../utils/paystack', () => ({
  initializePayment: jest.fn(async () => ({ status: true, data: { authorization_url: 'https://checkout.paystack.com/x' } })),
  verifyPayment: jest.fn(),
}));
jest.mock('../middleware/auth', () => ({ authenticate: (req, res, next) => next(), authorize: () => (req, res, next) => next() }));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const A = require('../tracker/alerts');
const B = require('../tracker/billing');
const S = require('../tracker/service');
const { Tracker, Alert, Payment, TSettings, Point } = require('../tracker/models');
const sms = require('../utils/sms');
const company = require('../utils/companyAlert');

const NOW = Date.parse('2026-12-20T12:00:00Z');
const SETTINGS = { grace_days: 3, power_low_v: 9, sms_per_day: 2, company_copy: true, plans: [{ months: 1, price: 30, label: '1 month' }, { months: 3, price: 80, label: '' }] };
const pt = (secAgo, lat, lng, spd = 0, hdop = 1) => ({ t: new Date(NOW - secAgo * 1000), lat, lng, spd, hdop });
const tracker = (extra = {}) => ({
  _id: new mongoose.Types.ObjectId(), tracker_id: 'DDT0001', label: 'Kofi bike', status: 'active',
  owner: { name: 'Kofi', phone: '0244123456', pin_v: 1 }, alerts: { sms: true, power: true, offline: true, guard: true, area: true, overspeed: false, speed_limit: 80 },
  guard: {}, area: {}, alert_state: { last: {} }, last: { lat: 5.5, lng: -2.0 }, paid_until: new Date(Math.max(NOW, Date.now()) + 10 * 86400000), ...extra,
});

afterEach(() => jest.restoreAllMocks());

describe('alerts: what triggers', () => {
  test('power cut once, then power back (not texted)', () => {
    const t = tracker();
    let r = A.evaluate(t, { health: { ext_v: 4.2 }, settings: SETTINGS, now: NOW });
    expect(r.alerts.map((a) => [a.type, a.sms])).toEqual([['power_cut', true]]);
    expect(r.set['alert_state.power_low']).toBe(true);
    t.alert_state.power_low = true;
    expect(A.evaluate(t, { health: { ext_v: 3.9 }, settings: SETTINGS, now: NOW }).alerts).toHaveLength(0);
    r = A.evaluate(t, { health: { ext_v: 12.5 }, settings: SETTINGS, now: NOW });
    expect(r.alerts.map((a) => [a.type, a.sms])).toEqual([['power_back', false]]);
  });

  test('the board\'s own power flag counts as a cut', () => {
    expect(A.evaluate(tracker(), { flag: 'power', settings: SETTINGS, now: NOW }).alerts[0].type).toBe('power_cut');
  });

  test('Guard: moving more than 150 m trips it once; small GPS drift does not', () => {
    const t = tracker({ guard: { on: true, lat: 5.5, lng: -2.0, tripped_at: null } });
    expect(A.evaluate(t, { points: [pt(60, 5.5005, -2.0)], settings: SETTINGS, now: NOW }).alerts).toHaveLength(0); // ~55 m
    const r = A.evaluate(t, { points: [pt(30, 5.5005, -2.0), pt(10, 5.503, -2.0)], settings: SETTINGS, now: NOW }); // ~330 m
    expect(r.alerts[0].type).toBe('guard');
    expect(r.alerts[0].message).toMatch(/moving/);
    expect(r.set['guard.tripped_at']).toBeInstanceOf(Date);
    t.guard.tripped_at = new Date(NOW);
    expect(A.evaluate(t, { points: [pt(5, 5.51, -2.0)], settings: SETTINGS, now: NOW }).alerts).toHaveLength(0);
  });

  test('safe area: leaving is texted, coming back is logged', () => {
    const t = tracker({ area: { on: true, lat: 5.5, lng: -2.0, radius_m: 500, outside: false } });
    const r = A.evaluate(t, { points: [pt(90, 5.501, -2.0), pt(60, 5.51, -2.0), pt(30, 5.5001, -2.0)], settings: SETTINGS, now: NOW });
    expect(r.alerts.map((a) => [a.type, a.sms])).toEqual([['left_area', true], ['entered_area', false]]);
    expect(r.set['area.outside']).toBeUndefined(); // ended inside, as it started
  });

  test('overspeed only when switched on, and at most every 30 minutes', () => {
    const pts = [pt(20, 5.5, -2.0, 95), pt(10, 5.51, -2.0, 110)];
    expect(A.evaluate(tracker(), { points: pts, settings: SETTINGS, now: NOW }).alerts).toHaveLength(0);
    const t = tracker({ alerts: { overspeed: true, speed_limit: 90 } });
    const r = A.evaluate(t, { points: pts, settings: SETTINGS, now: NOW });
    expect(r.alerts[0].message).toMatch(/110 km\/h/);
    t.alert_state.last.overspeed = new Date(NOW - 10 * 60000);
    expect(A.evaluate(t, { points: pts, settings: SETTINGS, now: NOW }).alerts).toHaveLength(0);
  });

  test('a report after an offline alert says it is back', () => {
    const r = A.evaluate(tracker({ alert_state: { offline_sent: true, last: {} } }), { settings: SETTINGS, now: NOW });
    expect(r.alerts[0].type).toBe('back_online');
    expect(r.set['alert_state.offline_sent']).toBe(false);
  });
});

describe('alerts: who gets an SMS', () => {
  let created;
  beforeEach(() => {
    sms.sendSMS.mockClear(); company.sendCompanyAlert.mockClear();
    created = [];
    jest.spyOn(Alert, 'create').mockImplementation(async (d) => { created.push(d); return d; });
    jest.spyOn(Tracker, 'updateOne').mockResolvedValue({});
  });

  test('texts the owner (decrypted phone) and copies the company for power cuts', async () => {
    const t = tracker({ owner: { name: 'Kofi', phone: S.lockPhone('0244123456') } });
    await A.deliver(t, [{ type: 'power_cut', message: 'Power cut.', sms: true }], SETTINGS, NOW);
    expect(sms.sendSMS).toHaveBeenCalledWith('0244123456', expect.stringMatching(/^Dan & Dor Tracker: Power cut\. See it: dandorsolar\.site\/track/));
    expect(company.sendCompanyAlert).toHaveBeenCalled();
    expect(created[0].sms_sent).toBe(true);
  });

  test('no SMS when the subscription has ended (alert still saved)', async () => {
    const t = tracker({ paid_until: new Date(NOW - 10 * 86400000) });
    await A.deliver(t, [{ type: 'guard', message: 'Moved.', sms: true }], SETTINGS, NOW);
    expect(sms.sendSMS).not.toHaveBeenCalled();
    expect(company.sendCompanyAlert).not.toHaveBeenCalled();
    expect(created[0].sms_note).toBe('Subscription ended');
  });

  test('daily SMS limit per tracker', async () => {
    const t = tracker({ alert_state: { sms_day: '2026-12-20', sms_count: 2, last: {} } });
    await A.deliver(t, [{ type: 'left_area', message: 'Left.', sms: true }], SETTINGS, NOW);
    expect(sms.sendSMS).not.toHaveBeenCalled();
    expect(created[0].sms_note).toMatch(/limit/);
  });

  test('owner switched that alert off', async () => {
    const t = tracker({ alerts: { sms: true, area: false } });
    await A.deliver(t, [{ type: 'left_area', message: 'Left.', sms: true }], SETTINGS, NOW);
    expect(sms.sendSMS).not.toHaveBeenCalled();
  });

  test('offline check: told once (claimed atomically)', async () => {
    const t = tracker({ last_seen_at: new Date(NOW - 3600e3), send_every_s: 60 });
    jest.spyOn(TSettings, 'get').mockResolvedValue(SETTINGS);
    jest.spyOn(Tracker, 'find').mockReturnValue({ limit: async () => [t, t] });
    let claimed = 0;
    Tracker.updateOne.mockImplementation(async (q) => (q['alert_state.offline_sent'] ? (claimed += 1, { modifiedCount: claimed === 1 ? 1 : 0 }) : {}));
    expect(await A.checkOffline(NOW)).toBe(1);
    expect(created.map((c) => c.type)).toEqual(['offline']);
  });
});

describe('subscriptions', () => {
  test('months add to the end date; a short month is handled', () => {
    expect(B.addMonths(new Date('2026-01-31T10:00:00Z'), 1).toISOString().slice(0, 10)).toBe('2026-02-28');
    expect(B.addMonths(new Date('2026-12-20T00:00:00Z'), 3).toISOString().slice(0, 10)).toBe('2027-03-20');
  });

  test('status: active, grace, expired, none', () => {
    const at = (days) => ({ paid_until: new Date(NOW + days * 86400000) });
    expect(B.subInfo(at(5), SETTINGS, NOW).status).toBe('active');
    expect(B.subInfo(at(-2), SETTINGS, NOW)).toMatchObject({ status: 'grace', active: true });
    expect(B.subInfo(at(-4), SETTINGS, NOW)).toMatchObject({ status: 'expired', active: false });
    expect(B.subInfo({}, SETTINGS, NOW).status).toBe('none');
  });

  test('payment extends from the current end, or from today if it had ended; same reference twice is ignored', async () => {
    const id = new mongoose.Types.ObjectId();
    const end = new Date(Date.now() + 10 * 86400000);
    jest.spyOn(Tracker, 'findById').mockResolvedValue({ _id: id, tracker_id: 'DDT0001', paid_until: end });
    const refs = new Set();
    jest.spyOn(Payment, 'create').mockImplementation(async (d) => {
      if (refs.has(d.reference)) throw Object.assign(new Error('dup'), { code: 11000 });
      refs.add(d.reference); return { _id: new mongoose.Types.ObjectId(), ...d };
    });
    jest.spyOn(Payment, 'updateOne').mockResolvedValue({});
    const upd = jest.spyOn(Tracker, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const r = await B.extend(id, { months: 1, amount: 30, method: 'cash', reference: 'R1' });
    expect(+r.paid_until).toBe(+B.addMonths(end, 1));
    expect(upd.mock.calls[0][0]).toEqual({ _id: id, paid_until: end });
    expect((await B.extend(id, { months: 1, amount: 30, method: 'cash', reference: 'R1' })).duplicate).toBe(true);
  });

  test('Paystack: full price adds the months; less than the price adds none', async () => {
    const spy = jest.spyOn(B, 'extend');
    jest.spyOn(Tracker, 'findById').mockResolvedValue({ _id: 'x', tracker_id: 'DDT0001', paid_until: null });
    jest.spyOn(Payment, 'create').mockImplementation(async (d) => ({ _id: 'p', ...d }));
    jest.spyOn(Payment, 'updateOne').mockResolvedValue({});
    jest.spyOn(Tracker, 'updateOne').mockResolvedValue({ modifiedCount: 1 });
    const meta = { type: 'tracker_subscription', tracker: 'x', tracker_id: 'DDT0001', months: 3, price: 80, plan_label: '3 months' };
    let r = await B.applyPaystack({ reference: 'TRK-1', amount: 8000, metadata: meta });
    expect(r.ok).toBe(true);
    expect(Payment.create.mock.calls[0][0]).toMatchObject({ months: 3, amount: 80, method: 'paystack' });
    r = await B.applyPaystack({ reference: 'TRK-2', amount: 5000, metadata: meta });
    expect(r.ok).toBe(false);
    expect(Payment.create.mock.calls[1][0].months).toBe(0);
    spy.mockRestore();
  });
});

describe('customer login (/track)', () => {
  const app = express();
  app.use(express.json());
  app.use('/api/tracker', require('../tracker/routes'));
  let doc;
  beforeEach(async () => {
    doc = tracker({ owner: { name: 'Kofi', phone: '0244123456', pin_v: 2, pin_hash: await bcrypt.hash('482913', 4), pin_fails: 0 } });
    jest.spyOn(Tracker, 'findOne').mockReturnValue({ select: async () => doc });
    jest.spyOn(Tracker, 'findById').mockImplementation(() => {
      const p = Promise.resolve({ ...doc, toObject: () => ({ ...doc }) });
      p.select = async () => doc;
      return p;
    });
    jest.spyOn(Tracker, 'updateOne').mockResolvedValue({});
    jest.spyOn(TSettings, 'get').mockResolvedValue(SETTINGS);
  });
  const login = (pin) => request(app).post('/api/tracker/owner/login').send({ tracker_id: 'ddt0001', pin });

  test('right PIN gives a token that opens their tracker (and nothing on the staff API)', async () => {
    const r = await login('482913');
    expect(r.status).toBe(200);
    const token = r.body.data.token;
    expect(() => jwt.verify(token, process.env.JWT_SECRET)).toThrow(); // own secret
    const me = await request(app).get('/api/tracker/owner/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.data).toMatchObject({ tracker_id: 'DDT0001', label: 'Kofi bike' });
    expect(me.body.data.subscription.status).toBe('active');
    expect(JSON.stringify(me.body)).not.toMatch(/pin_hash|key_hash/);
  });

  test('wrong PIN 5 times locks it for 30 minutes', async () => {
    for (let i = 0; i < 4; i += 1) {
      expect((await login('000000')).status).toBe(401);
      doc.owner.pin_fails = i + 1;
    }
    await login('000000');
    const lock = Tracker.updateOne.mock.calls.at(-1)[1].$set['owner.pin_locked_until'];
    expect(lock).toBeInstanceOf(Date);
    doc.owner.pin_locked_until = lock;
    expect((await login('482913')).status).toBe(429);
  });

  test('a new PIN logs out old sessions', async () => {
    const token = (await login('482913')).body.data.token;
    doc.owner.pin_v = 3;
    const r = await request(app).get('/api/tracker/owner/me').set('Authorization', `Bearer ${token}`);
    expect(r.status).toBe(401);
    expect(r.body.relogin).toBe(true);
  });

  test('subscription ended: can log in and pay, but no map or route', async () => {
    doc.paid_until = new Date(Date.now() - 30 * 86400000);
    const token = (await login('482913')).body.data.token;
    const me = await request(app).get('/api/tracker/owner/me').set('Authorization', `Bearer ${token}`);
    expect(me.body.data.last).toBeNull();
    expect(me.body.data.subscription.status).toBe('expired');
    const pts = await request(app).get('/api/tracker/owner/points').set('Authorization', `Bearer ${token}`);
    expect(pts.status).toBe(402);
    jest.spyOn(Point, 'find');
    const pay = await request(app).post('/api/tracker/owner/pay').set('Authorization', `Bearer ${token}`).send({ plan: 1 });
    expect(pay.body.data.authorization_url).toMatch(/paystack/);
    const init = require('../utils/paystack').initializePayment.mock.calls.at(-1)[0];
    expect(init).toMatchObject({ amount: 80, metadata: { type: 'tracker_subscription', months: 3, tracker_id: 'DDT0001' } });
    expect(init.callback_url).toMatch(/^https:\/\/dandorsolar\.site\/track\?reference=TRK-/);
  });
});
