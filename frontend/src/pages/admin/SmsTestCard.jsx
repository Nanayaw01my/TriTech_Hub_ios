import React, { useState, useEffect } from 'react'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import Card from '../../components/Modern/Card'

/** Send one test SMS and show exactly what the SMS providers answered. */
export default function SmsTestCard() {
  const [phone, setPhone] = useState('')
  const [customer, setCustomer] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)

  // provider: null = normal (Arkesel, NkomoSMS as backup) | 'nkomo' = NkomoSMS only
  const send = async (provider = null) => {
    if (!phone.trim()) { toast.error('Enter a phone number.'); return }
    setBusy(true)
    setResult(null)
    try {
      const res = await api.post('/admin/sms/test', { phone, provider, customer: customer.trim() || undefined })
      setResult(res.data?.data || null)
      if (res.data?.data?.ok) toast.success(res.data.message)
      else toast.error(res.data?.message || 'SMS was not sent.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not run the SMS test.')
    } finally {
      setBusy(false)
    }
  }

  // SMS credit (Arkesel) and the warning level.
  const [credit, setCredit] = useState(null)       // { value, at }
  const [lowLevel, setLowLevel] = useState('')
  const [silentOn, setSilentOn] = useState(null) // "not checked in" / "back online" texts
  const [creditBusy, setCreditBusy] = useState(false)
  useEffect(() => {
    api.get('/admin/settings').then((r) => {
      const st = r.data?.data?.settings || {}
      setCredit(st.sms_balance || null)
      setLowLevel(String(st.sms_low_balance ?? 200))
      setSilentOn(st.silent_phone_alerts === true)
    }).catch(() => {})
  }, [])
  const checkCredit = async () => {
    setCreditBusy(true)
    try {
      const r = await api.get('/admin/sms/balance')
      const d = r.data?.data || {}
      if (d.value === null || d.value === undefined) toast.error("Couldn't read the Arkesel balance. Check the Arkesel API key.")
      setCredit({ value: d.value, at: new Date().toISOString() })
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not check the SMS credit.')
    } finally {
      setCreditBusy(false)
    }
  }
  const saveLowLevel = async () => {
    try {
      await api.put('/admin/settings', { sms_low_balance: lowLevel })
      toast.success('Warning level saved.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save.')
    }
  }

  const toggleSilent = async () => {
    const next = !silentOn
    try {
      await api.put('/admin/settings', { silent_phone_alerts: next })
      setSilentOn(next)
      toast.success(next ? 'Phone online/offline texts are ON.' : 'Phone online/offline texts are paused.')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save.')
    }
  }

  // Test the company alert numbers (business number + silent backup).
  const [alertBusy, setAlertBusy] = useState(false)
  const [alertResult, setAlertResult] = useState(null)
  const testAlert = async () => {
    setAlertBusy(true)
    setAlertResult(null)
    try {
      const res = await api.post('/admin/sms/test-company-alert')
      setAlertResult(res.data?.data || null)
      toast(res.data?.message || 'Done.', { duration: 6000 })
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not run the alert test.')
    } finally {
      setAlertBusy(false)
    }
  }

  const providerRow = (name, p) => (
    <div className="p-3 rounded-xl border border-gray-200 text-xs space-y-1">
      <p className="font-bold text-gray-900 text-sm">
        {name}{' '}
        {!p.configured ? <span className="text-gray-400 font-semibold">· not set up</span>
          : p.ok ? <span className="text-green-600">· sent ✓</span>
          : (p.response || p.error) ? <span className="text-red-600">· failed</span>
          : <span className="text-gray-400 font-semibold">· not tried</span>}
      </p>
      <p className="text-gray-500">Sender name: <span className="font-mono">{p.sender_id}</span></p>
      {(p.response || p.error) && (
        <pre className="bg-gray-50 rounded-lg p-2 whitespace-pre-wrap break-all text-[11px] text-gray-700">
          {p.http_status ? `HTTP ${p.http_status}\n` : ''}{JSON.stringify(p.response || p.error, null, 1)}
        </pre>
      )}
    </div>
  )

  return (
    <Card padding="p-6 sm:p-8" className="mb-6 shadow-lg">
      <div className="mb-5 p-4 rounded-2xl bg-gray-50">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-bold text-gray-900">SMS credit (Arkesel)</p>
            <p className={`text-2xl font-black ${credit?.value != null && credit.value < Number(lowLevel || 0) ? 'text-red-600' : 'text-gray-900'}`}>
              {credit?.value != null ? Math.floor(credit.value).toLocaleString() : '—'}
            </p>
            {credit?.at && <p className="text-[11px] text-gray-400">checked {new Date(credit.at).toLocaleString()}</p>}
          </div>
          <button type="button" onClick={checkCredit} disabled={creditBusy}
            className="px-4 py-2.5 rounded-xl text-sm font-bold text-orange-700 border-2 border-orange-200 bg-white disabled:opacity-60">
            {creditBusy ? 'Checking…' : 'Check now'}
          </button>
        </div>
        <div className="mt-3 flex items-end gap-2">
          <label className="flex-1 text-xs text-gray-500">Text me when credit falls below
            <input type="number" inputMode="numeric" value={lowLevel} onChange={(e) => setLowLevel(e.target.value)}
              className="mt-1 w-full px-3 py-2 border-2 border-gray-200 rounded-xl text-sm" />
          </label>
          <button type="button" onClick={saveLowLevel} className="px-4 py-2 rounded-xl text-sm font-semibold border border-gray-300 bg-white">Save</button>
        </div>
        <p className="mt-2 text-[11px] text-gray-500">Checked every morning at 9:10. When it's low, the company numbers get a text so reminders never stop silently.</p>
      </div>

      <h2 className="text-gray-900 text-lg font-bold mb-1">SMS check</h2>
      <p className="text-sm text-gray-500 mb-4">Send one test text and see exactly what the SMS provider answered.</p>
      <div className="flex gap-2">
        <input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0244000000"
          className="flex-1 min-w-0 px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:border-orange-500 outline-none" />
        <button type="button" onClick={() => send()} disabled={busy}
          className="px-4 py-2.5 rounded-xl text-sm font-bold text-white bg-orange-600 hover:bg-orange-500 disabled:opacity-60">
          {busy ? 'Sending…' : 'Send test SMS'}
        </button>
      </div>
      <input type="text" value={customer} onChange={(e) => setCustomer(e.target.value)}
        placeholder="Optional: customer phone or account no. — includes their Pay-now link"
        className="mt-2 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:border-orange-500 outline-none" />
      <button type="button" onClick={() => send('nkomo')} disabled={busy}
        className="mt-2 w-full px-4 py-2.5 rounded-xl text-sm font-semibold border border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-60">
        Send via NkomoSMS instead
      </button>
      {result && (
        <div className="mt-4 space-y-2">
          <p className={`text-sm font-bold ${result.ok ? 'text-green-700' : 'text-red-700'}`}>
            {result.ok ? `Sent via ${result.provider} to ${result.phone}. Check the phone.` : (result.error || 'Not sent — see below.')}
          </p>
          {result.pay_link && (
            <p className="text-sm text-gray-700">
              Pay-now link for <span className="font-semibold">{result.link_for}</span>:{' '}
              <a href={result.pay_link} target="_blank" rel="noopener noreferrer" className="text-orange-600 font-semibold underline break-all">{result.pay_link}</a>
              {!result.pay_link.endsWith('/p/demo') && (
                <span className="block text-xs text-amber-700 mt-1">Paying through it pays this customer's real plan.</span>
              )}
            </p>
          )}
          {result.arkesel && providerRow('Arkesel (main)', result.arkesel)}
          {result.nkomo && providerRow('NkomoSMS (backup)', result.nkomo)}
        </div>
      )}
      <div className="mt-5 pt-4 border-t border-gray-100">
        <button type="button" onClick={toggleSilent} disabled={silentOn === null}
          className="w-full flex items-center justify-between gap-3 text-left disabled:opacity-50">
          <span>
            <span className="block text-sm font-bold text-gray-900">Phone online / offline texts</span>
            <span className="block text-xs text-gray-500">
              Texts to the company when a phone has not checked in for a day, and when it comes back online.
              {silentOn === false ? ' Paused: the phones are still watched, only the texts stop.' : ''}
            </span>
          </span>
          <span className={`flex-shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors ${silentOn ? 'bg-green-500' : 'bg-gray-300'}`}>
            <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${silentOn ? 'translate-x-5' : ''}`} />
          </span>
        </button>
      </div>
      <div className="mt-5 pt-4 border-t border-gray-100">
        <p className="text-sm font-bold text-gray-900">Company alert numbers</p>
        <p className="text-xs text-gray-500 mb-2">
          Sends a test alert to the business number in Business Information and to the backup number, and shows what happened to each.
        </p>
        <button type="button" onClick={testAlert} disabled={alertBusy}
          className="w-full px-4 py-2.5 rounded-xl text-sm font-bold text-orange-700 border-2 border-orange-200 bg-orange-50 hover:bg-orange-100 disabled:opacity-60">
          {alertBusy ? 'Sending…' : 'Test company alert'}
        </button>
        {alertResult && (
          <div className="mt-3 space-y-2">
            {!alertResult.has_main && (
              <p className="text-sm text-red-700 bg-red-50 rounded-xl px-3 py-2">
                No business number in Settings → Business Information, so only the backup number gets alerts. Add it there.
              </p>
            )}
            {(alertResult.results || []).map((r, i) => (
              <div key={i} className="p-3 rounded-xl border border-gray-200 text-xs space-y-1">
                <p className="font-bold text-gray-900 text-sm">
                  {r.role === 'main' ? 'Business number' : 'Backup number'} <span className="font-mono">{r.number}</span>{' '}
                  {r.ok ? <span className="text-green-600">· sent ✓ ({r.provider})</span> : <span className="text-red-600">· NOT sent</span>}
                </p>
                {r.error && <p className="text-red-700">{r.error}</p>}
                {r.detail && (
                  <pre className="bg-gray-50 rounded-lg p-2 whitespace-pre-wrap break-all text-[11px] text-gray-700">{JSON.stringify(r.detail, null, 1)}</pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Card>
  )
}
