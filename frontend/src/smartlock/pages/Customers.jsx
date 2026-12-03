import React, { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { sl, errMsg, useSL, input, Field, Card, Btn, Modal, StatusBadge } from '../shared'

/** Add or edit a SmartLock customer. */
export function CustomerForm({ customer, onClose, onSaved }) {
  const [f, setF] = useState({ name: customer?.name || '', phone: customer?.phone || '', alt_phone: customer?.alt_phone || '', location: customer?.location || '', ghana_card: customer?.ghana_card || '', notes: customer?.notes || '' })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const save = async () => {
    setBusy(true)
    try {
      const r = customer ? await sl.put(`/customers/${customer._id}`, f) : await sl.post('/customers', f)
      toast.success(r.data?.message || 'Saved.')
      onSaved?.(r.data?.data)
      onClose()
    } catch (e) { toast.error(errMsg(e, 'Could not save.')) } finally { setBusy(false) }
  }
  return (
    <Modal title={customer ? 'Edit customer' : 'New SmartLock customer'} onClose={() => !busy && onClose()}>
      <div className="space-y-3">
        <Field label="Full name"><input className={input} value={f.name} onChange={set('name')} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Phone"><input className={input} type="tel" inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="0244123456" /></Field>
          <Field label="Other phone"><input className={input} type="tel" inputMode="tel" value={f.alt_phone} onChange={set('alt_phone')} placeholder="optional" /></Field>
        </div>
        <Field label="Location / address"><input className={input} value={f.location} onChange={set('location')} /></Field>
        <Field label="Ghana Card (optional)"><input className={`${input} font-mono`} value={f.ghana_card} onChange={set('ghana_card')} placeholder="GHA-123456789-0" autoCapitalize="characters" /></Field>
        <Field label="Notes"><textarea className={input} rows={2} value={f.notes} onChange={set('notes')} /></Field>
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Btn kind="light" onClick={onClose} disabled={busy}>Cancel</Btn>
          <Btn onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
        </div>
      </div>
    </Modal>
  )
}

export default function Customers() {
  const { base } = useSL()
  const nav = useNavigate()
  const [q, setQ] = useState('')
  const [list, setList] = useState(null)
  const [adding, setAdding] = useState(false)
  const load = () => sl.get(`/customers?q=${encodeURIComponent(q.trim())}`).then((r) => setList(r.data?.data || [])).catch(() => setList([]))
  useEffect(() => { const t = setTimeout(load, 250); return () => clearTimeout(t) }, [q]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div>
      <div className="flex gap-2 mb-3">
        <input className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, phone or device serial" />
        <Btn className="shrink-0" onClick={() => setAdding(true)}>＋ New</Btn>
      </div>
      <Card>
        {list === null ? <p className="text-sm text-gray-500">Loading…</p> : list.length === 0 ? <p className="text-sm text-gray-500">No customers{q ? ' match' : ' yet'}.</p> : (
          <ul className="divide-y divide-gray-100">
            {list.map((c) => (
              <li key={c._id}>
                <Link to={`${base}/customers/${c._id}`} className="flex items-center justify-between gap-3 py-3">
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-gray-900 truncate">{c.name}</span>
                    <span className="block text-xs text-gray-500">{c.phone}{c.location ? ` · ${c.location}` : ''}</span>
                  </span>
                  <span className="flex flex-wrap gap-1 justify-end">
                    {c.devices.length === 0 ? <span className="text-[11px] text-gray-400">no device</span> : c.devices.map((d) => <span key={d._id} className="text-[11px] font-bold text-gray-600">{d.serial} <StatusBadge status={d.status} /></span>)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {adding && <CustomerForm onClose={() => setAdding(false)} onSaved={(c) => c?._id && nav(`${base}/customers/${c._id}`)} />}
    </div>
  )
}
