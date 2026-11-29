/**
 * Monthly CEO report (PDF): everything about one month in one document.
 *  1. Summary (sales, money in, profit, money owed, late customers, stock)
 *  2. Money in by payment method
 *  3. Branches and DSRs
 *  4. Sales made this month
 *  5. Every payment this month (and cancelled ones, for the record)
 *  6. Every customer who still owes, and how much
 *  7. Phones in stock (available to sell)
 * Downloaded from Business → "Monthly report (PDF)", and emailed on the 1st.
 */
const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const InstallmentPlan = require('../models/InstallmentPlan');
const Payment = require('../models/Payment');
const Device = require('../models/Device');
const Settings = require('../models/Settings');
const { businessDashboard, monthRange } = require('./businessDashboard');
const { amountDue } = require('./payLink');
const { normalizeBranch } = require('./branch');

const ORANGE = '#EA580C';
const DARK = '#111827';
const MUTED = '#6b7280';
const LINE = '#e5e7eb';
const ZEBRA = '#f9fafb';
const RED = '#b91c1c';
const M = 36; // page margin
const DAY = 24 * 60 * 60 * 1000;

const money = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const money0 = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: 0 })}`;
const date = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra' }) : '-');
const shortDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Africa/Accra' }) : '-');
const monthTitle = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
};
const cleanModel = (m) => {
  const w = String(m || '').trim().split(/\s+/).filter(Boolean);
  if (w.length > 1 && w[0].toLowerCase() === w[1].toLowerCase()) w.splice(1, 1);
  if (w[0] && /^[a-zA-Z]+$/.test(w[0])) w[0] = w[0][0].toUpperCase() + w[0].slice(1).toLowerCase();
  return w.join(' ') || 'Phone';
};
const METHOD = { paystack: 'Paystack (MoMo/card)', manual_cash: 'Cash', manual_momo: 'MoMo to company', manual_bank: 'Bank transfer' };
const dsrName = (u) => (u && u.role === 'staff' ? u.name : 'Office');

/** Everything the report needs for [month] ('YYYY-MM'; default: last month). */
async function monthlyReportData(month) {
  let key = month;
  if (!/^\d{4}-\d{2}$/.test(String(key || ''))) {
    const now = new Date();
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
    key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  }
  const rg = monthRange(key);
  const summary = await businessDashboard({ month: key });

  const payPopulate = [
    { path: 'customer_id', select: 'full_name phone user_id', populate: { path: 'user_id', select: 'account_number' } },
    { path: 'paid_by.user_id', select: 'name role' },
    { path: 'installment_plan_id', select: 'created_by', populate: { path: 'created_by', select: 'name role' } },
  ];
  const [payments, cancelled, plans, stock, settings] = await Promise.all([
    Payment.find({ payment_date: { $gte: rg.from, $lt: rg.to } }).sort({ payment_date: 1 }).populate(payPopulate).lean(),
    Payment.find({ payment_date: { $gte: rg.from, $lt: rg.to }, voided: true }).setOptions({ includeVoided: true })
      .sort({ payment_date: 1 }).populate(payPopulate).lean(),
    InstallmentPlan.find({ status: { $in: ['active', 'defaulted', 'completed', 'closed', 'repossessed'] } })
      .populate({ path: 'customer_id', select: 'full_name phone deleted_at user_id', populate: { path: 'user_id', select: 'account_number' } })
      .populate({ path: 'device_id', select: 'model imei lock_status cost_price' })
      .populate({ path: 'created_by', select: 'name role branch' })
      .lean(),
    Device.find({ 'agent.enrolled': true, assigned_to: null })
      .select('model imei price price_set_by_admin cost_price held_by agent.last_heartbeat agent.desired_lock_state createdAt')
      .populate({ path: 'held_by', select: 'name staff_id' })
      .sort({ createdAt: 1 }).lean(),
    Settings.getSingleton().catch(() => null),
  ]);

  const byMethod = {};
  for (const p of payments) {
    const k = METHOD[p.payment_method] ? p.payment_method : 'other';
    byMethod[k] = byMethod[k] || { count: 0, amount: 0 };
    byMethod[k].count += 1; byMethod[k].amount += p.amount || 0;
  }
  const soldAt = (p) => new Date(p.activated_at || p.createdAt);
  const sales = plans.filter((p) => soldAt(p) >= rg.from && soldAt(p) < rg.to).sort((a, b) => soldAt(a) - soldAt(b));
  const now = new Date();
  const owing = plans
    .filter((p) => ['active', 'defaulted', 'repossessed'].includes(p.status) && !p.customer_id?.deleted_at)
    .map((p) => {
      const late = p.next_due_date && new Date(p.next_due_date) < now ? Math.max(1, Math.floor((now - new Date(p.next_due_date)) / DAY)) : 0;
      const financed = Math.max(0, (p.total_price || 0) - (p.down_payment || 0));
      return {
        name: p.customer_id?.full_name || 'Customer',
        account: p.customer_id?.user_id?.account_number || '',
        phone: p.customer_id?.phone || '',
        model: cleanModel(p.device_id?.model),
        dsr: dsrName(p.created_by),
        paid: (p.down_payment || 0) + Math.max(0, financed - (p.remaining_balance || 0)),
        balance: p.remaining_balance || 0,
        fees: p.penalty_balance || 0,
        due_now: late ? amountDue(p) : 0,
        next_due: p.next_due_date,
        late,
        status: p.status === 'repossessed' ? 'Repossessed' : p.device_id?.lock_status === 'locked' ? 'Locked' : late ? `${late} day${late === 1 ? '' : 's'} late` : 'On time',
      };
    })
    .sort((a, b) => b.late - a.late || b.balance - a.balance);

  const lockedPhones = plans.filter((p) => ['active', 'defaulted'].includes(p.status) && p.device_id?.lock_status === 'locked').length;
  const branchCollected = new Map();
  for (const p of payments) {
    const u = p.installment_plan_id?.created_by;
    const br = u?.role === 'staff' ? (normalizeBranch(u.branch) || 'No branch') : 'Office';
    branchCollected.set(br, (branchCollected.get(br) || 0) + (p.amount || 0));
  }

  return {
    month: key,
    title: monthTitle(key),
    business: process.env.BUSINESS_NAME || 'Dan & Dor Solar Company Ltd.',
    generated_at: new Date(),
    summary,
    deposits: sales.reduce((s, p) => s + (p.down_payment || 0), 0),
    sales_value: sales.reduce((s, p) => s + (p.total_price || 0), 0),
    by_method: byMethod,
    payments,
    cancelled,
    sales,
    owing,
    locked_phones: lockedPhones,
    stock,
    branch_collected: branchCollected,
    logo_url: settings?.logo_url || null,
  };
}

/** Build the PDF; resolves to a Buffer. */
function monthlyReportPdf(r) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info: { Title: `${r.business} - Monthly report ${r.title}`, Author: r.business } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - M * 2;
    const bottom = () => doc.page.height - M - 18;
    const ensure = (h) => { if (doc.y + h > bottom()) doc.addPage(); };

    const section = (num, title, note) => {
      ensure(60);
      doc.moveDown(0.6);
      const y = doc.y;
      doc.rect(M, y, 4, 16).fill(ORANGE);
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(13).text(`${num}. ${title}`, M + 10, y + 1);
      if (note) doc.fillColor(MUTED).font('Helvetica').fontSize(8.5).text(note, M + 10, doc.y + 1, { width: W - 10 });
      doc.moveDown(0.5);
      doc.x = M;
    };

    /** Table with a repeated header row on each page. cols: [{ h, w, align, key|fn, color? }] */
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
      if (!rows.length) {
        doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9).text(empty, M, doc.y + 2);
        doc.moveDown(0.4);
        return;
      }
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
          if (total[i] !== undefined && total[i] !== null) {
            doc.fillColor(DARK).font('Helvetica-Bold').fontSize(8).text(String(total[i]), x + 3, y + 4, { width: c.w * W - 6, align: c.align || 'left' });
          }
          x += c.w * W;
        });
        doc.y = y + 16;
      }
      doc.x = M;
    };

    // ── Cover / header ─────────────────────────────────────────────────────
    const logoPath = [path.join(__dirname, '../public/logo.png'), path.join(__dirname, '../../frontend/public/logo.png')].find((p) => fs.existsSync(p));
    doc.rect(0, 0, doc.page.width, 92).fill(ORANGE);
    if (logoPath) { try { doc.roundedRect(M, 18, 56, 56, 10).fill('#ffffff'); doc.image(logoPath, M + 3, 21, { width: 50, height: 50 }); } catch { /* no logo */ } }
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(20).text(`Monthly report: ${r.title}`, M + 70, 26);
    doc.font('Helvetica').fontSize(10).text(`${r.business} · prepared for the CEO · made ${date(r.generated_at)}`, M + 70, 52);
    doc.y = 108; doc.x = M;

    // ── 1. Summary ────────────────────────────────────────────────────────
    const s = r.summary;
    const lateCount = s.late.reduce((a, b) => a + b.count, 0);
    const lateAmount = s.late.reduce((a, b) => a + b.amount, 0);
    const atOffice = r.stock.filter((d) => !d.held_by).length;
    const tiles = [
      ['Phones sold', `${s.sold.count}`, `${s.sold.change >= 0 ? '+' : ''}${s.sold.change} vs last month`],
      ['Sales value', money0(r.sales_value), `deposits ${money0(r.deposits)}`],
      ['Money collected', money0(s.collected.amount), `${s.collected.payments} payments${s.collected.change_pct == null ? '' : ` · ${s.collected.change_pct >= 0 ? '+' : ''}${s.collected.change_pct}% vs last month`}`],
      ['Profit (known cost)', money0(s.profit.amount), `${s.profit.costed} of ${s.profit.of} phones costed`],
      ['Still owed (today)', money0(s.owed.amount), `${s.owed.plans} open plans`],
      ['Customers late (today)', `${lateCount}`, `${money0(lateAmount)} due now`],
      ['Phones locked (today)', `${r.locked_phones}`, 'customers behind on payment'],
      ['Phones in stock (today)', `${r.stock.length}`, `${atOffice} at office · ${r.stock.length - atOffice} with DSRs`],
    ];
    if (s.target.phones) tiles.push(['Sales target', `${s.target.sold} / ${s.target.phones}`, s.target.left ? `${s.target.left} short` : 'target reached']);
    const tw = (W - 10) / 2; const th = 46;
    tiles.forEach((t, i) => {
      const col = i % 2; const row = Math.floor(i / 2);
      const x = M + col * (tw + 10); const y = 108 + row * (th + 8);
      doc.roundedRect(x, y, tw, th, 6).fillAndStroke('#ffffff', LINE);
      doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(t[0], x + 10, y + 7, { width: tw - 20 });
      doc.fillColor(DARK).font('Helvetica-Bold').fontSize(15).text(t[1], x + 10, y + 18, { width: tw - 20 });
      doc.fillColor(MUTED).font('Helvetica').fontSize(7.5).text(t[2], x + tw / 2, y + 23, { width: tw / 2 - 10, align: 'right' });
    });
    doc.y = 108 + Math.ceil(tiles.length / 2) * (th + 8) + 4;
    doc.x = M;
    doc.fillColor(MUTED).font('Helvetica').fontSize(8)
      .text('"Today" figures are as at the time this report was made. A sale counts in the month its deposit was paid. Cancelled payments are left out of every total (listed in section 5).', M, doc.y, { width: W });

    // ── 2. Money in by method ─────────────────────────────────────────────
    section(2, 'Money in, by payment method');
    const mrows = Object.entries(r.by_method).map(([k, v]) => ({ m: METHOD[k] || 'Other', n: v.count, a: v.amount })).sort((a, b) => b.a - a.a);
    table([
      { h: 'Method', w: 0.5, key: 'm' },
      { h: 'Payments', w: 0.2, align: 'right', key: 'n' },
      { h: 'Amount', w: 0.3, align: 'right', fn: (x) => money(x.a) },
    ], mrows, { total: ['Total', mrows.reduce((a, b) => a + b.n, 0), money(mrows.reduce((a, b) => a + b.a, 0))], empty: 'No payments this month.' });

    // ── 3. Branches and DSRs ─────────────────────────────────────────────
    section(3, 'Branches and DSRs', 'Money collected = payments this month from the branch\'s / DSR\'s customers. On time = their customers not late today.');
    const brows = [...new Set([...s.branches.map((b) => b.branch), ...r.branch_collected.keys()])].map((b) => ({
      b, sold: (s.branches.find((x) => x.branch === b) || {}).sold || 0, col: r.branch_collected.get(b) || 0,
    })).sort((a, b) => b.sold - a.sold || b.col - a.col);
    table([
      { h: 'Branch', w: 0.5, key: 'b' },
      { h: 'Phones sold', w: 0.2, align: 'right', key: 'sold' },
      { h: 'Money collected', w: 0.3, align: 'right', fn: (x) => money(x.col) },
    ], brows, { empty: 'No branch activity this month.' });
    doc.moveDown(0.4);
    table([
      { h: 'DSR', w: 0.3, key: 'name', bold: true },
      { h: 'Branch', w: 0.18, fn: (x) => x.branch || '-' },
      { h: 'Sold', w: 0.1, align: 'right', key: 'sold' },
      { h: 'Customers', w: 0.12, align: 'right', key: 'active' },
      { h: 'Late', w: 0.08, align: 'right', key: 'late' },
      { h: 'On time', w: 0.1, align: 'right', fn: (x) => (x.on_time_pct == null ? '-' : `${x.on_time_pct}%`) },
      { h: 'Commission', w: 0.12, align: 'right', fn: (x) => money0(x.commission) },
    ], s.top_dsrs, { empty: 'No DSR activity this month.' });

    // ── 4. Sales ─────────────────────────────────────────────────────────
    section(4, `Sales this month (${r.sales.length})`);
    table([
      { h: 'Date', w: 0.1, fn: (p) => shortDate(p.activated_at || p.createdAt) },
      { h: 'Customer', w: 0.22, fn: (p) => p.customer_id?.full_name || '-' },
      { h: 'Phone', w: 0.2, fn: (p) => `${cleanModel(p.device_id?.model)}${p.device_id?.imei ? `\n…${String(p.device_id.imei).slice(-6)}` : ''}` },
      { h: 'DSR', w: 0.14, fn: (p) => dsrName(p.created_by) },
      { h: 'Plan', w: 0.1, fn: (p) => `${p.total_payments || ''} ${p.frequency || ''}` },
      { h: 'Price', w: 0.12, align: 'right', fn: (p) => money0(p.total_price) },
      { h: 'Deposit', w: 0.12, align: 'right', fn: (p) => money0(p.down_payment) },
    ], r.sales, { total: ['', 'Total', '', '', '', money0(r.sales_value), money0(r.deposits)], empty: 'No sales this month.' });

    // ── 5. Payments ──────────────────────────────────────────────────────
    section(5, `Every payment this month (${r.payments.length})`);
    const by = (p) => (p.payment_method === 'paystack' ? 'Paystack' : p.paid_by?.user_id?.name || (p.paid_by?.user_role === 'api' ? 'Shop system' : '-'));
    table([
      { h: 'Date', w: 0.1, fn: (p) => shortDate(p.payment_date) },
      { h: 'Customer', w: 0.24, fn: (p) => p.customer_id?.full_name || '-' },
      { h: 'Account', w: 0.15, fn: (p) => p.customer_id?.user_id?.account_number || '-' },
      { h: 'Type', w: 0.1, fn: (p) => (Payment.isDeposit(p) ? 'Deposit' : 'Installment') },
      { h: 'Method', w: 0.14, fn: (p) => METHOD[p.payment_method] || p.payment_method },
      { h: 'By', w: 0.12, fn: by },
      { h: 'Amount', w: 0.15, align: 'right', fn: (p) => money(p.amount) },
    ], r.payments, { total: ['', 'Total', '', '', '', '', money(r.payments.reduce((a, p) => a + (p.amount || 0), 0))], empty: 'No payments this month.' });
    if (r.cancelled.length) {
      doc.moveDown(0.4);
      doc.fillColor(RED).font('Helvetica-Bold').fontSize(9).text(`Cancelled payments (${r.cancelled.length}): not counted above`, M, doc.y);
      doc.moveDown(0.2);
      table([
        { h: 'Date', w: 0.1, fn: (p) => shortDate(p.payment_date) },
        { h: 'Customer', w: 0.24, fn: (p) => p.customer_id?.full_name || '-' },
        { h: 'Reason', w: 0.51, fn: (p) => p.void_reason || '-' },
        { h: 'Amount', w: 0.15, align: 'right', fn: (p) => money(p.amount) },
      ], r.cancelled);
    }

    // ── 6. Customers who owe ─────────────────────────────────────────────
    const owedTotal = r.owing.reduce((a, o) => a + o.balance + o.fees, 0);
    section(6, `Customers who still owe (${r.owing.length}) · ${money0(owedTotal)}`, 'As at today. Late customers first. Paid = deposit + installments paid so far.');
    table([
      { h: 'Customer', w: 0.2, fn: (o) => `${o.name}${o.account ? `\n${o.account}` : ''}` },
      { h: 'Phone no.', w: 0.12, key: 'phone' },
      { h: 'Phone / DSR', w: 0.16, fn: (o) => `${o.model}\n${o.dsr}` },
      { h: 'Paid', w: 0.11, align: 'right', fn: (o) => money0(o.paid) },
      { h: 'Balance', w: 0.11, align: 'right', fn: (o) => money0(o.balance) },
      { h: 'Late fees', w: 0.08, align: 'right', fn: (o) => (o.fees ? money0(o.fees) : '-') },
      { h: 'Next due', w: 0.1, fn: (o) => shortDate(o.next_due) },
      { h: 'Status', w: 0.12, key: 'status', bold: true, color: (o) => (o.late || o.status === 'Locked' ? RED : '#15803d') },
    ], r.owing, {
      total: ['Total', '', '', money0(r.owing.reduce((a, o) => a + o.paid, 0)), money0(r.owing.reduce((a, o) => a + o.balance, 0)), money0(r.owing.reduce((a, o) => a + o.fees, 0)), '', ''],
      empty: 'Nobody owes anything.',
    });

    // ── 7. Stock ─────────────────────────────────────────────────────────
    const stockValue = r.stock.reduce((a, d) => a + (d.price_set_by_admin ? d.price || 0 : 0), 0);
    const stockCost = r.stock.reduce((a, d) => a + (d.cost_price || 0), 0);
    section(7, `Phones in stock (${r.stock.length})`, 'Enrolled phones not yet sold, as at today.');
    table([
      { h: 'Phone', w: 0.24, fn: (d) => cleanModel(d.model) },
      { h: 'IMEI', w: 0.2, fn: (d) => d.imei || '-' },
      { h: 'With', w: 0.2, fn: (d) => (d.held_by ? `${d.held_by.name}${d.held_by.staff_id ? ` (${d.held_by.staff_id})` : ''}` : 'Office') },
      { h: 'Last seen', w: 0.12, fn: (d) => shortDate(d.agent?.last_heartbeat) },
      { h: 'Cost', w: 0.12, align: 'right', fn: (d) => (d.cost_price != null ? money0(d.cost_price) : '-') },
      { h: 'Price', w: 0.12, align: 'right', fn: (d) => (d.price_set_by_admin && d.price ? money0(d.price) : 'no price') },
    ], r.stock, { total: ['Total', '', '', '', money0(stockCost), money0(stockValue)], empty: 'No phones in stock.' });

    // Page numbers / footer
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0; // writing in the margin must not start a new page
      doc.fillColor(MUTED).font('Helvetica').fontSize(7.5)
        .text(`${r.business} · Monthly report ${r.title} · Confidential · Page ${i + 1} of ${range.count}`, M, doc.page.height - M + 4, { width: W, align: 'center', lineBreak: false });
    }
    doc.end();
  });
}

/** Short SMS summary for the company numbers. */
function monthlySms(r) {
  const s = r.summary;
  const late = s.late.reduce((a, b) => a + b.count, 0);
  return `Dan & Dor Solar ${r.title} report: ${s.sold.count} phones sold, ${money0(s.collected.amount)} collected, ${money0(s.owed.amount)} still owed, ${late} customers late, ${r.stock.length} phones in stock. Full PDF: Business page > Monthly report.`;
}

/** 1st of the month: email last month's report and text the summary. */
async function sendMonthlyReport({ month } = {}) {
  const logger = require('./logger');
  const { data, pdf, filename } = await monthlyReport(month);
  const settings = await Settings.getSingleton().catch(() => null);
  const to = settings?.ceo_report_email || process.env.ADMIN_EMAIL || process.env.MAIL_FROM;
  const { send, emailConfigured } = require('./email');
  let emailed = false;
  if (to && emailConfigured()) {
    try {
      await send({
        to,
        toName: 'CEO',
        subject: `${data.business}: monthly report ${data.title}`,
        attachments: [{ filename, content: pdf }],
        html: `<div style="font-family:Arial,sans-serif;max-width:520px;margin:auto"><h2 style="color:#EA580C">Monthly report: ${data.title}</h2>
          <p>${monthlySms(data).replace('Full PDF: Business page > Monthly report.', '')}</p>
          <p>The full report (payments, customers who owe, phones in stock, DSRs) is attached as a PDF.</p>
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

async function monthlyReport(month) {
  const data = await monthlyReportData(month);
  const pdf = await monthlyReportPdf(data);
  return { data, pdf, filename: `dan-dor-monthly-report-${data.month}.pdf` };
}

module.exports = { monthlyReport, monthlyReportData, monthlyReportPdf, sendMonthlyReport, monthlySms };
