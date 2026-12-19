/**
 * Join link: people apply as DSR / staff, an admin approves (creates the staff
 * account with the password they chose) or rejects.
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/cloudinary', () => ({ uploadBase64: jest.fn(async () => 'https://res.cloudinary.com/x/img.jpg') }));
jest.mock('../utils/accountGenerator', () => ({ generateStaffId: jest.fn(async () => 'Tri042') }));
jest.mock('../utils/sms', () => ({
  formatPhone: jest.requireActual('../utils/sms').formatPhone,
  sendSMS: jest.fn(async () => ({ ok: true })),
}));
jest.mock('../utils/companyAlert', () => ({ sendCompanyAlert: jest.fn(async () => ({})) }));
jest.mock('../utils/androidAgent', () => ({ config: { BACKEND_URL: 'https://dandorsolar.site' } }));
jest.mock('../models/Settings', () => ({ getSingleton: jest.fn() }));
jest.mock('../models/AuditLog', () => ({ create: jest.fn(async () => ({})) }));
jest.mock('../models/User', () => ({
  exists: jest.fn(), create: jest.fn(), updateOne: jest.fn(async () => ({})), distinct: jest.fn(async () => ['Bogoso']),
}));
jest.mock('../models/StaffApplication', () => ({
  findOne: jest.fn(), countDocuments: jest.fn(async () => 0), create: jest.fn(),
  findOneAndUpdate: jest.fn(), updateOne: jest.fn(async () => ({})),
}));

const bcrypt = require('bcryptjs');
const sa = require('../controllers/staffApplicationController');
const StaffApplication = require('../models/StaffApplication');
const User = require('../models/User');
const Settings = require('../models/Settings');
const sms = require('../utils/sms');
const AuditLog = require('../models/AuditLog');

const IMG = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const good = {
  name: 'Kwame  Mensah', email: 'Kwame@Gmail.com ', phone: '024 412 3456', branch: 'bogoso',
  ghana_card_id: 'gha 123456789 0', password: 'secret1', ghana_card_front: IMG, ghana_card_back: IMG, photo: IMG,
};

function mockRes() {
  const res = {};
  res.status = jest.fn(() => res);
  res.json = jest.fn((b) => { res.body = b; return res; });
  return res;
}
const ID = '64b7f0c2a1b2c3d4e5f60718';

beforeEach(() => {
  jest.clearAllMocks();
  Settings.getSingleton.mockResolvedValue({ staff_applications_open: true, save: jest.fn() });
  User.exists.mockResolvedValue(null);
  StaffApplication.findOne.mockReturnValue({ select: () => ({ lean: async () => null }) });
});

test('form is cleaned: name, email, phone, card number, branch', () => {
  const { data, error } = sa._cleanForm(good);
  expect(error).toBeUndefined();
  expect(data).toMatchObject({
    name: 'Kwame Mensah', email: 'kwame@gmail.com', phone: '233244123456', branch: 'Bogoso', ghana_card_id: 'GHA-123456789-0',
  });
  expect(data.card_hash).toMatch(/^[0-9a-f]{64}$/);
});

test.each([
  [{ name: 'Kwame' }, /full name/],
  [{ email: 'nope' }, /email/],
  [{ phone: '12345' }, /phone/],
  [{ ghana_card_id: 'GHA-123' }, /Ghana Card/],
  [{ password: '123' }, /password/],
  [{ photo: null }, /face/],
  [{ ghana_card_back: 'https://evil/x.png' }, /back of your Ghana Card/],
])('form rejects %o', (bad, msg) => {
  expect(sa._cleanForm({ ...good, ...bad }).error).toMatch(msg);
});

test('apply: saves the application with a hashed password and alerts the company', async () => {
  StaffApplication.create.mockImplementation(async (d) => ({ _id: 'a1', ...d }));
  const res = mockRes();
  await sa.submitApplication({ body: good, ip: '1.2.3.4' }, res);
  expect(res.status).toHaveBeenCalledWith(201);
  const saved = StaffApplication.create.mock.calls[0][0];
  expect(saved.password).toBeUndefined();
  expect(await bcrypt.compare('secret1', saved.password_hash)).toBe(true);
  expect(saved.photo).toMatch(/^https:/);
  expect(require('../utils/companyAlert').sendCompanyAlert).toHaveBeenCalled();
});

test('apply: closed link, existing account, already applied, bots', async () => {
  Settings.getSingleton.mockResolvedValueOnce({ staff_applications_open: false });
  let res = mockRes();
  await sa.submitApplication({ body: good }, res);
  expect(res.status).toHaveBeenCalledWith(403);

  User.exists.mockResolvedValueOnce({ _id: 'u' });
  res = mockRes();
  await sa.submitApplication({ body: good }, res);
  expect(res.status).toHaveBeenCalledWith(409);

  StaffApplication.findOne.mockReturnValueOnce({ select: () => ({ lean: async () => ({ _id: 'old' }) }) });
  res = mockRes();
  await sa.submitApplication({ body: good }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.body.message).toMatch(/already applied/);

  res = mockRes();
  await sa.submitApplication({ body: { ...good, website: 'spam.com' } }, res);
  expect(res.status).toHaveBeenCalledWith(201);
  expect(StaffApplication.create).not.toHaveBeenCalled();
});

function claimedApp() {
  const doc = {
    _id: ID,
    password_hash: '$2a$10$abcdefghijklmnopqrstuuJ9o4Q6c5o3x1vS8b0Gq5x1c2d3e4f5g',
    toPlain: () => ({
      _id: ID, name: 'Kwame Mensah', email: 'kwame@gmail.com', phone: '233244123456', branch: 'Bogoso',
      ghana_card_id: 'GHA-123456789-0', ghana_card_front: 'f', ghana_card_back: 'b', photo: 'p',
    }),
  };
  return doc;
}

test('approve: creates the staff account with their own password, texts them', async () => {
  const doc = claimedApp();
  StaffApplication.findOneAndUpdate.mockReturnValue({ select: async () => doc });
  User.create.mockImplementation(async (d) => ({ _id: 'u1', ...d }));
  const res = mockRes();
  await sa.approveApplication({ params: { id: ID }, body: { branch: 'tarkwa' }, user: { _id: 'admin1' }, ip: '1' }, res);

  expect(res.body.success).toBe(true);
  const created = User.create.mock.calls[0][0];
  expect(created).toMatchObject({ role: 'staff', staff_id: 'Tri042', branch: 'Tarkwa', email: 'kwame@gmail.com' });
  expect(created.identity.ghana_card_id).toBe('GHA-123456789-0');
  // The chosen password (already hashed) is written straight in.
  expect(User.updateOne).toHaveBeenCalledWith({ _id: 'u1' }, { $set: { password: doc.password_hash } });
  expect(sms.sendSMS.mock.calls[0][1]).toMatch(/approved.*Staff ID Tri042/);
  expect(AuditLog.create.mock.calls[0][0].action).toBe('staff_application_approved');
});

test('approve twice: the second click is refused', async () => {
  StaffApplication.findOneAndUpdate.mockReturnValue({ select: async () => null });
  const res = mockRes();
  await sa.approveApplication({ params: { id: ID }, body: {}, user: { _id: 'a' } }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(User.create).not.toHaveBeenCalled();
});

test('approve: email taken since applying → put back to waiting', async () => {
  StaffApplication.findOneAndUpdate.mockReturnValue({ select: async () => claimedApp() });
  User.exists.mockResolvedValueOnce({ _id: 'other' });
  const res = mockRes();
  await sa.approveApplication({ params: { id: ID }, body: {}, user: { _id: 'a' } }, res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(StaffApplication.updateOne.mock.calls[0][1].$set.status).toBe('pending');
});

test('reject: texts the reason unless told not to', async () => {
  StaffApplication.findOneAndUpdate.mockResolvedValue(claimedApp());
  let res = mockRes();
  await sa.rejectApplication({ params: { id: ID }, body: { reason: 'Card photo not clear' }, user: { _id: 'a' } }, res);
  expect(res.body.success).toBe(true);
  expect(sms.sendSMS.mock.calls[0][1]).toMatch(/Card photo not clear/);

  sms.sendSMS.mockClear();
  res = mockRes();
  await sa.rejectApplication({ params: { id: ID }, body: { notify: false }, user: { _id: 'a' } }, res);
  expect(sms.sendSMS).not.toHaveBeenCalled();
});

test('bad id → 404', async () => {
  const res = mockRes();
  await sa.rejectApplication({ params: { id: 'x' }, body: {}, user: {} }, res);
  expect(res.status).toHaveBeenCalledWith(404);
});

test('join page has a share preview but stays out of Google', () => {
  const head = require('../utils/seo').seoHead('/join', {});
  expect(head).toContain('noindex');
  expect(head).toContain('og:title');
  expect(require('../utils/seo').sitemapXml()).not.toContain('/join');
});
