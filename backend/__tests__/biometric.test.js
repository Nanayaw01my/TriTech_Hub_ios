/**
 * Fingerprint / face login for staff: a key per phone (only its hash kept),
 * login with it, refused for wrong keys, non-staff and disabled accounts,
 * switched off by a password change or by an admin.
 */
process.env.JWT_SECRET = 'test-secret';
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), http: jest.fn() }));
let mockUser;
jest.mock('../middleware/auth', () => ({ authenticate: (req, res, next) => { req.user = mockUser; next(); }, authorize: () => (req, res, next) => next() }));

const express = require('express');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AuditLog = require('../models/AuditLog');
const BIO = require('../utils/biometricLogin');
const ctl = require('../controllers/biometricController');

const app = express();
app.use(express.json());
app.post('/enroll', (req, res, next) => { req.user = mockUser; next(); }, ctl.enroll);
app.post('/login', ctl.login);
app.delete('/admin/staff/:id/biometric', (req, res, next) => { req.user = { _id: 'admin' }; next(); }, ctl.adminClear);

let saved; let dbUser;
beforeEach(() => {
  jest.restoreAllMocks();
  saved = [];
  const id = new mongoose.Types.ObjectId();
  mockUser = { _id: id, role: 'staff' };
  dbUser = new User({ _id: id, name: 'Kwame Mensah', email: 'k@x.com', password: 'secret1', role: 'staff', staff_id: 'Tri042', is_active: true });
  dbUser.biometric_keys = [];
  jest.spyOn(AuditLog, 'create').mockResolvedValue({});
  jest.spyOn(User, 'findById').mockReturnValue({ select: async () => dbUser });
  jest.spyOn(User, 'findOne').mockImplementation((q) => ({
    select: async () => (q['biometric_keys.key_id'] ? (dbUser.biometric_keys.some((k) => k.key_id === q['biometric_keys.key_id']) ? dbUser : null) : (String(q._id) === String(dbUser._id) && dbUser.role === q.role ? dbUser : null)),
  }));
  jest.spyOn(User, 'updateOne').mockImplementation(async (q, u) => {
    if (u.$set?.biometric_keys) { dbUser.biometric_keys = u.$set.biometric_keys; saved.push(u.$set.biometric_keys); }
    return { modifiedCount: 1 };
  });
});

test('enroll gives a key once; only its hash is stored', async () => {
  const r = await request(app).post('/enroll').send({ device: 'TECNO KI5' });
  expect(r.status).toBe(201);
  const { key_id, secret } = r.body.data;
  expect(key_id).toMatch(/^[0-9a-f]{24}$/);
  expect(dbUser.biometric_keys[0]).toMatchObject({ key_id, secret_hash: BIO.sha(secret), device: 'TECNO KI5' });
  expect(JSON.stringify(dbUser.biometric_keys)).not.toContain(secret);
});

test('only staff can turn it on', async () => {
  mockUser = { _id: dbUser._id, role: 'admin' };
  expect((await request(app).post('/enroll').send({})).status).toBe(403);
});

test('at most 3 phones (the oldest goes)', () => {
  let keys = [];
  for (let i = 0; i < 4; i += 1) keys = BIO.withKey(keys, { ...BIO.newKey(`p${i}`).record, created_at: new Date(Date.now() + i) });
  expect(keys.map((k) => k.device)).toEqual(['p1', 'p2', 'p3']);
});

test('login with the key gives a normal staff token; wrong key is refused and tells the app to forget it', async () => {
  const { key_id, secret } = (await request(app).post('/enroll').send({})).body.data;
  const ok = await request(app).post('/login').send({ key_id, secret });
  expect(ok.status).toBe(200);
  expect(ok.body.data.user).toMatchObject({ role: 'staff', staff_id: 'Tri042' });
  expect(jwt.verify(ok.body.data.token, 'test-secret').id).toBe(String(dbUser._id));
  const bad = await request(app).post('/login').send({ key_id, secret: `${secret}x` });
  expect(bad.status).toBe(401);
  expect(bad.body.code).toBe('bio_invalid');
});

test('deactivated staff, or no longer staff: refused', async () => {
  const { key_id, secret } = (await request(app).post('/enroll').send({})).body.data;
  dbUser.is_active = false;
  expect((await request(app).post('/login').send({ key_id, secret })).status).toBe(403);
  dbUser.is_active = true; dbUser.role = 'customer';
  expect((await request(app).post('/login').send({ key_id, secret })).status).toBe(401);
});

test('a new password switches it off on every phone', async () => {
  const u = new User({ name: 'A B', email: 'a@b.co', password: 'old-pass', role: 'staff' });
  u.isNew = false;
  u.biometric_keys = [BIO.newKey('x').record];
  u.password = 'new-pass';
  // run the pre-save hooks without a database
  await new Promise((resolve, reject) => User.schema.s.hooks.execPre('save', u, [], (e) => (e ? reject(e) : resolve())));
  expect(u.biometric_keys).toHaveLength(0);
});

test('admin can turn it off for a DSR', async () => {
  await request(app).post('/enroll').send({});
  const r = await request(app).delete(`/admin/staff/${dbUser._id}/biometric`);
  expect(r.body.message).toMatch(/turned off for Kwame Mensah \(1 phone\)/);
  expect(dbUser.biometric_keys).toHaveLength(0);
});
