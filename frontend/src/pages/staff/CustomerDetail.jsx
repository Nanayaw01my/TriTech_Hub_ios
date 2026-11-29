import { paymentMethodLabel } from '../../utils/paymentMethod'
import NotesCard from '../../components/NotesCard'
import PayLinkButton from '../../components/PayLinkButton'
import DownloadPdfButton from '../../components/DownloadPdfButton'
import TimelineCard from '../../components/TimelineCard'
import React, { useState, useEffect, useCallback, useRef } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import { displayEmail } from '../../utils/customerEmail'
import toast from 'react-hot-toast'
import LoadingSpinner from '../../components/LoadingSpinner'
import StatusBadge from '../../components/StatusBadge'
import ProgressBar from '../../components/ProgressBar'
// Paystack loaded via CDN in index.html
import { format } from 'date-fns'

const PAYSTACK_PUBLIC_KEY = import.meta.env.VITE_PAYSTACK_PUBLIC_KEY || ''

// ─── Payment Modal ────────────────────────────────────────────────────────────
function PaymentModal({ customer, plan, defaultAmount, amountDue, onClose, onSuccess }) {
  const [amount, setAmount] = useState(String(defaultAmount ?? amountDue ?? plan?.installment_amount ?? ''))
  const [processing, setProcessing] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [receipt, setReceipt] = useState(null)

  const installmentAmt = plan?.installment_amount || 0
  const lateFees = Math.max(0, plan?.penalty_balance || 0)
  // Most that can be paid: the balance plus any late fees owed.
  const remaining = Math.round(((plan?.remaining_balance || 0) + lateFees) * 100) / 100
  const dueNow = Number(amountDue) > 0 ? Number(amountDue) : null

  const handlePay = async () => {
    const amt = parseFloat(amount)
    if (!amt || amt <= 0) { toast.error('Enter a valid amount'); return }
    if (amt > remaining) { toast.error(`Amount exceeds remaining balance (GHS ${remaining.toLocaleString()})`); return }
    if (!PAYSTACK_PUBLIC_KEY) { toast.error('Paystack public key not configured'); return }

    setProcessing(true)
    try {
      const handler = window.PaystackPop.setup({
        key: PAYSTACK_PUBLIC_KEY,
        email: customer.email,
        amount: Math.round(amt * 100),
        currency: 'GHS',
        channels: ['mobile_money', 'card'],
        label: customer.full_name,
        metadata: {
          customer_id: customer._id,
          plan_id: plan._id || plan.id,
          is_staff_initiated: true,
        },
        // Paystack v1 rejects async callbacks (constructor is AsyncFunction,
        // not Function), so keep the callback a plain function and run the
        // async verification inside it.
        callback: (transaction) => { (async () => {
          setProcessing(false)
          setVerifying(true)
          try {
            const res = await api.get(`/payment/verify/${transaction.reference}`)
            if (res.data.success) {
              if (res.data.payment_pending) {
                toast.success('Payment sent! Approve the prompt on your phone — it will appear in payment history once confirmed.', { duration: 6000 })
                onSuccess()
                onClose()
              } else {
                const paidAmt = parseFloat(amount)
                setReceipt({
                  amount: paidAmt,
                  reference: transaction.reference,
                  date: new Date(),
                  newBalance: Math.max(0, (plan?.remaining_balance || 0) - paidAmt),
                })
                onSuccess()
              }
            } else {
              toast.error(res.data.message || 'Payment verification failed')
            }
          } catch (err) {
            const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ERR_NETWORK'
            const serverPending = err?.response?.data?.payment_pending
            if (isTimeout || serverPending) {
              toast.success(
                'Payment sent! It will appear in payment history once your MoMo approval is received.',
                { duration: 6000 }
              )
              onSuccess()
              onClose()
            } else {
              toast.error(err?.response?.data?.message || 'Could not verify payment. Please check payment history.')
            }
          } finally {
            setVerifying(false)
          }
        })() },
        onClose: () => {
          setProcessing(false)
        },
      })
      handler.openIframe()
    } catch (err) {
      setProcessing(false)
      toast.error(err?.message || 'Failed to open payment window')
    }
  }

  // Record the installment as cash collected at the counter (no Paystack).
  const handleCash = async () => {
    const amt = parseFloat(amount)
    if (!amt || amt <= 0) { toast.error('Enter a valid amount'); return }
    if (amt > remaining) { toast.error(`Amount exceeds remaining balance (GHS ${remaining.toLocaleString()})`); return }
    setProcessing(true)
    try {
      const res = await api.post(`/staff/customers/${customer._id}/record-cash`, { amount: amt })
      const d = res.data?.data || {}
      setReceipt({
        amount: amt,
        reference: 'CASH',
        date: new Date(),
        newBalance: d.remaining_balance ?? Math.max(0, remaining - amt),
      })
      toast.success(res.data?.message || 'Cash payment recorded')
      onSuccess()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not record cash payment')
    } finally {
      setProcessing(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center bg-black/50 px-4 pb-4 sm:p-4">
      <div className="bg-white rounded-3xl w-full max-w-sm p-6 shadow-xl">
        {receipt ? (
          /* ── Payment Receipt ── */
          <div className="text-center">
            <div className="w-16 h-16 rounded-full bg-orange-100 flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-orange-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
              </svg>
            </div>
            <p className="text-lg font-black text-gray-900 mb-1">Payment Successful</p>
            <p className="text-xs text-gray-400 mb-5">Dan & Dor Solar Company Ltd. · Payment Receipt</p>

            <div className="bg-gray-50 rounded-2xl p-4 text-left space-y-3 mb-5">
              <div className="flex justify-between items-center">
                <span className="text-xs text-gray-500">Customer</span>
                <span className="text-xs font-bold text-gray-800">{customer.full_name}</span>
              </div>
              <div className="border-t border-dashed border-gray-200" />
              <div className="flex justify-between items-center">
                <span className="text-xs text-gray-500">Amount Paid</span>
                <span className="text-sm font-black text-orange-600">GHS {Number(receipt.amount).toLocaleString()}</span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-xs text-gray-500">Date</span>
                <span className="text-xs font-semibold text-gray-700">
                  {format(receipt.date, 'dd MMM yyyy · h:mm a')}
                </span>
              </div>
              <div className="flex justify-between items-start gap-2">
                <span className="text-xs text-gray-500 flex-shrink-0">Reference</span>
                <span className="text-xs font-mono text-gray-500 text-right break-all">
                  {receipt.reference}
                </span>
              </div>
              <div className="border-t border-dashed border-gray-200" />
              <div className="flex justify-between items-center">
                <span className="text-xs text-gray-500">Remaining Balance</span>
                <span className={`text-xs font-bold ${receipt.newBalance === 0 ? 'text-orange-600' : 'text-orange-600'}`}>
                  {receipt.newBalance === 0 ? 'Fully Paid ✓' : `GHS ${Number(receipt.newBalance).toLocaleString()}`}
                </span>
              </div>
            </div>

            <div className="space-y-2">
              {customer.phone && (
                <a
                  href={`https://wa.me/${customer.phone.replace(/\D/g, '').replace(/^0/, '233')}?text=${encodeURIComponent(
                    `*Dan & Dor Solar Company Ltd. — Payment Receipt*\n\nCustomer: ${customer.full_name}\nAmount Paid: GHS ${Number(receipt.amount).toLocaleString()}\nDate: ${format(receipt.date, 'dd MMM yyyy · h:mm a')}\nRef: ${receipt.reference}\nBalance: ${receipt.newBalance === 0 ? 'Fully Paid ✓' : 'GHS ' + Number(receipt.newBalance).toLocaleString()}`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="w-full py-3.5 bg-[#25D366] text-white font-black rounded-2xl active:scale-95 transition-all flex items-center justify-center gap-2"
                >
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                  </svg>
                  Share Receipt on WhatsApp
                </a>
              )}
              <button
                onClick={onClose}
                className="w-full py-3.5 bg-orange-600 text-white font-black rounded-2xl active:scale-95 transition-all"
              >
                Done
              </button>
            </div>
          </div>
        ) : verifying ? (
          <div className="text-center py-8">
            <LoadingSpinner size="lg" />
            <p className="mt-4 font-semibold text-gray-700">Recording payment…</p>
            <p className="text-sm text-gray-400 mt-1">MoMo confirmations can take up to 30 seconds</p>
            <p className="text-xs text-gray-400 mt-3 max-w-xs mx-auto">
              Do not close or refresh this page
            </p>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between mb-5">
              <h3 className="text-lg font-black text-gray-900">Make Payment</h3>
              <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Customer info */}
            <div className="bg-orange-50 rounded-2xl p-3 mb-4">
              <p className="text-xs text-gray-500">Customer</p>
              <p className="font-bold text-gray-900">{customer.full_name}</p>
              {displayEmail(customer.email) && <p className="text-xs text-gray-500 mt-0.5">{displayEmail(customer.email)}</p>}
            </div>

            {/* Balance summary */}
            <div className="flex gap-2 mb-4">
              <div className="flex-1 bg-gray-50 rounded-xl p-2.5 text-center">
                <p className="text-[10px] text-gray-500">Remaining</p>
                <p className="text-sm font-bold text-gray-800">GHS {Number(remaining).toLocaleString()}</p>
              </div>
              <div className="flex-1 bg-orange-50 rounded-xl p-2.5 text-center">
                <p className="text-[10px] text-gray-500">Installment</p>
                <p className="text-sm font-bold text-orange-500">GHS {Number(installmentAmt).toLocaleString()}</p>
              </div>
            </div>

            {/* Amount input */}
            <label className="block text-sm font-semibold text-gray-700 mb-1.5">
              Amount to Pay (GHS)
            </label>
            <div className="relative mb-3">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500 font-bold">GHS</span>
              <input
                type="number"
                value={amount}
                onChange={e => setAmount(e.target.value)}
                min="1"
                max={remaining}
                step="0.01"
                className="w-full pl-14 pr-4 py-3 border border-gray-200 rounded-xl text-lg font-bold focus:outline-none focus:ring-2 focus:ring-orange-500"
                placeholder="0.00"
              />
            </div>

            {lateFees > 0 && (
              <p className="text-xs font-semibold text-red-600 -mt-2 mb-3">Includes GHS {lateFees.toLocaleString()} late fees owed (paid first).</p>
            )}

            {/* Quick amount buttons */}
            <div className="flex gap-2 mb-5">
              {dueNow && (
                <button
                  onClick={() => setAmount(String(dueNow))}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-colors
                    ${String(amount) === String(dueNow) ? 'bg-orange-600 text-white border-orange-500' : 'border-gray-200 text-gray-600 hover:border-orange-400'}`}
                >
                  Due now{'\n'}GHS {dueNow.toLocaleString()}
                </button>
              )}
              {[installmentAmt, remaining].filter((v, i, a) => v > 0 && a.indexOf(v) === i && v !== dueNow).map(v => (
                <button
                  key={v}
                  onClick={() => setAmount(String(v))}
                  className={`flex-1 py-2 rounded-xl text-xs font-bold border transition-colors
                    ${String(amount) === String(v)
                      ? 'bg-orange-600 text-white border-orange-500'
                      : 'border-gray-200 text-gray-600 hover:border-orange-400'}`}
                >
                  {v === installmentAmt ? 'Installment' : 'Full Balance'}
                  {'\n'}GHS {Number(v).toLocaleString()}
                </button>
              ))}
            </div>

            {/* Pay button */}
            <button
              onClick={handlePay}
              disabled={processing || !amount}
              className="w-full py-4 bg-orange-600 text-white font-black text-base rounded-2xl
                         flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all"
            >
              {processing ? (
                <><LoadingSpinner size="sm" /> Opening payment…</>
              ) : (
                <>
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                      d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
                  </svg>
                  Pay via Mobile Money
                </>
              )}
            </button>
            <p className="text-center text-xs text-gray-400 mt-2">Powered by Paystack · MoMo & Card accepted</p>

            {/* Cash option */}
            <div className="flex items-center gap-3 my-3">
              <div className="flex-1 h-px bg-gray-200" />
              <span className="text-xs text-gray-400 font-semibold">OR</span>
              <div className="flex-1 h-px bg-gray-200" />
            </div>
            <button
              onClick={handleCash}
              disabled={processing || !amount}
              className="w-full py-3.5 border-2 border-orange-600 text-orange-700 font-bold text-sm rounded-2xl
                         flex items-center justify-center gap-2 disabled:opacity-50 active:scale-95 transition-all hover:bg-orange-50"
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 9V7a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2m2 4h10a2 2 0 002-2v-6a2 2 0 00-2-2H9a2 2 0 00-2 2v6a2 2 0 002 2zm7-5a2 2 0 11-4 0 2 2 0 014 0z" />
              </svg>
              Record Cash Payment
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function StaffCustomerDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [customer, setCustomer] = useState(null)
  const [plan, setPlan] = useState(null)
  const [payments, setPayments] = useState([])
  const [loading, setLoading] = useState(true)
  const [showPayModal, setShowPayModal] = useState(false)
  const [defaultPayAmount, setDefaultPayAmount] = useState(null)
  const [imageModal, setImageModal] = useState(null)
  const [depositBusy, setDepositBusy] = useState(false)
  const [depositSplit, setDepositSplit] = useState(null) // DSR's automatic commission split
  const [amountDue, setAmountDue] = useState(null) // owed right now (late fees, part payments)

  // Full-page spinner only the first time: a refresh after a payment must not
  // unmount the payment window (it would wipe the receipt the DSR is shown).
  const loadedOnce = useRef(false)
  const fetchData = useCallback(async () => {
    if (!loadedOnce.current) setLoading(true)
    try {
      const res = await api.get(`/staff/customers/${id}`)
      const d = res.data?.data || res.data
      setCustomer(d?.customer || d)
      if (d?.plan) setPlan(d.plan)
      if (Array.isArray(d?.payments)) setPayments(d.payments)
      setDepositSplit(d?.deposit_split || null)
      setAmountDue(d?.amount_due ?? null)
    } catch (err) {
      toast.error('Failed to load customer')
      navigate('/staff/customers')
    } finally {
      loadedOnce.current = true
      setLoading(false)
    }
  }, [id, navigate])

  useEffect(() => { fetchData() }, [fetchData])

  if (loading) return (
    <div className="flex items-center justify-center min-h-screen">
      <LoadingSpinner size="xl" />
    </div>
  )

  if (!customer) return null

  const device = plan?.device_id
  // Active or overdue (locked) customers who still owe something.
  const canPay = ['active', 'defaulted'].includes(plan?.status) && ((plan?.remaining_balance || 0) > 0 || (plan?.penalty_balance || 0) > 0)

  // Collect the sale's deposit via Paystack. The payment is tagged as a
  // deposit, so the server activates the plan (and unlocks the phone) instead
  // of counting it as an installment.
  const handleCollectDeposit = () => {
    if (!PAYSTACK_PUBLIC_KEY) { toast.error('Paystack public key not configured'); return }
    if (!window.PaystackPop) { toast.error('Payment system not loaded. Refresh and try again.'); return }
    setDepositBusy(true)
    try {
      const handler = window.PaystackPop.setup({
        key: PAYSTACK_PUBLIC_KEY,
        email: customer.email,
        amount: Math.round(Number(plan.down_payment) * 100),
        currency: 'GHS',
        channels: ['mobile_money', 'card'],
        label: customer.full_name,
        // The DSR's commission is paid straight to them from this deposit.
        ...(depositSplit ? { split_code: depositSplit.split_code } : {}),
        metadata: {
          type: 'down_payment',
          ...(depositSplit ? { dsr_split_code: depositSplit.split_code, dsr_commission: depositSplit.share } : {}),
          customer_id: customer._id,
          plan_id: plan._id || plan.id,
          is_staff_initiated: true,
        },
        // Paystack v1 rejects async callbacks — keep this a plain function.
        callback: (transaction) => { (async () => {
          try {
            const res = await api.get(`/payment/verify/${transaction.reference}`)
            if (res.data?.payment_pending) {
              toast.success('Payment sent! Ask the customer to approve the MoMo prompt — the phone unlocks once it is confirmed.', { duration: 8000 })
            } else {
              toast.success(res.data?.message || 'Deposit received — the phone is unlocking.', { duration: 8000 })
            }
          } catch (err) {
            const isTimeout = err.code === 'ECONNABORTED' || err.code === 'ERR_NETWORK'
            if (isTimeout || err?.response?.data?.payment_pending) {
              toast.success('Payment sent! It will be confirmed shortly — refresh this page in a minute.', { duration: 8000 })
            } else {
              toast.error(err?.response?.data?.message || 'Could not confirm the deposit. Check again in a minute.', { duration: 10000 })
            }
          } finally {
            setDepositBusy(false)
            fetchData()
          }
        })() },
        onClose: () => setDepositBusy(false),
      })
      handler.openIframe()
    } catch (err) {
      setDepositBusy(false)
      toast.error(err?.message || 'Failed to open payment window')
    }
  }

  const photoUrl = (p) => {
    if (!p) return null
    if (p.startsWith('data:') || p.startsWith('http')) return p
    return `/uploads/${p.replace(/\\/g, '/').split('/').pop()}`
  }
  const photos = customer.photos || {}
  const custPhoto = photoUrl(photos.customer_photo)

  return (
    <div className="max-w-3xl mx-auto px-4 pb-32 lg:pb-6 pt-4">
      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-1.5 text-orange-600 font-semibold text-sm mb-4 hover:text-orange-600"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
        </svg>
        Back
      </button>

      {/* Customer Profile */}
      <div className="bg-white rounded-2xl shadow-card p-5 mb-4">
        <div className="flex items-start gap-4">
          <div className="w-16 h-16 rounded-2xl bg-orange-100 overflow-hidden flex-shrink-0 cursor-pointer"
               onClick={() => custPhoto && setImageModal(custPhoto)}>
            {custPhoto ? (
              <img src={custPhoto} alt="" className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <span className="text-orange-500 font-black text-2xl">
                  {(customer.full_name || 'C').charAt(0).toUpperCase()}
                </span>
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h2 className="text-xl font-black text-gray-900">{customer.full_name}</h2>
            <p className="text-sm text-gray-500 mt-1">{customer.phone}</p>
          </div>
        </div>
      </div>

      {/* Device */}
      {(device || plan?.device_id) && (
        <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs text-gray-500 font-medium">Phone Bought</p>
              <p className="font-bold text-gray-800">
                {device?.model || plan?.device_id?.model || plan?.device_model}
              </p>
              <p className="text-sm font-bold text-orange-600 mt-0.5">
                GHS {Number(plan?.total_price || plan?.device_price || device?.price || 0).toLocaleString()}
              </p>
            </div>
            <StatusBadge status={device?.lock_status === 'locked' ? 'locked' : 'active'} />
          </div>
        </div>
      )}

      {/* Payment Plan */}
      {plan && (
        <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-gray-800">Payment Plan</h3>
            <StatusBadge status={plan.status || 'active'} />
          </div>

          <ProgressBar
            current={plan.payments_made || 0}
            total={plan.total_payments || 1}
            height="lg"
          />

          <div className="grid grid-cols-3 gap-1.5 mt-4">
            <div className="bg-orange-50 rounded-xl p-2.5 text-center">
              <p className="text-xs text-gray-500 mb-0.5">Amount Paid</p>
              <p className="text-xs font-bold text-orange-500">
                GHS {Number(plan.amount_paid ?? ((plan.total_price || 0) - (plan.remaining_balance || 0))).toLocaleString()}
              </p>
            </div>
            <div className="bg-gray-50 rounded-xl p-2.5 text-center">
              <p className="text-xs text-gray-500 mb-0.5">Amount Left</p>
              <p className="text-xs font-bold text-gray-800">
                GHS {Number(plan.remaining_balance || 0).toLocaleString()}
              </p>
            </div>
            <div className="bg-orange-50 rounded-xl p-2.5 text-center">
              <p className="text-xs text-gray-500 mb-0.5">Next Due</p>
              <p className="text-xs font-bold text-orange-700">
                {plan.next_due_date ? format(new Date(plan.next_due_date), 'dd MMM') : 'N/A'}
              </p>
            </div>
          </div>

          {/* Sale awaiting the admin's review */}
          {plan.status === 'pending' && (
            <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-2xl">
              <p className="text-sm font-bold text-amber-800">⏳ Waiting for admin approval</p>
              <p className="text-xs text-amber-700 mt-1">
                Once approved, you'll collect the GHS {Number(plan.down_payment).toLocaleString()} deposit here via Paystack.
                The phone stays on "Awaiting Activation" until then.
              </p>
              <button
                onClick={() => navigate(`/staff/customers/${id}/edit`)}
                className="mt-2 text-xs font-bold text-amber-800 underline underline-offset-2"
              >
                Spotted a mistake? Edit details
              </button>
            </div>
          )}

          {/* Admin sent it back — fix and resubmit */}
          {plan.status === 'returned' && (
            <div className="mt-4 p-4 bg-red-50 border border-red-200 rounded-2xl">
              <p className="text-sm font-bold text-red-800">↩ Sent back by the admin — please correct</p>
              {plan.review_note && (
                <p className="text-sm text-red-700 mt-1"><span className="font-semibold">What to fix:</span> {plan.review_note}</p>
              )}
              <button
                onClick={() => navigate(`/staff/customers/${id}/edit`)}
                className="w-full mt-3 py-3 bg-red-600 text-white font-bold rounded-xl hover:bg-red-700"
              >
                Edit & resubmit
              </button>
            </div>
          )}

          {/* Approved — collect the deposit via Paystack; paying it starts the plan */}
          {plan.status === 'approved' && !plan.down_payment_paid && (
            <div className="mt-4">
              <div className="p-3 bg-blue-50 border border-blue-200 rounded-2xl mb-2">
                <p className="text-sm font-bold text-blue-800">✓ Approved by admin</p>
                <p className="text-xs text-blue-700 mt-0.5">
                  Collect the deposit now. As soon as Paystack confirms it, the plan starts and the customer's phone unlocks.
                </p>
                {depositSplit && (
                  <p className="text-xs font-semibold text-green-700 mt-1">
                    💰 Your GHS {Number(depositSplit.share).toLocaleString()} commission is paid to you automatically from this deposit.
                  </p>
                )}
              </div>
              <button
                onClick={handleCollectDeposit}
                disabled={depositBusy}
                className="w-full py-4 bg-amber-600 text-white font-black text-base rounded-2xl
                           flex items-center justify-center gap-2 active:scale-95 transition-all hover:bg-amber-700 disabled:opacity-60"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                {depositBusy ? 'Confirming…' : `Collect Deposit — GHS ${Number(plan.down_payment).toLocaleString()} (MoMo / Card)`}
              </button>
            </div>
          )}

          {/* Regular Installment Payment Button */}
          {canPay && (
            <button
              onClick={() => { setDefaultPayAmount(null); setShowPayModal(true) }}
              className={`w-full py-4 bg-orange-600 text-white font-black text-base rounded-2xl
                         flex items-center justify-center gap-2 active:scale-95 transition-all hover:bg-orange-600
                         mt-4`}
            >
              <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                  d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
              </svg>
              {plan.status === 'defaulted' ? 'Collect Payment — overdue (MoMo / Card)' : 'Collect Payment (MoMo / Card)'}
            </button>
          )}

          {canPay && (
            <div className="mt-2">
              <PayLinkButton customerId={customer._id} customerName={customer.full_name} customerPhone={customer.phone} base="/staff" />
              <DownloadPdfButton url={`/staff/customers/${customer._id}/statement`} filename={`statement-${String(customer.full_name || 'customer').replace(/\s+/g, '-')}.pdf`}
                label="🧾 Customer statement (PDF)" busyLabel="Making the statement…"
                className="mt-2 w-full py-3 px-4 rounded-xl border-2 border-orange-200 text-orange-700 font-semibold text-sm flex items-center gap-2 disabled:opacity-60" />
            </div>
          )}

          {plan.status === 'completed' && (
            <div className="mt-4 py-3 bg-orange-50 rounded-xl text-center">
              <p className="text-sm font-bold text-orange-500">✓ Plan fully paid</p>
            </div>
          )}
        </div>
      )}

      <NotesCard customerId={id} base="/staff" />
      <TimelineCard customerId={id} base="/staff" />

      {/* Payment History */}
      <div className="bg-white rounded-2xl shadow-card p-4">
        <h3 className="text-sm font-bold text-gray-800 mb-3">
          Payment History
          {payments.length > 0 && (
            <span className="ml-2 text-xs font-medium text-gray-400">({payments.length})</span>
          )}
        </h3>
        {payments.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">No payments recorded yet</p>
        ) : (
          <div className="divide-y divide-gray-50">
            {payments.map((tx) => (
              <div key={tx._id || tx.id} className="flex items-center justify-between py-3">
                <div>
                  <p className="text-sm font-semibold text-gray-800">
                    GHS {Number(tx.amount || 0).toLocaleString()}
                  </p>
                  <p className="text-xs text-gray-500">
                    {tx.payment_date || tx.createdAt
                      ? format(new Date(tx.payment_date || tx.createdAt), 'dd MMM yyyy · h:mm a')
                      : ''}
                    {tx.payment_method && ` · ${paymentMethodLabel(tx.payment_method)}`}
                  </p>
                  {tx.paystack_reference && (
                    <p className="text-xs font-mono text-gray-400 mt-0.5">
                      {tx.paystack_reference.slice(0, 24)}
                    </p>
                  )}
                </div>
                <StatusBadge status={tx.status || tx.paystack_status || 'success'} />
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Image Viewer */}
      {imageModal && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4"
             onClick={() => setImageModal(null)}>
          <img src={imageModal} alt="Full view" className="max-w-full max-h-full object-contain rounded-xl"
               onClick={e => e.stopPropagation()} />
          <button onClick={() => setImageModal(null)}
            className="absolute top-4 right-4 w-10 h-10 bg-white/20 rounded-full flex items-center justify-center text-white">
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* Payment Modal */}
      {showPayModal && plan && (
        <PaymentModal amountDue={amountDue}
          customer={customer}
          plan={plan}
          defaultAmount={defaultPayAmount}
          onClose={() => setShowPayModal(false)}
          onSuccess={fetchData}
        />
      )}
    </div>
  )
}
