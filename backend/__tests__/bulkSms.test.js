/**
 * Bulk SMS: who gets it (once per number, status filters, staff), SMS
 * counting, {name}, background sending (sent / failed / stopped), and the
 * admin endpoint's checks.
 */
process.env.BULK_SMS_GAP_MS = '0';
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));
jest.mock('../utils/sms', () => {
  const actual = jest.requireActual('../utils/sms');
  return { formatPhone: actual.formatPhone, sendSMS: jest.fn(async () => ({ ok: true })), getArkeselBalance: jest.fn(async () => 50) };
});

const mongoose = require('mongoose');
const B = require('../utils/bulkSms');
const sms = require('../utils/sms');
const SmsBroadcast = require('../models/SmsBroadcast');

const data = {
  customers: [
    { _id: 'c1', full_name: 'AMA kyei', phone: '0244123456', guarantor: { full_name: 'Kofi Kyei', phone: '0209999999' } },
    { _id: 'c2', full_name: 'Kofi Kyei', phone: '+233 20 999 9999', guarantor: { full_name: 'Yaw Boateng', phone: '0551112222' } },
    { _id: 'c3', full_name: 'Esi Done', phone: '0277000000', guarantor: {} },
  ],
  plans: [
    { customer_id: 'c1', status: 'active', createdAt: '2026-01-01' },
    { customer_id: 'c2', status: 'defaulted', createdAt: '2026-01-01' },
    { customer_id: 'c3', status: 'completed', createdAt: '2026-01-01' },
  ],
  productSales: [{ sale_no: 'PS-1', status: 'active', customer: { name: 'Abena Owusu', phone: '0541234567' } }],
  staff: [{ name: 'Wassah Mensah', phone: '0244123456' }, { name: 'Nana', phone: '12' }, { name: 'Akua', phone: '0501231234' }],
};
const pick = (list) => list.map((r) => `${r.n}:${r.p}:${r.r}`).sort();

describe('who gets it', () => {
  test('customers + guarantors + staff: once per number, all roles kept, bad numbers skipped', () => {
    const list = B.buildRecipients(data, { customers: true, guarantors: true, staff: true });
    expect(pick(list)).toEqual([
      'Abena:233541234567:Customer',
      'Akua:233501231234:Staff',
      'Ama:233244123456:Customer + Staff',
      'Esi:233277000000:Customer',
      'Kofi:233209999999:Guarantor + Customer',
      'Yaw:233551112222:Guarantor',
    ].sort());
  });

  test('overdue only: just the overdue customer and their guarantor', () => {
    expect(pick(B.buildRecipients(data, { customers: true, guarantors: true, status: 'overdue' })))
      .toEqual(['Kofi:233209999999:Customer', 'Yaw:233551112222:Guarantor']);
  });

  test('still paying: active and overdue, not finished', () => {
    const names = B.buildRecipients(data, { customers: true, status: 'paying' }).map((r) => r.n).sort();
    expect(names).toEqual(['Abena', 'Ama', 'Kofi']);
  });

  test('staff only', () => {
    expect(B.buildRecipients(data, { staff: true }).map((r) => r.n).sort()).toEqual(['Akua', 'Wassah']);
  });
});

describe('message', () => {
  test('{name} becomes the first name', () => {
    expect(B.render('Merry Christmas {name}! { NAME }', { n: 'Ama' })).toBe('Merry Christmas Ama! Ama');
    expect(B.render('Hi {name}', { n: '' })).toBe('Hi Customer');
  });

  test('SMS count: 160 plain, 153 per part after; emoji cuts it to 70/67', () => {
    expect(B.smsParts('a'.repeat(160))).toMatchObject({ parts: 1, unicode: false });
    expect(B.smsParts('a'.repeat(161)).parts).toBe(2);
    expect(B.smsParts('a'.repeat(307)).parts).toBe(3);
    expect(B.smsParts(`Merry Christmas 🎄${'a'.repeat(60)}`)).toMatchObject({ unicode: true, parts: 2 });
    expect(B.smsParts('Price {5} €').length).toBe(14); // { } € count double
  });

  test('units counted on the longest name', () => {
    const t = B.longestText('Hi {name}', [{ n: 'Al' }, { n: 'Christabel' }]);
    expect(t).toBe('Hi Christabel');
  });
});

