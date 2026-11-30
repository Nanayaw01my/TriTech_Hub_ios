/**
 * Shop management system → Field Dispatch → DSR product stock.
 *
 * FETCH (every 10 minutes, and "Sync now"): set on Render
 *   SHOP_API_URL         the address that lists field dispatches (JSON)
 *   SHOP_API_KEY         the key/token for that system (kept secret on Render)
 *   SHOP_API_KEY_HEADER  optional: header name for the key (default: Authorization: Bearer <key>)
 *   SHOP_API_SINCE_PARAM optional: query parameter for "changed since" (default: since)
 *
 * PUSH (alternative): the shop system can send the same data to
 *   POST /api/v1/dispatches  (API key with the "stock:write" permission).
 *
 * The reader accepts the usual shapes: a list, or { data | dispatches | items |
 * results: [...] }; each dispatch either a single line or with lines in
 * items / lines / products. Field names are matched loosely (see pick()).
 * Each line is added once only (ref = shop:<dispatch id>:<line>).
 */
const axios = require('axios');
const Product = require('../models/Product');
const User = require('../models/User');
const Settings = require('../models/Settings');
const logger = require('./logger');
const { dispatchStock } = require('./products');

const syncConfigured = () => !!String(process.env.SHOP_API_URL || '').trim();

