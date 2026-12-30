/**
 * Correcting a wrong phone price: what was paid is kept, the balance and the
 * amount per payment are worked out again, the lock follows, and the customer
 * can be texted.
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/sms', () => ({ sendSMS: jest.fn(async () => ({ ok: true })), formatPhone: (p) => p }));
jest.mock('../utils/androidAgent', () => ({ setDeadline: jest.fn(async () => ({})), unlockDevice: jest.fn(async () => ({})), computePaidUntil: () => null }));

const mongoose = require('mongoose');
const InstallmentPlan = require('../models/InstallmentPlan');
const Device = require('../models/Device');
const AuditLog = require('../models/AuditLog');
const Customer = require('../models/Customer');
const sms = require('../utils/sms');
const { changePrice } = require('../utils/planAdjust');

const DAY = 86400000;
function makePlan(over = {}) {
  // Weekly, 17 payments, price 2,000, deposit 300 → 100 per week; 3 weeks paid.
  const start = Date.now() - 25 * DAY;
  const schedule = Array.from({ length: 17 }, (_, i) => ({ due_date: new Date(start + (i + 1) * 7 * DAY), amount: 100, paid: i < 3, payment_id: null }));
  const p = new InstallmentPlan({
    customer_id: new mongoose.Types.ObjectId(), device_id: new mongoose.Types.ObjectId(), created_by: new mongoose.Types.ObjectId(),
    total_price: 2000, down_payment: 300, remaining_balance: 1400, installment_amount: 100, frequency: 'weekly',
    total_payments: 17, payments_made: 3, start_date: new Date(start), next_due_date: schedule[3].due_date, end_date: schedule[16].due_date,
    status: 'active', down_payment_paid: true, schedule, ...over,
  });
  p.save = jest.fn(async function save() { return this; });
  return p;
}

let plan; let audit;
beforeEach(() => {
  jest.restoreAllMocks();
  sms.sendSMS.mockClear();
  plan = makePlan();
  audit = [];
  jest.spyOn(InstallmentPlan, 'findById').mockImplementation(async () => plan);
  jest.spyOn(Device, 'findById').mockResolvedValue(null);
  jest.spyOn(Device, 'updateOne').mockResolvedValue({});
  jest.spyOn(AuditLog, 'create').mockImplementation(async (d) => { audit.push(d); return d; });
  jest.spyOn(Customer, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ full_name: 'Ama Kyei', phone: '0244123456' }) }) });
});

test('lower price: paid amount kept, new balance and weekly amount', async () => {
  const r = await changePrice({ planId: plan._id, totalPrice: 1700, reason: 'Wrong price typed', user: { _id: 'a' } });
  // Paid in installments: 1,700 - 1,400 = 300. New financed 1,700 - 300 = 1,400 → balance 1,100, 1400/17 = 82.36
  expect(plan.total_price).toBe(1700);
  expect(plan.remaining_balance).toBe(1100);
  expect(plan.installment_amount).toBe(82.36);
  expect(plan.schedule.every((s) => s.amount === 82.36)).toBe(true);
  expect(plan.payments_made).toBe(3); // 300 / 82.36 = 3.6 → 3 full payments
  expect(plan.save).toHaveBeenCalled();
  expect(Device.updateOne).toHaveBeenCalledWith({ _id: plan.device_id }, { $set: { price: 1700 } });
  expect(audit[0]).toMatchObject({ action: 'plan_price_changed', details: { reason: 'Wrong price typed', from: { total_price: 2000 }, to: { total_price: 1700 } } });
  expect(sms.sendSMS.mock.calls[0][1]).toMatch(/^Hello Ama, we have corrected your phone price to GHS 1,700\. Your balance is now GHS 1,100, paid GHS 82\.36 per week/);
  expect(r.message).toMatch(/Price changed to GHS 1,700/);
});

test('preview changes nothing', async () => {
  const r = await changePrice({ planId: plan._id, totalPrice: 2600, dryRun: true });
  expect(r.after).toMatchObject({ total_price: 2600, remaining_balance: 2000, installment_amount: 135.3, paid_off: 300 });
  expect(plan.save).not.toHaveBeenCalled();
  expect(audit).toHaveLength(0);
  expect(sms.sendSMS).not.toHaveBeenCalled();
});

test('higher price can put the customer behind (preview says so)', async () => {
  const r = await changePrice({ planId: plan._id, totalPrice: 3000, dryRun: true });
  // 2,700 financed / 17 = 158.83 a week; 300 paid covers only 1 week → next due was weeks ago.
  expect(r.after.payments_made).toBe(1);
  expect(r.after.behind).toBe(true);
});

test('deposit can change only while it is not paid', async () => {
  await expect(changePrice({ planId: plan._id, totalPrice: 2000, downPayment: 500, reason: 'x x x' })).rejects.toThrow(/already paid/);
  plan = makePlan({ status: 'approved', down_payment_paid: false, remaining_balance: 1700, payments_made: 0 });
  const r = await changePrice({ planId: plan._id, totalPrice: 1800, downPayment: 200, reason: 'Wrong price', user: { _id: 'a' } });
  expect(plan).toMatchObject({ total_price: 1800, down_payment: 200, remaining_balance: 1600 });
  expect(sms.sendSMS.mock.calls[0][1]).toMatch(/deposit GHS 200, then GHS 94\.12 per week/);
  expect(r.message).toMatch(/1,800/);
});

test('refused: price below what is already paid, finished plans, no reason, same price', async () => {
  await expect(changePrice({ planId: plan._id, totalPrice: 550, reason: 'xxx' })).rejects.toThrow(/already paid GHS 300/);
  await expect(changePrice({ planId: plan._id, totalPrice: 1900 })).rejects.toThrow(/reason/);
  await expect(changePrice({ planId: plan._id, totalPrice: 2000, reason: 'xxx' })).rejects.toThrow(/same/);
  plan = makePlan({ status: 'completed' });
  await expect(changePrice({ planId: plan._id, totalPrice: 1900, reason: 'xxx' })).rejects.toThrow(/completed/);
});
