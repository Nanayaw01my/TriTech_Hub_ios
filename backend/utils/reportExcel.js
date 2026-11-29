/**
 * The CEO report as an Excel workbook (for the accountant): one sheet per
 * section, real numbers (not text) so they can be added up and filtered.
 */
const ExcelJS = require('exceljs');
const Payment = require('../models/Payment');
const { cleanModel } = require('./monthlyReport');

const METHOD = { paystack: 'Paystack (MoMo/card)', manual_cash: 'Cash', manual_momo: 'MoMo to company', manual_bank: 'Bank transfer' };
const GHS = '#,##0.00';
const dsrName = (u) => (u && u.role === 'staff' ? u.name : 'Office');
const d = (x) => (x ? new Date(x) : null);

function sheet(wb, name, columns, rows) {
  const ws = wb.addWorksheet(name.slice(0, 31), { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = columns.map((c) => ({ header: c.h, key: c.k, width: c.w || 16, style: c.money ? { numFmt: GHS } : c.date ? { numFmt: 'dd mmm yyyy' } : {} }));
  ws.getRow(1).font = { bold: true, color: { argb: 'FF9A3412' } };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF7ED' } };
  rows.forEach((r) => ws.addRow(r));
  if (rows.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  return ws;
}

/** Workbook Buffer for report data from monthlyReportData(). */
async function reportWorkbook(r) {
  const wb = new ExcelJS.Workbook();
  wb.creator = r.business;
  wb.created = new Date();
  const s = r.summary; const p = r.pnl; const e = r.expected;

  sheet(wb, 'Summary', [{ h: 'Item', k: 'k', w: 48 }, { h: 'Value', k: 'v', w: 20 }], [
    { k: 'Report', v: `${r.title} (${r.business})` },
    { k: 'Made', v: new Date(r.generated_at).toLocaleString('en-GB', { timeZone: 'Africa/Accra' }) },
    { k: 'Phones sold', v: s.sold }, { k: `Phones sold ${r.prev_word}`, v: s.prev_sold },
    { k: 'Sales value (GHS)', v: p.sales_value }, { k: 'Deposits (GHS)', v: p.deposits },
    { k: 'Money collected (GHS)', v: s.collected }, { k: `Money collected ${r.prev_word} (GHS)`, v: s.prev_collected },
    { k: 'Payments', v: s.payments_count },
    { k: 'Still owed today (GHS)', v: s.owed }, { k: 'Open plans', v: s.open_plans },
    { k: 'Customers late today', v: s.late_count }, { k: 'Overdue amount today (GHS)', v: s.late_amount },
    { k: 'Phones locked today', v: s.locked }, { k: 'Phones in stock today', v: s.stock },
    ...(s.target ? [{ k: 'Monthly sales target', v: s.target }] : []),
  ]);
  sheet(wb, 'Profit and loss', [{ h: 'Item', k: 'k', w: 60 }, { h: 'GHS', k: 'v', w: 16, money: true }], [
    { k: `Sales value of costed phones (${p.costed_count} phones)`, v: p.costed_revenue },
    { k: 'What the company paid for those phones', v: -p.phone_cost },
    { k: 'Gross profit', v: p.gross },
    { k: 'DSR commissions', v: -p.commissions },
    { k: `Paystack fees (about ${p.paystack_pct}%)`, v: -p.paystack_fees },
    ...(p.sms_count == null ? [] : [{ k: `SMS (${p.sms_count} texts)`, v: -p.sms_cost }]),
    { k: 'Profit after these costs (estimate)', v: p.net },
    { k: `Phones sold with no cost entered (left out): ${p.uncosted_count}`, v: null },
  ]);
  sheet(wb, 'Expected next month', [{ h: 'Item', k: 'k', w: 60 }, { h: 'Value', k: 'v', w: 16 }], [
    { k: `Installments due in ${e.month_title} (${e.installments}) GHS`, v: e.due },
    { k: 'Overdue today GHS', v: e.late_now },
    { k: `Collection rate in ${e.rate_month}`, v: e.rate == null ? null : Math.round(e.rate * 100) / 100 },
    { k: 'Likely to come in GHS', v: e.likely },
  ]);
  sheet(wb, 'By method', [{ h: 'Method', k: 'm', w: 26 }, { h: 'Payments', k: 'n', w: 12 }, { h: 'Amount', k: 'a', w: 16, money: true }],
    Object.entries(r.by_method).map(([k, v]) => ({ m: METHOD[k] || 'Other', n: v.count, a: v.amount })));
  sheet(wb, 'Branches', [{ h: 'Branch', k: 'branch', w: 20 }, { h: 'Sold', k: 'sold', w: 10 }, { h: 'Collected', k: 'collected', money: true },
    { h: 'Still owed', k: 'owed', money: true }, { h: 'Late customers', k: 'late', w: 14 }], r.branches);
  sheet(wb, 'DSRs', [{ h: 'DSR', k: 'name', w: 24 }, { h: 'Staff ID', k: 'staff_id', w: 12 }, { h: 'Branch', k: 'branch' }, { h: 'Sold', k: 'sold', w: 8 },
    { h: 'Collected', k: 'collected', money: true }, { h: 'Customers', k: 'active', w: 11 }, { h: 'Late', k: 'late', w: 8 },
    { h: 'On time %', k: 'on_time_pct', w: 10 }, { h: 'Commission', k: 'commission', money: true }], r.dsrs);
  if (!r.branch) {
    sheet(wb, 'Who changed what', [{ h: 'Date', k: 'at', date: true, w: 14 }, { h: 'What', k: 'what', w: 30 }, { h: 'Customer', k: 'customer', w: 24 },
      { h: 'Amount', k: 'amount', w: 14 }, { h: 'Reason', k: 'reason', w: 40 }, { h: 'By', k: 'by', w: 18 }], r.changes.map((c) => ({ ...c, at: d(c.at) })));
  }
  sheet(wb, 'Sales', [{ h: 'Date', k: 'at', date: true, w: 14 }, { h: 'Customer', k: 'c', w: 24 }, { h: 'Phone', k: 'ph', w: 20 }, { h: 'IMEI', k: 'imei', w: 18 },
    { h: 'DSR', k: 'dsr', w: 18 }, { h: 'Payments', k: 'n', w: 10 }, { h: 'Frequency', k: 'f', w: 10 }, { h: 'Price', k: 'price', money: true },
    { h: 'Deposit', k: 'dep', money: true }, { h: 'Cost', k: 'cost', money: true }],
  r.sales.map((x) => ({ at: d(x.activated_at || x.createdAt), c: x.customer_id?.full_name || '', ph: cleanModel(x.device_id?.model), imei: x.device_id?.imei || '',
    dsr: dsrName(x.created_by), n: x.total_payments, f: x.frequency, price: x.total_price, dep: x.down_payment, cost: x.device_id?.cost_price ?? null })));
  sheet(wb, 'Payments', [{ h: 'Date', k: 'at', date: true, w: 14 }, { h: 'Customer', k: 'c', w: 24 }, { h: 'Account', k: 'acct', w: 16 },
    { h: 'Type', k: 't', w: 12 }, { h: 'Method', k: 'm', w: 20 }, { h: 'Recorded by', k: 'by', w: 18 }, { h: 'DSR', k: 'dsr', w: 18 },
    { h: 'Reference', k: 'ref', w: 22 }, { h: 'Amount', k: 'a', money: true }],
  r.payments.map((x) => ({ at: d(x.payment_date), c: x.customer_id?.full_name || '', acct: x.customer_id?.user_id?.account_number || '',
    t: Payment.isDeposit(x) ? 'Deposit' : 'Installment', m: METHOD[x.payment_method] || x.payment_method,
    by: x.payment_method === 'paystack' ? 'Paystack' : x.paid_by?.user_id?.name || '', dsr: dsrName(x.installment_plan_id?.created_by),
    ref: x.paystack_reference || x.external_ref || '', a: x.amount })));
  if (r.cancelled.length) {
    sheet(wb, 'Cancelled payments', [{ h: 'Date', k: 'at', date: true, w: 14 }, { h: 'Customer', k: 'c', w: 24 }, { h: 'Reason', k: 'why', w: 40 }, { h: 'Amount', k: 'a', money: true }],
      r.cancelled.map((x) => ({ at: d(x.payment_date), c: x.customer_id?.full_name || '', why: x.void_reason || '', a: x.amount })));
  }
  sheet(wb, 'Customers who owe', [{ h: 'Customer', k: 'name', w: 24 }, { h: 'Account', k: 'account', w: 16 }, { h: 'Phone no.', k: 'phone', w: 14 },
    { h: 'Phone', k: 'model', w: 18 }, { h: 'DSR', k: 'dsr', w: 18 }, { h: 'Branch', k: 'branch', w: 14 }, { h: 'Paid so far', k: 'paid', money: true },
    { h: 'Balance', k: 'balance', money: true }, { h: 'Late fees', k: 'fees', money: true }, { h: 'Due now', k: 'due_now', money: true },
    { h: 'Next due', k: 'next', date: true, w: 14 }, { h: 'Days late', k: 'late', w: 10 }, { h: 'Status', k: 'status', w: 14 }],
  r.owing.map((o) => ({ ...o, next: d(o.next_due) })));
  sheet(wb, 'Bad debt', [{ h: 'List', k: 'list', w: 22 }, { h: 'Customer', k: 'c', w: 24 }, { h: 'Phone no.', k: 'ph', w: 14 }, { h: 'DSR', k: 'dsr', w: 18 },
    { h: 'Days', k: 'days', w: 10 }, { h: 'Amount', k: 'a', money: true }, { h: 'Details', k: 'why', w: 30 }], [
    ...r.bad_debt.over60.map((o) => ({ list: '60+ days late', c: o.name, ph: o.phone, dsr: o.dsr, days: o.late, a: o.balance + o.fees })),
    ...r.bad_debt.silent.map((o) => ({ list: 'Phone silent 7+ days', c: o.name, ph: o.phone, dsr: o.dsr, days: o.silent_days, a: o.balance + o.fees, why: o.status })),
    ...r.bad_debt.written_off.map((x) => ({ list: 'Written off', c: x.customer, a: x.amount, why: x.why })),
    ...r.bad_debt.refunds.map((x) => ({ list: 'Refunded', c: x.customer, a: x.amount, why: x.why })),
    ...r.bad_debt.repossessed.map((x) => ({ list: 'Repossessed', c: x.customer, why: x.model })),
  ]);
  const mv = r.movement;
  sheet(wb, 'Stock movement', [{ h: 'Item', k: 'k', w: 50 }, { h: 'Phones', k: 'v', w: 10 }], [
    ...(mv.added == null ? [] : [{ k: 'Added to stock', v: mv.added }]), { k: 'Sold', v: mv.sold },
    ...(mv.returned == null ? [] : [{ k: 'Came back to stock', v: mv.returned }]), ...(mv.repossessed == null ? [] : [{ k: 'Repossessed', v: mv.repossessed }]),
    { k: 'In stock today', v: mv.in_stock }, { k: 'In stock more than 30 days', v: mv.old_stock }, { k: 'No selling price', v: mv.no_price }, { k: 'No cost entered', v: mv.no_cost },
  ]);
  const now = Date.now();
  sheet(wb, 'Stock', [{ h: 'Phone', k: 'ph', w: 20 }, { h: 'IMEI', k: 'imei', w: 18 }, { h: 'With', k: 'with', w: 22 }, { h: 'Added', k: 'added', date: true, w: 14 },
    { h: 'Days in stock', k: 'days', w: 12 }, { h: 'Last seen', k: 'seen', date: true, w: 14 }, { h: 'Cost', k: 'cost', money: true }, { h: 'Price', k: 'price', money: true }],
  r.stock.map((x) => ({ ph: cleanModel(x.model), imei: x.imei || '', with: x.held_by ? x.held_by.name : 'Office', added: d(x.createdAt),
    days: Math.floor((now - new Date(x.createdAt)) / 86400000), seen: d(x.agent?.last_heartbeat), cost: x.cost_price ?? null, price: x.price_set_by_admin ? x.price || null : null })));
  sheet(wb, 'Trend', [{ h: 'Month', k: 'label', w: 12 }, { h: 'Phones sold', k: 'sold', w: 12 }, { h: 'Collected', k: 'collected', money: true }], r.trend);

  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { reportWorkbook };