/** First present value among these keys (also inside nested objects with dots). */
function pick(o, keys) {
  for (const k of keys) {
    const v = k.split('.').reduce((a, p) => (a == null ? a : a[p]), o);
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return null;
}
const listOf = (body) => (Array.isArray(body) ? body
  : pick(body || {}, ['data.dispatches', 'data.items', 'data.results', 'dispatches', 'items', 'results', 'records', 'data']) || []);
const SKIP_STATUS = /cancel|void|draft|reject|returned/i;

/** Normalise one dispatch record into lines. */
function normalize(r, idx) {
  const status = pick(r, ['status', 'state']);
  if (status && SKIP_STATUS.test(String(status))) return { skipped: true, lines: [] };
  const id = pick(r, ['id', '_id', 'dispatch_id', 'dispatchId', 'reference', 'ref', 'number', 'code']) ?? `row${idx}`;
  const staffObj = pick(r, ['staff', 'dsr', 'agent', 'field_agent', 'salesperson', 'employee', 'assigned_to', 'customer', 'rep']);
  const s = typeof staffObj === 'object' && staffObj ? staffObj : {};
  const staff = {
    code: pick(r, ['staff_id', 'staffId', 'staff_code', 'dsr_id', 'dsr_code', 'agent_id', 'agent_code', 'employee_id', 'employee_code']) ?? pick(s, ['staff_id', 'code', 'staff_code', 'employee_id', 'id']),
    phone: pick(r, ['staff_phone', 'dsr_phone', 'agent_phone', 'phone']) ?? pick(s, ['phone', 'phone_number', 'mobile', 'telephone']),
    email: pick(r, ['staff_email', 'dsr_email', 'agent_email', 'email']) ?? pick(s, ['email']),
    name: pick(r, ['staff_name', 'dsr_name', 'agent_name', 'employee_name', 'customer_name']) ?? (typeof staffObj === 'string' ? staffObj : pick(s, ['name', 'full_name', 'fullname'])),
  };
  const rawLines = pick(r, ['items', 'lines', 'products', 'dispatch_items', 'line_items', 'details']);
  const lines = (Array.isArray(rawLines) && rawLines.length ? rawLines : [r]).map((l, li) => {
    const prod = pick(l, ['product', 'item']);
    const p = typeof prod === 'object' && prod ? prod : {};
    return {
      ref: `shop:${id}:${pick(l, ['id', '_id', 'line_id']) ?? li}`,
      ext: String(pick(l, ['product_id', 'productId', 'item_id', 'itemId']) ?? pick(p, ['id', '_id', 'product_id']) ?? '') || null,
      sku: String(pick(l, ['sku', 'code', 'barcode', 'product_code', 'item_code']) ?? pick(p, ['sku', 'code', 'barcode']) ?? '') || null,
      name: pick(l, ['product_name', 'productName', 'item_name', 'name', 'description', 'title']) ?? pick(p, ['name', 'title']) ?? (typeof prod === 'string' ? prod : null),
      category: pick(l, ['category', 'category_name']) ?? pick(p, ['category', 'category_name']),
      qty: Number(pick(l, ['quantity', 'qty', 'count', 'units', 'dispatched_quantity'])),
      price: Number(pick(l, ['price', 'unit_price', 'selling_price', 'retail_price']) ?? pick(p, ['price', 'selling_price'])) || null,
    };
  });
  return { id: String(id), staff, lines };
}

async function staffIndex() {
  const { formatPhone } = require('./sms');
  const staff = await User.find({ role: 'staff', is_active: true }).select('name staff_id phone email').lean();
  const by = { code: new Map(), phone: new Map(), email: new Map(), name: new Map() };
  for (const s of staff) {
    if (s.staff_id) by.code.set(String(s.staff_id).toLowerCase(), s);
    if (s.phone) { const f = formatPhone(s.phone); if (f) by.phone.set(f, s); }
    if (s.email) by.email.set(String(s.email).toLowerCase(), s);
    if (s.name) by.name.set(String(s.name).trim().toLowerCase().replace(/\s+/g, ' '), s);
  }
  return (k) => (k.code && by.code.get(String(k.code).toLowerCase()))
    || (k.phone && by.phone.get(formatPhone(k.phone)))
    || (k.email && by.email.get(String(k.email).toLowerCase()))
    || (k.name && by.name.get(String(k.name).trim().toLowerCase().replace(/\s+/g, ' ')))
    || null;
}

async function findOrCreateProduct(line, stats) {
  let p = null;
  if (line.ext) p = await Product.findOne({ external_id: line.ext });
  if (!p && line.sku) p = await Product.findOne({ sku: line.sku });
  if (!p && line.name) p = await Product.findOne({ name: new RegExp(`^${String(line.name).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') });
  if (!p) {
    if (!line.name) return null;
    p = await Product.create({ name: String(line.name).trim().slice(0, 120), external_id: line.ext, sku: line.sku, category: line.category || null, price: line.price || 0, synced_at: new Date() });
    stats.new_products += 1;
  } else {
    let changed = false;
    if (!p.external_id && line.ext) { p.external_id = line.ext; changed = true; }
    if (!p.sku && line.sku) { p.sku = line.sku; changed = true; }
    if (!(p.price > 0) && line.price > 0) { p.price = line.price; changed = true; }
    p.synced_at = new Date();
    await p.save();
    if (changed) stats.updated_products += 1;
  }
  return p;
}

/** Import a list of dispatch records (from the fetch or the push endpoint). */
async function importDispatches(records, { source = 'shop_sync', by = null } = {}) {
  const findStaff = await staffIndex();
  const stats = { records: records.length, lines_added: 0, already_had: 0, skipped: 0, new_products: 0, updated_products: 0, unmatched: [], problems: [] };
  for (let i = 0; i < records.length; i++) {
    const d = normalize(records[i] || {}, i);
    if (d.skipped) { stats.skipped += 1; continue; }
    const staff = findStaff(d.staff);
    if (!staff) {
      stats.unmatched.push({ dispatch: d.id, dsr: d.staff.name || d.staff.code || d.staff.phone || d.staff.email || 'unknown' });
      continue;
    }
    for (const l of d.lines) {
      if (!(l.qty > 0)) { stats.problems.push(`${d.id}: no quantity`); continue; }
      const product = await findOrCreateProduct(l, stats);
      if (!product) { stats.problems.push(`${d.id}: no product name`); continue; }
      const r = await dispatchStock({ productId: product._id, staffId: staff._id, qty: l.qty, ref: l.ref, source, by, note: `Field dispatch ${d.id}` });
      if (r.duplicate) stats.already_had += 1; else stats.lines_added += 1;
    }
  }
  stats.unmatched = stats.unmatched.slice(0, 50);
  stats.problems = stats.problems.slice(0, 50);
  return stats;
}

// ── ITTEK Solution: mirror what is really out on each agent's field sheets ──

/** ITTEK's /api/field-link/dispatches: sheets with per-line "out" quantities. */
const isIttek = (records) => records.length > 0 && Array.isArray(records[0]?.items) && records[0].items.some((i) => i && i.out !== undefined && i.quantity_issued !== undefined);

/**
 * Set each matched DSR's stock of each ITTEK product to: still out on their
 * open sheets − what they already sold in this app that ITTEK has not put on a
 * sheet yet. Returns at the counter and closed sheets come off too.
 */
async function mirrorSheets(sheets, { by = null } = {}) {
  const ProductSale = require('../models/ProductSale');
  const ProductStock = require('../models/ProductStock');
  const { setStock } = require('./products');
  const findStaff = await staffIndex();
  const stats = { records: sheets.length, mode: 'ittek', lines_added: 0, already_had: 0, skipped: 0, new_products: 0, updated_products: 0, corrected: 0, unmatched: [], problems: [] };
  const want = new Map(); // `${staff}|${product}` -> qty out on sheets
  const applied = new Set();
  const matchedStaff = new Set();
  for (const d of sheets) {
    (d.app_sale_ids || []).forEach((x) => applied.add(String(x)));
    const a = d.agent || {};
    // The Staff ID on the sheet comes first: it is the same number in both systems.
    const staff = (a.staff_id && findStaff({ code: a.staff_id }))
      || findStaff({ phone: a.phone, email: a.email, name: a.name, code: a.username });
    if (!staff) { if (d.status !== 'closed') stats.unmatched.push({ dispatch: d.dispatch_no || d.id, dsr: a.name || a.phone || 'unknown' }); continue; }
    matchedStaff.add(String(staff._id));
    for (const i of d.items || []) {
      const product = await findOrCreateProduct({ ext: i.product_id, sku: i.sku || i.barcode, name: i.name, category: i.category, price: i.unit_price }, stats);
      if (!product) continue;
      const k = `${staff._id}|${product._id}`;
      want.set(k, (want.get(k) || 0) + Math.max(0, Number(i.out) || 0));
    }
  }
  // Products from ITTEK that a matched DSR holds but no sheet lists any more.
  const held = await ProductStock.find({ staff_id: { $in: [...matchedStaff] }, qty: { $ne: 0 } }).populate({ path: 'product_id', select: 'external_id' }).lean();
  for (const h of held) if (h.product_id?.external_id) { const k = `${h.staff_id}|${h.product_id._id}`; if (!want.has(k)) want.set(k, 0); }
  // Sales made here and not yet on a sheet there.
  const since = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);
  const recent = await ProductSale.find({ staff_id: { $in: [...matchedStaff] }, status: { $ne: 'cancelled' }, createdAt: { $gte: since } }).select('staff_id product_id qty').lean();
  const pending = new Map();
  for (const s of recent) if (!applied.has(String(s._id))) { const k = `${s.staff_id}|${s.product_id}`; pending.set(k, (pending.get(k) || 0) + s.qty); }
  for (const [k, out] of want) {
    const [staffId, productId] = k.split('|');
    const target = Math.max(0, out - (pending.get(k) || 0));
    const cur = await ProductStock.findOne({ staff_id: staffId, product_id: productId }).select('qty').lean();
    if ((cur?.qty || 0) !== target) {
      await setStock({ productId, staffId, qty: target, by, note: 'Matched to ITTEK field sheets' });
      stats.corrected += 1;
    } else stats.already_had += 1;
  }
  stats.unmatched = stats.unmatched.slice(0, 50);
  return stats;
}

/**
 * SHOP_API_URL as set on Render. When it is only the shop's address (or ends at
 * /api or /api/field-link), the sheet list's path is added: any other page on
 * ITTEK needs a signed-in user and answers 401.
 */
function shopUrl() {
  const raw = String(process.env.SHOP_API_URL || '').trim();
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    if (path === '' || path === '/api') u.pathname = '/api/field-link/dispatches';
    else if (path === '/api/field-link') u.pathname = '/api/field-link/dispatches';
    return u.toString();
  } catch (_) { return raw; }
}

/** Fetch from the shop system and import. */
async function runShopSync({ by = null } = {}) {
  if (!syncConfigured()) {
    const e = new Error('The shop system is not connected yet. Add SHOP_API_URL and SHOP_API_KEY on Render.'); e.status = 400; throw e;
  }
  const settings = await Settings.getSingleton();
  const last = settings.shop_sync || {};
  const sinceParam = process.env.SHOP_API_SINCE_PARAM || 'since';
  const since = last.last_ok_at ? new Date(new Date(last.last_ok_at).getTime() - 24 * 60 * 60 * 1000).toISOString() : null;
  const headers = { Accept: 'application/json' };
  // Trimmed: a space pasted with the key on Render made every call fail with 401.
  const key = String(process.env.SHOP_API_KEY || '').trim();
  if (key) {
    const h = String(process.env.SHOP_API_KEY_HEADER || '').trim();
    if (h) headers[h] = key;
    else { headers.Authorization = `Bearer ${key}`; headers['X-API-Key'] = key; }
  }
  const started = new Date();
  try {
    const records = [];
    let url = shopUrl();
    let params = since ? { [sinceParam]: since } : {};
    for (let page = 0; page < 20 && url; page++) {
      const resp = await axios.get(url, { headers, params, timeout: 30000 });
      records.push(...listOf(resp.data));
      // Follow "next" links when the system pages its results.
      const next = pick(resp.data || {}, ['next', 'next_page_url', 'links.next', 'meta.next', 'pagination.next']);
      url = typeof next === 'string' && /^https?:\/\//.test(next) ? next : null;
      params = {};
    }
    const stats = isIttek(records) ? await mirrorSheets(records, { by }) : await importDispatches(records, { source: 'shop_sync', by });
    settings.shop_sync = { ...stats, last_at: started, last_ok_at: started, ok: true, error: null };
    settings.markModified('shop_sync');
    await settings.save();
    const msg = stats.mode === 'ittek'
      ? `Synced with ITTEK: ${stats.corrected} DSR stock count(s) updated${stats.new_products ? `, ${stats.new_products} new product(s)` : ''}${stats.unmatched.length ? `, ${stats.unmatched.length} sheet(s) not matched to a DSR` : ''}.`
      : `Synced: ${stats.lines_added} new dispatch line(s)${stats.new_products ? `, ${stats.new_products} new product(s)` : ''}${stats.unmatched.length ? `, ${stats.unmatched.length} not matched to a DSR` : ''}.`;
    if (stats.corrected) logger.info('[shop-sync] %s', msg);
    if (stats.lines_added || stats.unmatched.length) logger.info('[shop-sync] %s', msg);
    return { ...stats, message: msg };
  } catch (e) {
    let err = e.message;
    if (e.response) {
      const said = e.response.data && typeof e.response.data === 'object' ? String(e.response.data.message || '').slice(0, 120) : '';
      err = `The shop system answered ${e.response.status}${said ? ` ("${said}")` : ''}`;
      if (e.response.status === 401 && /not authenticated/i.test(said)) err += '. SHOP_API_URL must end in /api/field-link/dispatches';
      else if (e.response.status === 401) err += '. SHOP_API_KEY here and FIELD_LINK_API_KEY on ITTEK must be the same';
    }
    settings.shop_sync = { ...last, last_at: started, ok: false, error: String(err).slice(0, 300) };
    settings.markModified('shop_sync');
    await settings.save().catch(() => {});
    const x = new Error(`Sync failed: ${err}`); x.status = 502; throw x;
  }
}

module.exports = { syncConfigured, runShopSync, importDispatches, mirrorSheets, isIttek, normalize, listOf };
