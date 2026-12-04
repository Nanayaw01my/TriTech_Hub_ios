/**
 * Deleting a SmartLock customer: admins only; with devices it needs DELETE
 * typed, then removes devices, plans, payments and codes, and is audit-logged.
 */
process.env.SMARTLOCK_ENABLED = 'true';
process.env.SMARTLOCK_MASTER_KEY = 'ab'.repeat(32);
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));
let mockUser;
jest.mock('../middleware/auth', () => ({
  authenticate: (req, res, next) => { req.user = mockUser; next(); },
  authorize: () => (req, res, next) => next(),
}));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const M = require('../smartlock/models');

const app = express();
app.use(express.json());
app.use('/api/smartlock', require('../smartlock/routes'));

const cid = new mongoose.Types.ObjectId();
const lean = (v) => ({ lean: async () => v, select: () => ({ lean: async () => v }) });
let devices; let deleted; let audits;
beforeEach(() => {
  mockUser = { _id: new mongoose.Types.ObjectId(), role: 'admin' };
  devices = [{ _id: new mongoose.Types.ObjectId(), serial: 'DD-0001' }];
  deleted = {}; audits = [];
  jest.spyOn(M.Member, 'findOne').mockReturnValue(lean(null));
  jest.spyOn(M.Customer, 'findOne').mockReturnValue(lean({ _id: cid, name: 'Test Customer', phone: '0244123456' }));
  jest.spyOn(M.Device, 'find').mockImplementation(() => lean(devices));
  jest.spyOn(M.Payment, 'countDocuments').mockResolvedValue(2);
  jest.spyOn(M.Code, 'countDocuments').mockResolvedValue(3);
  for (const [name, m] of Object.entries({ codes: M.Code, payments: M.Payment, plans: M.Plan, devices: M.Device })) {
    jest.spyOn(m, 'deleteMany').mockImplementation(async () => { deleted[name] = true; return { deletedCount: 1 }; });
  }
  jest.spyOn(M.Customer, 'deleteOne').mockImplementation(async () => { deleted.customer = true; return { deletedCount: 1 }; });
  jest.spyOn(M.Audit, 'create').mockImplementation(async (d) => { audits.push(d); return d; });
});
afterEach(() => jest.restoreAllMocks());

test('staff and collectors cannot delete', async () => {
  mockUser.role = 'collector';
  const r = await request(app).delete(`/api/smartlock/customers/${cid}`).send({ confirm: 'DELETE' });
  expect(r.status).toBe(403);
  expect(deleted.customer).toBeUndefined();
});

test('with devices, it first says what would go and asks for DELETE', async () => {
  const r = await request(app).delete(`/api/smartlock/customers/${cid}`).send({});
  expect(r.status).toBe(409);
  expect(r.body.needs_confirm).toBe(true);
  expect(r.body.message).toMatch(/DD-0001.*2 payment.*3 code/);
  expect(deleted.customer).toBeUndefined();
});

test('with DELETE typed, everything goes and the audit log keeps a record', async () => {
  const r = await request(app).delete(`/api/smartlock/customers/${cid}`).send({ confirm: 'delete' });
  expect(r.status).toBe(200);
  expect(deleted).toEqual({ codes: true, payments: true, plans: true, devices: true, customer: true });
  expect(audits[0]).toMatchObject({ action: 'customer_deleted', details: { name: 'Test Customer', serials: ['DD-0001'], deleted: { devices: 1, payments: 1, codes: 1, plans: 1 } } });
});

test('a customer with no devices is deleted straight away', async () => {
  devices = [];
  const r = await request(app).delete(`/api/smartlock/customers/${cid}`).send({});
  expect(r.status).toBe(200);
  expect(deleted.customer).toBe(true);
});
