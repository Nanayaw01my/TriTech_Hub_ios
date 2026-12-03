import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { sl, useSL, ghs, ddmmyyyy, PRODUCT_LABEL, STATUS, input, Card, StatusBadge } from '../shared'

export default function Devices() {
  const { base } = useSL()
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [list, setList] = useState(null)
  useEffect(() => {
    const t = setTimeout(() => sl.get(`/devices?q=${encodeURIComponent(q.trim())}${status ? `&status=${status}` : ''}`).then((r) => setList(r.data?.data || [])).catch(() => setList([])), 250)
    return () => clearTimeout(t)
  }, [q, status])
  return (
    <div>
      <div className="flex gap-2 mb-2">
        <input className={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Serial, customer, phone, model" />
        <Link to={`${base}/devices/new`} className="shrink-0 px-4 py-2.5 rounded-xl text-sm font-bold bg-orange-600 text-white">＋ Register</Link>
      </div>
      <div className="flex gap-1.5 overflow-x-auto pb-2 mb-2">
        {[['', 'All'], ...Object.entries(STATUS).map(([k, [l]]) => [k, l])].map(([k, l]) => (
          <button key={k || 'all'} onClick={() => setStatus(k)} className={`shrink-0 px-3 py-1.5 rounded-lg text-xs font-bold ${status === k ? 'bg-gray-900 text-white' : 'bg-white border border-gray-200 text-gray-600'}`}>{l}</button>
        ))}
      </div>
      <Card>
        {list === null ? <p className="text-sm text-gray-500">Loading…</p> : list.length === 0 ? <p className="text-sm text-gray-500">No devices{q || status ? ' match' : ' yet. Register the first one'}.</p> : (
          <ul className="divide-y divide-gray-100">
            {list.map((d) => (
              <li key={d._id}>
                <Link to={`${base}/devices/${d._id}`} className="flex items-center justify-between gap-3 py-3">
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-gray-900">{d.serial} · {d.customer?.name || '—'}</span>
                    <span className="block text-xs text-gray-500 truncate">{PRODUCT_LABEL[d.product_type]}{d.model ? ` · ${d.model}` : ''} · paid until {ddmmyyyy(d.paid_until)}{d.plan ? ` · balance ${ghs(d.plan.balance)}` : ''}</span>
                    {d.unused_codes >= 8 && <span className="block text-[11px] text-amber-700">{d.unused_codes} codes not confirmed</span>}
                  </span>
                  <StatusBadge status={d.status} />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
