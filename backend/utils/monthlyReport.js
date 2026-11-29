/**
 * CEO report (PDF + data for Excel) for a month or a whole year, for the whole
 * company or one branch.
 *
 *  1. Summary + charts (money in, sales, last 4 periods)
 *  2. Profit and loss (sales, phone cost, commissions, Paystack fees, SMS)
 *  3. Money expected next month
 *  4. Money in by payment method
 *  5. Branches and DSRs
 *  6. Who changed what (cancelled payments, waived fees, extra days, refunds,
 *     manual unlocks, deleted customers, ...) - company report only
 *  7. Bad-debt watch (60+ days late, silent phones, repossessed, written off)
 *  8. Stock movement (added, sold, returned, repossessed, old stock)
 *  9. Sales  10. Every payment (+ cancelled)  11. Customers who owe  12. Stock
 *
 * Download: Business page. Emailed on the 1st (last month, whole company).
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const Device = require('../models/Device');
const Settings = require('../models/Settings');
const AuditLog = require('../models/AuditLog');
const { amountDue } = require('./payLink');
const { normalizeBranch } = require('./branch');

const ORANGE = '#EA580C';
const ORANGE_L = '#fdba74';
const DARK = '#111827';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const ZEBRA = '#f9fafb';
const RED = '#b91c1c';
const GREEN = '#15803d';
const M = 36; // page margin
const DAY = 24 * 60 * 60 * 1000;
const SOLD = ['active', 'defaulted', 'completed', 'closed', 'repossessed'];

const money = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money0 = (n) => `${Number(n) < 0 ? '-' : ''}GHS ${Math.abs(Number(n || 0)).toLocaleString('en-GH', { maximumFractionDigits: 0 })}`;
const date = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra' }) : '-');
const shortDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Accra' }) : '-');
const monLabel = (d) => new Date(d).toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
const cleanModel = (m) => {
  const w = String(m || '').trim().split(/\s+/).filter(Boolean);
  if (w.length > 1 && w[0].toLowerCase() === w[1].toLowerCase()) w.splice(1, 1);
  if (w[0] && /^[a-zA-Z]+$/.test(w[0])) w[0] = w[0][0].toUpperCase() + w[0].slice(1).toLowerCase();
  return w.join(' ') || 'Phone';
};
const METHOD = { paystack: 'Paystack (MoMo/card)', manual_cash: 'Cash', manual_momo: 'MoMo to company', manual_bank: 'Bank transfer' };
const dsrName = (u) => (u && u.role === 'staff' ? u.name : 'Office');
const branchOf = (u) => (u && u.role === 'staff' ? (normalizeBranch(u.branch) || 'No branch') : 'Office');
const PAYSTACK_FEE = () => (Number(process.env.PAYSTACK_FEE_PCT) >= 0 && process.env.PAYSTACK_FEE_PCT !== undefined ? Number(process.env.PAYSTACK_FEE_PCT) : 1.95) / 100;
const SMS_PRICE = () => (Number(process.env.SMS_PRICE_GHS) > 0 ? Number(process.env.SMS_PRICE_GHS) : 0.035);

/** { month: 'YYYY-MM' } | { year: 'YYYY' } → range, the period before, title. Default: last month. */
function periodRange({ month, year } = {}) {
  if (/^\d{4}$/.test(String(year || ''))) {
    const y = Number(year);
    return {
      kind: 'year', key: String(y), title: `Year ${y}`,
      from: new Date(Date.UTC(y, 0, 1)), to: new Date(Date.UTC(y + 1, 0, 1)),
      prevFrom: new Date(Date.UTC(y - 1, 0, 1)), prevTo: new Date(Date.UTC(y, 0, 1)), prevWord: 'last year',
    };
  }
  let key = month;
  if (!/^\d{4}-\d{2}$/.test(String(key || ''))) {
    const now = new Date();
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const [y, m] = key.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1));
  return {
    kind: 'month', key, title: from.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    from, to: new Date(Date.UTC(y, m, 1)), prevFrom: new Date(Date.UTC(y, m - 2, 1)), prevTo: from, prevWord: 'last month',
  };
}

/** What changed money or phones, said in plain words. */
function describeChange(a, planCustomer, custName = new Map()) {
  const d = a.details || {};
  const who = (id) => planCustomer.get(String(id)) || d.customer_name || custName.get(String(d.customer_id)) || '';
  switch (a.action) {
    case 'payment_voided': return ['Payment cancelled', who(d.plan_id), money(d.amount), d.reason];
    case 'late_fee_waived': return ['Late fees waived', who(d.plan_id), money(d.amount), d.reason];
    case 'due_date_extended': return ['Extra days given', who(d.plan_id), `${d.days || ''} days`, d.reason];
    case 'sale_refunded': return ['Sale refunded (phone taken back)', d.customer_name || '', money(d.amount), d.reason];
    case 'device_unlock': return ['Phone unlocked by hand', d.customer_name || custName.get(String(d.customer_id)) || (d.model ? cleanModel(d.model) : ''), '', d.reason];
    case 'customer_deleted': return ['Customer deleted', d.customer_name || '', '', d.phone_to_stock ? 'phone back to stock' : ''];
    case 'device_repossessed': return ['Phone repossessed', d.customer_name || '', cleanModel(d.device_model), ''];
    case 'device_released': return [d.unenrolled ? 'Phone unenrolled' : 'Phone released', d.customer_name || '', cleanModel(d.model), d.written_off ? `written off ${money0(d.written_off)}` : ''];
    case 'commission_paid': return ['Commission paid', '', money(d.amount), `${d.sales_count || ''} phones`];
    case 'staff_phone_wipe': return ['Staff phone wipe', '', cleanModel(d.model), d.reason || ''];
    case 'device_updated':
      if (d.event === 'sale_phone_changed') return ['Sale moved to another phone', d.customer_name || '', `…${String(d.to_imei || '').slice(-6)}`, ''];
      if (d.returned_to_stock) return ['Phone returned to stock', '', '', ''];
      return null;
    default: return null;
  }
}
const CHANGE_ACTIONS = ['payment_voided', 'late_fee_waived', 'due_date_extended', 'sale_refunded', 'device_unlock', 'customer_deleted',
  'device_repossessed', 'device_released', 'commission_paid', 'staff_phone_wipe', 'device_updated'];