describe('sending', () => {
  let doc; let updates;
  const recipients = () => [{ p: '233244123456', n: 'Ama', s: 'pending' }, { p: '233209999999', n: 'Kofi', s: 'pending' }, { p: '233551112222', n: 'Yaw', s: 'sent' }];
  beforeEach(() => {
    sms.sendSMS.mockReset();
    doc = { _id: new mongoose.Types.ObjectId(), status: 'sending', message: 'Hi {name}', recipients: recipients() };
    updates = [];
    jest.spyOn(SmsBroadcast, 'findById').mockImplementation(() => {
      const p = Promise.resolve(doc);
      p.select = () => ({ lean: async () => ({ status: doc.status, sent: 1, failed: 1, total: 3 }) });
      return p;
    });
    jest.spyOn(SmsBroadcast, 'updateOne').mockImplementation(async (q, u) => { updates.push(u); return {}; });
  });
  afterEach(() => jest.restoreAllMocks());

  test('texts the pending ones with their name, marks sent / failed, then done', async () => {
    sms.sendSMS.mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
    await B.run(doc._id);
    expect(sms.sendSMS.mock.calls).toEqual([['233244123456', 'Hi Ama'], ['233209999999', 'Hi Kofi']]);
    expect(updates[0]).toEqual({ $set: { 'recipients.0.s': 'sent' }, $inc: { sent: 1 } });
    expect(updates[1]).toEqual({ $set: { 'recipients.1.s': 'failed' }, $inc: { failed: 1 } });
    expect(updates[2].$set.status).toBe('done');
  });

  test('stopped by the admin: nothing is sent', async () => {
    doc.status = 'cancelled';
    await B.run(doc._id);
    expect(sms.sendSMS).not.toHaveBeenCalled();
  });
});

describe('admin endpoint checks', () => {
  const ctl = require('../controllers/bulkSmsController');
  const res = () => { const r = {}; r.status = jest.fn(() => r); r.json = jest.fn((b) => { r.body = b; return r; }); return r; };
  afterEach(() => jest.restoreAllMocks());

  test('needs SEND typed, someone picked, and no other bulk SMS running', async () => {
    let r = res();
    await ctl.send({ body: { customers: true, message: 'Hello there' }, user: { _id: 'a' } }, r);
    expect(r.body.message).toMatch(/Type SEND/);
    r = res();
    await ctl.send({ body: { message: 'Hello there', confirm: 'send' }, user: { _id: 'a' } }, r);
    expect(r.body.message).toMatch(/Pick who/);
    jest.spyOn(SmsBroadcast, 'exists').mockResolvedValue({ _id: 'x' });
    r = res();
    await ctl.send({ body: { customers: true, message: 'Hello there', confirm: 'SEND' }, user: { _id: 'a' } }, r);
    expect(r.status).toHaveBeenCalledWith(409);
  });

  test('preview: counts, SMS units and credit', async () => {
    jest.spyOn(B, 'loadAudience').mockResolvedValue(B.buildRecipients(data, { customers: true, guarantors: true }));
    const r = res();
    await ctl.preview({ body: { customers: true, guarantors: true, message: 'Merry Christmas {name}!' } }, r);
    expect(r.body.data).toMatchObject({ total: 5, parts: 1, credits_needed: 5, balance: 50, counts: { customers: 4, guarantors: 2, staff: 0 } });
    expect(r.body.data.example).toMatch(/^Merry Christmas \w+!$/);
    expect(r.body.data.sample[0].phone).toMatch(/^0\d\d•••\d{4}$/); // numbers masked
  });
});
