import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { format } from 'date-fns'
import api from '../api/axios'

/**
 * Admin: correct a phone price typed wrongly at the sale. Shows the new
 * balance and daily/weekly amount before saving (worked out by the server,
 * keeping what the customer has already paid).
 */
const money = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { maximumFractionDigits: 2 })}`
const day = (d) => (d ? format(new Date(d), 'dd MMM yyyy') : '—')

export default function ChangePriceModal({ plan, onClose, onDone }) {
  const [price, setPrice] = useState(String(plan.total_price || ''))
  const [deposit, setDeposit] = useState(String(plan.down_payment ?? ''))
  const [reason, setReason] = useState('Wrong price typed at the sale')
  const [notify, setNotify] = useState(true)
  const [fixDevice, setFixDevice] = useState(true)
  const [prev, setPrev] = useState(null)
  const [prevErr, setPrevErr] = useState('')
  const [busy, setBusy] = useState(false)
  const unit = plan.frequency === 'weekly' ? 'week' : plan.frequency === 'monthly' ? 'month' : 'day'
  const depositLocked = !!plan.down_payment_paid
  const running = ['active', 'defaulted'].includes(plan.status)

  const body = () => ({ total_price: price, ...(depositLocked ? {} : { down_payment: deposit }), reason, notify, fix_device: fixDevice })

  // Preview the new figures as the price is typed.
  useEffect(() => {
    setPrev(null); setPrevErr('')
    const same = Number(price) === Number(plan.total_price) && (depositLocked || Number(deposit) === Number(plan.down_payment))
    if (!(Number(price) > 0) || same) return undefined
    const t = setTimeout(() => {
      api.post(`/admin/plans/${plan._id}/change-price`, { ...body(), dry_run: true })
        .then((r) => setPrev(r.data.data))
        .catch((err) => setPrevErr(err?.response?.data?.message || 'Could not work it out.'))
    }, 500)
    return () => clearTimeout(t)
  }, [price, deposit]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setBusy(true)
    try {
      const { data } = await api.post(`/admin/plans/${plan._id}/change-price`, body())
      toast.success(data.message, { duration: 10000 })
      onDone()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not change the price.')
    } finally {
      setBusy(false)
    }
  }

  const input = 'mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-orange-500 outline-none'
  const Row = ({ label, from, to, warn }) => (
    <div className="flex items-center justify-between gap-2 text-sm py-1">
      <span className="text-gray-500">{label}</span>
      <span className="text-right">
        <span className="text-gray-400 line-through mr-1.5">{from}</span>
        <span className={`font-bold ${warn ? 'text-red-600' : 'text-gray-900'}`}>{to}</span>
      </span>
    </div>
  )

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:px-4" onClick={() => !busy && onClose()}>
      <div className="w-full sm:max-w-md bg-white rounded-t-3xl sm:rounded-3xl p-6 shadow-2xl max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <p className="text-lg font-black text-gray-900">Change the phone price</p>
        <p className="mt-1 text-xs text-gray-500">
          For a price typed wrongly at the sale. What the customer has already paid is kept; the balance and the
          amount per {unit} are worked out again over the same {plan.total_payments} payments.
        </p>

        <div className="grid grid-cols-2 gap-3 mt-4">
          <label className="text-sm font-semibold text-gray-700">Correct price (GHS)
            <input type="number" inputMode="decimal" min="1" value={price} onChange={(e) => setPrice(e.target.value)} className={input} autoFocus />
          </label>
          <label className="text-sm font-semibold text-gray-700">Deposit (GHS)
            <input type="number" inputMode="decimal" min="0" value={deposit} disabled={depositLocked}
              onChange={(e) => setDeposit(e.target.value)} className={`${input} disabled:bg-gray-50 disabled:text-gray-500`} />
          </label>
        </div>
        {depositLocked && <p className="text-[11px] text-gray-500 mt-1">The deposit is already paid, so it stays {money(plan.down_payment)}.</p>}

        {prevErr && <p className="mt-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-2.5">{prevErr}</p>}
        {prev && (
          <div className="mt-3 rounded-2xl border border-gray-100 bg-gray-50 px-3 py-2">
            <Row label="Price" from={money(prev.before.total_price)} to={money(prev.after.total_price)} />
            {prev.before.down_payment !== prev.after.down_payment && <Row label="Deposit" from={money(prev.before.down_payment)} to={money(prev.after.down_payment)} />}
            <Row label={`Per ${unit}`} from={money(prev.before.installment_amount)} to={money(prev.after.installment_amount)} />
            <Row label="Balance left" from={money(prev.before.remaining_balance)} to={money(prev.after.remaining_balance)} />
            {running && <Row label="Next payment due" from={day(prev.before.next_due_date)} to={day(prev.after.next_due_date)} warn={prev.after.behind} />}
            {running && prev.after.paid_off > 0 && (
              <p className="text-[11px] text-gray-500 pt-1">Already paid in installments: {money(prev.after.paid_off)} (kept).</p>
            )}
            {prev.after.behind && (
              <p className="text-xs text-red-700 font-semibold pt-1">With the higher amount the customer is now behind, so the phone will lock until they pay.</p>
            )}
          </div>
        )}

        <label className="block mt-3 text-sm font-semibold text-gray-700">Reason
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} className={input} />
        </label>
        <label className="flex items-center gap-2 mt-3 text-sm text-gray-700">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
          Text the customer the corrected amounts
        </label>
        <label className="flex items-center gap-2 mt-2 text-sm text-gray-700">
          <input type="checkbox" checked={fixDevice} onChange={(e) => setFixDevice(e.target.checked)} />
          Also correct the price on the phone's record (Devices)
        </label>

        <button type="button" onClick={save} disabled={busy || !prev || reason.trim().length < 3}
          className="mt-5 w-full py-3 rounded-2xl bg-orange-600 text-white font-bold disabled:opacity-50">
          {busy ? 'Saving…' : prev ? `Change price to ${money(prev.after.total_price)}` : 'Type the correct price'}
        </button>
        <button type="button" onClick={onClose} disabled={busy}
          className="mt-2 w-full py-3 rounded-2xl border border-gray-200 text-gray-700 font-semibold">Close</button>
      </div>
    </div>
  )
}