/** Everything the report needs. opts: { month | year, branch } */
async function monthlyReportData(opts = {}) {
  const rg = periodRange(opts);
  const branch = opts.branch ? normalizeBranch(opts.branch) : null;
  const now = new Date();
  const inR = (d) => d && new Date(d) >= rg.from && new Date(d) < rg.to;
  const inPrev = (d) => d && new Date(d) >= rg.prevFrom && new Date(d) < rg.prevTo;
  const soldAt = (p) => new Date(p.activated_at || p.createdAt);

  // Trend: the last 4 months (month report) or the 12 months of the year.
  const trendStart = rg.kind === 'year' ? rg.from : new Date(Date.UTC(rg.from.getUTCFullYear(), rg.from.getUTCMonth() - 3, 1));
  const payFrom = trendStart < rg.prevFrom ? trendStart : rg.prevFrom;

  const payPopulate = [
    { path: 'customer_id', select: 'full_name phone user_id', populate: { path: 'user_id', select: 'account_number' } },
    { path: 'paid_by.user_id', select: 'name role' },
    { path: 'installment_plan_id', select: 'created_by', populate: { path: 'created_by', select: 'name role branch' } },
  ];
  const [allPays, cancelledAll, plansAll, stockAll, addedAll, audits, smsCount, settings] = await Promise.all([
    Payment.find({ payment_date: { $gte: payFrom, $lt: rg.to } }).sort({ payment_date: 1 }).populate(payPopulate).lean(),
    Payment.find({ payment_date: { $gte: rg.from, $lt: rg.to }, voided: true }).setOptions({ includeVoided: true })
      .sort({ payment_date: 1 }).populate(payPopulate).lean(),
    InstallmentPlan.find({ status: { $in: [...SOLD, 'cancelled'] } })
      .populate({ path: 'customer_id', select: 'full_name phone deleted_at user_id', populate: { path: 'user_id', select: 'account_number' } })
      .populate({ path: 'device_id', select: 'model imei lock_status cost_price agent.last_heartbeat' })
      .populate({ path: 'created_by', select: 'name role branch staff_id commission_per_sale' })
      .lean(),
    Device.find({ 'agent.enrolled': true, assigned_to: null })
      .select('model imei price price_set_by_admin cost_price held_by agent.last_heartbeat createdAt')
      .populate({ path: 'held_by', select: 'name staff_id branch role' })
      .sort({ createdAt: 1 }).lean(),
    Device.countDocuments({ createdAt: { $gte: rg.from, $lt: rg.to }, 'agent.enrollment_status': { $in: ['enrolled', 'released'] } }),
    AuditLog.find({ action: { $in: CHANGE_ACTIONS }, created_at: { $gte: rg.from, $lt: rg.to } })
      .sort({ created_at: 1 }).populate({ path: 'user_id', select: 'name role' }).lean(),
    require('../models/SmsLog').countDocuments({ ok: true, at: { $gte: rg.from, $lt: rg.to } }).catch(() => 0),
    Settings.getSingleton().catch(() => null),
  ]);

  // Branch filter.
  const keepPlan = (p) => !branch || branchOf(p.created_by) === branch;
  const plans = plansAll.filter(keepPlan);
  const keepPay = (p) => !branch || branchOf(p.installment_plan_id?.created_by) === branch;
  const pays = allPays.filter(keepPay);
  const payments = pays.filter((p) => inR(p.payment_date));
  const cancelled = cancelledAll.filter(keepPay);
  const stock = stockAll.filter((d) => !branch || (branch === 'Office' ? !d.held_by : branchOf(d.held_by) === branch));

  const sold = plans.filter((p) => SOLD.includes(p.status));
  const sales = sold.filter((p) => inR(soldAt(p))).sort((a, b) => soldAt(a) - soldAt(b));
  const prevSales = sold.filter((p) => inPrev(soldAt(p)));
  const collected = payments.reduce((s, p) => s + (p.amount || 0), 0);
  const prevCollected = pays.filter((p) => inPrev(p.payment_date)).reduce((s, p) => s + (p.amount || 0), 0);

  // Owing now.
  const open = sold.filter((p) => ['active', 'defaulted', 'repossessed'].includes(p.status) && !p.customer_id?.deleted_at);
  const owing = open.map((p) => {
    const late = p.next_due_date && new Date(p.next_due_date) < now ? Math.max(1, Math.floor((now - new Date(p.next_due_date)) / DAY)) : 0;
    const financed = Math.max(0, (p.total_price || 0) - (p.down_payment || 0));
    const hb = p.device_id?.agent?.last_heartbeat;
    return {
      name: p.customer_id?.full_name || 'Customer',
      account: p.customer_id?.user_id?.account_number || '',
      phone: p.customer_id?.phone || '',
      model: cleanModel(p.device_id?.model),
      dsr: dsrName(p.created_by),
      branch: branchOf(p.created_by),
      paid: (p.down_payment || 0) + Math.max(0, financed - (p.remaining_balance || 0)),
      balance: p.remaining_balance || 0,
      fees: p.penalty_balance || 0,
      due_now: late ? amountDue(p) : 0,
      next_due: p.next_due_date,
      late,
      silent_days: hb ? Math.floor((now - new Date(hb)) / DAY) : null,
      status: p.status === 'repossessed' ? 'Repossessed' : p.device_id?.lock_status === 'locked' ? 'Locked' : late ? `${late} day${late === 1 ? '' : 's'} late` : 'On time',
      plan_status: p.status,
    };
  }).sort((a, b) => b.late - a.late || b.balance - a.balance);
  const lateList = owing.filter((o) => o.late > 0 && o.plan_status !== 'repossessed');

  // Profit and loss for the period.
  let costKnown = 0; let costedRevenue = 0; let costedCount = 0; let commissions = 0;
  for (const p of sales) {
    const cost = p.device_id?.cost_price;
    if (cost !== null && cost !== undefined) { costKnown += cost; costedRevenue += p.total_price || 0; costedCount += 1; }
    if (p.created_by?.role === 'staff') commissions += Number(p.created_by.commission_per_sale) || 85;
  }
  const paystackIn = payments.filter((p) => p.payment_method === 'paystack').reduce((s, p) => s + (p.amount || 0), 0);
  const paystackFees = paystackIn * PAYSTACK_FEE();
  const smsCost = branch ? 0 : smsCount * SMS_PRICE();
  const salesValue = sales.reduce((s, p) => s + (p.total_price || 0), 0);
  const pnl = {
    sales_value: salesValue,
    deposits: sales.reduce((s, p) => s + (p.down_payment || 0), 0),
    costed_count: costedCount,
    uncosted_count: sales.length - costedCount,
    costed_revenue: costedRevenue,
    phone_cost: costKnown,
    gross: costedRevenue - costKnown,
    commissions,
    paystack_in: paystackIn,
    paystack_fees: paystackFees,
    paystack_pct: PAYSTACK_FEE() * 100,
    sms_count: branch ? null : smsCount,
    sms_cost: smsCost,
    sms_price: SMS_PRICE(),
    net: costedRevenue - costKnown - commissions - paystackFees - smsCost,
  };

  // Money expected next month (installments due), and how much will likely come in.
  const nextFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  const nextTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 2, 1));
  const lastFrom = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const lastTo = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let dueNext = 0; let dueLast = 0; let dueNextCount = 0;
  for (const p of sold.filter((x) => ['active', 'defaulted'].includes(x.status) && !x.customer_id?.deleted_at)) {
    for (const s of p.schedule || []) {
      const t = new Date(s.due_date);
      if (!s.paid && t >= nextFrom && t < nextTo) { dueNext += s.amount || p.installment_amount || 0; dueNextCount += 1; }
      if (t >= lastFrom && t < lastTo) dueLast += s.amount || p.installment_amount || 0;
    }
  }
  const instLast = pays.filter((p) => p.payment_date >= lastFrom && p.payment_date < lastTo && !Payment.isDeposit(p)).reduce((s, p) => s + (p.amount || 0), 0);
  const rate = dueLast > 0 ? Math.min(1, instLast / dueLast) : null;
  const lateNow = lateList.reduce((s, o) => s + o.due_now, 0);
  const expected = {
    month_title: nextFrom.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
    due: dueNext,
    installments: dueNextCount,
    late_now: lateNow,
    rate,
    rate_month: lastFrom.toLocaleDateString('en-GB', { month: 'long', timeZone: 'UTC' }),
    likely: rate == null ? null : (dueNext + lateNow) * rate,
  };

  // By method / branches / DSRs.
  const byMethod = {};
  for (const p of payments) {
    const k = METHOD[p.payment_method] ? p.payment_method : 'other';
    byMethod[k] = byMethod[k] || { count: 0, amount: 0 };
    byMethod[k].count += 1; byMethod[k].amount += p.amount || 0;
  }
  const branches = new Map();
  const brow = (b) => { if (!branches.has(b)) branches.set(b, { branch: b, sold: 0, collected: 0, owed: 0, late: 0 }); return branches.get(b); };
  sales.forEach((p) => { brow(branchOf(p.created_by)).sold += 1; });
  payments.forEach((p) => { brow(branchOf(p.installment_plan_id?.created_by)).collected += p.amount || 0; });
  owing.forEach((o) => { const r = brow(o.branch); r.owed += o.balance + o.fees; if (o.late) r.late += 1; });
  const dsrs = new Map();
  const drow = (u) => {
    const k = String(u._id);
    if (!dsrs.has(k)) dsrs.set(k, { id: u._id, name: u.name, staff_id: u.staff_id || null, branch: branchOf(u), sold: 0, active: 0, late: 0, collected: 0, rate: Number(u.commission_per_sale) || 85 });
    return dsrs.get(k);
  };
  sales.forEach((p) => { if (p.created_by?.role === 'staff') drow(p.created_by).sold += 1; });
  sold.filter((p) => ['active', 'defaulted'].includes(p.status)).forEach((p) => {
    if (p.created_by?.role !== 'staff') return;
    const d = drow(p.created_by); d.active += 1;
    if (p.next_due_date && new Date(p.next_due_date) < now) d.late += 1;
  });
  payments.forEach((p) => { const u = p.installment_plan_id?.created_by; if (u?.role === 'staff' && dsrs.has(String(u._id))) dsrs.get(String(u._id)).collected += p.amount || 0; });
  const dsrList = [...dsrs.values()].map((d) => ({ ...d, on_time_pct: d.active ? Math.round(((d.active - d.late) / d.active) * 100) : null, commission: d.sold * d.rate }))
    .sort((a, b) => b.sold - a.sold || b.collected - a.collected);

  // Who changed what (company report only).
  const planCustomer = new Map(plansAll.map((p) => [String(p._id), p.customer_id?.full_name || '']));
  const custName = new Map(plansAll.filter((p) => p.customer_id?._id).map((p) => [String(p.customer_id._id), p.customer_id.full_name || '']));
  const changes = branch ? [] : audits.map((a) => {
    const d = describeChange(a, planCustomer, custName);
    return d ? { at: a.created_at, what: d[0], customer: d[1], amount: d[2], reason: d[3] || '', by: a.user_id?.name || (a.user_id ? '' : 'System / phone') } : null;
  }).filter(Boolean);

  // Stock movement + bad debt.
  const countAudit = (fn) => audits.filter(fn).length;
  const returned = countAudit((a) => (a.action === 'device_updated' && (a.details?.returned_to_stock || a.details?.old_phone === 'stock'))
    || (a.action === 'sale_refunded' && a.details?.phone === 'stock') || (a.action === 'customer_deleted' && a.details?.phone_to_stock));
  const repossessed = audits.filter((a) => a.action === 'device_repossessed');
  const oldStock = stock.filter((d) => now - new Date(d.createdAt) > 30 * DAY);
  const writtenOff = plansAll.filter((p) => keepPlan(p) && p.written_off > 0 && inR(p.closed_at));
  const refunds = audits.filter((a) => a.action === 'sale_refunded');
  const movement = {
    added: branch ? null : addedAll,
    sold: sales.length,
    returned: branch ? null : returned,
    repossessed: branch ? null : repossessed.length,
    in_stock: stock.length,
    old_stock: oldStock.length,
    no_price: stock.filter((d) => !(d.price_set_by_admin && d.price > 0)).length,
    no_cost: stock.filter((d) => d.cost_price === null || d.cost_price === undefined).length,
  };
  const badDebt = {
    over60: lateList.filter((o) => o.late > 60),
    silent: owing.filter((o) => o.plan_status !== 'repossessed' && o.silent_days !== null && o.silent_days >= 7).sort((a, b) => b.silent_days - a.silent_days),
    repossessed: repossessed.map((a) => ({ at: a.created_at, customer: a.details?.customer_name || '', model: cleanModel(a.details?.device_model) })),
    written_off: writtenOff.map((p) => ({ at: p.closed_at, customer: p.customer_id?.full_name || '', amount: p.written_off, why: p.close_reason === 'customer_deleted' ? 'Customer deleted' : p.close_reason === 'phone_released' ? 'Phone released' : (p.close_reason || 'Closed') })),
    refunds: branch ? [] : refunds.map((a) => ({ at: a.created_at, customer: a.details?.customer_name || '', amount: a.details?.amount || 0, why: a.details?.reason || '' })),
  };

  // Trend periods: last 4 months, or the 12 months of the year.
  const trend = [];
  const nPeriods = rg.kind === 'year' ? 12 : 4;
  for (let i = 0; i < nPeriods; i++) {
    const f = new Date(Date.UTC(trendStart.getUTCFullYear(), trendStart.getUTCMonth() + i, 1));
    const t = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 1));
    trend.push({
      label: monLabel(f),
      sold: sold.filter((p) => soldAt(p) >= f && soldAt(p) < t).length,
      collected: pays.filter((p) => p.payment_date >= f && p.payment_date < t).reduce((s, p) => s + (p.amount || 0), 0),
    });
  }
  // Money in per day (month) / per month (year).
  const perBucket = [];
  if (rg.kind === 'month') {
    const days = Math.round((rg.to - rg.from) / DAY);
    for (let i = 0; i < days; i++) {
      const f = new Date(rg.from.getTime() + i * DAY); const t = new Date(f.getTime() + DAY);
      perBucket.push({ label: String(i + 1), value: payments.filter((p) => p.payment_date >= f && p.payment_date < t).reduce((s, p) => s + (p.amount || 0), 0) });
    }
  } else trend.forEach((x) => perBucket.push({ label: x.label, value: x.collected }));

  const target = !branch && rg.kind === 'month' ? (Number(settings?.monthly_sales_target) || null) : null;
  return {
    period: rg.kind,
    month: rg.key,
    key: rg.key,
    title: branch ? `${rg.title} · ${branch} branch` : rg.title,
    period_title: rg.title,
    prev_word: rg.prevWord,
    branch,
    business: process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.',
    generated_at: now,
    summary: {
      sold: sales.length, prev_sold: prevSales.length,
      collected, prev_collected: prevCollected, payments_count: payments.length,
      owed: owing.reduce((s, o) => s + o.balance + o.fees, 0), open_plans: owing.length,
      late_count: lateList.length, late_amount: lateNow,
      locked: owing.filter((o) => o.status === 'Locked').length,
      stock: stock.length, stock_office: stock.filter((d) => !d.held_by).length,
      target, target_left: target ? Math.max(0, target - sales.length) : null,
    },
    pnl,
    expected,
    by_method: byMethod,
    branches: [...branches.values()].sort((a, b) => b.sold - a.sold || b.collected - a.collected),
    dsrs: dsrList,
    changes,
    movement,
    bad_debt: badDebt,
    trend,
    per_bucket: perBucket,
    payments,
    cancelled,
    sales,
    owing,
    stock,
  };
}

