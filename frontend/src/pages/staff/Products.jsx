import React, { useCallback, useEffect, useState } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import Skeleton from '../../components/Skeleton'

const ghs = (n) => `GH₵${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`
const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '')
const input = 'w-full px-3 py-3 border-[1.5px] border-gray-200 rounded-xl text-base'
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

function SellModal({ item, onClose, onDone }) {
  const inst = item.installment
  const [qty, setQty] = useState(1)
  const [mode, setMode] = useState('full')
  const [freq, setFreq] = useState(inst?.weekly_payments ? 'weekly' : 'daily')
  const [c, setC] = useState({ name: '', phone: '', ghana_card: '', location: '', guarantor_name: '', guarantor_phone: '' })
  const [deposit, setDeposit] = useState('')
  const [paidNow, setPaidNow] = useState('')
  const [method, setMethod] = useState('cash')
  const [busy, setBusy] = useState(false)
  const [sale, setSale] = useState(null)
  const set = (k) => (e) => setC((x) => ({ ...x, [k]: e.target.value }))
  const n = Math.max(1, Math.min(item.qty, Number(qty) || 1))
  const payments = freq === 'daily' ? inst?.daily_payments : inst?.weekly_payments
  const total = mode === 'full' ? item.price * n : (inst?.total_price || 0) * n
  const minDep = mode === 'installment' ? (inst?.deposit || 0) * n : 0
  const dep = deposit === '' ? minDep : Number(deposit)
  const per = mode === 'installment' && payments ? (total - dep) / payments : 0
  const expectNow = mode === 'full' ? total : dep
  const received = paidNow === '' ? expectNow : Number(paidNow)

  const save = async () => {
    setBusy(true)
    try {
      if (!(received >= 0) || received > total) { toast.error('Check the money received.'); setBusy(false); return }
      const r = await api.post('/staff/product-sales', { product_id: item.product_id, qty: n, mode, frequency: freq, customer: c, deposit: mode === 'installment' ? dep : undefined, paid_now: received, method })
      setSale(r.data?.data); onDone()
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not save the sale.', { duration: 7000 }) } finally { setBusy(false) }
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
            </div>
            <div className="mt-3 rounded-2xl bg-gray-50 p-3 text-sm">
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
        ) : (
          <>
            <h3 className="text-lg font-black text-gray-900">Sale saved ✓</h3>
            <p className="text-sm text-gray-600 mt-1">{sale.sale_no} · {sale.qty} × {sale.product_name} for {sale.customer.name}.</p>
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
  const [amount, setAmount] = useState(String(sale.amount_due || ''))
  const [method, setMethod] = useState('cash')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const r = await api.post(`/staff/product-sales/${sale._id}/payment`, { amount, method })
      toast.success(r.data?.message || 'Recorded.'); onDone(); onClose()
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not record.') } finally { setBusy(false) }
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

export default function StaffProducts() {
  const [tab, setTab] = useState('stock')
  const [stock, setStock] = useState(null)
  const [sales, setSales] = useState(null)
  const [selling, setSelling] = useState(null)
  const load = useCallback(() => {
    api.get('/staff/products').then((r) => setStock(r.data?.data || [])).catch(() => setStock([]))
    api.get('/staff/product-sales').then((r) => setSales(r.data?.data || [])).catch(() => setSales([]))
  }, [])
  useEffect(() => { load() }, [load])
  const owing = (sales || []).filter((s) => ['awaiting_payment', 'active', 'defaulted'].includes(s.status))
  const [paying, setPaying] = useState(null)

  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">
      <div className="max-w-3xl mx-auto px-4 pt-6">
        <p className="text-xs font-semibold text-orange-500 uppercase tracking-wider mb-1">Staff</p>
        <h1 className="text-2xl font-black text-gray-900">Products</h1>
        <p className="text-sm text-gray-500 mb-4">Solar and other products the office gave you to sell.</p>
        <div className="flex bg-gray-100 rounded-2xl p-1 mb-4">
          {[['stock', 'My products'], ['sales', `My sales${owing.length ? ` (${owing.length} owing)` : ''}`]].map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className={`flex-1 py-2.5 rounded-xl text-sm font-bold ${tab === k ? 'bg-white text-gray-900 shadow' : 'text-gray-500'}`}>{l}</button>
          ))}
        </div>
        {tab === 'stock' && (stock === null ? <Skeleton className="h-48 w-full" rounded="rounded-2xl" /> : stock.length === 0 ? (
          <p className="text-sm text-gray-500 bg-white rounded-2xl p-6 text-center">You have no products yet. When the office dispatches products to you, they appear here.</p>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {stock.map((it) => (
              <div key={it.product_id} className="bg-white rounded-2xl shadow-card p-4">
                <div className="flex justify-between gap-2">
                  <p className="font-bold text-gray-900">{it.name}</p>
                  <span className="text-xs font-bold bg-orange-100 text-orange-800 rounded-full px-2 py-1 self-start">{it.qty} left</span>
                </div>
                <p className="text-sm text-gray-700 mt-1">{it.price > 0 ? ghs(it.price) : 'No price yet'}{it.installment ? <span className="text-xs text-gray-500"> · or {ghs(it.installment.total_price)} on installments</span> : null}</p>
                <button onClick={() => setSelling(it)} disabled={!(it.price > 0) && !it.installment}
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
            {['awaiting_payment', 'active', 'defaulted'].includes(s.status) && (
              <>
                {s.next_due_date && <p className="text-xs text-gray-500">Next: {ghs(s.amount_due)} on {fmt(s.next_due_date)}</p>}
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
      {selling && <SellModal item={selling} onClose={() => setSelling(null)} onDone={load} />}
      {paying && <RecordPayModal sale={paying} onClose={() => setPaying(null)} onDone={load} />}
    </div>
  )
}
