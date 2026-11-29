/**
 * Admin "Business" dashboard (money & growth) for one month: phones sold,
 * money collected, profit (where the phone's cost is known), money still owed,
 * the monthly sales target, sales per branch, who is late and how late, and
 * the top DSRs. A sale counts in the month its deposit was paid (activated).
 */
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const Settings = require('../models/Settings');
const { amountDue } = require('./payLink');
const { normalizeBranch } = require('./branch');

const SOLD = ['active', 'defaulted', 'completed', 'closed', 'repossessed'];
const DAY = 24 * 60 * 60 * 1000;
const r2 = (n) => Math.round((n || 0) * 100) / 100;
const BUCKETS = [
  { key: 'd1_7', label: '1–7 days', min: 1, max: 7 },
  { key: 'd8_30', label: '8–30 days', min: 8, max: 30 },
  { key: 'd31_60', label: '31–60 days', min: 31, max: 60 },
  { key: 'd60', label: '60+ days', min: 61, max: Infinity },
];

function monthRange(month) {
  const now = new Date();
  let y = now.getUTCFullYear(); let m = now.getUTCMonth();
  const mm = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (mm) { y = Number(mm[1]); m = Number(mm[2]) - 1; }
  const from = new Date(Date.UTC(y, m, 1));
  const to = new Date(Date.UTC(y, m + 1, 1));
  const prevFrom = new Date(Date.UTC(y, m - 1, 1));
  const key = `${from.getUTCFullYear()}-${String(from.getUTCMonth() + 1).padStart(2, '0')}`;
  return { from, to, prevFrom, prevTo: from, key };
}

const soldAt = (p) => new Date(p.activated_at || p.createdAt);
const inR = (d, a, b) => d >= a && d < b;

async function sumPayments(from, to) {
  const r = await Payment.aggregate([
    { $match: { payment_date: { $gte: from, $lt: to } } },
    { $group: { _id: null, total: { $sum: '$amount' }, n: { $sum: 1 } } },
  ]);
  return { total: r2(r[0]?.total || 0), count: r[0]?.n || 0 };
}

async function businessDashboard({ month } = {}) {
  const rg = monthRange(month);
  const now = new Date();
  const plans = await InstallmentPlan.find({ status: { $in: SOLD } })
    .select('status total_price down_payment remaining_balance penalty_balance installment_amount payments_made schedule next_due_date activated_at createdAt device_id created_by customer_id total_payments')
    .populate({ path: 'device_id', select: 'cost_price model' })
    .populate({ path: 'created_by', select: 'name staff_id branch role commission_per_sale' })
    .populate({ path: 'customer_id', select: 'full_name phone deleted_at' })
    .lean();

  const sold = plans.filter((p) => inR(soldAt(p), rg.from, rg.to));
  const prevSold = plans.filter((p) => inR(soldAt(p), rg.prevFrom, rg.prevTo));
  const [collected, prevCollected] = await Promise.all([sumPayments(rg.from, rg.to), sumPayments(rg.prevFrom, rg.prevTo)]);

  // Profit on this month's sales whose cost is known.
  let profit = 0; let costed = 0; let revenue = 0;
  for (const p of sold) {
    revenue += p.total_price || 0;
    const cost = p.device_id?.cost_price;
    if (cost !== null && cost !== undefined) { profit += (p.total_price || 0) - cost; costed += 1; }
  }

  // Still owed + who is late (now, not limited to the month).
  const open = plans.filter((p) => ['active', 'defaulted'].includes(p.status) && !p.customer_id?.deleted_at);
  let owed = 0;
  const buckets = BUCKETS.map((b) => ({ key: b.key, label: b.label, count: 0, amount: 0, customers: [] }));
  for (const p of open) {
    owed += (p.remaining_balance || 0) + (p.penalty_balance || 0);
    if (!p.next_due_date || new Date(p.next_due_date) >= now) continue;
    const days = Math.max(1, Math.floor((now - new Date(p.next_due_date)) / DAY));
    const i = BUCKETS.findIndex((b) => days >= b.min && days <= b.max);
    const b = buckets[i];
    const due = amountDue(p);
    b.count += 1; b.amount += due;
    b.customers.push({
      customer_id: p.customer_id?._id || null,
      name: p.customer_id?.full_name || 'Customer',
      phone: p.customer_id?.phone || null,
      days_late: days,
      amount_due: r2(due),
      dsr: p.created_by?.role === 'staff' ? p.created_by.name : 'Office',
    });
  }
  buckets.forEach((b) => { b.amount = r2(b.amount); b.customers.sort((x, y) => y.days_late - x.days_late); b.customers = b.customers.slice(0, 100); });

  // Branches (this month's sales).
  const branchMap = new Map();
  for (const p of sold) {
    const br = p.created_by?.role === 'staff' ? (normalizeBranch(p.created_by.branch) || 'No branch') : 'Office';
    branchMap.set(br, (branchMap.get(br) || 0) + 1);
  }
  const branches = [...branchMap.entries()].map(([branch, count]) => ({ branch, sold: count })).sort((a, b) => b.sold - a.sold);

  // DSRs: phones sold this month, share of their customers paying on time, commission.
  const dsrs = new Map();
  const dsrRow = (u) => {
    const k = String(u._id);
    if (!dsrs.has(k)) dsrs.set(k, { id: u._id, name: u.name, staff_id: u.staff_id || null, branch: normalizeBranch(u.branch) || null, sold: 0, active: 0, late: 0, rate: Number(u.commission_per_sale) || 85 });
    return dsrs.get(k);
  };
  for (const p of sold) if (p.created_by?.role === 'staff') dsrRow(p.created_by).sold += 1;
  for (const p of open) {
    if (p.created_by?.role !== 'staff') continue;
    const d = dsrRow(p.created_by);
    d.active += 1;
    if (p.next_due_date && new Date(p.next_due_date) < now) d.late += 1;
  }
  const topDsrs = [...dsrs.values()]
    .map((d) => ({ ...d, on_time_pct: d.active ? Math.round(((d.active - d.late) / d.active) * 100) : null, commission: d.sold * d.rate }))
    .filter((d) => d.sold > 0 || d.active > 0)
    .sort((a, b) => b.sold - a.sold || (b.on_time_pct ?? -1) - (a.on_time_pct ?? -1))
    .slice(0, 10);

  const settings = await Settings.getSingleton();
  const target = Number(settings.monthly_sales_target) || null;
  const isCurrent = inR(now, rg.from, rg.to);
  const daysLeft = isCurrent ? Math.max(0, Math.ceil((rg.to - now) / DAY)) : 0;
  const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);

  return {
    month: rg.key,
    is_current: isCurrent,
    sold: { count: sold.length, prev: prevSold.length, change: sold.length - prevSold.length, revenue: r2(revenue) },
    collected: { amount: collected.total, payments: collected.count, prev: prevCollected.total, change_pct: pct(collected.total, prevCollected.total) },
    profit: { amount: r2(profit), costed, of: sold.length },
    owed: { amount: r2(owed), plans: open.length },
    target: { phones: target, sold: sold.length, left: target ? Math.max(0, target - sold.length) : null, days_left: daysLeft },
    branches,
    late: buckets,
    top_dsrs: topDsrs,
  };
}

module.exports = { businessDashboard, monthRange };
