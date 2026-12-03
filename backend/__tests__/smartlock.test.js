/**
 * SmartLock: the unlock-code formula (the 5 test vectors the hardware uses),
 * key encryption, counters under two users at once, days suggested from a
 * payment, and the paid-off / unused-code guards. No database: model calls
 * are stubbed with an in-memory store that updates atomically like MongoDB.
 */
process.env.SMARTLOCK_MASTER_KEY = 'ab'.repeat(32);
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const mongoose = require('mongoose');
const { makeCode, formatCode } = require('../smartlock/codes');
const keys = require('../smartlock/keys');
const M = require('../smartlock/models');
const S = require('../smartlock/service');

const KEY = '00112233445566778899aabbccddeeff';

describe('unlock code formula', () => {
  test.each([
    [1, 'D', 30, '519017276'],
    [2, 'D', 7, '076528875'],
    [3, 'M', 5, '811286683'],
    [4, 'L', 0, '822819086'],
    [5, 'F', 0, '539281228'],
  ])('DD-0001|%i|%s|%i -> %s', (counter, type, value, want) => {
    expect(makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter, type, value })).toBe(want);
  });
  test('shown in groups of three', () => expect(formatCode('519017276')).toBe('519 017 276'));
  test('values out of range are refused', () => {
    expect(() => makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter: 1, type: 'D', value: 366 })).toThrow();
    expect(() => makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter: 1, type: 'M', value: 61 })).toThrow();
    expect(() => makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter: 0, type: 'D', value: 1 })).toThrow();
    expect(() => makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter: 1, type: 'L', value: 1 })).toThrow();
  });
});

describe('device keys', () => {
  test('16 random bytes, encrypted at rest, opened only with the master key', () => {
    const k = keys.newKeyHex();
    expect(k).toMatch(/^[0-9a-f]{32}$/);
    const sealed = keys.seal(k);
    expect(sealed).not.toContain(k);
    expect(keys.open(sealed)).toBe(k);
    const keep = process.env.SMARTLOCK_MASTER_KEY;
    process.env.SMARTLOCK_MASTER_KEY = 'cd'.repeat(32);
    expect(() => keys.open(sealed)).toThrow(/not the one/);
    process.env.SMARTLOCK_MASTER_KEY = '';
    expect(() => keys.seal(k)).toThrow(/SMARTLOCK_MASTER_KEY/);
    process.env.SMARTLOCK_MASTER_KEY = keep;
  });
});

