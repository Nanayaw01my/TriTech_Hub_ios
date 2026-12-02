/**
 * Admin edit of a customer's details: saved encrypted, card fingerprint remade,
 * login account kept in step, duplicate card asks first. No database: the
 * models' finds are stubbed and save() runs the real pre-save hooks.
 */
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const mongoose = require('mongoose');
const Customer = require('../models/Customer');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const Blacklist = require('../models/Blacklist');
const { isEncrypted, decrypt } = require('../utils/encryption');
const { cardHash } = require('../utils/idChecks');
const { updateCustomer } = require('../controllers/adminController');

const runPreSave = (doc) => new Promise((resolve, reject) => {
  doc.constructor.schema.s.hooks.execPre('save', doc, [], (e) => (e ? reject(e) : resolve()));
});

const chain = (v) => {
  const q = { select: () => q, populate: () => q, limit: () => q, lean: () => Promise.resolve(v), then: (a, b) => Promise.resolve(v).then(a, b) };
  return q;
};

let customer; let user; let others; let audit;
beforeEach(() => {
  const uid = new mongoose.Types.ObjectId();
  customer = new Customer({
    user_id: uid, full_name: 'Ama Kyei', phone: '0244123456', email: 'acc1@customer.dandorsolar.site',
    ghana_card_id: 'GHA-111111111-1', created_by: new mongoose.Types.ObjectId(),
    guarantor: { full_name: 'Kofi Kyei', phone: '0209999999', ghana_card_id: 'GHA-222222222-2', relationship: 'Brother' },
  });
  customer.save = jest.fn(async function () { await runPreSave(this); return this; });
  user = new User({ _id: uid, name: 'Ama Kyei', email: 'acc1@customer.dandorsolar.site', password: 'x1234', phone: '0244123456', role: 'customer', account_number: 'DD1001' });
  user.save = jest.fn(async function () { return this; });
  others = [];
  audit = null;
  jest.spyOn(Customer, 'findOne').mockImplementation(() => Promise.resolve(customer));
  jest.spyOn(Customer, 'find').mockImplementation(() => chain(others));
  jest.spyOn(User, 'findById').mockImplementation(() => Promise.resolve(user));
  jest.spyOn(User, 'findOne').mockImplementation(() => chain(null));
  jest.spyOn(Blacklist, 'find').mockImplementation(() => chain([]));
  jest.spyOn(AuditLog, 'create').mockImplementation((d) => { audit = d; return Promise.resolve(d); });
});
afterEach(() => jest.restoreAllMocks());

const call = async (body) => {
  const res = { statusCode: 0, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  await updateCustomer({ params: { id: String(customer._id) }, body, user: { _id: new mongoose.Types.ObjectId() }, ip: '1.1.1.1' }, res);
  return res;
};

test('a new phone is saved encrypted and the login account follows', async () => {
  const res = await call({ phone: '0551234567', full_name: 'Ama Kyei Mensah' });
  expect(res.statusCode).toBe(200);
  expect(isEncrypted(customer.phone)).toBe(true);
  expect(decrypt(customer.phone)).toBe('0551234567');
  expect(user.phone).toBe('0551234567');
  expect(user.name).toBe('Ama Kyei Mensah');
  expect(audit.details.changes).toEqual(expect.arrayContaining([{ field: 'phone', from: '0244123456', to: '0551234567' }]));
});

test('a new Ghana Card is encrypted and its fingerprint remade; history shows only the last 4', async () => {
  const res = await call({ ghana_card_id: 'gha-333333333-3' });
  expect(res.statusCode).toBe(200);
  expect(isEncrypted(customer.ghana_card_id)).toBe(true);
  expect(customer.ghana_card_hash).toBe(cardHash('GHA-333333333-3'));
  expect(audit.details.changes[0]).toEqual({ field: 'ghana_card_id', from: '…11-1', to: '…33-3' });
});

test('a bad phone number is refused', async () => {
  const res = await call({ phone: '12345' });
  expect(res.statusCode).toBe(400);
  expect(customer.save).not.toHaveBeenCalled();
});

test('a card already on another customer asks first, then saves when confirmed', async () => {
  others = [{ full_name: 'Yaw Boateng', user_id: { account_number: 'DD1002' } }];
  const first = await call({ ghana_card_id: 'GHA-444444444-4' });
  expect(first.statusCode).toBe(409);
  expect(first.body.needs_confirm).toBe(true);
  expect(customer.save).not.toHaveBeenCalled();
  const second = await call({ ghana_card_id: 'GHA-444444444-4', confirm: true });
  expect(second.statusCode).toBe(200);
});

test('the guarantor cannot have the customer\'s own Ghana Card', async () => {
  const res = await call({ guarantor: { ghana_card_id: 'GHA-111111111-1' } });
  expect(res.statusCode).toBe(400);
});

test('leaving email blank keeps the stand-in address; nothing changed says so', async () => {
  const res = await call({ email: '', full_name: 'Ama Kyei' });
  expect(res.statusCode).toBe(200);
  expect(res.body.message).toBe('Nothing changed.');
});
