import React, { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import {
  sl, errMsg, useSL, ghs, ddmmyyyy, dateTime, today, input, Field, Card, Btn, Modal, CodeResult, StatusBadge,
  PRODUCT_LABEL, METHOD_LABEL, TYPE_LABEL,
} from '../shared'

const Row = ({ k, v }) => (v || v === 0 ? <div className="flex justify-between gap-3 text-sm py-0.5"><span className="text-gray-500">{k}</span><span className="font-semibold text-gray-900 text-right">{v}</span></div> : null)

/** Lock now / paid off / test minutes, with a reason and a clear warning. */
function SpecialCodes({ device, onIssued }) {
  const [type, setType] = useState(null)
  const [minutes, setMinutes] = useState('5')
  const [reason, setReason] = useState('')
  const [ack, setAck] = useState(false)
  const [busy, setBusy] = useState(false)
  const WARN = {
    L: 'LOCK NOW switches the equipment OFF as soon as the customer (or you) enters it. Use it for repossession or testing.',
    F: 'PAID OFF unlocks the device FOREVER. It cannot be taken back. Only for a fully paid customer.',
    M: 'TEST adds a few minutes, for the workshop.',
  }
  const go = async () => {
    setBusy(true)
    try {
      const r = await sl.post(`/devices/${device._id}/codes`, { type, value: type === 'M' ? Number(minutes) : 0, reason, ack_unused: ack })
      onIssued(r.data?.data); setType(null); setReason('')
    } catch (e) { toast.error(errMsg(e), { duration: 8000 }); if (e?.response?.data?.needs_ack) setAck(false) } finally { setBusy(false) }
  }
  return (
    <Card title="Special codes (admin / technician)">
      <div className="grid grid-cols-3 gap-2">
        <Btn kind="light" onClick={() => setType('M')}>Test (minutes)</Btn>
        <Btn kind="light" onClick={() => setType('L')} className="!text-red-700 !border-red-200">Lock now</Btn>
        <Btn kind="light" onClick={() => setType('F')} className="!text-blue-700 !border-blue-200">Paid off</Btn>
      </div>
      {type && (
        <Modal title={`${TYPE_LABEL[type]} code for ${device.serial}`} onClose={() => !busy && setType(null)}>
          <p className={`text-sm rounded-xl p-3 ${type === 'M' ? 'bg-gray-50 text-gray-700' : 'bg-red-50 text-red-800 font-semibold'}`}>{WARN[type]}</p>
          <div className="space-y-3 mt-3">
            {type === 'M' && <Field label="Minutes (1-60)"><input className={input} type="number" min="1" max="60" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>}
            <Field label="Reason (required)"><input className={input} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={type === 'L' ? 'e.g. repossession, 3 months unpaid' : type === 'F' ? 'e.g. settled early, discount agreed' : 'e.g. workshop test after repair'} /></Field>
            {device.unused_codes >= 10 && (
              <label className="flex items-start gap-2 text-sm text-red-800"><input type="checkbox" className="mt-0.5 w-4 h-4" checked={ack} onChange={(e) => setAck(e.target.checked)} /> I understand {device.unused_codes} codes are not confirmed and the device may reject this one.</label>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Btn kind="light" onClick={() => setType(null)} disabled={busy}>Cancel</Btn>
              <Btn kind={type === 'M' ? 'primary' : 'danger'} onClick={go} disabled={busy || reason.trim().length < 3}>{busy ? 'Making…' : `Make ${TYPE_LABEL[type]} code`}</Btn>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  )
}

/** The two lines for the ESP32 firmware (every view is logged). */
function Provisioning({ device }) {
  const [lines, setLines] = useState(null)
  const [busy, setBusy] = useState(false)
  const show = async () => {
    if (!window.confirm('Show this device\'s secret key? Only do this to set up its controller. The view is recorded in the audit log.')) return
    setBusy(true)
    try { const r = await sl.get(`/devices/${device._id}/provisioning`); setLines(r.data?.data?.lines) } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  const copy = async () => { try { await navigator.clipboard.writeText(lines); toast.success('Copied.') } catch { toast('Select and copy.') } }
  return (
    <Card title="Provisioning (controller set-up)">
      {!lines ? (
        <>
          <p className="text-xs text-gray-500 mb-2">Paste these two lines into the ESP32 firmware for {device.serial}. Keep the key secret: anyone with it can make codes.</p>
          <Btn kind="dark" disabled={busy} onClick={show}>{busy ? '…' : 'Show ID and key'}</Btn>
        </>
      ) : (
        <>
          <pre className="text-[11px] sm:text-xs bg-gray-900 text-green-300 rounded-xl p-3 overflow-x-auto select-all">{lines}</pre>
          <div className="flex gap-2 mt-2"><Btn onClick={copy}>Copy</Btn><Btn kind="light" onClick={() => setLines(null)}>Hide</Btn></div>
        </>
      )}
    </Card>
  )
}

function EditDevice({ d, me, onClose, onSaved }) {
  const p = d.plan_raw || {}
  const [f, setF] = useState({ product_type: d.product_type, brand: d.brand || '', model: d.model || '', maker_serial: d.maker_serial || '', install_date: d.install_date ? String(d.install_date).slice(0, 10) : today(), total_price: p.total_price ?? '', deposit: p.deposit ?? 0, installment_amount: p.installment_amount ?? '', period_days: p.period_days ?? 30, installments: p.installments ?? '' })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const save = async () => {
    setBusy(true)
    try {
      await sl.put(`/devices/${d._id}`, { product_type: f.product_type, brand: f.brand, model: f.model, maker_serial: f.maker_serial, install_date: f.install_date, ...(me.staff ? {} : { plan: { total_price: Number(f.total_price), deposit: Number(f.deposit), installment_amount: Number(f.installment_amount), period_days: Number(f.period_days), installments: Number(f.installments) } }) })
      toast.success('Saved.'); onSaved(); onClose()
    } catch (e) { toast.error(errMsg(e)) } finally { setBusy(false) }
  }
  return (
    <Modal title={`Edit ${d.serial}`} onClose={() => !busy && onClose()}>
      <div className="space-y-3">
        <Field label="Product type"><select className={input} value={f.product_type} onChange={set('product_type')}>{Object.entries(PRODUCT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Brand"><input className={input} value={f.brand} onChange={set('brand')} /></Field>
          <Field label="Model"><input className={input} value={f.model} onChange={set('model')} /></Field>
          <Field label="Manufacturer serial"><input className={input} value={f.maker_serial} onChange={set('maker_serial')} /></Field>
          <Field label="Install date"><input className={input} type="date" value={f.install_date} onChange={set('install_date')} /></Field>
        </div>
        {!me.staff && (
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            <Field label="Total price"><input className={input} type="number" value={f.total_price} onChange={set('total_price')} /></Field>
            <Field label="Deposit"><input className={input} type="number" value={f.deposit} onChange={set('deposit')} /></Field>
            <Field label="Installment"><input className={input} type="number" value={f.installment_amount} onChange={set('installment_amount')} /></Field>
            <Field label="Every (days)"><input className={input} type="number" value={f.period_days} onChange={set('period_days')} /></Field>
            <Field label="How many"><input className={input} type="number" value={f.installments} onChange={set('installments')} /></Field>
          </div>
        )}
        <div className="grid grid-cols-2 gap-2"><Btn kind="light" onClick={onClose}>Cancel</Btn><Btn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn></div>
      </div>
    </Modal>
  )
}

export default function DeviceDetail() {
  const { id } = useParams()
  const { base, me } = useSL()
  const [d, setD] = useState(null)
  const [shown, setShown] = useState(null)
  const [editing, setEditing] = useState(false)
  const load = () => sl.get(`/devices/${id}`).then((r) => setD(r.data?.data)).catch(() => setD(false))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps

  const reshow = async (c) => {
    try { const r = await sl.get(`/codes/${c._id}`); setShown(r.data?.data) } catch (e) { toast.error(errMsg(e)) }
  }
  const confirm = async (c) => {
    try { const r = await sl.post(`/codes/${c._id}/confirm`); toast.success(r.data?.message); load() } catch (e) { toast.error(errMsg(e)) }
  }
  const voidCode = async (c) => {
    const reason = window.prompt(`Void code No. ${c.counter} (${c.code_display}) in OUR RECORDS?\n\nThis can't cancel it on the device: if the customer has it, it still works there.\n\nReason:`)
    if (!reason) return
    try { const r = await sl.post(`/codes/${c._id}/void`, { reason }); toast(r.data?.message, { duration: 7000 }); load() } catch (e) { toast.error(errMsg(e)) }
  }
  const editPayment = async (p) => {
    const reference = window.prompt('Reference / transaction ID (the amount can\'t change: its code is already made):', p.reference || '')
    if (reference === null) return
    try { await sl.put(`/payments/${p._id}`, { reference }); toast.success('Saved.'); load() } catch (e) { toast.error(errMsg(e)) }
  }

  if (d === null) return <p className="text-sm text-gray-500">Loading…</p>
  if (d === false) return <p className="text-sm text-red-600">Device not found.</p>
  const plan = d.plan
  return (
    <div>
      <Card title={`${d.serial} · ${PRODUCT_LABEL[d.product_type]}`} action={<StatusBadge status={d.status} />}>
        <Row k="Customer" v={d.customer ? <Link className="text-orange-700" to={`${base}/customers/${d.customer._id}`}>{d.customer.name}</Link> : '—'} />
        <Row k="Phone" v={d.customer?.phone} />
        <Row k="Equipment" v={[d.brand, d.model].filter(Boolean).join(' ') || null} />
        <Row k="Maker serial" v={d.maker_serial} />
        <Row k="Installed" v={`${ddmmyyyy(d.install_date)}${d.installer ? ` by ${d.installer}` : ''}`} />
        <Row k="Paid until (estimate)" v={d.paid_off ? 'Paid off: unlocked for good' : ddmmyyyy(d.paid_until)} />
        <Row k="Codes issued" v={`${d.code_counter}${d.unused_codes ? ` (${d.unused_codes} not confirmed)` : ''}`} />
        <div className="flex gap-2 mt-3">
          {d.status !== 'PAID_OFF' && <Link to={`${base}/pay?device=${d._id}`} className="flex-1 text-center px-4 py-2.5 rounded-xl text-sm font-bold bg-orange-600 text-white">Record payment</Link>}
          <Btn kind="light" onClick={() => setEditing(true)}>Edit</Btn>
        </div>
      </Card>
      {d.warnings?.map((w) => <p key={w} className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 mb-4">{w}</p>)}
      {plan && (
        <Card title="Installment plan">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center mb-2">
            {[['Total', ghs(plan.total_price)], ['Paid', ghs(plan.paid)], ['Balance', ghs(plan.balance)], ['Left', `${plan.installments_left} × ${ghs(plan.installment_amount)}`]].map(([k, v]) => (
              <div key={k} className="bg-gray-50 rounded-xl p-2"><p className="text-[10px] text-gray-500">{k}</p><p className="text-sm font-bold">{v}</p></div>
            ))}
          </div>
          <Row k="Deposit" v={ghs(plan.deposit)} />
          <Row k="Installment" v={`${ghs(plan.installment_amount)} every ${plan.period_days} days (${plan.installments} in all)`} />
          <Row k="Next due" v={plan.next_due ? ddmmyyyy(plan.next_due) : '—'} />
          {plan.overdue_days > 0 && <Row k="Overdue" v={<span className="text-red-700">{plan.overdue_days} days</span>} />}
        </Card>
      )}
      <Card title={`Codes (${d.codes.length})`}>
        {d.codes.length === 0 ? <p className="text-sm text-gray-500">No codes yet.</p> : (
          <ul className="divide-y divide-gray-100">
            {d.codes.map((c) => (
              <li key={c._id} className="py-2.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className={`font-mono font-black text-base ${c.voided ? 'line-through text-gray-400' : 'text-gray-900'}`}>{c.code_display}</p>
                    <p className="text-xs text-gray-500">No. {c.counter} · {c.type === 'D' ? `+${c.value} days` : c.type === 'M' ? `+${c.value} min (test)` : TYPE_LABEL[c.type]} · {dateTime(c.created_at)}{c.created_by ? ` · ${c.created_by}` : ''}</p>
                    {c.reason && <p className="text-[11px] text-gray-500">Reason: {c.reason}</p>}
                    {c.voided && <p className="text-[11px] text-red-600">Voided: {c.void_reason}</p>}
                  </div>
                  <span className={`shrink-0 text-[10px] font-bold px-2 py-1 rounded-full ${c.confirmed ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-500'}`}>{c.confirmed ? 'entered' : 'not confirmed'}</span>
                </div>
                <div className="flex flex-wrap gap-3 mt-1 text-xs font-bold">
                  <button className="text-orange-700" onClick={() => reshow(c)}>Show again</button>
                  {!c.confirmed && !c.voided && <button className="text-green-700" onClick={() => confirm(c)}>Customer entered it</button>}
                  {d.can.void && !c.voided && <button className="text-red-600" onClick={() => voidCode(c)}>Void</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title={`Payments (${d.payments.length})`}>
        {d.payments.length === 0 ? <p className="text-sm text-gray-500">No payments yet.</p> : (
          <ul className="divide-y divide-gray-100 text-sm">
            {d.payments.map((p) => (
              <li key={p._id} className="py-2 flex justify-between gap-3">
                <span className="min-w-0">
                  {ddmmyyyy(p.paid_at)} · {METHOD_LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ''}{p.is_deposit ? ' · deposit' : ''}
                  <span className="block text-[11px] text-gray-400">{p.received_by_name || ''}{d.can.edit_payment && <button className="ml-2 font-bold text-orange-700" onClick={() => editPayment(p)}>Edit ref</button>}</span>
                </span>
                <b className="shrink-0">{ghs(p.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {d.can.special && <SpecialCodes device={d} onIssued={(r) => { setShown(r); load() }} />}
      {d.can.provision && <Provisioning device={d} />}
      {shown && (
        <Modal title="Code" onClose={() => setShown(null)}>
          <CodeResult code={shown.code} device={shown.device} customer={shown.customer} onDone={() => setShown(null)} />
        </Modal>
      )}
      {editing && <EditDevice d={d} me={me} onClose={() => setEditing(false)} onSaved={load} />}
    </div>
  )
}