describe('codes and payments', () => {
  let device; let codes; let payments;
  const tick = () => new Promise((r) => setTimeout(r, Math.random() * 5));
  beforeEach(() => {
    device = { _id: new mongoose.Types.ObjectId(), serial: 'DD-0001', customer_id: new mongoose.Types.ObjectId(), code_counter: 0, confirmed_counter: 0, paid_until: null, paid_off: false, secret_key_encrypted: keys.seal(KEY) };
    codes = []; payments = [];
    jest.spyOn(M.Device, 'findById').mockImplementation(() => {
      const q = { session: () => q, lean: async () => { await tick(); return { ...device }; } };
      q.then = (a, b) => Promise.resolve({ ...device }).then(a, b);
      return q;
    });
    // Atomic like MongoDB's $inc: read-modify-write in one step.
    jest.spyOn(M.Device, 'findOneAndUpdate').mockImplementation((f, u) => ({
      select: async () => { await tick(); device.code_counter += u.$inc.code_counter; return { ...device, toObject() { return { ...device }; } }; },
    }));
    jest.spyOn(M.Device, 'updateOne').mockImplementation(async (f, u) => { Object.assign(device, u.$set); });
    jest.spyOn(M.Code, 'create').mockImplementation(async ([doc]) => {
      if (codes.some((c) => c.counter === doc.counter)) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      const c = { ...doc, _id: new mongoose.Types.ObjectId(), created_at: new Date(), toObject() { return { ...this }; } };
      codes.push(c); return [c];
    });
    jest.spyOn(M.Payment, 'create').mockImplementation(async ([doc]) => { const p = { ...doc, _id: new mongoose.Types.ObjectId(), toObject() { return { ...this }; } }; payments.push(p); return [p]; });
    jest.spyOn(M.Plan, 'findOne').mockReturnValue({ lean: async () => ({ total_price: 1500, deposit: 300, installment_amount: 250, period_days: 30, installments: 5 }) });
    jest.spyOn(M.Payment, 'aggregate').mockImplementation(() => ({ session: async () => [{ s: payments.reduce((a, p) => a + p.amount, 0) }] }));
  });
  afterEach(() => jest.restoreAllMocks());

  test('two staff at the same moment get different counters, each code matching its counter', async () => {
    const user = { _id: new mongoose.Types.ObjectId() };
    const [a, b] = await Promise.all([
      S.issueCode(null, { deviceId: device._id, type: 'D', value: 30, userId: user._id }),
      S.issueCode(null, { deviceId: device._id, type: 'D', value: 7, userId: user._id }),
    ]);
    expect(new Set([a.code.counter, b.code.counter])).toEqual(new Set([1, 2]));
    for (const c of codes) expect(c.code).toBe(makeCode({ deviceId: 'DD-0001', keyHex: KEY, counter: c.counter, type: c.type, value: c.value }));
    expect(device.code_counter).toBe(2);
  });

  test('a payment suggests days from the plan and makes payment + code together', async () => {
    expect(S.suggestDays(250, { installment_amount: 250, period_days: 30 })).toBe(30);
    expect(S.suggestDays(100, { installment_amount: 250, period_days: 30 })).toBe(12);
    expect(S.suggestDays(1, { installment_amount: 250, period_days: 30 })).toBe(1);
    expect(S.suggestDays(99999, { installment_amount: 250, period_days: 30 })).toBe(365);
    const out = await S.recordPayment(device._id, { amount: 250, method: 'mtn_momo', reference: 'TX1' }, { _id: new mongoose.Types.ObjectId() });
    expect(out.payment.amount).toBe(250);
    expect(out.code.type).toBe('D');
    expect(out.code.value).toBe(30);
    expect(String(out.code.payment_id)).toBe(String(out.payment._id));
    expect(new Date(device.paid_until).getTime()).toBeGreaterThan(Date.now() + 29 * S.DAY);
  });

  test('a PAID OFF code only on the payment that clears the balance', async () => {
    const user = { _id: new mongoose.Types.ObjectId() };
    await expect(S.recordPayment(device._id, { amount: 250, method: 'cash', paid_off: true }, user)).rejects.toThrow(/still owed/);
    payments.push({ amount: 1250 });
    const out = await S.recordPayment(device._id, { amount: 250, method: 'cash', paid_off: true }, user);
    expect(out.code.type).toBe('F');
    expect(device.paid_off).toBe(true);
    await expect(S.recordPayment(device._id, { amount: 10, method: 'cash' }, user)).rejects.toThrow(/already paid off/);
  });

  test('bad input is refused', async () => {
    const user = { _id: new mongoose.Types.ObjectId() };
    await expect(S.recordPayment(device._id, { amount: 0, method: 'cash' }, user)).rejects.toThrow(/amount/);
    await expect(S.recordPayment(device._id, { amount: 50, method: 'gold' }, user)).rejects.toThrow(/how they paid/);
    await expect(S.recordPayment(device._id, { amount: 50, method: 'cash', days: 400 }, user)).rejects.toThrow(/1 to 365/);
    await expect(S.specialCode(device._id, { type: 'M', value: 90, reason: 'workshop test' }, user)).rejects.toThrow(/1 to 60/);
    await expect(S.specialCode(device._id, { type: 'L', reason: '' }, user)).rejects.toThrow(/reason/);
  });

  test('10 unconfirmed codes: a new one needs "I understand"', async () => {
    device.code_counter = 10;
    await expect(S.issueCode(null, { deviceId: device._id, type: 'D', value: 1 })).rejects.toMatchObject({ needs_ack: true });
    const ok = await S.issueCode(null, { deviceId: device._id, type: 'D', value: 1, ackUnused: true });
    expect(ok.code.counter).toBe(11);
  });

  test('status from the estimate', () => {
    expect(S.deviceStatus({ code_counter: 0 })).toBe('NOT_ACTIVATED');
    expect(S.deviceStatus({ code_counter: 1, paid_until: new Date(Date.now() + S.DAY) })).toBe('ACTIVE');
    expect(S.deviceStatus({ code_counter: 1, paid_until: new Date(Date.now() - S.DAY) })).toBe('EXPIRED');
    expect(S.deviceStatus({ code_counter: 5, paid_off: true })).toBe('PAID_OFF');
  });
});

test('one code per (device, counter) is also enforced by a unique index', () => {
  const idx = M.Code.schema.indexes().find(([fields]) => fields.device_id === 1 && fields.counter === 1);
  expect(idx?.[1]?.unique).toBe(true);
});