/** Build the PDF; resolves to a Buffer. */
function monthlyReportPdf(r) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${r.business} - Report ${r.title}`, Author: r.business } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - M * 2;
    const bottom = () => doc.page.height - M - 18;
    const ensure = (h) => { if (doc.y + h > bottom()) doc.addPage(); };
    let secNo = 1;
    const section = (title, note) => {
      ensure(70);
      secNo += 1;
      doc.moveDown(0.6);
      const y = doc.y;
      doc.rect(M, y, 4, 16).fill(ORANGE);
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(13).text(`${secNo}. ${title}`, M + 10, y + 1);
      if (note) doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(note, M + 10, doc.y + 1, { width: W - 10 });
      doc.moveDown(0.5);
      doc.x = M;
    };
    const para = (t, opts = {}) => { doc.fillColor(opts.color || MUTED).font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.size || 8.5).text(t, M, doc.y, { width: W }); doc.x = M; };

    /** Table with a header row repeated on each page. cols: [{ h, w, align, key|fn, bold, color }] */
    const table = (cols, rows, { total, empty = 'None.' } = {}) => {
      const fsz = 7.8;
      const rowH = (cells) => {
        doc.font('Helvetica').fontSize(fsz);
        return Math.max(14, ...cells.map((t, i) => doc.heightOfString(String(t), { width: cols[i].w * W - 6 }) + 6));
      };
      const head = () => {
        ensure(34);
        const y = doc.y;
        doc.rect(M, y, W, 16).fill('#fff7ed');
        let x = M;
        doc.fillColor('#9a3412').font('Helvetica-Bold').fontSize(7.6);
        for (const c of cols) { doc.text(c.h, x + 3, y + 4.5, { width: c.w * W - 6, align: c.align || 'left' }); x += c.w * W; }
        doc.y = y + 16;
      };
      if (!rows.length) { doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9).text(empty, M, doc.y + 2); doc.moveDown(0.4); doc.x = M; return; }
      head();
      rows.forEach((row, ri) => {
        const cells = cols.map((c) => (c.fn ? c.fn(row) : row[c.key]) ?? '');
        const h = rowH(cells);
        if (doc.y + h > bottom()) { doc.addPage(); head(); }
        const y = doc.y;
        if (ri % 2 === 1) doc.rect(M, y, W, h).fill(ZEBRA);
        let x = M;
        cells.forEach((t, i) => {
          const c = cols[i];
          doc.fillColor(c.color ? c.color(row) || DARK : DARK).font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fsz)
            .text(String(t), x + 3, y + 3, { width: c.w * W - 6, align: c.align || 'left' });
          x += c.w * W;
        });
        doc.y = y + h;
      });
      if (total) {
        const y = doc.y;
        doc.moveTo(M, y).lineTo(M + W, y).strokeColor(ORANGE).lineWidth(1).stroke();
        let x = M;
        cols.forEach((c, i) => {
          if (total[i] !== undefined && total[i] !== null && total[i] !== '') doc.fillColor(DARK).font('Helvetica-Bold').fontSize(8).text(String(total[i]), x + 3, y + 4, { width: c.w * W - 6, align: c.align || 'left' });
          x += c.w * W;
        });
        doc.y = y + 16;
      }
      doc.x = M;
    };

    /** Simple column chart, one hue; the last column (or the highlighted one) darker. */
    const columns = (title, items, { x0 = M, w = W, h = 110, fmt = (v) => money0(v), highlight = items.length - 1, every = 1 } = {}) => {
      ensure(h + 34);
      const y0 = doc.y;
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(9.5).text(title, x0, y0, { width: w });
      const top = y0 + 16; const base = top + h - 14;
      const max = Math.max(1, ...items.map((i) => i.value));
      doc.moveTo(x0, base).lineTo(x0 + w, base).strokeColor(LINE).lineWidth(0.8).stroke();
      const bw = w / Math.max(1, items.length);
      items.forEach((it, i) => {
        const bh = (it.value / max) * (h - 30);
        const bx = x0 + i * bw + Math.min(2, bw * 0.15);
        const ww = Math.max(1, bw - Math.min(4, bw * 0.3));
        if (bh > 0) doc.roundedRect(bx, base - bh, ww, bh, Math.min(3, ww / 2)).fill(i === highlight ? ORANGE : ORANGE_L);
        if (i % every === 0 || i === items.length - 1) doc.fillColor(MUTED).font('Helvetica').fontSize(6.5).text(it.label, bx - 4, base + 3, { width: ww + 8, align: 'center', lineBreak: false });
      });
      const best = items.reduce((a, b) => (b.value > a.value ? b : a), items[0] || { value: 0 });
      doc.fillColor(MUTED).font('Helvetica').fontSize(7).text(`Highest: ${fmt(best.value)} (${best.label})`, x0, base + 14, { width: w });
      doc.y = top + h + 12; doc.x = M;
    };

    // ── Header ───────────────────────────────────────────────────────────
    const logoPath = [path.join(__dirname, '../public/logo.png'), path.join(__dirname, '../../frontend/public/logo.png')].find((p) => fs.existsSync(p));
    doc.rect(0, 0, doc.page.width, 92).fill(ORANGE);
    if (logoPath) { try { doc.roundedRect(M, 18, 56, 56, 10).fill('#ffffff'); doc.image(logoPath, M + 3, 21, { width: 50, height: 50 }); } catch { /* no logo */ } }
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(r.branch ? 17 : 20).text(`${r.period === 'year' ? 'Year report' : 'Monthly report'}: ${r.title}`, M + 70, 26, { width: W - 70 });
    doc.font('Helvetica').fontSize(10).text(`${r.business} · prepared for the CEO · made ${date(r.generated_at)}`, M + 70, 56);
    doc.y = 108; doc.x = M;

    // ── 1. Summary ───────────────────────────────────────────────────────
    const s = r.summary;
    const chg = (a, b) => (b ? `${a >= b ? '+' : ''}${Math.round(((a - b) / b) * 100)}% vs ${r.prev_word}` : '');
    const tiles = [
      ['Phones sold', `${s.sold}`, `${s.sold - s.prev_sold >= 0 ? '+' : ''}${s.sold - s.prev_sold} vs ${r.prev_word}`],
      ['Sales value', money0(r.pnl.sales_value), `deposits ${money0(r.pnl.deposits)}`],
      ['Money collected', money0(s.collected), `${s.payments_count} payments ${chg(s.collected, s.prev_collected)}`],
      ['Profit after costs (estimate)', money0(r.pnl.net), `${r.pnl.costed_count} of ${s.sold} phones costed`],
      ['Still owed (today)', money0(s.owed), `${s.open_plans} open plans`],
      ['Customers late (today)', `${s.late_count}`, `${money0(s.late_amount)} due now`],
      ['Phones locked (today)', `${s.locked}`, 'customers behind'],
      ['Phones in stock (today)', `${s.stock}`, `${s.stock_office} at office · ${s.stock - s.stock_office} with DSRs`],
    ];
    if (s.target) tiles.push(['Sales target', `${s.sold} / ${s.target}`, s.target_left ? `${s.target_left} short` : 'target reached']);
    const tw = (W - 10) / 2; const th = 44;
    tiles.forEach((t, i) => {
      const x = M + (i % 2) * (tw + 10); const y = 108 + Math.floor(i / 2) * (th + 7);
      doc.roundedRect(x, y, tw, th, 6).fillAndStroke('#ffffff', LINE);
      doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(t[0], x + 10, y + 7, { width: tw - 20 });
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(15).text(t[1], x + 10, y + 18, { width: tw / 2 });
      doc.fillColor(MUTED).font('Helvetica').fontSize(7.3).text(t[2], x + tw / 2 - 10, y + 22, { width: tw / 2, align: 'right' });
    });
    doc.y = 108 + Math.ceil(tiles.length / 2) * (th + 7) + 4; doc.x = M;

    // Charts
    const half = (W - 20) / 2;
    const yCharts = doc.y + 4;
    doc.y = yCharts;
    columns(r.period === 'year' ? 'Money collected per month' : 'Money collected per day', r.per_bucket, { x0: M, w: half, every: r.period === 'year' ? 1 : 5, highlight: -1 });
    const yAfter = doc.y;
    doc.y = yCharts;
    columns(r.period === 'year' ? 'Phones sold per month' : 'Phones sold, last 4 months', r.trend.map((t) => ({ label: t.label, value: t.sold })), { x0: M + half + 20, w: half, fmt: (v) => `${v} phones`, highlight: r.period === 'year' ? -1 : r.trend.length - 1 });
    doc.y = Math.max(yAfter, doc.y); doc.x = M;
    if (r.period === 'month') {
      table([{ h: 'Month', w: 0.34, key: 'label' }, { h: 'Phones sold', w: 0.3, align: 'right', key: 'sold' }, { h: 'Money collected', w: 0.36, align: 'right', fn: (t) => money0(t.collected) }], r.trend);
    }
    para('"Today" figures are as at the time this report was made. A sale counts in the month its deposit was paid. Cancelled payments are left out of every total.', { size: 7.5 });

    // ── 2. Profit and loss ───────────────────────────────────────────────
    const p = r.pnl;
    section('Profit and loss (estimate)', `On the ${p.costed_count} phones sold this period whose cost you entered${p.uncosted_count ? ` (${p.uncosted_count} have no cost yet, so they are left out of profit)` : ''}.`);
    table([{ h: 'Item', w: 0.62, key: 'k' }, { h: 'Amount', w: 0.38, align: 'right', key: 'v', bold: true }], [
      { k: 'Sales value of costed phones (price customers will pay)', v: money(p.costed_revenue) },
      { k: 'Minus what the company paid for those phones', v: `- ${money(p.phone_cost)}` },
      { k: 'Gross profit', v: money(p.gross) },
      { k: `Minus DSR commissions (phones sold by DSRs)`, v: `- ${money(p.commissions)}` },
      { k: `Minus Paystack fees (about ${p.paystack_pct}% of ${money0(p.paystack_in)} paid through Paystack)`, v: `- ${money(p.paystack_fees)}` },
      ...(p.sms_count == null ? [] : [{ k: `Minus SMS (${p.sms_count} texts at about GHS ${p.sms_price})`, v: `- ${money(p.sms_cost)}` }]),
    ], { total: ['Profit after these costs', money(p.net)] });
    para('Hire purchase: this profit is earned as customers finish paying. Other costs (rent, salaries, transport) are not included.', { size: 7.5 });

    // ── 3. Expected ──────────────────────────────────────────────────────
    const e = r.expected;
    section(`Money expected in ${e.month_title}`);
    table([{ h: 'Item', w: 0.62, key: 'k' }, { h: 'Amount', w: 0.38, align: 'right', key: 'v', bold: true }], [
      { k: `Installments falling due (${e.installments})`, v: money(e.due) },
      { k: 'Plus money overdue today', v: money(e.late_now) },
      { k: e.rate == null ? 'Collection rate: not enough history yet' : `Collection rate in ${e.rate_month} (installments paid / installments due)`, v: e.rate == null ? '-' : `${Math.round(e.rate * 100)}%` },
    ], { total: ['Likely to come in', e.likely == null ? '-' : money(e.likely)] });

    // ── 4. Money in ──────────────────────────────────────────────────────
    section('Money in, by payment method');
    const mrows = Object.entries(r.by_method).map(([k, v]) => ({ m: METHOD[k] || 'Other', n: v.count, a: v.amount })).sort((a, b) => b.a - a.a);
    table([{ h: 'Method', w: 0.5, key: 'm' }, { h: 'Payments', w: 0.2, align: 'right', key: 'n' }, { h: 'Amount', w: 0.3, align: 'right', fn: (x) => money(x.a) }],
      mrows, { total: ['Total', mrows.reduce((a, b) => a + b.n, 0), money(mrows.reduce((a, b) => a + b.a, 0))], empty: 'No payments in this period.' });

    // ── 5. Branches and DSRs ─────────────────────────────────────────────
    section(r.branch ? 'DSRs' : 'Branches and DSRs', 'Collected = payments this period from their customers. Owed / late = today. On time = their customers not late today.');
    if (!r.branch) {
      table([{ h: 'Branch', w: 0.28, key: 'branch', bold: true }, { h: 'Sold', w: 0.12, align: 'right', key: 'sold' }, { h: 'Collected', w: 0.22, align: 'right', fn: (x) => money0(x.collected) },
        { h: 'Still owed', w: 0.24, align: 'right', fn: (x) => money0(x.owed) }, { h: 'Late', w: 0.14, align: 'right', key: 'late' }], r.branches, { empty: 'No branch activity.' });
      doc.moveDown(0.4);
    }
    table([
      { h: 'DSR', w: 0.24, key: 'name', bold: true }, { h: 'Branch', w: 0.14, key: 'branch' }, { h: 'Sold', w: 0.08, align: 'right', key: 'sold' },
      { h: 'Collected', w: 0.14, align: 'right', fn: (x) => money0(x.collected) }, { h: 'Customers', w: 0.11, align: 'right', key: 'active' },
      { h: 'Late', w: 0.07, align: 'right', key: 'late' }, { h: 'On time', w: 0.09, align: 'right', fn: (x) => (x.on_time_pct == null ? '-' : `${x.on_time_pct}%`) },
      { h: 'Commission', w: 0.13, align: 'right', fn: (x) => money0(x.commission) },
    ], r.dsrs, { empty: 'No DSR activity.' });

    // ── 6. Who changed what ──────────────────────────────────────────────
    if (!r.branch) {
      section(`Who changed what (${r.changes.length})`, 'Every action this period that changed money or phones, and who did it. Check anything you do not recognise.');
      table([
        { h: 'Date', w: 0.09, fn: (c) => shortDate(c.at) }, { h: 'What', w: 0.22, key: 'what', bold: true }, { h: 'Customer', w: 0.18, key: 'customer' },
        { h: 'Amount', w: 0.12, align: 'right', key: 'amount' }, { h: 'Reason', w: 0.25, key: 'reason' }, { h: 'By', w: 0.14, key: 'by' },
      ], r.changes, { empty: 'No changes this period.' });
    }

    // ── 7. Bad debt ──────────────────────────────────────────────────────
    const b = r.bad_debt;
    section('Bad-debt watch', 'Customers most likely not to pay, and money lost this period.');
    para(`More than 60 days late: ${b.over60.length} customer(s), ${money0(b.over60.reduce((a, o) => a + o.balance + o.fees, 0))} still owed`, { bold: true, color: DARK, size: 9 });
    table([{ h: 'Customer', w: 0.28, fn: (o) => `${o.name}${o.account ? `\n${o.account}` : ''}` }, { h: 'Phone no.', w: 0.16, key: 'phone' }, { h: 'DSR', w: 0.18, key: 'dsr' },
      { h: 'Days late', w: 0.12, align: 'right', key: 'late' }, { h: 'Still owed', w: 0.26, align: 'right', fn: (o) => money0(o.balance + o.fees) }], b.over60, { empty: 'Nobody is more than 60 days late.' });
    doc.moveDown(0.3);
    para(`Phones silent for 7+ days (may be off, reset or taken away): ${b.silent.length}`, { bold: true, color: DARK, size: 9 });
    table([{ h: 'Customer', w: 0.3, key: 'name' }, { h: 'Phone', w: 0.2, key: 'model' }, { h: 'DSR', w: 0.2, key: 'dsr' }, { h: 'Silent', w: 0.12, align: 'right', fn: (o) => `${o.silent_days} days` }, { h: 'Status', w: 0.18, key: 'status' }],
      b.silent.slice(0, 60), { empty: 'All sold phones checked in within the last week.' });
    if (b.repossessed.length || b.written_off.length || b.refunds.length) {
      doc.moveDown(0.3);
      para('Repossessed, written off and refunded this period', { bold: true, color: DARK, size: 9 });
      const lost = [
        ...b.repossessed.map((x) => ({ at: x.at, what: 'Repossessed', customer: x.customer, amount: '', why: x.model })),
        ...b.written_off.map((x) => ({ at: x.at, what: 'Written off', customer: x.customer, amount: money0(x.amount), why: x.why })),
        ...b.refunds.map((x) => ({ at: x.at, what: 'Refunded', customer: x.customer, amount: money0(x.amount), why: x.why })),
      ].sort((a, c) => new Date(a.at) - new Date(c.at));
      table([{ h: 'Date', w: 0.1, fn: (x) => shortDate(x.at) }, { h: 'What', w: 0.15, key: 'what', bold: true }, { h: 'Customer', w: 0.25, key: 'customer' }, { h: 'Amount', w: 0.15, align: 'right', key: 'amount' }, { h: 'Details', w: 0.35, key: 'why' }], lost);
    }

    // ── 8. Stock movement ────────────────────────────────────────────────
    const mv = r.movement;
    section('Stock movement');
    table([{ h: 'Item', w: 0.7, key: 'k' }, { h: 'Phones', w: 0.3, align: 'right', key: 'v', bold: true }], [
      ...(mv.added == null ? [] : [{ k: 'Added to stock this period (set up with the lock app)', v: mv.added }]),
      { k: 'Sold this period', v: mv.sold },
      ...(mv.returned == null ? [] : [{ k: 'Came back to stock (returned / refunded / moved)', v: mv.returned }]),
      ...(mv.repossessed == null ? [] : [{ k: 'Repossessed', v: mv.repossessed }]),
      { k: 'In stock today', v: mv.in_stock },
      { k: 'Old stock: in stock more than 30 days', v: mv.old_stock },
      { k: 'In stock with no selling price', v: mv.no_price },
      { k: 'In stock with no cost entered', v: mv.no_cost },
    ]);

    // ── 9. Sales ─────────────────────────────────────────────────────────
    section(`Sales (${r.sales.length})`);
    table([
      { h: 'Date', w: 0.1, fn: (x) => shortDate(x.activated_at || x.createdAt) }, { h: 'Customer', w: 0.22, fn: (x) => x.customer_id?.full_name || '-' },
      { h: 'Phone', w: 0.2, fn: (x) => `${cleanModel(x.device_id?.model)}${x.device_id?.imei ? `\n…${String(x.device_id.imei).slice(-6)}` : ''}` },
      { h: 'DSR', w: 0.14, fn: (x) => dsrName(x.created_by) }, { h: 'Plan', w: 0.1, fn: (x) => `${x.total_payments || ''} ${x.frequency || ''}` },
      { h: 'Price', w: 0.12, align: 'right', fn: (x) => money0(x.total_price) }, { h: 'Deposit', w: 0.12, align: 'right', fn: (x) => money0(x.down_payment) },
    ], r.sales, { total: ['', 'Total', '', '', '', money0(r.pnl.sales_value), money0(r.pnl.deposits)], empty: 'No sales in this period.' });

    // ── 10. Payments ─────────────────────────────────────────────────────
    section(`Every payment (${r.payments.length})`);
    const by = (x) => (x.payment_method === 'paystack' ? 'Paystack' : x.paid_by?.user_id?.name || (x.paid_by?.user_role === 'api' ? 'Shop system' : '-'));
    table([
      { h: 'Date', w: 0.1, fn: (x) => shortDate(x.payment_date) }, { h: 'Customer', w: 0.24, fn: (x) => x.customer_id?.full_name || '-' },
      { h: 'Account', w: 0.15, fn: (x) => x.customer_id?.user_id?.account_number || '-' }, { h: 'Type', w: 0.1, fn: (x) => (Payment.isDeposit(x) ? 'Deposit' : 'Installment') },
      { h: 'Method', w: 0.14, fn: (x) => METHOD[x.payment_method] || x.payment_method }, { h: 'By', w: 0.12, fn: by },
      { h: 'Amount', w: 0.15, align: 'right', fn: (x) => money(x.amount) },
    ], r.payments, { total: ['', 'Total', '', '', '', '', money(r.summary.collected)], empty: 'No payments in this period.' });
    if (r.cancelled.length) {
      doc.moveDown(0.4);
      para(`Cancelled payments (${r.cancelled.length}): not counted above`, { bold: true, color: RED, size: 9 });
      table([{ h: 'Date', w: 0.1, fn: (x) => shortDate(x.payment_date) }, { h: 'Customer', w: 0.24, fn: (x) => x.customer_id?.full_name || '-' },
        { h: 'Reason', w: 0.51, fn: (x) => x.void_reason || '-' }, { h: 'Amount', w: 0.15, align: 'right', fn: (x) => money(x.amount) }], r.cancelled);
    }

    // ── 11. Customers who owe ────────────────────────────────────────────
    section(`Customers who still owe (${r.owing.length}) · ${money0(r.summary.owed)}`, 'As at today. Late customers first. Paid = deposit + installments paid so far.');
    table([
      { h: 'Customer', w: 0.2, fn: (o) => `${o.name}${o.account ? `\n${o.account}` : ''}` }, { h: 'Phone no.', w: 0.12, key: 'phone' },
      { h: 'Phone / DSR', w: 0.16, fn: (o) => `${o.model}\n${o.dsr}` }, { h: 'Paid', w: 0.11, align: 'right', fn: (o) => money0(o.paid) },
      { h: 'Balance', w: 0.11, align: 'right', fn: (o) => money0(o.balance) }, { h: 'Late fees', w: 0.08, align: 'right', fn: (o) => (o.fees ? money0(o.fees) : '-') },
      { h: 'Next due', w: 0.1, fn: (o) => shortDate(o.next_due) },
      { h: 'Status', w: 0.12, key: 'status', bold: true, color: (o) => (o.late || o.status === 'Locked' || o.status === 'Repossessed' ? RED : GREEN) },
    ], r.owing, {
      total: ['Total', '', '', money0(r.owing.reduce((a, o) => a + o.paid, 0)), money0(r.owing.reduce((a, o) => a + o.balance, 0)), money0(r.owing.reduce((a, o) => a + o.fees, 0)), '', ''],
      empty: 'Nobody owes anything.',
    });

    // ── 12. Stock ────────────────────────────────────────────────────────
    const now = Date.now();
    section(`Phones in stock (${r.stock.length})`, 'Enrolled phones not yet sold, as at today. Oldest first.');
    table([
      { h: 'Phone', w: 0.2, fn: (d) => cleanModel(d.model) }, { h: 'IMEI', w: 0.18, fn: (d) => d.imei || '-' },
      { h: 'With', w: 0.2, fn: (d) => (d.held_by ? `${d.held_by.name}${d.held_by.staff_id ? ` (${d.held_by.staff_id})` : ''}` : 'Office') },
      { h: 'In stock', w: 0.1, align: 'right', fn: (d) => `${Math.floor((now - new Date(d.createdAt)) / DAY)} days`, color: (d) => (now - new Date(d.createdAt) > 30 * DAY ? RED : DARK) },
      { h: 'Last seen', w: 0.1, fn: (d) => shortDate(d.agent?.last_heartbeat) },
      { h: 'Cost', w: 0.11, align: 'right', fn: (d) => (d.cost_price != null ? money0(d.cost_price) : '-') },
      { h: 'Price', w: 0.11, align: 'right', fn: (d) => (d.price_set_by_admin && d.price ? money0(d.price) : 'no price') },
    ], r.stock, {
      total: ['Total', '', '', '', '', money0(r.stock.reduce((a, d) => a + (d.cost_price || 0), 0)), money0(r.stock.reduce((a, d) => a + (d.price_set_by_admin ? d.price || 0 : 0), 0))],
      empty: 'No phones in stock.',
    });

    // Footer on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // writing in the margin must not start a new page
      doc.fillColor(MUTED).font('Helvetica').fontSize(7.5)
        .text(`${r.business} · Report ${r.title} · Confidential · Page ${i + 1} of ${range.count}`, M, doc.page.height - M + 4, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

/** Short SMS summary for the company numbers. */
function monthlySms(r) {
  const s = r.summary;
  return `Dan & Dor Solar ${r.title} report: ${s.sold} phones sold, ${money0(s.collected)} collected, ${money0(s.owed)} still owed, ${s.late_count} customers late, ${s.stock} phones in stock. Full PDF: Business page > Reports.`;
}

const fileSlug = (r) => `dan-dor-report-${r.key}${r.branch ? `-${r.branch.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`;

async function monthlyReport(opts = {}) {
  const o = typeof opts === 'string' ? { month: opts } : opts;
  const data = await monthlyReportData(o);
  const pdf = await monthlyReportPdf(data);
  return { data, pdf, filename: `${fileSlug(data)}.pdf` };
}

/** 1st of the month: email last month's report and text the summary. */
async function sendMonthlyReport({ month } = {}) {
  const logger = require('./logger');
  const { data, pdf, filename } = await monthlyReport({ month });
  const settings = await Settings.getSingleton().catch(() => null);
  const to = settings?.ceo_report_email || process.env.ADMIN_EMAIL || process.env.MAIL_FROM;
  const { send, emailConfigured } = require('./email');
  let emailed = false;
  let xlsx = null;
  try { xlsx = await require('./reportExcel').reportWorkbook(data); } catch (e) { logger.warn('[monthly-report] Excel skipped: %s', e.message); }
  if (to && emailConfigured()) {
    try {
      await send({
        to,
        toName: 'CEO',
        subject: `${data.business}: monthly report ${data.title}`,
        attachments: [{ filename, content: pdf }, ...(xlsx ? [{ filename: `${fileSlug(data)}.xlsx`, content: xlsx }] : [])],
        html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto"><h2 style="color:#EA580C">Monthly report: ${data.title}</h2>
          <p>${monthlySms(data).replace('Full PDF: Business page > Reports.', '')}</p>
          <p>The full report is attached as a PDF, and the same figures as an Excel file for the accountant.</p>
          <p style="color:#9ca3af;font-size:12px">Confidential. ${data.business}</p></div>`,
        text: `${monthlySms(data)}\n\nThe full report is attached.`,
      });
      emailed = true;
      logger.info('[monthly-report] %s emailed to %s', data.month, to);
    } catch (e) {
      logger.error('[monthly-report] email failed: %s', e.message);
    }
  } else {
    logger.warn('[monthly-report] Not emailed: set the report email on the Business page (or ADMIN_EMAIL) and an email provider.');
  }
  try {
    const { sendCompanyAlert } = require('./companyAlert');
    await sendCompanyAlert(monthlySms(data), { tag: 'monthly-report' });
  } catch (e) {
    logger.error('[monthly-report] SMS failed: %s', e.message);
  }
  return { emailed, to: emailed ? to : null, month: data.month };
}

module.exports = { monthlyReport, monthlyReportData, monthlyReportPdf, sendMonthlyReport, monthlySms, periodRange, fileSlug, cleanModel };
