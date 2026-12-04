import React, { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { sl, errMsg, input, Btn, Modal, useSL, ghs, ddmmyyyy, dateTime, METHOD_LABEL, TYPE_LABEL, PRODUCT_LABEL, Card, StatusBadge } from '../shared'
import { CustomerForm } from './Customers'

export default function CustomerDetail() {
  const { id } = useParams()
  const { base, me } = useSL()
  const nav = useNavigate()
  const [d, setD] = useState(null)
  const [editing, setEditing] = useState(false)
  const [delInfo, setDelInfo] = useState(null)
  const [typed, setTyped] = useState('')
  const [deleting, setDeleting] = useState(false)

  // First ask; a customer with devices then needs DELETE typed in.
  const remove = async (confirm) => {
    if (!confirm && !window.confirm(`Delete ${d.customer.name} from SmartLock?`)) return
    setDeleting(true)
    try {
      const r = await sl.del(`/customers/${id}`, confirm ? { confirm } : {})
      toast.success(r.data?.message || 'Deleted.')
      nav(`${base}/customers`)
    } catch (e) {
      if (e?.response?.data?.needs_confirm) { setTyped(''); setDelInfo(e.response.data) }
      else toast.error(errMsg(e, 'Could not delete.'))
    } finally { setDeleting(false) }
  }
  const load = () => sl.get(`/customers/${id}`).then((r) => setD(r.data?.data)).catch(() => setD(false))
  useEffect(() => { load() }, [id]) // eslint-disable-line react-hooks/exhaustive-deps
  if (d === null) return <p className="text-sm text-gray-500">Loading…</p>
  if (d === false) return <p className="text-sm text-red-600">Customer not found.</p>
  const c = d.customer
  return (
    <div>
      <Card title={c.name} action={<button className="text-xs font-bold text-orange-700" onClick={() => setEditing(true)}>Edit</button>}>
        <div className="text-sm text-gray-700 space-y-1">
          <p>📞 <a className="font-bold" href={`tel:${c.phone}`}>{c.phone}</a>{c.alt_phone ? <> · <a href={`tel:${c.alt_phone}`}>{c.alt_phone}</a></> : null}</p>
          {c.location && <p>📍 {c.location}</p>}
          {c.ghana_card && <p className="font-mono text-xs">🪪 {c.ghana_card}</p>}
          {c.notes && <p className="text-xs text-gray-500 whitespace-pre-wrap">{c.notes}</p>}
          <p className="pt-1 font-bold">Balance: {ghs(d.balance)}</p>
        </div>
      </Card>
      <Card title="Devices" action={<Link to={`${base}/devices/new?customer=${c._id}`} className="text-xs font-bold text-orange-700">＋ Register device</Link>}>
        {d.devices.length === 0 ? <p className="text-sm text-gray-500">No device yet.</p> : (
          <ul className="divide-y divide-gray-100">
            {d.devices.map((x) => (
              <li key={x._id} className="py-3">
                <div className="flex items-center justify-between gap-3">
                  <Link to={`${base}/devices/${x._id}`} className="min-w-0">
                    <span className="block text-sm font-bold text-gray-900">{x.serial} · {PRODUCT_LABEL[x.product_type]}</span>
                    <span className="block text-xs text-gray-500">{[x.brand, x.model].filter(Boolean).join(' ')} · paid until {ddmmyyyy(x.paid_until)} · balance {ghs(x.plan?.balance)}</span>
                  </Link>
                  <StatusBadge status={x.status} />
                </div>
                {x.status !== 'PAID_OFF' && <Link to={`${base}/pay?device=${x._id}`} className="mt-2 inline-block text-xs font-bold text-white bg-orange-600 rounded-lg px-3 py-1.5">Record payment</Link>}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Payments">
        {d.payments.length === 0 ? <p className="text-sm text-gray-500">None.</p> : (
          <ul className="divide-y divide-gray-100 text-sm">
            {d.payments.map((p) => (
              <li key={p._id} className="py-2 flex justify-between gap-3">
                <span>{ddmmyyyy(p.paid_at)} · {p.device} · {METHOD_LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ''}{p.is_deposit ? ' · deposit' : ''}</span>
                <b>{ghs(p.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Codes">
        {d.codes.length === 0 ? <p className="text-sm text-gray-500">None.</p> : (
          <ul className="divide-y divide-gray-100 text-sm">
            {d.codes.map((x) => (
              <li key={x._id} className="py-2 flex justify-between gap-3">
                <span className="min-w-0">
                  <span className={`font-mono font-bold ${x.voided ? 'line-through text-gray-400' : ''}`}>{x.code_display}</span>
                  <span className="text-gray-500"> · {x.device} · No. {x.counter} · {x.type === 'D' ? `${x.value} days` : TYPE_LABEL[x.type]}</span>
                </span>
                <span className="text-xs text-gray-400 shrink-0">{dateTime(x.created_at)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {me.admin && (
        <Btn kind="light" className="w-full !text-red-600 !border-red-200" disabled={deleting} onClick={() => remove(null)}>Delete customer</Btn>
      )}
      {delInfo && (
        <Modal title={`Delete ${c.name}?`} onClose={() => !deleting && setDelInfo(null)}>
          <p className="text-sm text-gray-800">{delInfo.message}</p>
          <p className="text-sm text-red-800 bg-red-50 rounded-xl p-3 mt-3 font-semibold">
            This also deletes each device's secret key. Those controllers can never get a code again, unless they are set up again as new devices (new serial, new key in the firmware). It can't be undone.
          </p>
          <label className="block text-xs font-bold text-gray-700 mt-3">Type DELETE to confirm
            <input className={`${input} mt-1`} value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" />
          </label>
          <div className="grid grid-cols-2 gap-2 mt-4">
            <Btn kind="light" onClick={() => setDelInfo(null)} disabled={deleting}>Cancel</Btn>
            <Btn kind="danger" disabled={deleting || typed.trim().toUpperCase() !== 'DELETE'} onClick={() => remove('DELETE')}>{deleting ? 'Deleting…' : 'Delete everything'}</Btn>
          </div>
        </Modal>
      )}
      {editing && <CustomerForm customer={c} onClose={() => setEditing(false)} onSaved={load} />}
    </div>
  )
}
