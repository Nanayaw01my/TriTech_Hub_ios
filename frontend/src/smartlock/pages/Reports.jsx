import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { sl, useSL, ghs, ddmmyyyy, input, Field, Card, Btn, downloadCsv, METHOD_LABEL, PRODUCT_LABEL, STATUS } from '../shared'

const monthStart = () => { const d = new Date(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString().slice(0, 10) }

export default function Reports() {
  const { base } = useSL()
  const [from, setFrom] = useState(monthStart())
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10))
  const [method, setMethod] = useState('')
  const [by, setBy] = useState('')
  const [people, setPeople] = useState([])
  const [pay, setPay] = useState(null)
  const [owe, setOwe] = useState(null)
  const [devs, setDevs] = useState(null)
  const qs = `from=${from}&to=${to}${method ? `&method=${method}` : ''}${by ? `&by=${by}` : ''}`

  useEffect(() => {
    sl.get('/people').then((r) => setPeople(r.data?.data || [])).catch(() => {})
    sl.get('/reports/outstanding').then((r) => setOwe(r.data?.data)).catch(() => setOwe(false))
    sl.get('/reports/devices').then((r) => setDevs(r.data?.data)).catch(() => setDevs(false))
  }, [])
  useEffect(() => { sl.get(`/reports/payments?${qs}`).then((r) => setPay(r.data?.data)).catch(() => setPay(false)) }, [qs])

  return (
    <div>
      <Card title="Payments" action={<Btn kind="dark" onClick={() => downloadCsv(`/reports/payments?${qs}&format=csv`, `smartlock-payments-${from}-to-${to}`)}>CSV</Btn>}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
          <Field label="From"><input className={input} type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="To"><input className={input} type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label="Method"><select className={input} value={method} onChange={(e) => setMethod(e.target.value)}><option value="">All</option>{Object.entries(METHOD_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></Field>
          <Field label="Received by"><select className={input} value={by} onChange={(e) => setBy(e.target.value)}><option value="">Everyone</option>{people.map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}</select></Field>
        </div>
        {pay === null ? <p className="text-sm text-gray-500">Loading…</p> : pay === false ? <p className="text-sm text-red-600">Could not load.</p> : (
          <>
            <p className="text-lg font-black text-gray-900">{ghs(pay.total)} <span className="text-sm font-semibold text-gray-500">from {pay.count} payment(s)</span></p>
            <div className="grid sm:grid-cols-2 gap-3 mt-3">
              <div>
                <p className="text-xs font-bold text-gray-700 mb-1">By staff member</p>
                {pay.by_staff.map((g) => <p key={g.name} className="text-sm flex justify-between"><span>{g.name}</span><span>{ghs(g.total)} ({g.count})</span></p>)}
              </div>
              <div>
                <p className="text-xs font-bold text-gray-700 mb-1">By method</p>
                {pay.by_method.map((g) => <p key={g.name} className="text-sm flex justify-between"><span>{METHOD_LABEL[g.name] || g.name}</span><span>{ghs(g.total)} ({g.count})</span></p>)}
              </div>
            </div>
          </>
        )}
      </Card>

      <Card title="Outstanding balances" action={<Btn kind="dark" onClick={() => downloadCsv('/reports/outstanding?format=csv', 'smartlock-outstanding')}>CSV</Btn>}>
        {owe === null ? <p className="text-sm text-gray-500">Loading…</p> : owe === false ? <p className="text-sm text-red-600">Could not load.</p> : (
          <>
            <p className="text-lg font-black text-gray-900">{ghs(owe.total)} <span className="text-sm font-semibold text-gray-500">owed · {owe.overdue} overdue</span></p>
            <ul className="divide-y divide-gray-100 mt-2">
              {owe.rows.slice(0, 30).map((r) => (
                <li key={r._id}><Link to={`${base}/devices/${r._id}`} className="flex justify-between gap-3 py-2 text-sm">
                  <span className="min-w-0 truncate">{r.serial} · {r.customer?.name}{r.plan.overdue_days > 0 ? <span className="text-red-600"> · {r.plan.overdue_days}d overdue</span> : ` · until ${ddmmyyyy(r.paid_until)}`}</span>
                  <b className="shrink-0">{ghs(r.plan.balance)}</b>
                </Link></li>
              ))}
            </ul>
            {owe.rows.length > 30 && <p className="text-xs text-gray-500 mt-1">… and {owe.rows.length - 30} more in the CSV.</p>}
          </>
        )}
      </Card>

      <Card title="Devices" action={<Btn kind="dark" onClick={() => downloadCsv('/reports/devices?format=csv', 'smartlock-devices')}>CSV</Btn>}>
        {devs === null ? <p className="text-sm text-gray-500">Loading…</p> : devs === false ? <p className="text-sm text-red-600">Could not load.</p> : (
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <p className="text-xs font-bold text-gray-700 mb-1">By status</p>
              {devs.by_status.map((g) => <p key={g.name} className="text-sm flex justify-between"><span>{STATUS[g.name]?.[0] || g.name}</span><b>{g.count}</b></p>)}
            </div>
            <div>
              <p className="text-xs font-bold text-gray-700 mb-1">By product type</p>
              {devs.by_type.map((g) => <p key={g.name} className="text-sm flex justify-between"><span>{PRODUCT_LABEL[g.name] || g.name}</span><b>{g.count}</b></p>)}
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}
