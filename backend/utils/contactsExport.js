/**
 * Customer and guarantor contacts, for the admin to download:
 *   - .vcf (vCard): imports straight into a phone's contacts;
 *   - .csv: opens in Excel / Google Sheets.
 *
 * Sources: phone sales (customers + their guarantors) and product sales
 * (customers + guarantors on installment sales). One entry per phone number:
 * someone who is both a customer and a guarantor, or bought twice, appears
 * once with all their roles.
 */
const { formatPhone } = require('./sms');

const clean = (v) => String(v ?? '').trim();
const titleName = (n) => clean(n).replace(/\s+/g, ' ');

/** Gather contacts from customers (with plans) and product sales. */
function buildContacts({ customers = [], plans = [], productSales = [] }, who = 'all') {
  const wantC = who === 'all' || who === 'customers';
  const wantG = who === 'all' || who === 'guarantors';
  const planOf = new Map();
  for (const p of plans) {
    const k = String(p.customer_id);
    const cur = planOf.get(k);
    if (!cur || new Date(p.createdAt || 0) > new Date(cur.createdAt || 0)) planOf.set(k, p);
  }
  const byPhone = new Map();
  const add = (name, phone, entry) => {
    const n = titleName(name);
    const intl = formatPhone(phone);
    if (!n || !intl || intl.length !== 12) return; // no usable number
    const cur = byPhone.get(intl);
    if (cur) {
      if (!cur.roles.includes(entry.role)) cur.roles.push(entry.role);
      cur.links.push(entry);
      return;
    }
    byPhone.set(intl, { name: n, phone: intl, local: `0${intl.slice(3)}`, roles: [entry.role], links: [entry] });
  };

  for (const c of customers) {
    const plan = planOf.get(String(c._id));
    const acct = c.user_id?.account_number || '';
    const dsr = c.created_by?.name || '';
    if (wantC) add(c.full_name, c.phone, { role: 'Customer', source: 'Phone sale', account: acct, status: plan?.status || '', dsr });
    const g = c.guarantor || {};
    if (wantG && g.full_name && g.phone) {
      add(g.full_name, g.phone, { role: 'Guarantor', source: 'Phone sale', for_name: titleName(c.full_name), account: acct, relationship: clean(g.relationship), status: plan?.status || '', dsr });
    }
  }
  for (const s of productSales) {
    const c = s.customer || {};
    const dsr = s.staff_id?.name || '';
    if (wantC) add(c.name, c.phone, { role: 'Customer', source: 'Product sale', account: s.sale_no || '', status: s.status || '', dsr, product: s.product_name });
    if (wantG && c.guarantor_name && c.guarantor_phone) {
      add(c.guarantor_name, c.guarantor_phone, { role: 'Guarantor', source: 'Product sale', for_name: titleName(c.name), account: s.sale_no || '', status: s.status || '', dsr, product: s.product_name });
    }
  }
  return [...byPhone.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const describe = (l) => {
  if (l.role === 'Guarantor') return `Guarantor for ${l.for_name}${l.relationship ? ` (${l.relationship})` : ''}, ${l.source.toLowerCase()} ${l.account}`.trim();
  return `Customer, ${l.source.toLowerCase()} ${l.account}${l.product ? ` (${l.product})` : ''}`.trim();
};

// ── CSV ──────────────────────────────────────────────────────────────────
const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never a formula in Excel
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
// Spaced so Excel / Sheets keep them as text (no lost leading 0, no 2.33E+11).
const spacedLocal = (intl) => `0${intl.slice(3, 5)} ${intl.slice(5, 8)} ${intl.slice(8)}`
const spacedIntl = (intl) => `233 ${intl.slice(3, 5)} ${intl.slice(5, 8)} ${intl.slice(8)}`
function toCsv(contacts) {
  const rows = [['Name', 'Phone', 'Phone (with country code)', 'Role', 'Details', 'Status', 'DSR']];
  for (const c of contacts) {
    rows.push([
      c.name, spacedLocal(c.phone), spacedIntl(c.phone), c.roles.join(' + '),
      c.links.map(describe).join('; '),
      [...new Set(c.links.map((l) => l.status).filter(Boolean))].join('; '),
      [...new Set(c.links.map((l) => l.dsr).filter(Boolean))].join('; '),
    ]);
  }
  return `\uFEFF${rows.map((r) => r.map(csvCell).join(',')).join('\r\n')}\r\n`;
}

// ── vCard 3.0 ────────────────────────────────────────────────────────────
const vEsc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
function toVcf(contacts) {
  return contacts.map((c) => {
    const label = c.roles.includes('Customer') ? 'DD Customer' : 'DD Guarantor';
    const display = `${c.name} (${label})`;
    return [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `FN:${vEsc(display)}`,
      `N:;${vEsc(display)};;;`,
      `TEL;TYPE=CELL:+${c.phone}`,
      'ORG:Dan & Dor Solar',
      `NOTE:${vEsc(c.links.map(describe).join('; '))}`,
      'CATEGORIES:Dan & Dor',
      'END:VCARD',
    ].join('\r\n');
  }).join('\r\n') + '\r\n';
}

module.exports = { buildContacts, toCsv, toVcf };
