import React, { useCallback, useEffect, useState } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import Skeleton from '../../components/Skeleton'
import { formatDistanceToNow } from 'date-fns'

const ghs = (n) => `GH₵${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const ago = (d) => (d ? formatDistanceToNow(new Date(d), { addSuffix: true }) : 'never')
const STATUS = {
  awaiting_payment: ['Waiting for payment', 'bg-amber-100 text-amber-800'],
  paid: ['Paid', 'bg-green-100 text-green-800'],
  active: ['Paying', 'bg-blue-100 text-blue-800'],
  defaulted: ['Late', 'bg-red-100 text-red-700'],
  completed: ['Fully paid', 'bg-green-100 text-green-800'],
  cancelled: ['Cancelled', 'bg-gray-100 text-gray-500'],
}
const input = 'w-full px-3 py-2.5 border-[1.5px] border-gray-200 rounded-xl text-sm'

function ProductForm({ product, onClose, onSaved }) {
  const i = product?.installment || {}
  const [f, setF] = useState({
    name: product?.name || '', sku: product?.sku || '', category: product?.category || '', price: product?.price ?? '', cost_price: product?.cost_price ?? '',
    active: product ? product.active : true,
    inst: !!i.enabled, total_price: i.total_price ?? '', deposit: i.deposit ?? '', weekly_payments: i.weekly_payments ?? '', daily_payments: i.daily_payments ?? '',
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const save = async () => {
    setBusy(true)
    try {
      const body = { name: f.name, sku: f.sku, category: f.category, price: f.price, cost_price: f.cost_price, active: f.active,
        installment: { enabled: f.inst, total_price: f.total_price, deposit: f.deposit, weekly_payments: f.weekly_payments, daily_payments: f.daily_payments } }
      const r = product ? await api.put(`/admin/products/${product._id}`, body) : await api.post('/admin/products', body)
      toast.success(r.data?.message || 'Saved.')
      onSaved(); onClose()
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not save.') } finally { setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black text-gray-900">{product ? 'Edit product' : 'Add a product'}</h3>
        {product?.synced_at && <p className="text-xs text-blue-700 mt-1">Comes from your shop system (last seen {ago(product.synced_at)}). Prices you set here are kept.</p>}
        <div className="space-y-2.5 mt-3">
          <label className="block text-xs font-bold text-gray-700">Name<input className={input} value={f.name} onChange={set('name')} placeholder="e.g. 100W solar panel kit" /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs font-bold text-gray-700">Category<input className={input} value={f.category} onChange={set('category')} placeholder="Solar" /></label>
            <label className="block text-xs font-bold text-gray-700">SKU / code<input className={input} value={f.sku} onChange={set('sku')} /></label>
            <label className="block text-xs font-bold text-gray-700">Price (paid in full) GH₵<input className={input} type="number" inputMode="decimal" value={f.price} onChange={set('price')} /></label>
            <label className="block text-xs font-bold text-gray-700">Cost (what you paid) GH₵<input className={input} type="number" inputMode="decimal" value={f.cost_price} onChange={set('cost_price')} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm font-semibold text-gray-800 pt-1"><input type="checkbox" checked={f.inst} onChange={set('inst')} className="w-4 h-4" /> Can be sold on installments</label>
          {f.inst && (
            <div className="grid grid-cols-2 gap-2 bg-orange-50 rounded-2xl p-3">
              <label className="block text-xs font-bold text-gray-700">Total price on installments<input className={input} type="number" inputMode="decimal" value={f.total_price} onChange={set('total_price')} /></label>
              <label className="block text-xs font-bold text-gray-700">Minimum deposit<input className={input} type="number" inputMode="decimal" value={f.deposit} onChange={set('deposit')} /></label>
              <label className="block text-xs font-bold text-gray-700">Weekly payments (number)<input className={input} type="number" inputMode="numeric" value={f.weekly_payments} onChange={set('weekly_payments')} placeholder="e.g. 12" /></label>
              <label className="block text-xs font-bold text-gray-700">Daily payments (number)<input className={input} type="number" inputMode="numeric" value={f.daily_payments} onChange={set('daily_payments')} placeholder="optional" /></label>
              {Number(f.total_price) > 0 && Number(f.weekly_payments) > 0 && (
                <p className="col-span-2 text-xs text-orange-900">Weekly: deposit {ghs(f.deposit || 0)}, then {f.weekly_payments} × {ghs((Number(f.total_price) - Number(f.deposit || 0)) / Number(f.weekly_payments))}</p>
              )}
            </div>
          )}
          {product && <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" checked={f.active} onChange={set('active')} className="w-4 h-4" /> Active (DSRs can sell it)</label>}
        </div>
        <div className="grid grid-cols-2 gap-2 mt-4">
          <button onClick={onClose} disabled={busy} className="py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Cancel</button>
          <button onClick={save} disabled={busy} className="py-3 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  )
}

/** The most a DSR may take off a sale. */
function DiscountLimitCard() {
  const [pct, setPct] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { api.get('/admin/product-settings').then((r) => setPct(String(r.data?.data?.discount_max_pct ?? 10))).catch(() => setPct('10')) }, [])
  const save = async () => {
    setBusy(true)
    try { const r = await api.put('/admin/product-settings', { discount_max_pct: Number(pct) }); toast.success(r.data?.message || 'Saved.') }
    catch (err) { toast.error(err?.response?.data?.message || 'Could not save.') } finally { setBusy(false) }
  }
  if (pct === null) return null
  return (
    <div className="bg-white rounded-2xl shadow-card p-4 mb-3">
      <p className="text-sm font-bold text-gray-900">Discounts</p>
      <p className="text-xs text-gray-500 mt-0.5">The most a DSR can take off a sale, as a % of the price. They must say why. 0 = no discounts.</p>
      <div className="flex gap-2 mt-2">
        <div className="relative flex-1">
          <input type="number" inputMode="decimal" min="0" max="50" value={pct} onChange={(e) => setPct(e.target.value)}
            className="w-full px-3 py-2.5 pr-8 border-2 border-gray-200 rounded-xl text-sm focus:border-orange-500 outline-none" aria-label="Most discount in percent" />
          <span className="absolute right-3 top-2.5 text-sm text-gray-500">%</span>
        </div>
        <button onClick={save} disabled={busy} className="px-4 py-2.5 rounded-xl bg-gray-900 text-white text-sm font-bold disabled:opacity-50">{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

export default function Products() {
  const [tab, setTab] = useState('products')
  const [products, setProducts] = useState(null)
  const [stock, setStock] = useState(null)
  const [sales, setSales] = useState(null)
  const [sync, setSync] = useState(null)
  const [staff, setStaff] = useState([])
  const [edit, setEdit] = useState(null) // product | 'new'
  const [give, setGive] = useState({ product_id: '', staff_id: '', qty: '' })
  const [saleFilter, setSaleFilter] = useState('owing')
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState('')
  const [cash, setCash] = useState(null)
  useEffect(() => { api.get('/admin/product-cash').then((r) => setCash(r.data?.data || null)).catch(() => {}) }, [sales])

  const loadProducts = useCallback(() => api.get('/admin/products').then((r) => setProducts(r.data?.data || [])).catch(() => setProducts([])), [])
  const loadStock = useCallback(() => api.get('/admin/product-stock').then((r) => setStock(r.data?.data || [])).catch(() => setStock([])), [])
  const loadSales = useCallback(() => api.get(`/admin/product-sales?status=${saleFilter === 'all' ? '' : saleFilter}${q ? `&q=${encodeURIComponent(q)}` : ''}`)
    .then((r) => setSales(r.data?.data || [])).catch(() => setSales([])), [saleFilter, q])
  const loadSync = useCallback(() => api.get('/admin/product-sync').then((r) => setSync(r.data?.data || null)).catch(() => {}), [])
  useEffect(() => { loadProducts(); loadStock(); loadSync() }, [loadProducts, loadStock, loadSync])
  useEffect(() => { loadSales() }, [loadSales])
  useEffect(() => { api.get('/admin/staff?limit=200').then((r) => setStaff((r.data?.data || r.data)?.staff || [])).catch(() => {}) }, [])

  const stockAction = async (kind, body) => {
    setBusy(kind)
    try {
      const r = await api.post(`/admin/product-stock/${kind}`, body)
      toast.success(r.data?.message || 'Done.')
      loadStock(); loadProducts()
      return true
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not update stock.'); return false } finally { setBusy('') }
  }
  const runSync = async () => {
    setBusy('sync')
    try {
      const r = await api.post('/admin/product-sync/run')
      toast.success(r.data?.message || 'Synced.', { duration: 8000 })
      loadSync(); loadStock(); loadProducts()
    } catch (err) { toast.error(err?.response?.data?.message || 'Sync failed.', { duration: 9000 }); loadSync() } finally { setBusy('') }
  }
  const recordPay = async (s) => {
    const amt = window.prompt(`Cash / MoMo received for ${s.sale_no} (${s.customer.name}). Amount (still owed ${ghs(s.balance)}):`, s.amount_due || '')
    if (amt === null) return
    const method = window.prompt('How was it paid? Type: cash, momo or bank', 'cash')
    if (method === null) return
    try {
      const r = await api.post(`/admin/product-sales/${s._id}/payment`, { amount: amt, method: method.trim().toLowerCase() })
      toast.success(r.data?.message || 'Recorded.'); loadSales()
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not record.') }
  }
  const cancelSale = async (s) => {
    const reason = window.prompt(`Cancel sale ${s.sale_no}? The item goes back to the DSR's stock. Reason:`)
    if (reason === null) return
    try {
      const r = await api.post(`/admin/product-sales/${s._id}/cancel`, { reason })
      toast.success(r.data?.message || 'Cancelled.'); loadSales(); loadStock()
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not cancel.') }
  }

  const TABS = [['products', 'Products'], ['stock', 'DSR stock'], ['sales', 'Sales'], ['sync', 'Shop sync']]
  const last = sync?.last
  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">
      <div className="max-w-4xl mx-auto px-4 pt-6">
        <p className="text-xs font-semibold text-orange-500 uppercase tracking-wider mb-1">Admin</p>
        <h1 className="text-2xl font-black text-gray-900">Products</h1>
        <p className="text-sm text-gray-500 mb-4">Solar and other products your DSRs sell. Phones stay in Enroll Stock.</p>
        <div className="flex bg-gray-100 rounded-2xl p-1 mb-4 overflow-x-auto" role="tablist">
          {TABS.map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`flex-1 min-w-[80px] py-2.5 rounded-xl text-sm font-bold ${tab === k ? 'bg-white text-gray-900 shadow' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>

        {tab === 'products' && (products === null ? <Skeleton className="h-64 w-full" rounded="rounded-2xl" /> : (
          <>
            <DiscountLimitCard />
            <button onClick={() => setEdit('new')} className="mb-3 w-full py-3 rounded-2xl bg-orange-600 text-white font-bold text-sm">＋ Add a product</button>
            {products.length === 0 && <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">No products yet. They appear here when your shop system syncs, or add one.</p>}
            <div className="space-y-2">
              {products.map((p) => (
                <button key={p._id} onClick={() => setEdit(p)} className={`w-full text-left bg-white rounded-2xl p-3 shadow-card flex items-center gap-3 ${p.active ? '' : 'opacity-60'}`}>
                  <span className="w-10 h-10 rounded-xl bg-orange-100 flex items-center justify-center text-lg flex-shrink-0">☀️</span>
                  <span className="flex-1 min-w-0">
                    <span className="block font-bold text-sm text-gray-900 truncate">{p.name}{!p.active && ' (inactive)'}</span>
                    <span className="block text-xs text-gray-500">{p.category || 'No category'}{p.sku ? ` · ${p.sku}` : ''}{p.synced_at ? ' · from shop' : ''}</span>
                    <span className="block text-[11px] text-gray-500">With DSRs: <b>{p.with_dsrs}</b> · Sold: <b>{p.sold}</b>{p.installment?.enabled ? ` · installments ${ghs(p.installment.total_price)}` : ''}</span>
                  </span>
                  <span className={`text-sm font-black ${p.price > 0 ? 'text-gray-900' : 'text-amber-600'}`}>{p.price > 0 ? ghs(p.price) : 'No price'}</span>
                </button>
              ))}
            </div>
          </>
        ))}

        {tab === 'stock' && (
          <>
            <div className="bg-white rounded-2xl shadow-card p-4 mb-3">
              <p className="text-sm font-bold text-gray-900">Give products to a DSR</p>
              <p className="text-xs text-gray-500 mb-2">Normally this comes from your shop system's Field Dispatch. Use this if something was handed over by hand.</p>
              <div className="grid sm:grid-cols-4 gap-2">
                <select className={input} value={give.product_id} onChange={(e) => setGive((g) => ({ ...g, product_id: e.target.value }))}>
                  <option value="">Product…</option>{(products || []).filter((p) => p.active).map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
                </select>
                <select className={input} value={give.staff_id} onChange={(e) => setGive((g) => ({ ...g, staff_id: e.target.value }))}>
                  <option value="">DSR…</option>{staff.map((s) => <option key={s._id} value={s._id}>{s.name}</option>)}
                </select>
                <input className={input} type="number" inputMode="numeric" placeholder="Quantity" value={give.qty} onChange={(e) => setGive((g) => ({ ...g, qty: e.target.value }))} />
                <button disabled={!!busy} onClick={async () => { if (await stockAction('dispatch', give)) setGive({ product_id: '', staff_id: '', qty: '' }) }}
                  className="py-2.5 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-60">{busy === 'dispatch' ? '…' : 'Give'}</button>
              </div>
            </div>
            {stock === null ? <Skeleton className="h-48 w-full" rounded="rounded-2xl" /> : stock.length === 0 ? (
              <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">No DSR holds any products yet.</p>
            ) : stock.map((g) => (
              <div key={g.staff?._id || 'office'} className="bg-white rounded-2xl shadow-card p-4 mb-2">
                <div className="flex justify-between items-baseline">
                  <p className="font-bold text-gray-900">{g.staff ? g.staff.name : 'Office'}{g.staff?.staff_id ? <span className="text-xs text-gray-400 font-normal"> {g.staff.staff_id}</span> : null}</p>
                  <span className="text-xs text-gray-500">worth {ghs(g.value)}</span>
                </div>
                {g.items.map((it) => (
                  <div key={it.product_id} className="flex items-center gap-2 py-2 border-t border-gray-100 first:border-0 text-sm">
                    <span className="flex-1 text-gray-800">{it.name}</span>
                    <b className="w-10 text-right">{it.qty}</b>
                    {g.staff && (
                      <>
                        <button className="text-xs font-semibold text-gray-600 px-2" onClick={() => {
                          const n = window.prompt(`How many ${it.name} is ${g.staff.name} returning to the office?`, '1'); if (n) stockAction('return', { product_id: it.product_id, staff_id: g.staff._id, qty: n })
                        }}>Return</button>
                        <button className="text-xs font-semibold text-gray-600 px-2" onClick={() => {
                          const n = window.prompt(`Stock check: how many ${it.name} does ${g.staff.name} really have?`, String(it.qty)); if (n !== null && n !== '') stockAction('set', { product_id: it.product_id, staff_id: g.staff._id, qty: n })
                        }}>Correct</button>
                      </>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </>
        )}

        {tab === 'sales' && (
          <>
            <div className="bg-gray-900 text-white rounded-2xl p-4 mb-3">
              <p className="text-sm font-bold">Money recorded this month (products)</p>
              <p className="text-xs text-white/60 mb-2">Cash and MoMo DSRs recorded: check it was handed in.</p>
              {!cash?.people?.length ? <p className="text-sm text-white/70">Nothing recorded yet this month.</p> : cash.people.map((p) => (
                <div key={p.name + p.staff_id} className="flex justify-between items-baseline py-1.5 border-t border-white/10 first:border-0 text-sm">
                  <span>{p.name}{p.role === 'staff' ? '' : ' (office)'}</span>
                  <span className="text-right"><b>{ghs(p.total)}</b><span className="block text-[11px] text-white/60">cash {ghs(p.cash)} · MoMo {ghs(p.momo)}</span></span>
                </div>
              ))}
            </div>
            <div className="flex gap-2 mb-3 flex-wrap">
              {[['owing', 'Still owing'], ['defaulted', 'Late'], ['', 'All'], ['completed', 'Fully paid']].map(([k, l]) => (
                <button key={l} onClick={() => setSaleFilter(k || 'all')} className={`px-3 py-2 rounded-xl text-sm font-semibold ${saleFilter === (k || 'all') ? 'bg-gray-900 text-white' : 'bg-white border border-gray-200 text-gray-700'}`}>{l}</button>
              ))}
              <input className="flex-1 min-w-[160px] px-3 py-2 border border-gray-200 rounded-xl text-sm" placeholder="Search name, phone, sale no." value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            {sales === null ? <Skeleton className="h-48 w-full" rounded="rounded-2xl" /> : sales.length === 0 ? (
              <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">No sales here.</p>
            ) : sales.map((s) => (
              <div key={s._id} className="bg-white rounded-2xl shadow-card p-4 mb-2">
                <div className="flex justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-bold text-gray-900 truncate">{s.customer.name} <span className="text-xs text-gray-400 font-normal">{s.customer.phone}</span></p>
                    <p className="text-xs text-gray-500">{s.qty} × {s.product_name} · {s.mode === 'full' ? 'full payment' : `${s.total_payments} ${s.frequency} payments`} · {s.staff?.name || 'Office'} · {s.sale_no}</p>
                  </div>
                  <span className={`self-start text-[11px] font-bold px-2 py-1 rounded-full ${STATUS[s.status]?.[1]}`}>{STATUS[s.status]?.[0]}</span>
                </div>
                <div className="grid grid-cols-3 gap-2 mt-2 text-center">
                  <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Price</p><p className="text-sm font-bold">{ghs(s.total)}</p></div>
                  <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Paid</p><p className="text-sm font-bold">{ghs(s.paid_total)}</p></div>
                  <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Still owed</p><p className="text-sm font-bold">{ghs(s.balance)}</p></div>
                </div>
                {s.discount > 0 && <p className="text-xs text-green-700 mt-2">{ghs(s.discount)} off {ghs(s.list_total)}{s.discount_reason ? `: ${s.discount_reason}` : ''}</p>}
                {s.offline && <p className="text-xs text-gray-500 mt-1">Sold without internet on {new Date(s.sold_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}, sent later.</p>}
                {s.stock_short && <p className="text-xs text-red-700 mt-1">Check stock: when this offline sale arrived, the DSR no longer had this product in the system.</p>}
                {['awaiting_payment', 'active', 'defaulted'].includes(s.status) && (
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button onClick={() => recordPay(s)} className="px-3 py-2 rounded-xl bg-gray-900 text-white text-xs font-bold">Record cash / MoMo</button>
                    {s.paid_total === 0 && <button onClick={() => cancelSale(s)} className="px-3 py-2 rounded-xl border border-red-200 text-red-600 text-xs font-semibold">Cancel sale</button>}
                  </div>
                )}
              </div>
            ))}
          </>
        )}

        {tab === 'sync' && (
          <div className="bg-white rounded-2xl shadow-card p-4">
            <p className="text-sm font-bold text-gray-900">Shop system → Field Dispatch</p>
            {!sync?.configured ? (
              <div className="mt-2 text-sm text-gray-700 space-y-2">
                <p>Not connected yet. When you dispatch products to a DSR in your shop system, this app fetches them every 10 minutes and adds them to that DSR's stock.</p>
                <div className="text-xs bg-amber-50 text-amber-900 rounded-xl p-3 space-y-1">
                  <p className="font-bold">Connect ITTEK Solution (both are on Render):</p>
                  <p>1. Make up a long secret (e.g. 40 random letters and numbers).</p>
                  <p>2. ITTEK on Render → Environment: <b>FIELD_LINK_API_KEY</b> = that secret.</p>
                  <p>3. This app on Render → Environment: <b>SHOP_API_URL</b> = https://ittek-solution-mpjc.onrender.com/api/field-link/dispatches and <b>SHOP_API_KEY</b> = the same secret.</p>
                  <p>4. Here: Settings → API keys → make a key with <b>Read products and product sales</b>; in ITTEK set <b>FIELD_LINK_APP_KEY</b> = that key. ITTEK then puts DSR sales on their sheets.</p>
                  <p>5. Redeploy both. DSRs are matched by the phone number (or exact name) on the ITTEK sheet, so use the DSR's phone number there.</p>
                </div>
              </div>
            ) : (
              <div className="mt-2 text-sm text-gray-700">
                <p>Connected. Checks every 10 minutes. With ITTEK, each DSR's stock here always equals what is still out on their field sheets (minus what they sold here that ITTEK has not taken in yet), so give and return stock in ITTEK, not here.</p>
                {last && (
                  <div className={`mt-2 rounded-xl p-3 text-xs ${last.ok ? 'bg-green-50 text-green-900' : 'bg-red-50 text-red-800'}`}>
                    <p className="font-bold">{last.ok ? 'Last sync worked' : 'Last sync failed'} · {ago(last.last_at)}</p>
                    {last.ok ? (last.mode === 'ittek'
                      ? <p>Matched to ITTEK sheets: {last.corrected || 0} stock count(s) changed, {last.already_had || 0} already right, {last.new_products || 0} new product(s).</p>
                      : <p>{last.lines_added || 0} new line(s), {last.already_had || 0} already had, {last.new_products || 0} new product(s).</p>) : <p>{last.error}</p>}
                    {last.unmatched?.length > 0 && (
                      <p className="mt-1 text-amber-800">Not matched to a DSR (add the same phone / name in both systems): {last.unmatched.slice(0, 8).map((u) => `${u.dsr} (${u.dispatch})`).join(', ')}</p>
                    )}
                  </div>
                )}
              </div>
            )}
            <button onClick={runSync} disabled={busy === 'sync' || !sync?.configured} className="mt-3 w-full py-3 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-50">
              {busy === 'sync' ? 'Syncing…' : 'Sync now'}
            </button>
            <p className="text-[11px] text-gray-400 mt-2">Your shop system can also send dispatches itself: POST /api/v1/dispatches with an API key that has "Send Field Dispatch" (Settings → API keys).</p>
          </div>
        )}
      </div>
      {edit && <ProductForm product={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onSaved={loadProducts} />}
    </div>
  )
}
