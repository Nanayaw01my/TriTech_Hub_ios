import React, { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { sl, errMsg, ghs, ddmmyyyy, today, input, Field, Card, Btn, CodeResult, StatusBadge, METHOD_LABEL } from '../shared'

/**
 * The daily task: find the device, record the payment, get the code.
 * Screen 1 find · screen 2 payment · screen 3 the code.
 */
export default function Pay() {
  const [params] = useSearchParams()
  const [q, setQ] = useState('')
  const [found, setFound] = useState([])
  const [device, setDevice] = useState(null)
  const [result, setResult] = useState(null)

  const pick = (id) => sl.get(`/devices/${id}`).then((r) => setDevice(r.data?.data)).catch((e) => toast.error(errMsg(e, 'Could not open the device.')))
  useEffect(() => { if (params.get('device')) pick(params.get('device')) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (device || q.trim().length < 2) { setFound([]); return undefined }
    const t = setTimeout(() => sl.get(`/devices?q=${encodeURIComponent(q.trim())}`).then((r) => setFound(r.data?.data || [])).catch(() => setFound([])), 250)
    return () => clearTimeout(t)
  }, [q, device])

  if (result) {
    return (
      <Card title="Payment recorded ✓">
        <CodeResult code={result.code} device={result.device} customer={result.customer} payment={result.payment} plan={result.plan}
          onDone={() => { setResult(null); setDevice(null); setQ('') }} />
        {result.sms_sent === true && <p className="text-xs text-green-700 mt-2">SMS sent to {result.customer?.phone}.</p>}
        {result.sms_sent === false && <p className="text-xs text-red-700 mt-2">The SMS could not be sent: use WhatsApp or Copy.</p>}
      </Card>
    )
  }

  if (!device) {
    return (
      <Card title="Which device?">
        <input autoFocus className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Serial (DD-0001), customer name or phone" />
        <ul className="mt-2 divide-y divide-gray-100">
          {found.map((d) => (
            <li key={d._id}>
              <button className="w-full text-left py-3 flex items-center justify-between gap-3" onClick={() => pick(d._id)}>
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-gray-900">{d.serial} · {d.customer?.name}</span>
                  <span className="block text-xs text-gray-500">{d.customer?.phone} · {d.plan ? `balance ${ghs(d.plan.balance)}` : ''}</span>
                </span>
                <StatusBadge status={d.status} />
              </button>
            </li>
          ))}
        </ul>
        {q.trim().length >= 2 && found.length === 0 && <p className="text-sm text-gray-500 mt-2">No device found.</p>}
      </Card>
    )
  }
  return <PaymentForm device={device} onBack={() => setDevice(null)} onDone={setResult} />
}

function PaymentForm({ device, onBack, onDone }) {
  const plan = device.plan
  const [f, setF] = useState({ amount: plan?.installment_amount ? String(plan.installment_amount) : '', method: 'cash', reference: '', paid_at: today(), days: '', paid_off: false, send_sms: true, ack_unused: false })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }))
  const amount = Number(f.amount) || 0
  const suggested = useMemo(() => {
    if (!plan?.installment_amount || !(amount > 0)) return 1
    return Math.min(365, Math.max(1, Math.floor((amount / plan.installment_amount) * plan.period_days + 1e-9)))
  }, [amount, plan])
  const days = f.days === '' ? suggested : Number(f.days)
  const clears = plan && amount > 0 && amount + 0.009 >= plan.balance
  const newUntil = new Date(Math.max(Date.now(), device.paid_until ? new Date(device.paid_until).getTime() : 0) + (days || 0) * 86400000)

  const save = async () => {
    if (!(amount > 0)) { toast.error('Enter the amount paid.'); return }
    if (!f.paid_off && !(days >= 1 && days <= 365)) { toast.error('Days to add must be 1 to 365.'); return }
    setBusy(true)
    try {
      const r = await sl.post(`/devices/${device._id}/payments`, { amount, method: f.method, reference: f.reference, paid_at: f.paid_at, days: f.paid_off ? undefined : days, paid_off: f.paid_off && clears, send_sms: f.send_sms, ack_unused: f.ack_unused })
      onDone(r.data?.data)
    } catch (e) {
      if (e?.response?.data?.needs_ack) setF((x) => ({ ...x, ack_unused: false, need_ack: true }))
      toast.error(errMsg(e, 'Could not record the payment.'), { duration: 8000 })
    } finally { setBusy(false) }
  }

  return (
    <Card title={`Payment for ${device.serial}`} action={<button className="text-xs font-bold text-orange-700" onClick={onBack}>Change device</button>}>
      <div className="flex items-center justify-between gap-3 mb-3">
        <p className="text-sm text-gray-700 min-w-0"><b>{device.customer?.name}</b> · {device.customer?.phone}</p>
        <StatusBadge status={device.status} />
      </div>
      {plan && (
        <div className="grid grid-cols-3 gap-2 mb-3 text-center">
          <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Installment</p><p className="text-sm font-bold">{ghs(plan.installment_amount)} / {plan.period_days}d</p></div>
          <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Balance</p><p className="text-sm font-bold">{ghs(plan.balance)}</p></div>
          <div className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">Paid until</p><p className="text-sm font-bold">{ddmmyyyy(device.paid_until)}</p></div>
        </div>
      )}
      {device.warnings?.map((w) => <p key={w} className="text-xs text-amber-800 bg-amber-50 rounded-xl p-2 mb-2">{w}</p>)}
      <div className="space-y-3">
        <Field label="Amount paid (GHS)"><input className={`${input} text-lg font-bold`} type="number" inputMode="decimal" value={f.amount} onChange={set('amount')} /></Field>
        <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
          {Object.entries(METHOD_LABEL).map(([k, l]) => (
            <button key={k} type="button" onClick={() => setF((x) => ({ ...x, method: k }))}
              className={`py-2 rounded-xl text-xs font-bold border-2 ${f.method === k ? 'border-orange-500 bg-orange-50' : 'border-gray-200 bg-white'}`}>{l}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Reference / transaction ID"><input className={input} value={f.reference} onChange={set('reference')} placeholder="optional" /></Field>
          <Field label="Date"><input className={input} type="date" max={today()} value={f.paid_at} onChange={set('paid_at')} /></Field>
        </div>
        {clears && (
          <label className="flex items-start gap-2 text-sm bg-blue-50 border border-blue-100 rounded-xl p-3">
            <input type="checkbox" className="mt-0.5 w-4 h-4" checked={f.paid_off} onChange={set('paid_off')} />
            <span><b>This clears the balance.</b> Give a PAID OFF code instead (unlocked for good).</span>
          </label>
        )}
        {!f.paid_off && (
          <Field label="Days to add" hint={`Suggested from the payment: ${suggested} day(s). New paid until ≈ ${ddmmyyyy(newUntil)}.`}>
            <input className={input} type="number" inputMode="numeric" min="1" max="365" value={f.days === '' ? suggested : f.days} onChange={set('days')} />
          </Field>
        )}
        <label className="flex items-center gap-2 text-sm text-gray-700"><input type="checkbox" className="w-4 h-4" checked={f.send_sms} onChange={set('send_sms')} /> Send the code to the customer by SMS now</label>
        {(f.need_ack || device.unused_codes >= 10) && (
          <label className="flex items-start gap-2 text-sm text-red-800 bg-red-50 rounded-xl p-3">
            <input type="checkbox" className="mt-0.5 w-4 h-4" checked={f.ack_unused} onChange={set('ack_unused')} />
            <span>I understand this device has {device.unused_codes} unconfirmed codes and may reject a new one.</span>
          </label>
        )}
        <Btn className="w-full py-3 text-base" disabled={busy} onClick={save}>{busy ? 'Making the code…' : f.paid_off ? 'Record payment & make PAID OFF code' : `Record ${amount > 0 ? ghs(amount) : 'payment'} & make code`}</Btn>
      </div>
    </Card>
  )
}
