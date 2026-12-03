import React, { useCallback, useEffect, useRef, useState } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import Skeleton from '../../components/Skeleton'
import {
  newRef, isNetworkError, cacheStock, cachedStock, cacheSales, cachedSales,
  queue as readQueue, queueSale, queuePayment, queuedQty, sendQueued, retryQueued, removeQueued,
} from '../../utils/offlineSales'

const ghs = (n) => `GH₵${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '')
const time = (d) => (d ? new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '')
const input = 'w-full px-3 py-3 border-[1.5px] border-gray-200 rounded-xl text-base'
const r2 = (n) => Math.round(Number(n || 0) * 100) / 100
const STATUS = {
  awaiting_payment: ['Waiting for payment', 'bg-amber-100 text-amber-800'], paid: ['Paid', 'bg-green-100 text-green-800'],
  active: ['Paying', 'bg-blue-100 text-blue-800'], defaulted: ['Late', 'bg-red-100 text-red-700'],
  completed: ['Fully paid', 'bg-green-100 text-green-800'], cancelled: ['Cancelled', 'bg-gray-100 text-gray-500'],
}
const waLink = (phone, text) => {
  const d = String(phone || '').replace(/\D/g, '')
  const n = d.startsWith('233') ? d : d.startsWith('0') && d.length === 10 ? `233${d.slice(1)}` : d
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`
}
const phoneOk = (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 10 ? d.startsWith('0') : d.length === 12 && d.startsWith('233') }

