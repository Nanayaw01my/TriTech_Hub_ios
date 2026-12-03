import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { sl, useSL, ghs, ddmmyyyy, dateTime, METHOD_LABEL, TYPE_LABEL, Card } from '../shared'

const Stat = ({ label, value, tone = 'text-gray-900' }) => (
  <div className="bg-white rounded-2xl shadow-card p-3">
    <p className="text-[11px] font-semibold text-gray-500">{label}</p>
    <p className={`text-xl font-black mt-0.5 ${tone}`}>{value}</p>
  </div>
)

function DeviceList({ rows, base, empty, late }) {
  if (!rows.length) return <p className="text-sm text-gray-500">{empty}</p>
  return (
    <ul className="divide-y divide-gray-100">
      {rows.map((r) => (
        <li key={r._id}>
          <Link to={`${base}/devices/${r._id}`} className="flex items-center justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-bold text-gray-900">{r.serial} · {r.customer?.name || '—'}</p>
              <p className="text-xs text-gray-500">{r.customer?.phone} · {late ? `expired ${ddmmyyyy(r.paid_until)} (${r.plan?.overdue_days || 0} days)` : `paid until ${ddmmyyyy(r.paid_until)}`}</p>
            </div>
            {r.customer?.phone && <a href={`tel:${r.customer.phone}`} onClick={(e) => e.stopPropagation()} className="shrink-0 text-xs font-bold text-orange-700 border border-orange-200 rounded-lg px-2.5 py-1.5">Call</a>}
          </Link>
        </li>
      ))}
    </ul>
  )
}

export default function Dashboard() {
  const { base } = useSL()
  const [d, setD] = useState(null)
  useEffect(() => { sl.get('/dashboard').then((r) => setD(r.data?.data)).catch(() => setD(false)) }, [])
  if (d === null) return <p className="text-sm text-gray-500">Loading…</p>
  if (d === false) return <p className="text-sm text-red-600">Could not load the dashboard.</p>
  return (
    <div>
      <div className="flex gap-2 mb-4">
        <Link to={`${base}/pay`} className="flex-1 text-center px-4 py-3 rounded-2xl bg-orange-600 text-white font-black text-sm">Record payment → code</Link>
        <Link to={`${base}/devices/new`} className="flex-1 text-center px-4 py-3 rounded-2xl bg-white border border-gray-200 text-gray-800 font-bold text-sm">＋ Register device</Link>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mb-2">
        <Stat label="Customers" value={d.totals.customers} />
        <Stat label="Devices" value={d.totals.devices} />
        <Stat label="Active" value={d.totals.active} tone="text-green-700" />
        <Stat label="Locked / expired" value={d.totals.expired} tone="text-red-700" />
        <Stat label="Paid off" value={d.totals.paid_off} tone="text-blue-700" />
        <Stat label="Not activated" value={d.totals.not_activated} tone="text-gray-500" />
      </div>
      <div className="grid grid-cols-2 gap-2 mb-4">
        <Stat label="Total contract value" value={ghs(d.money.contract)} />
        <Stat label="Collected" value={ghs(d.money.collected)} tone="text-green-700" />
        <Stat label="Outstanding" value={ghs(d.money.outstanding)} tone="text-orange-700" />
        <Stat label="Collected this month" value={ghs(d.money.this_month)} />
      </div>
      <Card title={`Expiring in the next 7 days (${d.expiring_soon.length})`}>
        <DeviceList rows={d.expiring_soon} base={base} empty="None. Nobody runs out this week." />
      </Card>
      <Card title={`Expired / locked (${d.expired.length})`}>
        <DeviceList rows={d.expired} base={base} empty="None." late />
      </Card>
      <div className="grid sm:grid-cols-2 gap-x-4">
        <Card title="Recent payments">
          {d.recent_payments.length === 0 ? <p className="text-sm text-gray-500">No payments yet.</p> : (
            <ul className="space-y-2">
              {d.recent_payments.map((p) => (
                <li key={p._id} className="text-sm">
                  <Link to={`${base}/devices/${p.device_id}`} className="font-bold text-gray-900">{ghs(p.amount)}</Link>
                  <span className="text-gray-500"> · {p.device} · {p.customer || ''}</span>
                  <p className="text-[11px] text-gray-400">{METHOD_LABEL[p.method]} · {ddmmyyyy(p.paid_at)}{p.received_by ? ` · ${p.received_by}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Recent codes">
          {d.recent_codes.length === 0 ? <p className="text-sm text-gray-500">No codes yet.</p> : (
            <ul className="space-y-2">
              {d.recent_codes.map((c) => (
                <li key={c._id} className="text-sm">
                  <Link to={`${base}/devices/${c.device_id}`} className={`font-mono font-bold ${c.voided ? 'line-through text-gray-400' : 'text-gray-900'}`}>{c.code_display}</Link>
                  <span className="text-gray-500"> · {c.device} · {c.type === 'D' ? `${c.value} days` : TYPE_LABEL[c.type]}</span>
                  <p className="text-[11px] text-gray-400">No. {c.counter} · {dateTime(c.created_at)}{c.created_by ? ` · ${c.created_by}` : ''}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
      <p className="text-[11px] text-gray-400">Status and "paid until" are the office's estimate from the codes issued; the device itself is offline.</p>
    </div>
  )
}
