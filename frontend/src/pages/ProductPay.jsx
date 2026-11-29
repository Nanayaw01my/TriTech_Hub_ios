import React, { useEffect, useState } from 'react'
import { useParams, useSearchParams, useLocation, useNavigate } from 'react-router-dom'
import api from '../api/axios'
import useLogo from '../hooks/useLogo'
import PublicFooter from '../components/PublicFooter'

const ghs = (n) => `GHS ${Number(n || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GH', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : '')

/** Pay page for a product sale (dandorsolar.site/ps/<token>): MoMo or card via Paystack. */
export default function ProductPay() {
  const { token } = useParams()
  const [params] = useSearchParams()
  const reference = params.get('reference') || params.get('trxref')
  const location = useLocation()
  const navigate = useNavigate()
  const logo = useLogo()
  const back = (() => {
    const key = `ps_back_${token}`
    try {
      if (location.state?.back) { sessionStorage.setItem(key, JSON.stringify(location.state)); return location.state }
      return JSON.parse(sessionStorage.getItem(key) || 'null')
    } catch { return location.state || null }
  })()
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [other, setOther] = useState(false)
  const [amount, setAmount] = useState('')
  const [starting, setStarting] = useState(false)
  const [result, setResult] = useState(null)

  useEffect(() => {
    (async () => {
      if (reference) {
        try {
          const r = await api.get(`/pay/product/${token}/verify/${reference}`)
          setResult({ ok: !!r.data?.success, pending: !!r.data?.payment_pending, message: r.data?.message, ...(r.data?.data || {}) })
        } catch (err) { setResult({ ok: false, message: err?.response?.data?.message || 'We could not confirm the payment yet.' }) }
      }
      try {
        const r = await api.get(`/pay/product/${token}`)
        setInfo(r.data?.data)
      } catch (err) { setError(err?.response?.data?.message || 'This payment link is not valid.') }
      setLoading(false)
    })()
  }, [token, reference])

  const pay = async () => {
    setError('')
    if (other && !(Number(amount) >= 1)) { setError('Enter an amount of at least GHS 1.'); return }
    setStarting(true)
    try {
      const r = await api.post(`/pay/product/${token}/initialize`, other ? { amount: Number(amount) } : {})
      window.location.href = r.data.data.authorization_url
    } catch (err) { setError(err?.response?.data?.message || 'Could not start the payment.'); setStarting(false) }
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 via-white to-orange-50 flex items-start justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        {back?.back && <button type="button" onClick={() => navigate(back.back)} className="mb-4 text-sm font-semibold text-orange-700">‹ {back.backLabel || 'Back'}</button>}
        <div className="flex items-center gap-3 mb-6 justify-center">
          <img src={logo} alt="" className="w-12 h-12 rounded-2xl object-contain bg-white shadow" />
          <div><p className="font-black text-gray-900 leading-tight">Dan &amp; Dor Solar</p><p className="text-xs text-gray-500">Company Ltd.</p></div>
        </div>
        <div className="bg-white rounded-3xl shadow-xl p-6">
          {loading ? <p className="text-center text-gray-500 py-10">Loading…</p> : !info ? (
            <p className="text-center text-red-600 py-8 font-semibold">{error || 'This payment link is not valid.'}</p>
          ) : (
            <>
              {result && (
                <div className={`mb-5 p-4 rounded-2xl text-sm ${result.ok ? 'bg-green-50 text-green-800' : result.pending ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700'}`}>
                  {result.ok ? (
                    <>
                      <p className="font-bold text-base">Payment received ✓</p>
                      <p className="mt-1">Thank you! {['paid', 'completed'].includes(result.status) ? 'It is fully paid.' : result.next_due_date ? `Next payment due ${fmtDate(result.next_due_date)}.` : `Still to pay: ${ghs(result.balance)}.`}</p>
                    </>
                  ) : <p className="font-semibold">{result.message}</p>}
                </div>
              )}
              <p className="text-gray-500 text-sm">Hi {info.first_name},</p>
              <p className="text-gray-900 font-bold text-lg">{info.qty > 1 ? `${info.qty} × ` : ''}{info.product}</p>
              {info.payable ? (
                <>
                  {info.overdue && <p className="mt-3 text-sm font-semibold text-red-600">Your payment is late.</p>}
                  <div className="mt-5 text-center">
                    <p className="text-xs text-gray-500 uppercase tracking-wider">{info.deposit_due ? 'Deposit to pay' : 'Amount due now'}</p>
                    <p className="text-4xl font-black text-orange-600 mt-1">{ghs(info.amount_due)}</p>
                    {info.next_due_date && !info.overdue && <p className="text-xs text-gray-500 mt-1">Due {fmtDate(info.next_due_date)}</p>}
                  </div>
                  {other && (
                    <div className="mt-5">
                      <label className="text-sm font-semibold text-gray-700">Amount to pay (GHS)</label>
                      <input type="number" inputMode="decimal" min="1" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={String(info.amount_due)}
                        className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-lg focus:border-orange-500 outline-none" />
                      <p className="text-xs text-gray-400 mt-1">Pay ahead or pay it all. Still owed: {ghs(info.balance)}</p>
                    </div>
                  )}
                  {error && <p className="mt-3 text-sm text-red-600">{error}</p>}
                  <button onClick={pay} disabled={starting} className="mt-6 w-full py-4 rounded-2xl bg-orange-600 hover:bg-orange-500 text-white font-black text-lg disabled:opacity-60">
                    {starting ? 'Opening Paystack…' : `Pay ${other && Number(amount) >= 1 ? ghs(amount) : ghs(info.amount_due)}`}
                  </button>
                  <button onClick={() => { setOther((v) => !v); setError('') }} className="mt-3 w-full text-sm font-semibold text-gray-500">
                    {other ? 'Pay the amount due instead' : 'Pay a different amount'}
                  </button>
                  <p className="mt-5 text-xs text-gray-400 text-center">Mobile Money (MTN, Telecel, AirtelTigo) or card, secured by Paystack.</p>
                  <p className="mt-1 text-xs text-gray-400 text-center">Paid {ghs(info.paid_total)} of {ghs(info.total)}</p>
                </>
              ) : (
                <p className="mt-5 text-center text-green-700 font-semibold">{['paid', 'completed'].includes(info.status) ? 'This is fully paid. Thank you!' : 'There is nothing to pay right now.'}</p>
              )}
            </>
          )}
        </div>
        <PublicFooter />
      </div>
    </div>
  )
}
