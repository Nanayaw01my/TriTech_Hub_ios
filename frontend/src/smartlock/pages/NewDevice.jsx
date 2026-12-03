import React, { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { sl, errMsg, useSL, ghs, today, input, Field, Card, Btn, CodeResult, PRODUCT_LABEL, METHOD_LABEL } from '../shared'
import { CustomerForm } from './Customers'

/** Register a SmartLock device: customer, product, plan, and the deposit's first code. */
export default function NewDevice() {
  const { base } = useSL()
  const [params] = useSearchParams()
  const [customers, setCustomers] = useState([])
  const [cq, setCq] = useState('')
  const [customer, setCustomer] = useState(null)
  const [adding, setAdding] = useState(false)
  const [people, setPeople] = useState([])
  const [f, setF] = useState({
    product_type: 'power_station', brand: '', model: '', maker_serial: '', install_date: today(), installer_id: '',
    total_price: '', deposit: '', installment_amount: '', period_days: '30', installments: '',
    deposit_method: 'cash', deposit_reference: '', deposit_days: '',
  })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))

  useEffect(() => { sl.get('/people').then((r) => setPeople(r.data?.data || [])).catch(() => {}) }, [])
  useEffect(() => {
    const id = params.get('customer')
    if (id) sl.get(`/customers/${id}`).then((r) => setCustomer(r.data?.data?.customer || null)).catch(() => {})
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (customer || cq.trim().length < 2) { setCustomers([]); return undefined }
    const t = setTimeout(() => sl.get(`/customers?q=${encodeURIComponent(cq.trim())}`).then((r) => setCustomers(r.data?.data || [])).catch(() => {}), 250)
    return () => clearTimeout(t)
  }, [cq, customer])

  const n = (k) => Number(f[k]) || 0
  // Installments default to (price - deposit) / installment.
  const autoCount = n('installment_amount') > 0 ? Math.max(1, Math.ceil((n('total_price') - n('deposit')) / n('installment_amount'))) : 0
  const depDays = useMemo(() => (n('deposit') > 0 && n('installment_amount') > 0 ? Math.min(365, Math.max(1, Math.floor((n('deposit') / n('installment_amount')) * n('period_days') + 1e-9))) : 0), [f.deposit, f.installment_amount, f.period_days]) // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!customer) { toast.error('Choose the customer first.'); return }
    setBusy(true)
    try {
      const r = await sl.post('/devices', {
        customer_id: customer._id, product_type: f.product_type, brand: f.brand, model: f.model, maker_serial: f.maker_serial,
        install_date: f.install_date, installer_id: f.installer_id || null,
        plan: { total_price: n('total_price'), deposit: n('deposit'), installment_amount: n('installment_amount'), period_days: n('period_days'), installments: n('installments') || autoCount },
        deposit_method: f.deposit_method, deposit_reference: f.deposit_reference, deposit_days: f.deposit_days === '' ? depDays : n('deposit_days'),
      })
      toast.success(r.data?.message || 'Registered.')
      setDone(r.data?.data)
    } catch (e) { toast.error(errMsg(e, 'Could not register the device.'), { duration: 7000 }) } finally { setBusy(false) }
  }

  if (done) {
    return (
      <Card title={`${done.device.serial} registered ✓`}>
        {done.first ? (
          <>
            <p className="text-sm text-gray-700 mb-2">Deposit recorded. Give the customer this first code (or enter it on the device during installation):</p>
            <CodeResult code={done.first.code} device={done.device} customer={customer} payment={done.first.payment} />
          </>
        ) : <p className="text-sm text-gray-700">No deposit, so no code yet. Record the first payment to make one.</p>}
        <div className="grid grid-cols-2 gap-2 mt-4">
          <Link to={`${base}/devices/${done.device._id}`} className="px-4 py-2.5 rounded-xl text-sm font-bold bg-gray-900 text-white text-center">Open device</Link>
          <Btn kind="light" onClick={() => { setDone(null); setF((x) => ({ ...x, brand: '', model: '', maker_serial: '' })) }}>Register another</Btn>
        </div>
        <p className="text-[11px] text-gray-500 mt-3">A technician or admin puts the device's ID and key into the controller from the device's page (Provisioning).</p>
      </Card>
    )
  }

  return (
    <div>
      <Card title="1. Customer">
        {customer ? (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm"><b>{customer.name}</b> · {customer.phone}</p>
            <button className="text-xs font-bold text-orange-700" onClick={() => setCustomer(null)}>Change</button>
          </div>
        ) : (
          <>
            <div className="flex gap-2">
              <input className={input} value={cq} onChange={(e) => setCq(e.target.value)} placeholder="Search name or phone" />
              <Btn kind="dark" className="shrink-0" onClick={() => setAdding(true)}>＋ New</Btn>
            </div>
            <ul className="mt-1 divide-y divide-gray-100">
              {customers.map((c) => (
                <li key={c._id}><button className="w-full text-left py-2.5 text-sm" onClick={() => setCustomer(c)}><b>{c.name}</b> · {c.phone}</button></li>
              ))}
            </ul>
          </>
        )}
      </Card>
      <Card title="2. Equipment">
        <div className="space-y-3">
          <Field label="Product type">
            <select className={input} value={f.product_type} onChange={set('product_type')}>
              {Object.entries(PRODUCT_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Brand"><input className={input} value={f.brand} onChange={set('brand')} /></Field>
            <Field label="Model"><input className={input} value={f.model} onChange={set('model')} /></Field>
          </div>
          <Field label="Manufacturer serial"><input className={input} value={f.maker_serial} onChange={set('maker_serial')} /></Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Install date"><input className={input} type="date" value={f.install_date} onChange={set('install_date')} /></Field>
            <Field label="Installer / technician">
              <select className={input} value={f.installer_id} onChange={set('installer_id')}>
                <option value="">—</option>
                {people.map((p) => <option key={p._id} value={p._id}>{p.name}{p.staff_id ? ` (${p.staff_id})` : ''}</option>)}
              </select>
            </Field>
          </div>
          <p className="text-[11px] text-gray-500">The SmartLock serial (DD-0001, DD-0002…) and the device's secret key are made automatically.</p>
        </div>
      </Card>
      <Card title="3. Installment plan">
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label="Total price (GHS)"><input className={input} type="number" inputMode="decimal" value={f.total_price} onChange={set('total_price')} /></Field>
            <Field label="Deposit (GHS)"><input className={input} type="number" inputMode="decimal" value={f.deposit} onChange={set('deposit')} placeholder="0" /></Field>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <Field label="Installment (GHS)"><input className={input} type="number" inputMode="decimal" value={f.installment_amount} onChange={set('installment_amount')} /></Field>
            <Field label="Every (days)"><input className={input} type="number" inputMode="numeric" value={f.period_days} onChange={set('period_days')} /></Field>
            <Field label="How many"><input className={input} type="number" inputMode="numeric" value={f.installments} onChange={set('installments')} placeholder={autoCount ? String(autoCount) : ''} /></Field>
          </div>
          {n('deposit') > 0 && (
            <div className="rounded-xl bg-orange-50 border border-orange-100 p-3 space-y-2">
              <p className="text-xs font-bold text-gray-800">Deposit paid now: {ghs(n('deposit'))}. Its code is made when you register.</p>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
                {Object.entries(METHOD_LABEL).map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setF((x) => ({ ...x, deposit_method: k }))}
                    className={`py-2 rounded-xl text-xs font-bold border-2 ${f.deposit_method === k ? 'border-orange-500 bg-white' : 'border-gray-200 bg-white/60'}`}>{l}</button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Reference"><input className={input} value={f.deposit_reference} onChange={set('deposit_reference')} placeholder="optional" /></Field>
                <Field label="Days the deposit covers"><input className={input} type="number" inputMode="numeric" value={f.deposit_days === '' ? depDays : f.deposit_days} onChange={set('deposit_days')} /></Field>
              </div>
            </div>
          )}
        </div>
      </Card>
      <Btn className="w-full py-3 text-base" disabled={busy} onClick={save}>{busy ? 'Registering…' : 'Register device'}</Btn>
      {adding && <CustomerForm onClose={() => setAdding(false)} onSaved={(c) => c && setCustomer(c)} />}
    </div>
  )
}
