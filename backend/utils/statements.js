/**
 * One-page-style statements:
 *  - DSR monthly statement: sales, commission earned / paid / still owed,
 *    their customers and who is late, rank among DSRs.
 *  - Customer statement: the plan, every payment (cancelled ones marked) and
 *    what is still owed.
 * Plus the Monday SMS with last week's numbers.
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const User = require('../models/User');
const Customer = require('../models/Customer');
const { amountDue } = require('./payLink');
const { normalizeBranch } = require('./branch');
const { periodRange, cleanModel } = require('./monthlyReport');

const ORANGE = '#EA580C'; const DARK = '#111827'; const MUTED = '#6b7280'; const LINE = '#e5e7eb'; const ZEBRA = '#f9fafb';
const RED = '#b91c1c'; const GREEN = '#15803d';
const M = 40; const DAY = 24 * 60 * 60 * 1000;
const money = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money0 = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: 0 })}`;
const date = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra' }) : '-');
const METHOD = { paystack: 'Paystack (MoMo/card)', manual_cash: 'Cash', manual_momo: 'MoMo to company', manual_bank: 'Bank transfer' };
const BUSINESS = () => process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.';
const SOLD = ['active', 'defaulted', 'completed', 'closed', 'repossessed'];

/** A small PDF kit: header, tiles, section titles, tables, footer. */
function makeDoc(title, subtitle) {
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: title, Author: BUSINESS() } });
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const W = doc.page.width - M * 2;
  const bottom = () => doc.page.height - M - 16;
  const ensure = (h) => { if (doc.y + h > bottom()) doc.addPage(); };
  const logo = [path.join(__dirname, '../public/logo.png'), path.join(__dirname, '../../frontend/public/logo.png')].find((p) => fs.existsSync(p));
  doc.rect(0, 0, doc.page.width, 84).fill(ORANGE);
  if (logo) { try { doc.roundedRect(M, 16, 52, 52, 10).fill('#fff'); doc.image(logo, M + 3, 19, { width: 46, height: 46 }); } catch { /* no logo */ } }
  doc.fillColor('#fff').font('Helvetica-Bold').fontSize(18).text(title, M + 64, 24, { width: W - 64 });
  doc.font('Helvetica').fontSize(9.5).text(subtitle, M + 64, 50, { width: W - 64 });
  doc.y = 100; doc.x = M;

  const k = {
    doc, W,
    tiles(items) {
      const tw = (W - 20) / 3; const th = 44; const y0 = doc.y;
      items.forEach((t, i) => {
        const x = M + (i % 3) * (tw + 10); const y = y0 + Math.floor(i / 3) * (th + 8);
        doc.roundedRect(x, y, tw, th, 6).fillAndStroke('#fff', LINE);
        doc.fillColor(MUTED).font('Helvetica').fontSize(7.8).text(t[0], x + 9, y + 7, { width: tw - 18 });
        doc.fillColor(t[2] || DARK).font('Helvetica-Bold').fontSize(14).text(t[1], x + 9, y + 19, { width: tw - 18 });
      });
      doc.y = y0 + Math.ceil(items.length / 3) * (th + 8) + 2; doc.x = M;
    },
    section(t, note) {
      ensure(60); doc.moveDown(0.6);
      const y = doc.y; doc.rect(M, y, 4, 15).fill(ORANGE);
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(12).text(t, M + 10, y + 1);
      if (note) doc.fillColor(MUTED).font('Helvetica').fontSize(8.3).text(note, M + 10, doc.y + 1, { width: W - 10 });
      doc.moveDown(0.4); doc.x = M;
    },
    text(t, o = {}) { doc.fillColor(o.color || MUTED).font(o.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(o.size || 8.5).text(t, M, doc.y, { width: W }); doc.x = M; },
    table(cols, rows, { total, empty = 'None.' } = {}) {
      const fsz = 8;
      const rowH = (cells) => { doc.font('Helvetica').fontSize(fsz); return Math.max(15, ...cells.map((t, i) => doc.heightOfString(String(t), { width: cols[i].w * W - 6 }) + 6)); };
      const head = () => {
        ensure(34); const y = doc.y; doc.rect(M, y, W, 16).fill('#fff7ed');
        let x = M; doc.fillColor('#9a3412').font('Helvetica-Bold').fontSize(7.8);
        for (const c of cols) { doc.text(c.h, x + 3, y + 4.5, { width: c.w * W - 6, align: c.align || 'left' }); x += c.w * W; }
        doc.y = y + 16;
      };
      if (!rows.length) { doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9).text(empty, M, doc.y + 2); doc.moveDown(0.4); doc.x = M; return; }
      head();
      rows.forEach((row, ri) => {
        const cells = cols.map((c) => (c.fn ? c.fn(row) : row[c.key]) ?? '');
        const h = rowH(cells);
        if (doc.y + h > bottom()) { doc.addPage(); head(); }
        const y = doc.y; if (ri % 2) doc.rect(M, y, W, h).fill(ZEBRA);
        let x = M;
        cells.forEach((t, i) => {
          const c = cols[i];
          doc.fillColor(c.color ? c.color(row) || DARK : DARK).font(c.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(fsz).text(String(t), x + 3, y + 3.5, { width: c.w * W - 6, align: c.align || 'left' });
          x += c.w * W;
        });
        doc.y = y + h;
      });
      if (total) {
        const y = doc.y; doc.moveTo(M, y).lineTo(M + W, y).strokeColor(ORANGE).lineWidth(1).stroke();
        let x = M;
        cols.forEach((c, i) => { if (total[i] != null && total[i] !== '') doc.fillColor(DARK).font('Helvetica-Bold').fontSize(8.2).text(String(total[i]), x + 3, y + 4, { width: c.w * W - 6, align: c.align || 'left' }); x += c.w * W; });
        doc.y = y + 16;
      }
      doc.x = M;
    },
    finish(footer) {
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i); doc.page.margins.bottom = 0;
        doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(`${footer} · Page ${i + 1} of ${range.count}`, M, doc.page.height - M + 4, { width: W, align: 'center', lineBreak: false });
      }
      doc.end();
      return done;
    },
  };
  return k;
}