function SellModal({ item, pct, onClose, onDone }) {
  const inst = item.installment
  const ref = useRef(newRef())
  const [qty, setQty] = useState(1)
  const [mode, setMode] = useState('full')
  const [freq, setFreq] = useState(inst?.weekly_payments ? 'weekly' : 'daily')
  const [c, setC] = useState({ name: '', phone: '', ghana_card: '', location: '', guarantor_name: '', guarantor_phone: '' })
  const [deposit, setDeposit] = useState('')
  const [discount, setDiscount] = useState('')
  const [reason, setReason] = useState('')
  const [paidNow, setPaidNow] = useState('')
  const [method, setMethod] = useState('cash')
  const [busy, setBusy] = useState(false)
  const [sale, setSale] = useState(null)
  const set = (k) => (e) => setC((x) => ({ ...x, [k]: e.target.value }))
  const n = Math.max(1, Math.min(item.qty, Number(qty) || 1))
  const payments = freq === 'daily' ? inst?.daily_payments : inst?.weekly_payments
  const listTotal = mode === 'full' ? item.price * n : (inst?.total_price || 0) * n
  const maxOff = r2((listTotal * (pct || 0)) / 100)
  const off = discount === '' ? 0 : r2(discount)
  const total = r2(listTotal - off)
  const minDep = mode === 'installment' ? (inst?.deposit || 0) * n : 0
  const dep = deposit === '' ? minDep : Number(deposit)
  const per = mode === 'installment' && payments ? (total - dep) / payments : 0
  const expectNow = mode === 'full' ? total : dep
  const received = paidNow === '' ? expectNow : Number(paidNow)

  // The same checks the office system makes, so a sale saved offline is not refused later.
  const problem = () => {
    if (!(off >= 0)) return 'Check the discount.'
    if (off > maxOff + 0.009) return pct > 0 ? `The most you can take off is ${ghs(maxOff)} (${pct}%).` : 'Discounts are switched off.'
    if (off > 0 && reason.trim().length < 3) return 'Say why you gave the discount.'
    if (c.name.trim().length < 3) return "Type the customer's full name."
    if (!phoneOk(c.phone)) return "Type the customer's phone number, like 024 412 3456."
    if (mode === 'installment') {
      if (!/^GHA-?\d{9}-?\d$/i.test(c.ghana_card.trim())) return "Type the customer's Ghana Card number (GHA-123456789-0)."
      if (c.guarantor_name.trim().length < 3 || !phoneOk(c.guarantor_phone)) return 'Type the guarantor name and phone number.'
      if (c.guarantor_phone.replace(/\D/g, '').slice(-9) === c.phone.replace(/\D/g, '').slice(-9)) return 'The guarantor must be someone else (different phone number).'
      if (dep < minDep) return `The deposit must be at least ${ghs(minDep)}.`
      if (dep >= total) return 'The deposit is the full price: sell it as full payment instead.'
    }
    if (!(received >= 0) || received > total) return 'Check the money received.'
    return null
  }

  const save = async () => {
    const p = problem()
    if (p) { toast.error(p, { duration: 6000 }); return }
    setBusy(true)
    const body = {
      product_id: item.product_id, qty: n, mode, frequency: freq, customer: c, deposit: mode === 'installment' ? dep : undefined,
      paid_now: received, method, discount: off || undefined, discount_reason: off ? reason.trim() : undefined,
      client_ref: ref.current, sold_at: Date.now(),
    }
    const keepOnPhone = () => {
      queueSale(body, { product_name: item.name, customer: { name: c.name.trim(), phone: c.phone }, qty: n, mode, total, list_total: listTotal, discount: off, paid_total: Math.min(received, total), balance: r2(total - Math.min(received, total)) })
      setSale({ queued: true, product_name: item.name, qty: n, customer: { name: c.name.trim() }, paid_total: Math.min(received, total), balance: r2(total - Math.min(received, total)), discount: off })
      onDone()
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) { keepOnPhone(); return }
      const r = await api.post('/staff/product-sales', body)
      setSale(r.data?.data); onDone()
    } catch (err) {
      if (isNetworkError(err)) keepOnPhone()
      else toast.error(err?.response?.data?.message || 'Could not save the sale.', { duration: 7000 })
    } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        {!sale ? (
          <>
            <h3 className="text-lg font-black text-gray-900">Sell {item.name}</h3>
            <p className="text-xs text-gray-500">You have {item.qty}.</p>
            <div className="grid grid-cols-2 gap-2 mt-3">
              <button onClick={() => setMode('full')} className={`py-3 rounded-xl text-sm font-bold border-2 ${mode === 'full' ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>Full payment<span className="block text-xs font-semibold text-gray-500">{ghs(item.price)} each</span></button>
              <button onClick={() => inst && setMode('installment')} disabled={!inst} className={`py-3 rounded-xl text-sm font-bold border-2 disabled:opacity-40 ${mode === 'installment' ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>Installments<span className="block text-xs font-semibold text-gray-500">{inst ? `${ghs(inst.total_price)} each` : 'not offered'}</span></button>
            </div>
            <div className="space-y-2.5 mt-3">
              <label className="block text-xs font-bold text-gray-700">Quantity<input className={input} type="number" inputMode="numeric" min="1" max={item.qty} value={qty} onChange={(e) => setQty(e.target.value)} /></label>
              {mode === 'installment' && (
                <div className="grid grid-cols-2 gap-2">
                  {inst.weekly_payments && <button onClick={() => setFreq('weekly')} className={`py-2 rounded-xl text-sm font-bold border-2 ${freq === 'weekly' ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>Weekly ({inst.weekly_payments})</button>}
                  {inst.daily_payments && <button onClick={() => setFreq('daily')} className={`py-2 rounded-xl text-sm font-bold border-2 ${freq === 'daily' ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>Daily ({inst.daily_payments})</button>}
                </div>
              )}
              <label className="block text-xs font-bold text-gray-700">Customer full name<input className={input} value={c.name} onChange={set('name')} /></label>
              <label className="block text-xs font-bold text-gray-700">Customer phone<input className={input} type="tel" inputMode="tel" value={c.phone} onChange={set('phone')} placeholder="024 412 3456" /></label>
              {mode === 'installment' && (
                <>
                  <label className="block text-xs font-bold text-gray-700">Ghana Card number<input className={input} value={c.ghana_card} onChange={set('ghana_card')} placeholder="GHA-123456789-0" autoCapitalize="characters" /></label>
                  <label className="block text-xs font-bold text-gray-700">Where they live / work<input className={input} value={c.location} onChange={set('location')} /></label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block text-xs font-bold text-gray-700">Guarantor name<input className={input} value={c.guarantor_name} onChange={set('guarantor_name')} /></label>
                    <label className="block text-xs font-bold text-gray-700">Guarantor phone<input className={input} type="tel" inputMode="tel" value={c.guarantor_phone} onChange={set('guarantor_phone')} /></label>
                  </div>
                  <label className="block text-xs font-bold text-gray-700">Deposit (at least {ghs(minDep)})<input className={input} type="number" inputMode="decimal" value={deposit} placeholder={String(minDep)} onChange={(e) => setDeposit(e.target.value)} /></label>
                </>
              )}
              {pct > 0 && (
                <div className="rounded-2xl border-[1.5px] border-gray-200 p-3">
                  <label className="block text-xs font-bold text-gray-700">Discount GH₵ <span className="font-normal text-gray-500">(optional, up to {ghs(maxOff)})</span>
                    <input className={`${input} mt-1`} type="number" inputMode="decimal" min="0" value={discount} placeholder="0" onChange={(e) => setDiscount(e.target.value)} />
                  </label>
                  {off > 0 && (
                    <label className="block text-xs font-bold text-gray-700 mt-2">Why?<input className={`${input} mt-1`} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. bought 3, regular customer" maxLength={120} /></label>
                  )}
                  {off > maxOff + 0.009 && <p className="text-xs text-red-600 mt-1">That's more than you're allowed ({ghs(maxOff)}).</p>}
                </div>
              )}
            </div>
            <div className="mt-3 rounded-2xl bg-gray-50 p-3 text-sm">
              {off > 0 && <p className="flex justify-between text-gray-500"><span>Price</span><span className="line-through">{ghs(listTotal)}</span></p>}
              {off > 0 && <p className="flex justify-between text-green-700"><span>Discount</span><span>− {ghs(off)}</span></p>}
              <p className="flex justify-between"><span>Total</span><b>{ghs(total)}</b></p>
              {mode === 'installment' && payments ? (
                <p className="text-xs text-gray-600 mt-1">Deposit {ghs(dep)} now, then {payments} {freq} payments of {ghs(per)}. Reminders go by SMS. No lock: follow up if they are late.</p>
              ) : <p className="text-xs text-gray-600 mt-1">The customer pays {ghs(total)} now.</p>}
            </div>
            <div className="mt-3 rounded-2xl border-[1.5px] border-orange-200 p-3">
              <p className="text-xs font-bold text-gray-800">Money you received now</p>
              <input className={`${input} mt-1`} type="number" inputMode="decimal" value={paidNow} placeholder={String(expectNow)} onChange={(e) => setPaidNow(e.target.value)} />
              <div className="grid grid-cols-2 gap-2 mt-2">
                {[['cash', 'Cash'], ['momo', 'MoMo to company']].map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setMethod(k)} className={`py-2 rounded-xl text-sm font-bold border-2 ${method === k ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>{l}</button>
                ))}
              </div>
              {received < expectNow && <p className="text-xs text-amber-800 mt-2">Less than {mode === 'full' ? 'the price' : 'the deposit'}: the rest stays owed{mode === 'installment' ? ' and the plan starts when the deposit is complete' : ''}.</p>}
              <p className="text-[11px] text-gray-500 mt-2">Hand cash to the office. The customer gets an SMS receipt.</p>
            </div>
            <div className="grid grid-cols-2 gap-2 mt-4">
              <button onClick={onClose} disabled={busy} className="py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Cancel</button>
              <button onClick={save} disabled={busy} className="py-3 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-60">{busy ? 'Saving…' : 'Save sale'}</button>
            </div>
          </>
        ) : sale.queued ? (
          <>
            <h3 className="text-lg font-black text-gray-900">Saved on this phone ✓</h3>
            <p className="text-sm text-gray-600 mt-1">{sale.qty} × {sale.product_name} for {sale.customer.name}.</p>
            <div className="mt-3 grid grid-cols-2 gap-2 text-center">
              <div className="rounded-2xl bg-green-50 p-3"><p className="text-xs text-green-900 font-semibold">Received</p><p className="text-2xl font-black text-green-700">{ghs(sale.paid_total)}</p></div>
              <div className="rounded-2xl bg-orange-50 p-3"><p className="text-xs text-orange-900 font-semibold">Still owed</p><p className="text-2xl font-black text-orange-700">{ghs(sale.balance)}</p></div>
            </div>
            <p className="text-sm text-amber-800 bg-amber-50 rounded-xl p-3 mt-3">No internet now. It sends by itself when the phone gets internet; the customer's SMS receipt goes then. Keep the app installed and don't log out until it's sent.</p>
            <button onClick={onClose} className="mt-3 w-full py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Done</button>
          </>
        ) : (
          <>
            <h3 className="text-lg font-black text-gray-900">Sale saved ✓</h3>
            <p className="text-sm text-gray-600 mt-1">{sale.sale_no} · {sale.qty} × {sale.product_name} for {sale.customer.name}.</p>
            {sale.discount > 0 && <p className="text-xs text-green-700 mt-1">Discount given: {ghs(sale.discount)}</p>}
            <div className="mt-3 grid grid-cols-2 gap-2 text-center">
              <div className="rounded-2xl bg-green-50 p-3"><p className="text-xs text-green-900 font-semibold">Received</p><p className="text-2xl font-black text-green-700">{ghs(sale.paid_total)}</p></div>
              <div className="rounded-2xl bg-orange-50 p-3"><p className="text-xs text-orange-900 font-semibold">Still owed</p><p className="text-2xl font-black text-orange-700">{ghs(sale.balance)}</p></div>
            </div>
            {sale.next_due_date && <p className="text-sm text-gray-700 mt-2">Next payment: {ghs(sale.amount_due)} on {fmt(sale.next_due_date)}. The customer gets SMS reminders telling them to pay you.</p>}
            {sale.status === 'awaiting_payment' && <p className="text-sm text-amber-800 mt-2">Still to collect: {ghs(sale.amount_due)}. Record it in My sales when they pay.</p>}
            <button onClick={onClose} className="mt-3 w-full py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Done</button>
          </>
        )}
      </div>
    </div>
  )
}

function RecordPayModal({ sale, onClose, onDone }) {
  const ref = useRef(newRef())
  const [amount, setAmount] = useState(String(sale.amount_due || ''))
  const [method, setMethod] = useState('cash')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const amt = r2(amount)
    if (!(amt >= 1)) { toast.error('The minimum payment is GH₵1.'); return }
    if (amt > sale.balance + 0.009) { toast.error(`That's more than the ${ghs(sale.balance)} still owed.`); return }
    setBusy(true)
    const body = { amount: amt, method, client_ref: ref.current, paid_at: Date.now() }
    const keepOnPhone = () => {
      queuePayment(sale._id, body, { customer: sale.customer, product_name: sale.product_name, amount: amt })
      toast.success('Saved on this phone. It sends when you have internet.', { duration: 6000 })
      onDone(); onClose()
    }
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) { keepOnPhone(); return }
      const r = await api.post(`/staff/product-sales/${sale._id}/payment`, body)
      toast.success(r.data?.message || 'Recorded.'); onDone(); onClose()
    } catch (err) {
      if (isNetworkError(err)) keepOnPhone()
      else toast.error(err?.response?.data?.message || 'Could not record.')
    } finally { setBusy(false) }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black text-gray-900">Money received</h3>
        <p className="text-sm text-gray-500">{sale.customer.name} · {sale.product_name} · still owed {ghs(sale.balance)}</p>
        <label className="block text-xs font-bold text-gray-700 mt-3">Amount GH₵<input className={input} type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
        <div className="grid grid-cols-2 gap-2 mt-2">
          {[['cash', 'Cash'], ['momo', 'MoMo to company']].map(([k, l]) => (
            <button key={k} type="button" onClick={() => setMethod(k)} className={`py-2.5 rounded-xl text-sm font-bold border-2 ${method === k ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>{l}</button>
          ))}
        </div>
        <p className="text-[11px] text-gray-500 mt-2">Only record money you actually received. Hand cash to the office.</p>
        <div className="grid grid-cols-2 gap-2 mt-4">
          <button onClick={onClose} disabled={busy} className="py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Cancel</button>
          <button onClick={save} disabled={busy} className="py-3 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-60">{busy ? 'Saving…' : 'Record'}</button>
        </div>
      </div>
    </div>
  )
}

/** Sales and payments kept on the phone, waiting for internet. */
function WaitingCard({ items, onSend, sendingNow }) {
  if (!items.length) return null
  const failed = items.filter((i) => i.status === 'failed')
  return (
    <div className={`rounded-2xl border p-4 mb-4 ${failed.length ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-black text-gray-900">{items.length} saved on this phone</p>
          <p className="text-xs text-gray-600">They send by themselves when the phone has internet.</p>
        </div>
        <button onClick={onSend} disabled={sendingNow} className="shrink-0 px-3 py-2 rounded-xl bg-orange-600 text-white text-xs font-bold disabled:opacity-60">{sendingNow ? 'Sending…' : 'Send now'}</button>
      </div>
      <div className="mt-3 space-y-2">
        {items.map((i) => (
          <div key={i.ref} className="bg-white rounded-xl p-3 text-xs border border-gray-100">
            <p className="font-bold text-gray-900">
              {i.kind === 'sale' ? `${i.view.qty} × ${i.view.product_name} · ${i.view.customer.name}` : `Payment ${ghs(i.view.amount)} · ${i.view.customer?.name || ''}`}
            </p>
            <p className="text-gray-500">
              {i.kind === 'sale' ? `${ghs(i.view.total)}${i.view.discount ? ` (after ${ghs(i.view.discount)} off)` : ''} · received ${ghs(i.view.paid_total)}` : i.view.product_name} · {time(i.at)}
            </p>
            {i.status === 'failed' ? (
              <>
                <p className="text-red-700 mt-1">Not accepted: {i.error}</p>
                <div className="flex gap-3 mt-1">
                  <button className="font-bold text-orange-700" onClick={() => { retryQueued(i.ref); onSend() }}>Try again</button>
                  <button className="font-bold text-gray-500" onClick={() => { if (window.confirm('Remove it from this phone? Only do this if the office has recorded it another way.')) removeQueued(i.ref) }}>Remove</button>
                </div>
              </>
            ) : <p className="text-amber-700 mt-1">Waiting to send</p>}
          </div>
        ))}
      </div>
    </div>
  )
}

export default function StaffProducts() {
  const [tab, setTab] = useState('stock')
  const [stock, setStock] = useState(null)
  const [pct, setPct] = useState(0)
  const [sales, setSales] = useState(null)
  const [offlineSince, setOfflineSince] = useState(null)
  const [waiting, setWaiting] = useState(readQueue())
  const [sendingNow, setSendingNow] = useState(false)
  const [selling, setSelling] = useState(null)
  const [paying, setPaying] = useState(null)

  const load = useCallback(() => {
    setWaiting(readQueue())
    api.get('/staff/products').then((r) => {
      const rows = r.data?.data || []
      const p = Number(r.data?.discount_max_pct ?? 0)
      cacheStock(rows, p); setStock(rows); setPct(p); setOfflineSince(null)
    }).catch((err) => {
      const c = cachedStock()
      if (isNetworkError(err) && c) { setStock(c.rows); setPct(Number(c.pct || 0)); setOfflineSince(c.at) } else setStock([])
    })
    api.get('/staff/product-sales').then((r) => { const rows = r.data?.data || []; cacheSales(rows); setSales(rows) })
      .catch(() => { const c = cachedSales(); setSales(c ? c.rows : []) })
  }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const onQ = () => setWaiting(readQueue())
    window.addEventListener('dd-offline-queue', onQ)
    // (The sender itself is started by the app layout for every DSR screen.)
    const onOnline = () => setTimeout(load, 3000)
    window.addEventListener('online', onOnline)
    window.addEventListener('dd-offline-sent', load)
    return () => { window.removeEventListener('dd-offline-queue', onQ); window.removeEventListener('online', onOnline); window.removeEventListener('dd-offline-sent', load) }
  }, [load])

  const sendNow = async () => {
    setSendingNow(true)
    try {
      const r = await sendQueued()
      if (r.left && !r.sent && !r.failed) toast.error('Still no internet. They will send when it comes back.')
      if (r.failed) toast.error(`${r.failed} not accepted: see the reason below.`)
      load()
    } finally { setSendingNow(false) }
  }

  // Stock shown = what the office has minus sales still waiting on this phone.
  const held = queuedQty()
  const shownStock = (stock || []).map((it) => ({ ...it, qty: Math.max(0, it.qty - (held[it.product_id] || 0)) }))
  const waitingPay = new Set(waiting.filter((i) => i.kind === 'payment').map((i) => i.sale_id))
  const owing = (sales || []).filter((s) => ['awaiting_payment', 'active', 'defaulted'].includes(s.status))

  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">
      <div className="max-w-3xl mx-auto px-4 pt-6">
        <p className="text-xs font-semibold text-orange-500 uppercase tracking-wider mb-1">Staff</p>
        <h1 className="text-2xl font-black text-gray-900">Products</h1>
        <p className="text-sm text-gray-500 mb-4">Solar and other products the office gave you to sell. Works without internet too.</p>
        {offlineSince && (
          <p className="text-xs text-gray-700 bg-gray-100 rounded-xl px-3 py-2 mb-3">No internet. Showing your products as of {time(offlineSince)}. You can still sell: sales are saved on this phone.</p>
        )}
        <WaitingCard items={waiting} onSend={sendNow} sendingNow={sendingNow} />
        <div className="flex bg-gray-100 rounded-2xl p-1 mb-4">
          {[['stock', 'My products'], ['sales', `My sales${owing.length ? ` (${owing.length} owing)` : ''}`]].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`flex-1 py-2.5 rounded-xl text-sm font-bold ${tab === k ? 'bg-white text-gray-900 shadow' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>
        {tab === 'stock' && (stock === null ? <Skeleton className="h-48 w-full" rounded="rounded-2xl" /> : shownStock.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">You have no products yet. When the office dispatches products to you, they appear here.</p>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {shownStock.map((it) => (
              <div key={it.product_id} className="bg-white rounded-2xl shadow-card p-4">
                <div className="flex justify-between gap-2">
                  <p className="font-bold text-gray-900">{it.name}</p>
                  <span className="text-xs font-bold bg-orange-100 text-orange-800 rounded-full px-2 py-1 self-start">{it.qty} left</span>
                </div>
                <p className="text-sm text-gray-700 mt-1">{it.price > 0 ? ghs(it.price) : 'No price yet'}{it.installment ? <span className="text-xs text-gray-500"> · or {ghs(it.installment.total_price)} on installments</span> : null}</p>
                <button onClick={() => setSelling(it)} disabled={(!(it.price > 0) && !it.installment) || it.qty < 1}
                  className="mt-3 w-full py-2.5 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-40">Sell</button>
              </div>
            ))}
          </div>
        ))}
        {tab === 'sales' && (sales === null ? <Skeleton className="h-48 w-full" rounded="rounded-2xl" /> : sales.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">No product sales yet.</p>
        ) : sales.map((s) => (
          <div key={s._id} className="bg-white rounded-2xl shadow-card p-4 mb-2">
            <div className="flex justify-between gap-2">
              <div className="min-w-0">
                <p className="font-bold text-gray-900 truncate">{s.customer.name}</p>
                <p className="text-xs text-gray-500">{s.qty} × {s.product_name} · {s.sale_no}</p>
              </div>
              <span className={`self-start text-[11px] font-bold px-2 py-1 rounded-full ${STATUS[s.status]?.[1]}`}>{STATUS[s.status]?.[0]}</span>
            </div>
            <p className="text-sm mt-2">Paid {ghs(s.paid_total)} of {ghs(s.total)}{s.balance > 0 ? <> · <b>{ghs(s.balance)} owed</b></> : null}</p>
            {s.discount > 0 && <p className="text-xs text-green-700">{ghs(s.discount)} discount</p>}
            {['awaiting_payment', 'active', 'defaulted'].includes(s.status) && (
              <>
                {s.next_due_date && <p className="text-xs text-gray-500">Next: {ghs(s.amount_due)} on {fmt(s.next_due_date)}</p>}
                {waitingPay.has(s._id) && <p className="text-xs text-amber-700 mt-1">A payment for this is saved on the phone, waiting to send.</p>}
                <button onClick={() => setPaying(s)} className="mt-2 w-full py-2.5 rounded-xl bg-orange-600 text-white text-sm font-bold">Record money received</button>
                <div className="grid grid-cols-2 gap-2 mt-2">
                  <a href={waLink(s.customer.phone, `Hi ${s.customer.name.split(' ')[0]}, this is a reminder from Dan & Dor Solar: your payment of ${ghs(s.amount_due)} for ${s.product_name} is due${s.next_due_date ? ` on ${fmt(s.next_due_date)}` : ''}. Thank you.`)} target="_blank" rel="noopener noreferrer"
                    className="py-2 rounded-xl bg-green-600 text-white text-xs font-bold text-center">WhatsApp reminder</a>
                  <a href={`tel:${s.customer.phone}`} className="py-2 rounded-xl border border-gray-200 text-xs font-bold text-center">📞 Call</a>
                </div>
              </>
            )}
          </div>
        )))}
      </div>
      {selling && <SellModal item={selling} pct={pct} onClose={() => setSelling(null)} onDone={load} />}
      {paying && <RecordPayModal sale={paying} onClose={() => setPaying(null)} onDone={load} />}
    </div>
  )
}
