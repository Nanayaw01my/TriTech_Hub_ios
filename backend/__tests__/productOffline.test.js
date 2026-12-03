/**
 * Product sales made on a DSR's phone: discounts within the company limit,
 * a sale sent twice is saved once, an offline sale whose stock has gone is
 * still saved (flagged), and a payment sent twice counts once. No database:
 * the models' calls are stubbed.
 */
jest.mock('../utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../utils/sms', () => ({ sendSMS: jest.fn(async () => ({ ok: true })), formatPhone: (p) => { const d = String(p || '').replace(/\D/g, ''); return d.length === 10 && d.startsWith('0') ? `233${d.slice(1)}` : d; } }));

const mongoose = require('mongoose');
const Product = require('../models/Product');
const ProductStock = require('../models/ProductStock');
const StockMove = require('../models/StockMove');
const ProductSale = require('../models/ProductSale');
const ProductPayment = require('../models/ProductPayment');
const User = require('../models/User');
const Settings = require('../models/Settings');
const P = require('../utils/products');

const staff = { _id: new mongoose.Types.ObjectId(), role: 'staff' };
const product = { _id: new mongoose.Types.ObjectId(), name: '1000W INVERTER 12V', price: 1200, active: true, installment: { enabled: false } };
const customer = { name: 'Ama Kyei', phone: '0244123456' };
let saved; let stockLeft; let payments;

beforeEach(() => {
  saved = []; stockLeft = 4; payments = [];
  jest.spyOn(Product, 'findById').mockResolvedValue(product);
  jest.spyOn(User, 'findById').mockReturnValue({ select: () => ({ lean: async () => ({ branch: 'Bogoso' }) }) });
  jest.spyOn(Settings, 'getSingleton').mockResolvedValue({ product_discount_max_pct: 10 });
  jest.spyOn(ProductSale, 'findOne').mockImplementation(async (q) => saved.find((s) => s.client_ref === q.client_ref) || null);
  jest.spyOn(ProductSale, 'findById').mockImplementation(async (id) => saved.find((s) => String(s._id) === String(id)) || null);
  jest.spyOn(ProductSale.prototype, 'save').mockImplementation(async function () { if (!saved.includes(this)) saved.push(this); return this; });
  jest.spyOn(ProductStock, 'findOneAndUpdate').mockImplementation(async (q, u) => {
    if (stockLeft < q.qty.$gte) return null;
    stockLeft += u.$inc.qty; return { qty: stockLeft };
  });
  jest.spyOn(ProductStock, 'findOne').mockReturnValue({ select: () => ({ lean: async () => ({ qty: stockLeft }) }) });
  jest.spyOn(StockMove, 'create').mockResolvedValue({});
  jest.spyOn(ProductPayment, 'exists').mockImplementation(async (q) => payments.some((p) => p.reference === q.reference));
  jest.spyOn(ProductPayment, 'create').mockImplementation(async (d) => { payments.push(d); return d; });
});
afterEach(() => jest.restoreAllMocks());

const sell = (o = {}) => P.createSale({ staff, productId: product._id, qty: 1, mode: 'full', customer, method: 'cash', ...o });

test('a discount within the limit lowers the total and is recorded', async () => {
  const s = await sell({ discount: 100, discountReason: 'regular customer', paidNow: 1100 });
  expect(s.list_total).toBe(1200);
  expect(s.discount).toBe(100);
  expect(s.total).toBe(1100);
  expect(s.status).toBe('paid');
  expect(s.discount_reason).toBe('regular customer');
});

test('a discount over the limit (10%) is refused', async () => {
  await expect(sell({ discount: 121 })).rejects.toThrow(/most you can take off is GHS 120/);
  expect(saved).toHaveLength(0);
  expect(stockLeft).toBe(4);
});

test('a sale sent twice with the same phone id is saved once, stock taken once', async () => {
  const a = await sell({ clientRef: 'abc123xyz789', paidNow: 1200 });
  const b = await sell({ clientRef: 'abc123xyz789', paidNow: 1200 });
  expect(b).toBe(a);
  expect(b.$locals.duplicate).toBe(true);
  expect(saved).toHaveLength(1);
  expect(stockLeft).toBe(3);
  expect(payments).toHaveLength(1);
});

test('an offline sale keeps its real time; if the stock has gone it is still saved, flagged', async () => {
  stockLeft = 0;
  const when = Date.now() - 3 * 60 * 60 * 1000;
  const s = await sell({ clientRef: 'offline00001', soldAt: when, paidNow: 1200 });
  expect(s.offline).toBe(true);
  expect(s.sold_at.getTime()).toBe(when);
  expect(s.stock_short).toBe(true);
  expect(payments[0].at.getTime()).toBe(when);
});

test('an online sale with no stock is still refused', async () => {
  stockLeft = 0;
  await expect(sell({ clientRef: 'online000001', soldAt: Date.now() })).rejects.toThrow(/Not enough in stock/);
});

test('a payment sent twice counts once, even if it finished the sale', async () => {
  const s = await sell({ paidNow: 200 });
  const first = await P.applyPayment(s._id, { amount: 1000, method: 'cash', reference: 'dsr-pay:pay0000001' });
  expect(first.sale.status).toBe('paid');
  const again = await P.applyPayment(s._id, { amount: 1000, method: 'cash', reference: 'dsr-pay:pay0000001' });
  expect(again.duplicate).toBe(true);
  expect(s.paid_total).toBe(1200);
});

test('a phone time in the future or weeks old is not trusted', () => {
  expect(P.phoneTime(Date.now() + 60 * 60 * 1000)).toBe(null);
  expect(P.phoneTime(Date.now() - 30 * 86400000)).toBe(null);
  expect(P.phoneTime('nonsense')).toBe(null);
});