// ── DSR monthly statement ────────────────────────────────────────────────
async function dsrStatement(staffId, month) {
  // Default: this month so far.
  const n = new Date();
  const rg = periodRange({ month: month || `${n.getUTCFullYear()}-${String(n.getUTCMonth() + 1).padStart(2, '0')}` });
  const staff = await User.findOne({ _id: staffId, role: 'staff' }).select('name staff_id branch phone commission_per_sale').lean();
  if (!staff) { const e = new Error('Staff member not found.'); e.status = 404; throw e; }
  const rate = Number(staff.commission_per_sale) || 85;
  const now = new Date();
  const CommissionPayout = require('../models/CommissionPayout');
  const [plans, payouts, allMonthPlans] = await Promise.all([
    InstallmentPlan.find({ created_by: staff._id, status: { $in: SOLD } })
      .populate({ path: 'customer_id', select: 'full_name phone deleted_at' })
      .populate({ path: 'device_id', select: 'model imei lock_status' }).lean(),
    CommissionPayout.find({ staff_id: staff._id, status: 'success' }).sort({ createdAt: 1 }).lean(),
    InstallmentPlan.find({ status: { $in: SOLD }, $or: [{ activated_at: { $gte: rg.from, $lt: rg.to } }, { activated_at: null, createdAt: { $gte: rg.from, $lt: rg.to } }] })
      .select('created_by').populate({ path: 'created_by', select: 'role name' }).lean(),
  ]);
  const soldAt = (p) => new Date(p.activated_at || p.createdAt);
  const sales = plans.filter((p) => soldAt(p) >= rg.from && soldAt(p) < rg.to).sort((a, b) => soldAt(a) - soldAt(b));
  const allTimeSold = plans.length;
  const paidOut = payouts.reduce((s, p) => s + (p.amount || 0), 0);
  const paidSales = payouts.reduce((s, p) => s + (p.sales_count || 0), 0);
  const paidThisMonth = payouts.filter((p) => p.createdAt >= rg.from && p.createdAt < rg.to);
  const owed = Math.max(0, allTimeSold - paidSales) * rate;
  const open = plans.filter((p) => ['active', 'defaulted'].includes(p.status) && !p.customer_id?.deleted_at);
  const customers = open.map((p) => {
    const late = p.next_due_date && new Date(p.next_due_date) < now ? Math.max(1, Math.floor((now - new Date(p.next_due_date)) / DAY)) : 0;
    return { name: p.customer_id?.full_name || 'Customer', phone: p.customer_id?.phone || '', model: cleanModel(p.device_id?.model),
      late, due_now: late ? amountDue(p) : 0, next: p.next_due_date, balance: (p.remaining_balance || 0) + (p.penalty_balance || 0),
      status: p.device_id?.lock_status === 'locked' ? 'Locked' : late ? `${late} day${late === 1 ? '' : 's'} late` : 'On time' };
  }).sort((a, b) => b.late - a.late);
  const lateCount = customers.filter((c) => c.late).length;
  const planIds = plans.map((p) => p._id);
  const collected = await Payment.aggregate([{ $match: { installment_plan_id: { $in: planIds }, payment_date: { $gte: rg.from, $lt: rg.to } } }, { $group: { _id: null, t: { $sum: '$amount' } } }]);
  // Rank by phones sold this month.
  const counts = new Map();
  allMonthPlans.forEach((p) => { if (p.created_by?.role === 'staff') counts.set(String(p.created_by._id), (counts.get(String(p.created_by._id)) || 0) + 1); });
  const mine = counts.get(String(staff._id)) || 0;
  const rank = mine ? [...counts.values()].filter((n) => n > mine).length + 1 : null;

  const k = makeDoc(`DSR statement: ${rg.title}`, `${staff.name}${staff.staff_id ? ` (${staff.staff_id})` : ''} · ${normalizeBranch(staff.branch) || 'No branch'} · ${BUSINESS()} · made ${date(now)}`);
  k.tiles([
    ['Phones sold this month', `${sales.length}`],
    ['Commission earned this month', money0(sales.length * rate)],
    ['Rank among DSRs', rank ? `#${rank} of ${counts.size}` : '-'],
    ['Commission paid this month', money0(paidThisMonth.reduce((s, p) => s + (p.amount || 0), 0))],
    ['Commission still owed (all time)', money0(owed), owed ? ORANGE : DARK],
    ['Collected from your customers', money0(collected[0]?.t || 0)],
    ['Your active customers', `${open.length}`],
    ['Late today', `${lateCount}`, lateCount ? RED : GREEN],
    ['Paying on time', open.length ? `${Math.round(((open.length - lateCount) / open.length) * 100)}%` : '-'],
  ]);
  k.text(`Commission: GHS ${rate} per phone whose deposit is paid. All time: ${allTimeSold} phones sold, ${money0(allTimeSold * rate)} earned, ${money0(paidOut)} paid.`, { size: 8 });
  k.section(`Your sales this month (${sales.length})`);
  k.table([{ h: 'Date', w: 0.14, fn: (p) => date(soldAt(p)) }, { h: 'Customer', w: 0.3, fn: (p) => p.customer_id?.full_name || '-' },
    { h: 'Phone', w: 0.24, fn: (p) => cleanModel(p.device_id?.model) }, { h: 'Price', w: 0.16, align: 'right', fn: (p) => money0(p.total_price) },
    { h: 'Commission', w: 0.16, align: 'right', fn: () => money0(rate) }], sales, { total: ['', 'Total', '', money0(sales.reduce((s, p) => s + (p.total_price || 0), 0)), money0(sales.length * rate)], empty: 'No sales this month.' });
  k.section('Commission payments this month');
  k.table([{ h: 'Date', w: 0.25, fn: (p) => date(p.createdAt) }, { h: 'Phones covered', w: 0.25, align: 'right', key: 'sales_count' },
    { h: 'Sent to', w: 0.25, fn: (p) => [p.network, p.momo_number].filter(Boolean).join(' ') || '-' }, { h: 'Amount', w: 0.25, align: 'right', fn: (p) => money(p.amount) }],
  paidThisMonth, { empty: 'No commission paid this month.' });
  k.section(`Your customers (${customers.length})`, 'As at today. Late customers first: call them and send them their payment link.');
  k.table([{ h: 'Customer', w: 0.24, key: 'name' }, { h: 'Phone no.', w: 0.15, key: 'phone' }, { h: 'Phone', w: 0.16, key: 'model' },
    { h: 'Due now', w: 0.13, align: 'right', fn: (c) => (c.due_now ? money0(c.due_now) : '-') }, { h: 'Next due', w: 0.13, fn: (c) => date(c.next) },
    { h: 'Status', w: 0.19, key: 'status', bold: true, color: (c) => (c.late || c.status === 'Locked' ? RED : GREEN) }], customers, { empty: 'No active customers.' });
  const pdf = await k.finish(`${BUSINESS()} · DSR statement ${rg.title} · ${staff.name}`);
  const slug = String(staff.name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return { pdf, filename: `dsr-statement-${rg.key}-${slug}.pdf` };
}

// ── Customer statement ───────────────────────────────────────────────────
async function customerStatement(customerId) {
  const customer = await Customer.findById(customerId).populate({ path: 'user_id', select: 'account_number' }).populate({ path: 'created_by', select: 'name role' }).lean();
  if (!customer) { const e = new Error('Customer not found.'); e.status = 404; throw e; }
  const plan = await InstallmentPlan.findOne({ customer_id: customer._id }).sort({ createdAt: -1 }).populate({ path: 'device_id', select: 'model imei lock_status' }).lean();
  const payments = plan ? await Payment.find({ installment_plan_id: plan._id }).setOptions({ includeVoided: true }).sort({ payment_date: 1 }).lean() : [];
  const now = new Date();
  const good = payments.filter((p) => !p.voided);
  const paid = good.reduce((s, p) => s + (p.amount || 0), 0);
  const late = plan?.next_due_date && ['active', 'defaulted'].includes(plan.status) && new Date(plan.next_due_date) < now
    ? Math.max(1, Math.floor((now - new Date(plan.next_due_date)) / DAY)) : 0;
  const statusText = !plan ? 'No plan' : plan.status === 'completed' ? 'Fully paid' : plan.status === 'active' || plan.status === 'defaulted'
    ? (late ? `${late} day${late === 1 ? '' : 's'} late` : 'Up to date') : plan.status.charAt(0).toUpperCase() + plan.status.slice(1);

  const k = makeDoc('Customer statement', `${customer.full_name} · ${customer.user_id?.account_number || ''} · ${customer.phone || ''} · made ${date(now)}`);
  k.tiles([
    ['Phone', plan ? cleanModel(plan.device_id?.model) : '-'],
    ['Price', plan ? money0(plan.total_price) : '-'],
    ['Paid so far', money0(paid)],
    ['Still owed', plan ? money0((plan.remaining_balance || 0) + (plan.penalty_balance || 0)) : '-', plan?.remaining_balance ? ORANGE : GREEN],
    [plan && plan.next_due_date && ['active', 'defaulted'].includes(plan.status) ? `${late ? 'Due now (was due' : 'Next payment ('} ${date(plan.next_due_date)})` : 'Next payment',
      plan && plan.next_due_date && ['active', 'defaulted'].includes(plan.status) ? money0(amountDue(plan)) : '-'],
    ['Status', statusText, late ? RED : GREEN],
  ]);
  if (plan) {
    k.text(`Plan: deposit ${money0(plan.down_payment)}, then ${plan.total_payments} ${plan.frequency} payments of ${money(plan.installment_amount)}. ${plan.payments_made || 0} of ${plan.total_payments} paid.${plan.penalty_balance ? ` Late fees owed: ${money(plan.penalty_balance)}.` : ''}${plan.device_id?.imei ? ` IMEI ${plan.device_id.imei}.` : ''}`, { size: 8.3, color: DARK });
    if (customer.created_by?.role === 'staff') k.text(`Sold by ${customer.created_by.name}.`, { size: 8 });
  }
  k.section(`Payments (${good.length})`, payments.length > good.length ? 'Cancelled payments are shown for the record and not counted.' : null);
  k.table([{ h: 'Date', w: 0.18, fn: (p) => date(p.payment_date) }, { h: 'Type', w: 0.16, fn: (p) => (Payment.isDeposit(p) ? 'Deposit' : 'Installment') },
    { h: 'Method', w: 0.24, fn: (p) => METHOD[p.payment_method] || p.payment_method }, { h: 'Reference', w: 0.22, fn: (p) => (p.voided ? `CANCELLED: ${p.void_reason || ''}` : p.paystack_reference || p.external_ref || '-') },
    { h: 'Amount', w: 0.2, align: 'right', fn: (p) => money(p.amount), color: (p) => (p.voided ? MUTED : DARK) }],
  payments, { total: ['', '', '', 'Total paid', money(paid)], empty: 'No payments yet.' });
  if (plan?.pay_token) k.text(`Pay online any time: ${String(process.env.PUBLIC_BACKEND_URL || 'https://dandorsolar.site').replace(/\/+$/, '')}/p/${plan.pay_token}`, { size: 8.5, color: DARK, bold: true });
  const pdf = await k.finish(`${BUSINESS()} · Statement for ${customer.full_name}`);
  const slug = String(customer.full_name).toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return { pdf, filename: `statement-${slug}.pdf` };
}

// ── Monday SMS: last 7 days ──────────────────────────────────────────────
async function weeklySummary() {
  const to = new Date(); const from = new Date(to.getTime() - 7 * DAY);
  const [sales, pay, open, stock] = await Promise.all([
    InstallmentPlan.countDocuments({ status: { $in: SOLD }, activated_at: { $gte: from, $lt: to } }),
    Payment.aggregate([{ $match: { payment_date: { $gte: from, $lt: to } } }, { $group: { _id: null, t: { $sum: '$amount' }, n: { $sum: 1 } } }]),
    InstallmentPlan.find({ status: { $in: ['active', 'defaulted'] } }).select('next_due_date remaining_balance penalty_balance').lean(),
    require('../models/Device').countDocuments({ 'agent.enrolled': true, assigned_to: null }),
  ]);
  const late = open.filter((p) => p.next_due_date && new Date(p.next_due_date) < to).length;
  const owed = open.reduce((s, p) => s + (p.remaining_balance || 0) + (p.penalty_balance || 0), 0);
  return `Dan & Dor Solar last 7 days: ${sales} phones sold, ${money0(pay[0]?.t || 0)} collected (${pay[0]?.n || 0} payments). Today: ${late} customers late, ${money0(owed)} still owed, ${stock} phones in stock.`;
}
async function sendWeeklySms() {
  const text = await weeklySummary();
  await require('./companyAlert').sendCompanyAlert(text, { tag: 'weekly-report' });
  return text;
}

module.exports = { dsrStatement, customerStatement, weeklySummary, sendWeeklySms };
