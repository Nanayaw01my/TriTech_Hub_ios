import { paymentMethodLabel } from '../../utils/paymentMethod'
import NotesCard from '../../components/NotesCard'
import PayLinkButton from '../../components/PayLinkButton'
import ChangePhoneModal from '../../components/ChangePhoneModal'
import EditCustomerModal from '../../components/EditCustomerModal'
import ChangePriceModal from '../../components/ChangePriceModal'
import DownloadPdfButton from '../../components/DownloadPdfButton'
import TimelineCard from '../../components/TimelineCard'
import { planMoney } from '../../utils/planMoney'
import { openPayPage } from '../../utils/openPayPage'
import React, { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import api from '../../api/axios'
import { useAuth } from '../../context/AuthContext'
import { saveBlob } from '../../utils/download'
import { displayEmail } from '../../utils/customerEmail'
import LoadingSpinner from '../../components/LoadingSpinner'
import StatusBadge from '../../components/StatusBadge'
import ProgressBar from '../../components/ProgressBar'
import ConfirmModal from '../../components/ConfirmModal'
import { ReviewFlags } from './Activations'
import EnrollDeviceModal from '../../components/EnrollDeviceModal'
import LocationModal from '../../components/LocationModal'
import toast from 'react-hot-toast'
import { format } from 'date-fns'

export default function AdminCustomerDetail() {
  const { id } = useParams()
  const { user: me } = useAuth()
  const isCollector = me?.role === 'collector'
  const navigate = useNavigate()
  const [customer, setCustomer] = useState(null)
  const [plan, setPlan] = useState(null)
  const [settings, setSettings] = useState({ business_name: 'Dan & Dor Solar Company Ltd.', contact_phone: '' })
  const [transactions, setTransactions] = useState([])
  const [loading, setLoading] = useState(true)
  const [lockModal, setLockModal] = useState(false)
  const [lockAction, setLockAction] = useState('')
  const [lockLoading, setLockLoading] = useState(false)
  const [resetModal, setResetModal] = useState(false)
  const [resetLoading, setResetLoading] = useState(false)
  const [reminderLoading, setReminderLoading] = useState(false)
  const [imageModal, setImageModal] = useState(null)
  const [repossessModal, setRepossessModal] = useState(false)
  const [repossessLoading, setRepossessLoading] = useState(false)
  const [enrollOpen, setEnrollOpen] = useState(false)
  const [trackOpen, setTrackOpen] = useState(false)
  const [releaseModal, setReleaseModal] = useState(false)
  const [deleteModal, setDeleteModal] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [releaseLoading, setReleaseLoading] = useState(false)
  // Record a payment received outside Paystack (cash / MoMo to the company / bank)
  const [payOpen, setPayOpen] = useState(false)
  // Plan corrections: { type: 'void' | 'waive' | 'days', payment? }
  const [adjust, setAdjust] = useState(null)
  const [priceOpen, setPriceOpen] = useState(false)
  const [payAmount, setPayAmount] = useState('')
  const [payMethod, setPayMethod] = useState('manual_cash')
  const [payNote, setPayNote] = useState('')
  const [paySaving, setPaySaving] = useState(false)

  const recordPayment = async () => {
    const amt = Number(payAmount)
    if (!(amt > 0)) { toast.error('Enter the amount received.'); return }
    setPaySaving(true)
    try {
      const res = await api.post(`/admin/customers/${id}/record-payment`, { amount: amt, method: payMethod, note: payNote })
      toast.success(res.data?.message || 'Payment recorded.', { duration: 6000 })
      setPayOpen(false); setPayAmount(''); setPayNote(''); setPayMethod('manual_cash')
      fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not record the payment.')
    } finally {
      setPaySaving(false)
    }
  }
  const [returnModal, setReturnModal] = useState(false)
  const [changePhoneOpen, setChangePhoneOpen] = useState(false)
  const [editOpen, setEditOpen] = useState(false)
  const [refundOpen, setRefundOpen] = useState(false)
  const [refundReason, setRefundReason] = useState('')
  const [refundRemove, setRefundRemove] = useState(true)
  const [refundSaving, setRefundSaving] = useState(false)
  const [returnLoading, setReturnLoading] = useState(false)

  const fetchCustomer = async () => {
    try {
      const res = await api.get(`/admin/customers/${id}`)
      const d = res.data?.data || res.data
      setCustomer(d?.customer || d)
      setPlan(d?.plan || null)
      setTransactions(Array.isArray(d?.payments) ? d.payments : [])
    } catch (err) {
      console.error(err)
      toast.error('Failed to load customer details')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchCustomer()
    api.get('/admin/settings').then(r => {
      const s = r.data?.data || r.data
      if (s?.business_name || s?.contact_phone) {
        setSettings({ business_name: s.business_name || 'Dan & Dor Solar Company Ltd.', contact_phone: s.contact_phone || '' })
      }
    }).catch(() => {})
  }, [id])

  const handleLockToggle = async () => {
    setLockLoading(true)
    try {
      const endpoint = lockAction === 'lock'
        ? `/admin/customers/${id}/lock`
        : `/admin/customers/${id}/unlock`
      await api.post(endpoint)
      toast.success(`Device ${lockAction === 'lock' ? 'locked' : 'unlocked'} successfully!`)
      setLockModal(false)
      fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.response?.data?.error || 'Action failed')
    } finally {
      setLockLoading(false)
    }
  }

  const handleRelease = async () => {
    setReleaseLoading(true)
    try {
      const res = await api.post(`/admin/customers/${id}/release`)
      toast.success(res.data?.message || 'Release sent.', { duration: 6000 })
      setReleaseModal(false)
      fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not release the phone.')
    } finally {
      setReleaseLoading(false)
    }
  }

  const handleDelete = async () => {
    setDeleteLoading(true)
    try {
      const res = await api.delete(`/admin/customers/${id}`)
      toast.success(res.data?.message || 'Customer deleted.', { duration: 6000 })
      setDeleteModal(false)
      navigate('/admin/customers')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not delete the customer.')
    } finally {
      setDeleteLoading(false)
    }
  }

  const handleResetPassword = async () => {
    setResetLoading(true)
    try {
      const res = await api.post(`/admin/reset-customer-password/${id}`)
      const pw = res.data?.data?.new_password
      const smsOk = res.data?.data?.sms === 'sent'
      setResetModal(false)
      if (pw) {
        toast.success(
          `New password: ${pw}${smsOk ? ' — also sent to the customer by SMS' : ' — give this to the customer'}`,
          { duration: 12000 }
        )
      } else {
        toast.success('Password reset.')
      }
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.response?.data?.error || 'Failed to reset password')
    } finally {
      setResetLoading(false)
    }
  }

  const [fileLoading, setFileLoading] = useState(false)
  const handleDownloadFile = async () => {
    setFileLoading(true)
    try {
      const res = await api.get(`/admin/customers/${id}/file`, { responseType: 'blob', timeout: 120000 })
      await saveBlob(
        new Blob([res.data], { type: 'application/pdf' }),
        `customer-file-${(customer?.full_name || 'customer').replace(/\s+/g, '-')}.pdf`
      )
    } catch (err) {
      toast.error(err?.response?.data?.network ? err.response.data.message : 'Could not download the customer file. Try again.')
    } finally {
      setFileLoading(false)
    }
  }

  const handleDownloadReceipt = async () => {
    try {
      const res = await api.get(`/admin/customers/${id}/receipt`, { responseType: 'blob' })
      await saveBlob(
        new Blob([res.data], { type: 'application/pdf' }),
        `receipt-${(customer?.full_name || 'customer').replace(/\s+/g, '-')}.pdf`
      )
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to download receipt')
    }
  }

  const handleRepossess = async () => {
    setRepossessLoading(true)
    try {
      const res = await api.post(`/admin/customers/${id}/repossess`)
      toast.success(res.data?.message || 'Marked repossessed — the phone is being locked.', { duration: 6000 })
      setRepossessModal(false)
      fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Repossession failed')
    } finally {
      setRepossessLoading(false)
    }
  }

  const handleRefundSale = async () => {
    if (refundReason.trim().length < 3) { toast.error('Write a reason (e.g. customer returned the phone).'); return }
    setRefundSaving(true)
    try {
      const r = await api.post(`/admin/customers/${id}/refund-sale`, { reason: refundReason.trim(), remove_customer: refundRemove })
      toast.success(r.data?.message || 'Sale refunded.', { duration: 10000 })
      setRefundOpen(false)
      if (refundRemove) navigate('/admin/customers')
      else fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not refund the sale.')
    } finally {
      setRefundSaving(false)
    }
  }

  const handleReturnToStock = async () => {
    setReturnLoading(true)
    try {
      const devId = (plan?.device_id?._id) || plan?.device_id || customer?.device?._id
      await api.post(`/admin/devices/${devId}/return-to-stock`)
      toast.success('Phone returned to stock — it can be sold again.')
      setReturnModal(false)
      fetchCustomer()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not return to stock')
    } finally {
      setReturnLoading(false)
    }
  }

  const handleSendReminder = async () => {
    setReminderLoading(true)
    try {
      await api.post(`/admin/customers/${id}/remind`)
      toast.success('Payment reminder sent to customer!')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to send reminder')
    } finally {
      setReminderLoading(false)
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-screen">
        <LoadingSpinner size="xl" />
      </div>
    )
  }

  if (!customer) {
    return (
      <div className="flex flex-col items-center justify-center min-h-screen gap-4 px-4">
        <p className="text-gray-500 text-lg">Customer not found</p>
        <button onClick={() => navigate(-1)} className="text-orange-600 font-semibold">Go Back</button>
      </div>
    )
  }

  const device = plan?.device_id || customer.device
  const loc = customer.location || {}
  const guarantor = customer.guarantor || {}
  const income = customer.income || {}
  const createdBy = customer.created_by

  const photoUrl = (p) => {
    if (!p) return null
    if (p.startsWith('data:') || p.startsWith('http')) return p
    return `/uploads/${p.replace(/\\/g, '/').split('/').pop()}`
  }

  const photos = customer.photos || {}
  const cardFront = photoUrl(photos.ghana_card_front)
  const cardBack  = photoUrl(photos.ghana_card_back)
  const custPhoto = photoUrl(photos.customer_photo)
  const guarPhoto = photoUrl(photos.guarantor_photo)
  const signature = photoUrl(photos.signature)

  const locationParts = [loc.town, loc.district, loc.region].filter(Boolean)

  return (
    <div className="max-w-3xl mx-auto px-4 pb-32 lg:pb-6 pt-4">
      {/* Back */}
      <button
        onClick={() => navigate(-1)}
        className="flex items-center gap-1.5 text-orange-600 font-semibold text-sm mb-4 hover:text-orange-600"
      >
        <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
        </svg>
        Back to Customers
      </button>

      {/* The customer asked for their data to be deleted (from their Profile). */}
      {customer.deletion_requested_at && (
        <div className="mb-4 p-4 rounded-2xl bg-red-50 border border-red-200 text-sm text-red-800">
          <p className="font-bold">Data deletion requested on {format(new Date(customer.deletion_requested_at), 'dd MMM yyyy')}</p>
          <p className="mt-1">
            Reply within 30 days. If the plan is paid off or closed, use <span className="font-semibold">Delete customer</span> below.
            If a balance is still owed, keep the plan's data until it's paid or closed, and tell the customer.
          </p>
        </div>
      )}

      {/* Consent record from registration */}
      {customer.consents?.accepted_at && (
        <p className="mb-3 text-xs text-gray-500">
          Agreed at registration on {format(new Date(customer.consents.accepted_at), 'dd MMM yyyy')}: Terms &amp; Privacy, 18+, phone management
          {customer.consents.late_fee_per_day != null ? ` and late fee GHS ${customer.consents.late_fee_per_day}/day` : ''}.
        </p>
      )}

      {/* ── HEADER CARD ─────────────────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-card p-5 mb-4">
        <div className="flex items-start gap-4">
          <div className="w-20 h-20 rounded-2xl bg-orange-100 overflow-hidden flex-shrink-0 cursor-pointer"
               onClick={() => custPhoto && setImageModal(custPhoto)}>
            {custPhoto ? (
              <img src={custPhoto} alt={customer.full_name} className="w-full h-full object-cover" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <span className="text-orange-500 font-black text-3xl">
                  {(customer.full_name || 'C').charAt(0).toUpperCase()}
                </span>
              </div>
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-xl font-black text-gray-900">{customer.full_name}</h1>
            <p className="text-sm font-bold text-orange-600 mt-0.5">{customer.account_number}</p>
            <div className="flex flex-wrap gap-1.5 mt-2">
              <StatusBadge status={plan?.status || customer.plan_status || 'active'} />
              {device?.lock_status === 'locked' && <StatusBadge status="locked" />}
              {['closed', 'cancelled'].includes(plan?.status) && plan?.closed_at && (
                <span className="text-[11px] text-gray-500 self-center">
                  {plan.status === 'closed' ? 'Phone released' : 'Cancelled'} {format(new Date(plan.closed_at), 'dd MMM yyyy')}
                  {plan.written_off > 0 ? ` · GHS ${Number(plan.written_off).toLocaleString()} written off` : ''}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Registration meta */}
        <div className="mt-3 pt-3 border-t border-gray-100 flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
          {customer.createdAt && (
            <span>Registered: <span className="font-semibold text-gray-700">{format(new Date(customer.createdAt), 'dd MMM yyyy')}</span></span>
          )}
          {createdBy?.name && (
            <span>By: <span className="font-semibold text-gray-700">{createdBy.name}</span>{createdBy.staff_id ? ` (${createdBy.staff_id})` : ''}</span>
          )}
        </div>
      </div>

      {/* ── PERSONAL DETAILS ─────────────────────────────────── */}
      <Section title="Personal Details" action={!isCollector && (
        <button type="button" onClick={() => setEditOpen(true)} className="text-xs font-bold text-orange-600 hover:underline">Edit details</button>
      )}>
        <Row label="Email" value={displayEmail(customer.email) || '— (none)'} />
        <Row label="Phone" value={customer.phone} />
        {customer.ghana_card_id && <Row label="Ghana Card ID" value={customer.ghana_card_id} mono />}
        {customer.occupation && <Row label="Occupation" value={customer.occupation} />}
        {(income.amount > 0 || income.source) && (
          <Row
            label="Income"
            value={[
              income.amount > 0 ? `GHS ${Number(income.amount).toLocaleString()}` : null,
              income.source,
            ].filter(Boolean).join(' — ')}
          />
        )}
      </Section>

      {/* ── LOCATION ─────────────────────────────────────────── */}
      {(locationParts.length > 0 || loc.landmark || loc.gps_address) && (
        <Section title="Location">
          {locationParts.length > 0 && (
            <Row label="Area" value={locationParts.join(', ')} />
          )}
          {loc.landmark && <Row label="Landmark" value={loc.landmark} />}
          {loc.gps_address && <Row label="GPS Address" value={loc.gps_address} mono />}
        </Section>
      )}

      {/* ── GUARANTOR ────────────────────────────────────────── */}
      {(guarantor.full_name || guarantor.phone) && (
        <Section title="Guarantor">
          {guarantor.full_name && <Row label="Name" value={guarantor.full_name} />}
          {guarantor.phone && <Row label="Phone" value={guarantor.phone} />}
          {guarantor.ghana_card_id && <Row label="Ghana Card ID" value={guarantor.ghana_card_id} mono />}
          {guarantor.relationship && <Row label="Relationship" value={guarantor.relationship} />}
        </Section>
      )}

      {/* ── PHOTOS ───────────────────────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
        <h3 className="text-sm font-bold text-gray-800 mb-3">Photos & Documents</h3>
        <div className="grid grid-cols-2 gap-3">
          {cardFront
            ? <PhotoThumb label="Ghana Card — Front" src={cardFront} onView={() => setImageModal(cardFront)} />
            : <PhotoEmpty label="Ghana Card — Front" />}
          {cardBack
            ? <PhotoThumb label="Ghana Card — Back" src={cardBack} onView={() => setImageModal(cardBack)} />
            : <PhotoEmpty label="Ghana Card — Back" />}
          {custPhoto
            ? <PhotoThumb label="Customer Photo" src={custPhoto} onView={() => setImageModal(custPhoto)} />
            : <PhotoEmpty label="Customer Photo" />}
          {guarPhoto
            ? <PhotoThumb label="Guarantor Photo" src={guarPhoto} onView={() => setImageModal(guarPhoto)} />
            : <PhotoEmpty label="Guarantor Photo" />}
        </div>
        <div className="mt-4 pt-4 border-t border-gray-100">
          <p className="text-xs font-semibold text-gray-500 mb-2 uppercase tracking-wide">Customer Signature</p>
          {signature ? (
            <div className="border border-gray-200 rounded-xl overflow-hidden bg-white inline-block cursor-pointer"
                 onClick={() => setImageModal(signature)}>
              <img src={signature} alt="Signature" className="h-20 w-auto object-contain block" />
            </div>
          ) : (
            <div className="h-16 border-2 border-dashed border-gray-200 rounded-xl flex items-center justify-center">
              <p className="text-xs text-gray-400">No signature on file</p>
            </div>
          )}
        </div>
      </div>

      {customer?.review_flags?.length > 0 && (
        <div className="mb-4"><ReviewFlags flags={customer.review_flags} /></div>
      )}

      {/* ── DEVICE ───────────────────────────────────────────── */}
      {device && (
        <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-gray-800">Device</h3>
            {isCollector ? null : (device.lock_status === "locked") ? (
              <button
                onClick={() => { setLockAction('unlock'); setLockModal(true) }}
                className="px-3 py-1.5 bg-orange-100 text-orange-600 rounded-xl text-xs font-semibold hover:bg-orange-200 transition-colors"
              >Unlock Device</button>
            ) : (
              <button
                onClick={() => { setLockAction('lock'); setLockModal(true) }}
                className="px-3 py-1.5 bg-red-100 text-red-700 rounded-xl text-xs font-semibold hover:bg-red-200 transition-colors"
              >Lock Device</button>
            )}
          </div>
          <div className="space-y-1.5 text-sm">
            <Row label="Model" value={device.model || device.device_model} />
            {device.serial_number && <Row label="Serial Number" value={device.serial_number} mono />}
            {device.imei && <Row label="IMEI" value={device.imei} mono />}
            <div className="flex justify-between items-center pt-0.5">
              <span className="text-gray-500">Cost (what you paid)</span>
              <button type="button" className="text-xs font-semibold text-orange-700"
                onClick={async () => {
                  const v = window.prompt('What did the company pay for this phone (GH₵)? Leave empty to clear.', device.cost_price ?? '')
                  if (v === null) return
                  try {
                    const r = await api.post('/admin/devices/cost', { device_ids: [device._id], cost: v.trim() === '' ? null : v })
                    toast.success(r.data?.message || 'Saved.')
                    fetchCustomer()
                  } catch (err) { toast.error(err?.response?.data?.message || 'Could not save.') }
                }}>
                {device.cost_price != null ? `GH₵${Number(device.cost_price).toLocaleString()} · Edit` : 'Add cost'}
              </button>
            </div>
            <div className="flex justify-between items-center pt-0.5">
              <span className="text-gray-500">Lock Status</span>
              {(device.agent?.desired_lock_state === 'pending_activation' || device.agent?.applied_state === 'pending') ? (
                <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800">Awaiting activation</span>
              ) : (
                <StatusBadge status={(device.lock_status === "locked") ? 'locked' : 'unlocked'} />
              )}
            </div>
            <PhoneScreenRow agent={device.agent} deviceId={device._id} onChanged={fetchCustomer} />
            <OfflineLockRow agent={device.agent} plan={plan} />
            {!isCollector && plan && ['active', 'defaulted', 'approved', 'pending'].includes(plan.status) && device.agent?.enrolled &&
              (!device.agent?.last_heartbeat || Date.now() - new Date(device.agent.last_heartbeat).getTime() > 2 * 24 * 60 * 60 * 1000) && (
              <p className="text-xs text-blue-900 bg-blue-50 rounded-xl px-3 py-2 mt-1">
                Is the customer's phone on <strong>Awaiting Activation</strong> or not unlocking? The sale may be linked to the wrong phone
                (this one hasn't been seen for a while). Compare the IMEI on the customer's box with the one above; if it's different,
                tap <strong>🔄 Change phone</strong> below and pick the right one.
              </p>
            )}
            <div className="flex justify-between items-center pt-0.5">
              <span className="text-gray-500">Lock Agent</span>
              {device.agent?.enrolled ? (
                <span className="text-xs font-semibold text-green-600">Enrolled</span>
              ) : (
                <span className="text-xs font-semibold text-gray-400">Not enrolled</span>
              )}
            </div>

            {/* Enroll / track the phone. */}
            {!isCollector && <div className="mt-2 flex items-center gap-4">
              <button
                onClick={() => setEnrollOpen(true)}
                className="text-xs font-semibold text-orange-600 hover:text-orange-700"
              >
                {device.agent?.enrolled ? 'View enrollment QR' : '+ Enroll phone (needed to lock this phone)'}
              </button>
              {!device.agent?.enrolled && device.agent?.enrollment_status === 'released' &&
                plan && !['completed', 'closed', 'cancelled'].includes(plan.status) && (
                <button
                  onClick={() => setReleaseModal(true)}
                  className="text-xs font-semibold text-green-700 hover:text-green-800"
                >
                  ✓ Close plan (phone already released)
                </button>
              )}
              {plan && ['pending', 'returned', 'approved', 'active', 'defaulted', 'repossessed'].includes(plan.status) && (
                <button onClick={() => setChangePhoneOpen(true)} className="text-xs font-semibold text-blue-700 hover:text-blue-800">
                  🔄 Change phone
                </button>
              )}
              {device.agent?.enrolled && (
                <button
                  onClick={() => setTrackOpen(true)}
                  className="text-xs font-semibold text-gray-600 hover:text-gray-800"
                >
                  📍 Track phone
                </button>
              )}
              {device.agent?.enrolled && (
                <button
                  onClick={() => setReleaseModal(true)}
                  className="text-xs font-semibold text-green-700 hover:text-green-800"
                >
                  ✓ Release (paid off)
                </button>
              )}
            </div>}
          </div>
        </div>
      )}

      {/* ── PAYMENT PLAN ─────────────────────────────────────── */}
      {plan && (
        <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
          <div className="flex items-center justify-between mb-3">
            <h3 className="text-sm font-bold text-gray-800">Payment Plan</h3>
            <StatusBadge status={plan.status || 'active'} />
          </div>
          <ProgressBar current={plan.payments_made || 0} total={plan.total_payments || 1} height="lg" />
          <p className="text-xs text-gray-500 mt-1 text-right">
            {plan.payments_made || 0} of {plan.total_payments || 0} payments made
          </p>
          {planMoney(plan).partPaid > 0 && ['active', 'defaulted'].includes(plan.status) && (
            <p className="mt-3 text-xs text-amber-900 bg-amber-50 rounded-xl px-3 py-2">
              <strong>Part payment:</strong> GHS {planMoney(plan).partPaid.toLocaleString()} of the GHS {Number(plan.installment_amount).toLocaleString()} installment is paid.
              The customer still owes <strong>GHS {planMoney(plan).partLeft.toLocaleString()}</strong>
              {plan.next_due_date ? <> by <strong>{format(new Date(plan.next_due_date), 'dd MMM yyyy')}</strong></> : ''}, or the phone locks.
            </p>
          )}
          <div className="grid grid-cols-2 gap-x-4 gap-y-3 mt-4 text-sm">
            <InfoCell label="Device Price" value={`GHS ${Number(plan.total_price || plan.device_price || 0).toLocaleString()}`} />
            <InfoCell label="Down Payment" value={`GHS ${Number(plan.down_payment || 0).toLocaleString()}`} />
            <InfoCell label="Installment" value={`GHS ${Number(plan.installment_amount || 0).toLocaleString()}`} />
            <InfoCell label="Frequency" value={<span className="capitalize">{plan.payment_frequency || plan.frequency || 'N/A'}</span>} />
            <InfoCell label="Amount Paid" value={
              <span>GHS {planMoney(plan).totalPaid.toLocaleString()}
                <span className="block text-[11px] font-normal text-gray-400">
                  deposit {planMoney(plan).deposit.toLocaleString()} + installments {planMoney(plan).onBalance.toLocaleString()}
                </span>
              </span>
            } />
            <InfoCell label="Remaining" value={`GHS ${Number(plan.remaining_balance || 0).toLocaleString()}`} valueClass="text-red-600" />
            {(plan.penalty_balance || 0) > 0 && (
              <InfoCell label="Late fees owed" value={`GHS ${Number(plan.penalty_balance).toLocaleString()}`} valueClass="text-red-600" />
            )}
            {plan.start_date && (
              <InfoCell label="Start Date" value={format(new Date(plan.start_date), 'dd MMM yyyy')} />
            )}
            {plan.next_due_date && (
              <InfoCell label="Next Due" value={format(new Date(plan.next_due_date), 'dd MMM yyyy')} />
            )}
          </div>
          {!isCollector && ['pending', 'returned', 'approved', 'active', 'defaulted'].includes(plan.status) && (
            <button type="button" onClick={() => setPriceOpen(true)}
              className="mt-4 px-3 py-2 text-xs font-bold rounded-xl border border-gray-200 text-gray-700 hover:bg-gray-50">
              ✏️ Change price
            </button>
          )}
        </div>
      )}
      {priceOpen && plan && (
        <ChangePriceModal plan={plan} onClose={() => setPriceOpen(false)} onDone={() => { setPriceOpen(false); fetchCustomer() }} />
      )}

      {/* Collector: payments and reminders only */}
      {isCollector && (
        <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
          <h3 className="text-sm font-bold text-gray-800 mb-3">Payments</h3>
          <div className="space-y-2">
            {plan && ['active', 'defaulted'].includes(plan.status) && (plan.remaining_balance || 0) > 0 && (
              <>
                <button onClick={() => openPayPage(navigate, id, `/admin/customers/${id}`)}
                  className="w-full py-3 px-4 rounded-xl bg-orange-600 text-white font-bold text-sm">Pay now (MoMo / Card)</button>
                <PayLinkButton customerId={id} customerName={customer?.full_name} customerPhone={customer?.phone} base="/admin" />
                <button onClick={() => { setPayAmount(''); setPayOpen(true) }}
                  className="w-full py-3 px-4 rounded-xl bg-green-600 text-white font-semibold text-sm">Record cash / other payment</button>
                <button onClick={handleSendReminder} disabled={reminderLoading}
                  className="w-full py-3 px-4 rounded-xl border-2 border-blue-200 text-blue-700 font-semibold text-sm disabled:opacity-60">
                  {reminderLoading ? 'Sending…' : 'Send Payment Reminder'}
                </button>
              </>
            )}
            <button onClick={handleDownloadReceipt}
              className="w-full py-3 px-4 rounded-xl border-2 border-orange-200 text-orange-600 font-semibold text-sm">Download PDF Receipt</button>
          </div>
        </div>
      )}

      {!isCollector && (<>
      {/* ── ADMIN ACTIONS ────────────────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
        <h3 className="text-sm font-bold text-gray-800 mb-3">Admin Actions</h3>
        <div className="space-y-2">
          <button
            onClick={() => setResetModal(true)}
            className="w-full py-3 px-4 rounded-xl border-2 border-orange-200 text-orange-700 font-semibold text-sm
                       hover:bg-orange-50 transition-colors flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
            </svg>
            Reset Customer Password
          </button>
          {plan && ['active', 'defaulted'].includes(plan.status) && (
            <button
              onClick={handleSendReminder}
              disabled={reminderLoading}
              className="w-full py-3 px-4 rounded-xl border-2 border-blue-200 text-blue-700 font-semibold text-sm
                         hover:bg-blue-50 transition-colors flex items-center gap-2 disabled:opacity-50"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
              </svg>
              {reminderLoading ? 'Sending…' : 'Send Payment Reminder'}
            </button>
          )}
          {plan && ['active', 'defaulted'].includes(plan.status) && (plan.remaining_balance || 0) > 0 && (
            <button
              onClick={() => openPayPage(navigate, id, `/admin/customers/${id}`)}
              className="w-full py-3 px-4 rounded-xl bg-orange-600 text-white font-bold text-sm
                         hover:bg-orange-500 transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
              </svg>
              Pay now (MoMo / Card)
            </button>
          )}
          {plan && ['active', 'defaulted'].includes(plan.status) && (
            <PayLinkButton customerId={id} customerName={customer?.full_name} customerPhone={customer?.phone} base="/admin" />
          )}
          {plan && ['active', 'defaulted'].includes(plan.status) && (plan.remaining_balance || 0) > 0 && (
            <button
              onClick={() => { setPayAmount(''); setPayOpen(true) }}
              className="w-full py-3 px-4 rounded-xl bg-green-600 text-white font-semibold text-sm
                         hover:bg-green-700 transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Record cash / other payment
            </button>
          )}
          {plan && ['active', 'defaulted'].includes(plan.status) && (plan.penalty_balance || 0) > 0 && (
            <button
              onClick={() => setAdjust({ type: 'waive' })}
              className="w-full py-3 px-4 rounded-xl border-2 border-amber-200 text-amber-800 font-semibold text-sm hover:bg-amber-50 transition-colors flex items-center gap-2"
            >
              ✂️ Waive late fees (GHS {Number(plan.penalty_balance).toLocaleString()} owed)
            </button>
          )}
          <button
            onClick={async () => {
              const reason = window.prompt(`Add ${customer?.full_name || 'this customer'} to the do-not-sell list? Reason (e.g. stopped paying, phone not recovered):`)
              if (reason === null) return
              const guarantorToo = customer?.guarantor?.ghana_card_id
                ? window.confirm('Add the guarantor too? (OK = yes, Cancel = only the customer)') : false
              try {
                const r = await api.post(`/admin/customers/${id}/blacklist`, { reason, guarantor_too: guarantorToo })
                toast.success(r.data?.message || 'Added.', { duration: 7000 })
              } catch (err) { toast.error(err?.response?.data?.message || 'Could not add.') }
            }}
            className="w-full py-3 px-4 rounded-xl border-2 border-gray-300 text-gray-800 font-semibold text-sm hover:bg-gray-50 transition-colors flex items-center gap-2"
          >
            ⛔ Add to do-not-sell list
          </button>
          {plan && ['active', 'defaulted'].includes(plan.status) && (
            <button
              onClick={() => setAdjust({ type: 'days' })}
              className="w-full py-3 px-4 rounded-xl border-2 border-blue-200 text-blue-700 font-semibold text-sm hover:bg-blue-50 transition-colors flex items-center gap-2"
            >
              📅 Give extra days
            </button>
          )}
          {plan && ['active', 'defaulted', 'repossessed'].includes(plan.status) && (
            <button
              onClick={() => { setRefundReason(''); setRefundRemove(true); setRefundOpen(true) }}
              className="w-full py-3 px-4 rounded-xl border-2 border-red-300 bg-red-50 text-red-700 font-semibold text-sm hover:bg-red-100 transition-colors flex items-center gap-2"
            >
              ↩️ Refund &amp; take back (undo this sale)
            </button>
          )}
          {plan && ['active', 'defaulted'].includes(plan.status) && (
            <button
              onClick={() => setRepossessModal(true)}
              className="w-full py-3 px-4 rounded-xl border-2 border-red-200 text-red-700 font-semibold text-sm
                         hover:bg-red-50 transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 15v-1a4 4 0 00-4-4H8m0 0l3 3m-3-3l3-3m9 3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Repossess Device
            </button>
          )}
          {plan?.status === 'repossessed' && (
            <button
              onClick={() => setReturnModal(true)}
              className="w-full py-3 px-4 rounded-xl border-2 border-green-200 text-green-700 font-semibold text-sm
                         hover:bg-green-50 transition-colors flex items-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Return Phone to Stock
            </button>
          )}
          <button
            onClick={handleDownloadFile}
            disabled={fileLoading}
            className="w-full py-3 px-4 rounded-xl border-2 border-orange-300 bg-orange-50 text-orange-700 font-semibold text-sm
                       hover:bg-orange-100 transition-colors flex items-center gap-2 disabled:opacity-60"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            {fileLoading ? 'Making the PDF…' : 'Download Customer File (PDF)'}
          </button>
          <DownloadPdfButton url={`/admin/customers/${id}/statement`} filename={`statement-${(customer?.full_name || 'customer').replace(/\s+/g, '-')}.pdf`}
            label="🧾 Customer statement (PDF)" busyLabel="Making the statement…"
            className="w-full py-3 px-4 rounded-xl border-2 border-orange-200 text-orange-700 font-semibold text-sm hover:bg-orange-50 transition-colors flex items-center gap-2" />
          <button
            onClick={handleDownloadReceipt}
            className="w-full py-3 px-4 rounded-xl border-2 border-orange-200 text-orange-600 font-semibold text-sm
                       hover:bg-orange-50 transition-colors flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
            </svg>
            Download PDF Receipt
          </button>
          <button
            onClick={() => setDeleteModal(true)}
            className="w-full py-3 px-4 rounded-xl border-2 border-red-200 text-red-600 font-semibold text-sm
                       hover:bg-red-50 transition-colors flex items-center gap-2"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
            Delete Customer
          </button>
        </div>
      </div>

      </>)}

      <NotesCard customerId={id} base="/admin" />
      <TimelineCard customerId={id} base="/admin" />

      {/* ── PAYMENT HISTORY ──────────────────────────────────── */}
      <div className="bg-white rounded-2xl shadow-card p-4">
        <h3 className="text-sm font-bold text-gray-800 mb-3">
          Payment History
          {transactions.length > 0 && (
            <span className="ml-2 text-xs font-normal text-gray-400">({transactions.length} records)</span>
          )}
        </h3>
        {transactions.length === 0 ? (
          <p className="text-sm text-gray-400 text-center py-6">No payments yet</p>
        ) : (
          <div className="space-y-3">
            {transactions.map((tx) => (
              <div key={tx._id || tx.id} className={`p-3 rounded-xl ${tx.voided ? 'bg-red-50/60' : 'bg-gray-50'}`}>
                <div className="flex items-center justify-between mb-1">
                  <p className={`text-sm font-bold ${tx.voided ? 'text-gray-400 line-through' : 'text-gray-900'}`}>
                    GHS {Number(tx.amount).toLocaleString()}
                  </p>
                  {tx.voided
                    ? <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-red-100 text-red-700">Cancelled</span>
                    : <StatusBadge status={tx.status || 'paid'} />}
                </div>
                {tx.voided && (
                  <p className="text-xs text-red-700 mb-1">
                    Cancelled {tx.voided_at ? format(new Date(tx.voided_at), 'dd MMM yyyy, HH:mm') : ''}
                    {tx.voided_by?.name ? ` by ${tx.voided_by.name}` : ''}: {tx.void_reason}
                  </p>
                )}
                <div className="text-xs text-gray-500 space-y-0.5">
                  <p>
                    {tx.payment_date || tx.created_at
                      ? format(new Date(tx.payment_date || tx.created_at), 'dd MMM yyyy, HH:mm')
                      : ''}
                    {' · '}
                    <span>{paymentMethodLabel(tx.payment_method || tx.method)}</span>
                  </p>
                  {tx.paystack_reference && (
                    <p className="font-mono">Ref: {tx.paystack_reference}</p>
                  )}
                  {tx.paid_by?.name && (
                    <p>Collected by: <span className="font-semibold text-gray-700">{tx.paid_by.name}</span></p>
                  )}
                  {tx.notes && <p className="italic">"{tx.notes}"</p>}
                </div>
                {!isCollector && !tx.voided && !/deposit/i.test(tx.notes || '') && tx.kind !== 'deposit' && plan && ['active', 'defaulted'].includes(plan.status) && (
                  <button type="button" onClick={() => setAdjust({ type: 'void', payment: tx })}
                    className="mt-2 text-xs font-semibold text-red-600 hover:text-red-700">Cancel this payment</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {adjust && plan && (
        <AdjustPlanModal adjust={adjust} plan={plan} onClose={() => setAdjust(null)}
          onDone={() => { setAdjust(null); fetchCustomer() }} />
      )}

      {/* Lock/Unlock Modal */}
      <LockDeviceModal
        isOpen={lockModal}
        onClose={() => setLockModal(false)}
        onConfirm={handleLockToggle}
        action={lockAction}
        customer={customer}
        device={device}
        settings={settings}
        loading={lockLoading}
      />

      <EnrollDeviceModal
        isOpen={enrollOpen}
        deviceId={device?._id || device}
        deviceLabel={device ? `${customer?.full_name} · ${device.model || device.device_model || 'Device'}` : ''}
        onClose={() => { setEnrollOpen(false); fetchCustomer() }}
      />

      <LocationModal
        isOpen={trackOpen}
        deviceId={device?._id || device}
        deviceLabel={device ? `${customer?.full_name} · ${device.model || device.device_model || 'Device'}` : ''}
        onClose={() => setTrackOpen(false)}
      />

      <ConfirmModal
        isOpen={releaseModal}
        onClose={() => setReleaseModal(false)}
        onConfirm={handleRelease}
        title="Release phone to customer"
        message={`Release ${customer?.full_name}'s ${device?.model || 'phone'}? This removes the lock and management permanently — the phone becomes fully theirs (factory reset re-enabled) — and CLOSES the plan: reminders and auto-lock stop${(plan?.remaining_balance || 0) > 0 ? `, and the unpaid GHS ${Number(plan.remaining_balance).toLocaleString()} is written off` : ''}.`}
        confirmText="Release phone"
        confirmVariant="primary"
        loading={releaseLoading}
      />

      {/* Delete Customer Modal */}
      <ConfirmModal
        isOpen={deleteModal}
        onClose={() => !deleteLoading && setDeleteModal(false)}
        onConfirm={handleDelete}
        title="Delete this customer?"
        message={`${customer?.full_name} will be removed from all lists and can no longer log in. Any open plan is cancelled${['active', 'defaulted', 'repossessed'].includes(plan?.status) && (plan?.remaining_balance || 0) > 0 ? ` (unpaid GHS ${Number(plan.remaining_balance).toLocaleString()} written off)` : ''}${device?.agent?.enrolled ? ', and their phone goes back to stock showing "Awaiting Activation" — only do this if you have the phone back or it was a test' : ''}. This is kept in the audit log.`}
        confirmText={deleteLoading ? 'Deleting…' : 'Delete customer'}
        confirmVariant="danger"
        loading={deleteLoading}
      />

      {/* Reset Password Modal */}
      <ConfirmModal
        isOpen={resetModal}
        onClose={() => setResetModal(false)}
        onConfirm={handleResetPassword}
        title="Reset Password"
        message={`Reset password for ${customer.full_name}? A new password will be generated, shown to you, and texted to the customer.`}
        confirmText="Reset Password"
        confirmVariant="primary"
        loading={resetLoading}
      />

      {/* Repossess Device Modal */}
      <ConfirmModal
        isOpen={repossessModal}
        onClose={() => setRepossessModal(false)}
        onConfirm={handleRepossess}
        title="Repossess Device"
        message={`Lock ${device?.model || 'this phone'} and mark the plan repossessed? The phone stays locked (pressuring the customer to surrender it). Once you physically recover it, use "Return Phone to Stock" to resell it.`}
        confirmText="Repossess"
        confirmVariant="danger"
        loading={repossessLoading}
      />

      {/* Return to Stock Modal */}
      <ConfirmModal
        isOpen={returnModal}
        onClose={() => setReturnModal(false)}
        onConfirm={handleReturnToStock}
        title="Return Phone to Stock"
        message={`Put ${device?.model || 'this phone'} back into your enrolled-stock pool so it can be sold again? This clears the customer link and unlocks it. Do this only after you have physically recovered the phone.`}
        confirmText="Return to Stock"
        loading={returnLoading}
      />

      {refundOpen && plan && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4" onClick={() => !refundSaving && setRefundOpen(false)}>
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-gray-900">Refund &amp; take back</h3>
            <p className="text-sm text-gray-600 mt-2">
              Use this when {customer?.full_name?.split(' ')[0] || 'the customer'} gives the phone back and you give back their money. It undoes the whole sale:
            </p>
            <ul className="text-sm text-gray-700 mt-2 space-y-1 list-disc pl-5">
              <li>All their payments (GHS {planMoney(plan).totalPaid.toLocaleString()}, deposit included) are taken off your totals, reports, cash-up and commissions.</li>
              <li>The sale is cancelled: no more reminders, late fees or locks.</li>
              <li>{device?.model || 'The phone'} goes back to stock and shows "Awaiting Activation" until you sell it again.</li>
            </ul>
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3 mt-3">
              Give the money back yourself (cash or MoMo). Money paid through Paystack can be refunded from your Paystack dashboard.
              Only do this once you have the phone in your hands.
            </p>
            <label className="block text-sm font-bold text-gray-800 mt-4 mb-1">Reason</label>
            <input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} maxLength={200}
              placeholder="e.g. Customer returned the phone, money refunded"
              className="w-full px-3 py-3 border border-gray-300 rounded-xl text-sm" />
            <label className="flex items-start gap-2 mt-3 text-sm text-gray-800">
              <input type="checkbox" checked={refundRemove} onChange={(e) => setRefundRemove(e.target.checked)} className="mt-0.5 w-4 h-4" />
              Also remove {customer?.full_name || 'the customer'} from my customer list (they can't log in any more)
            </label>
            <div className="grid grid-cols-2 gap-2 mt-5">
              <button type="button" onClick={() => setRefundOpen(false)} disabled={refundSaving}
                className="py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Cancel</button>
              <button type="button" onClick={handleRefundSale} disabled={refundSaving}
                className="py-3 rounded-xl bg-red-600 text-white font-bold text-sm disabled:opacity-60">
                {refundSaving ? 'Working…' : 'Refund & take back'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editOpen && (
        <EditCustomerModal customer={customer} onClose={() => setEditOpen(false)} onSaved={fetchCustomer} />
      )}

      {changePhoneOpen && device && (
        <ChangePhoneModal customerId={id} current={device} onClose={() => setChangePhoneOpen(false)} onDone={fetchCustomer} />
      )}

      {/* Image Viewer */}
      {payOpen && plan && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-4" onClick={() => !paySaving && setPayOpen(false)}>
          <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-black text-gray-900">Record a payment</h3>
            <p className="text-sm text-gray-500 mt-1">
              Money {customer?.full_name?.split(' ')[0]} paid outside the Pay-now link. It's applied like any payment: late fees first, then
              installments; the phone unlocks once they're up to date.
            </p>
            <p className="text-sm text-gray-700 mt-3">
              Owes: <span className="font-bold">GHS {Number(plan.remaining_balance || 0).toLocaleString()}</span>
              {(plan.penalty_balance || 0) > 0 && <> + <span className="font-bold text-red-600">GHS {Number(plan.penalty_balance).toLocaleString()} late fees</span></>}
              {' '}· installment GHS {Number(plan.installment_amount || 0).toLocaleString()}
            </p>

            <label className="block text-sm font-semibold text-gray-700 mt-4">Amount received (GHS)</label>
            <input type="number" inputMode="decimal" min="1" value={payAmount} onChange={(e) => setPayAmount(e.target.value)}
              placeholder={String(plan.installment_amount || '')}
              className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-lg focus:border-orange-500 outline-none" />

            <label className="block text-sm font-semibold text-gray-700 mt-4">How they paid</label>
            <div className="mt-1 grid grid-cols-3 gap-2">
              {[['manual_cash', 'Cash'], ['manual_momo', 'MoMo to us'], ['manual_bank', 'Bank']].map(([v, l]) => (
                <button key={v} type="button" onClick={() => setPayMethod(v)}
                  className={`py-2.5 rounded-xl border-2 text-sm font-semibold ${payMethod === v ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-gray-200 text-gray-600'}`}>
                  {l}
                </button>
              ))}
            </div>

            <label className="block text-sm font-semibold text-gray-700 mt-4">Note (optional)</label>
            <input type="text" value={payNote} onChange={(e) => setPayNote(e.target.value)} maxLength={200}
              placeholder="e.g. MoMo ref 1234567, paid at office"
              className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:border-orange-500 outline-none" />

            <button onClick={recordPayment} disabled={paySaving}
              className="mt-5 w-full py-3.5 rounded-2xl bg-green-600 hover:bg-green-700 text-white font-bold disabled:opacity-60">
              {paySaving ? 'Recording…' : `Record ${Number(payAmount) > 0 ? `GHS ${Number(payAmount).toLocaleString()}` : 'payment'}`}
            </button>
            <button onClick={() => setPayOpen(false)} disabled={paySaving}
              className="mt-2 w-full py-3 rounded-2xl border border-gray-200 text-gray-700 font-semibold">
              Cancel
            </button>
            <p className="mt-3 text-xs text-gray-500">Only record money you have actually received. It's logged with your name.</p>
          </div>
        </div>
      )}

      {imageModal && (
        <div
          className="fixed inset-0 z-50 bg-black bg-opacity-90 flex items-center justify-center p-4"
          onClick={() => setImageModal(null)}
        >
          <img
            src={imageModal}
            alt="Full view"
            className="max-w-full max-h-full object-contain rounded-xl"
            onClick={(e) => e.stopPropagation()}
          />
          <button
            onClick={() => setImageModal(null)}
            className="absolute top-4 right-4 w-10 h-10 bg-white bg-opacity-20 rounded-full flex items-center justify-center text-white hover:bg-opacity-30"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}
    </div>
  )
}

// ── Sub-components ────────────────────────────────────────────────────────────

function Section({ title, action, children }) {
  return (
    <div className="bg-white rounded-2xl shadow-card p-4 mb-4">
      <div className="flex items-center justify-between gap-3 mb-3">
        <h3 className="text-sm font-bold text-gray-800">{title}</h3>
        {action || null}
      </div>
      <div className="space-y-1.5 text-sm">{children}</div>
    </div>
  )
}

function Row({ label, value, mono, truncate }) {
  if (!value && value !== 0) return null
  return (
    <div className="flex justify-between items-start gap-3">
      <span className="text-gray-500 flex-shrink-0">{label}</span>
      <span className={`font-semibold text-gray-800 text-right ${mono ? 'font-mono text-xs' : ''} ${truncate ? 'truncate max-w-[180px]' : ''}`}>
        {value}
      </span>
    </div>
  )
}

function InfoCell({ label, value, valueClass = 'text-gray-800' }) {
  return (
    <div>
      <p className="text-xs text-gray-500">{label}</p>
      <p className={`font-bold ${valueClass}`}>{value}</p>
    </div>
  )
}

function PhotoEmpty({ label }) {
  return (
    <div className="relative rounded-2xl overflow-hidden bg-gray-50 aspect-[4/3] w-full border-2 border-dashed border-gray-200 flex flex-col items-center justify-center gap-1">
      <svg className="w-7 h-7 text-gray-300" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
      </svg>
      <p className="text-gray-400 text-xs font-medium text-center px-2 leading-tight">{label}</p>
      <p className="text-gray-300 text-[10px]">Not captured</p>
    </div>
  )
}

function LockDeviceModal({ isOpen, onClose, onConfirm, action, customer, device, settings, loading }) {
  if (!isOpen) return null

  const isLocking = action === 'lock'

  return (
    <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white w-full max-w-md rounded-3xl overflow-hidden shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className={`px-5 pt-6 pb-4 ${isLocking ? 'bg-red-50' : 'bg-orange-50'}`}>
          <div className={`w-12 h-12 rounded-2xl flex items-center justify-center mb-3 ${isLocking ? 'bg-red-100' : 'bg-orange-100'}`}>
            <svg className={`w-6 h-6 ${isLocking ? 'text-red-600' : 'text-orange-500'}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
              {isLocking
                ? <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                : <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 11V7a4 4 0 118 0m-4 8v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2z" />
              }
            </svg>
          </div>
          <h2 className="text-lg font-black text-gray-900">{isLocking ? 'Lock Device' : 'Unlock Device'}</h2>
          <p className="text-sm text-gray-500 mt-1">
            {isLocking
              ? `Mark ${customer?.full_name}'s ${device?.model || 'device'} as locked. The customer will be notified by SMS, WhatsApp and email.`
              : `Restore access to ${customer?.full_name}'s ${device?.model || 'device'}.`
            }
          </p>
        </div>

        <div className="px-5 py-4 space-y-4">
          {/* How the Android agent lock works — only when locking */}
          {isLocking && (
            <div className="bg-orange-50 border border-orange-200 rounded-2xl p-4">
              <p className="text-xs font-bold text-orange-700 uppercase tracking-wide mb-2">Automatic lock</p>
              <p className="text-sm text-orange-900 leading-relaxed">
                This sends a lock command to the phone’s Dan & Dor Solar agent. The phone shows a
                full-screen lock the customer can’t dismiss. It applies <span className="font-semibold">instantly if the
                phone is online</span>, otherwise the next time it connects (usually within ~15 minutes).
              </p>
              <p className="text-xs text-orange-700/80 mt-2">
                The phone must already be enrolled (factory reset → scan the enrollment QR at sale).
              </p>
            </div>
          )}

          {/* Action buttons */}
          <div className="flex gap-3">
            <button
              onClick={onClose}
              disabled={loading}
              className="flex-1 py-3.5 border-2 border-gray-200 text-gray-700 font-bold rounded-2xl hover:bg-gray-50 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              onClick={onConfirm}
              disabled={loading}
              className={`flex-1 py-3.5 font-bold rounded-2xl transition-all active:scale-95 disabled:opacity-50 flex items-center justify-center gap-2
                ${isLocking ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-orange-500 hover:bg-orange-600 text-white'}`}
            >
              {loading ? <LoadingSpinner size="sm" color="white" /> : null}
              {isLocking ? 'Lock Device' : 'Unlock Device'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function PhotoThumb({ label, src, onView }) {
  return (
    <button
      onClick={onView}
      className="relative rounded-2xl overflow-hidden bg-gray-100 aspect-[4/3] w-full group"
    >
      <img
        src={src}
        alt={label}
        className="w-full h-full object-cover"
        onError={(e) => { e.target.style.display = 'none' }}
      />
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-2 py-1.5">
        <p className="text-white text-xs font-semibold leading-tight">{label}</p>
      </div>
      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/10 transition-colors flex items-center justify-center">
        <svg className="w-8 h-8 text-white opacity-0 group-hover:opacity-100 transition-opacity drop-shadow" fill="none" viewBox="0 0 24 24" stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114zM10 7v3m0 0v3m0-3h3m-3 0H7" />
        </svg>
      </div>
    </button>
  )
}

// What the phone itself reported showing at its last check-in, and whether a
// change (activation, unlock, lock) is still on its way to the phone.
const SCREEN_NAMES = {
  pending: 'Awaiting Activation page',
  locked: 'Lock screen',
  unlocked: 'Unlocked (normal use)',
  released: 'Released to customer',
  release_pending: 'Releasing…',
}
const WANT_TO_SCREEN = { pending_activation: 'pending', locked: 'locked', unlocked: 'unlocked', released: 'released' }

function ago(date) {
  if (!date) return 'never'
  const mins = Math.round((Date.now() - new Date(date).getTime()) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const h = Math.round(mins / 60)
  if (h < 48) return `${h} h ago`
  return `${Math.round(h / 24)} days ago`
}

function PhoneScreenRow({ agent, deviceId, onChanged }) {
  const [busy, setBusy] = React.useState(false)
  if (!agent?.enrolled) return null
  // Online, but its check-ins are refused (key mismatch) since its last good one.
  const rejected = agent.rejected_at && (!agent.last_heartbeat || new Date(agent.rejected_at) > new Date(agent.last_heartbeat))
  const reconnectPending = agent.rekey_until && new Date(agent.rekey_until) > new Date()
  const reconnect = async () => {
    setBusy(true)
    try {
      const res = await api.post(`/admin/devices/${deviceId}/reconnect`)
      toast.success(res.data?.message || 'Done.', { duration: 8000 })
      onChanged && onChanged()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not reconnect the phone.')
    } finally {
      setBusy(false)
    }
  }
  const shown = agent.applied_state
  const wanted = WANT_TO_SCREEN[agent.desired_lock_state] || null
  const waiting = shown && wanted && shown !== wanted && !(wanted === 'released' && shown === 'release_pending')
  // Not heard from the phone for over 30 minutes: recent changes haven't reached it.
  const stale = !agent.last_heartbeat || Date.now() - new Date(agent.last_heartbeat).getTime() > 30 * 60 * 1000
  return (
    <>
      <div className="flex justify-between items-center pt-0.5">
        <span className="text-gray-500">Phone shows</span>
        <span className="text-xs font-semibold text-gray-800 text-right">
          {shown ? SCREEN_NAMES[shown] || shown : 'Not reported yet (old app)'}
          <span className="block text-[11px] font-normal text-gray-400">last check-in {ago(agent.last_heartbeat)}</span>
        </span>
      </div>
      {rejected && (
        <div className="text-xs text-red-800 bg-red-50 rounded-xl px-3 py-2 mt-1">
          <p>
            This phone <strong>is online</strong> (last tried {ago(agent.rejected_at)}) but the server can't verify it,
            so it isn't receiving changes. Tap <strong>Reconnect phone</strong> to fix it.
          </p>
          {reconnectPending ? (
            <p className="mt-2 font-semibold text-amber-800">Reconnect requested — waiting for the phone's next check-in (tap Check on the phone to speed it up).</p>
          ) : (
            <button type="button" onClick={reconnect} disabled={busy}
              className="mt-2 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-red-600 hover:bg-red-500 disabled:opacity-60">
              {busy ? 'Working…' : 'Reconnect phone'}
            </button>
          )}
        </div>
      )}
      {stale && !rejected && (
        <p className="text-xs text-red-800 bg-red-50 rounded-xl px-3 py-2 mt-1">
          This phone has not checked in since <strong>{ago(agent.last_heartbeat)}</strong>, so it hasn't received recent
          changes (activation, unlock, lock). It needs internet: office Wi-Fi, a SIM with data, or a hotspot. On app 1.137+
          the customer can tap <strong>Connect to Wi-Fi / data</strong> on the phone's screen.
        </p>
      )}
      {!stale && waiting && (
        <p className="text-xs text-amber-800 bg-amber-50 rounded-xl px-3 py-2 mt-1">
          Waiting for the phone to pick up the change to <strong>{SCREEN_NAMES[wanted]}</strong>. It needs internet.
          On the phone, tap <strong>Check status</strong> (or <strong>Check for payment</strong>), or wait a minute or two.
        </p>
      )}
    </>
  )
}

/**
 * When the phone locks itself with no internet: the time the server set (the
 * next due date, or 7 days after a manual unlock), and whether the phone
 * itself has that time saved (it reports it on each check-in, app 1.147+).
 */
function OfflineLockRow({ agent, plan }) {
  if (!agent?.enrolled) return null
  const fmt = (d) => format(new Date(d), 'dd MMM yyyy, HH:mm')
  const server = agent.paid_until ? new Date(agent.paid_until) : null
  const st = agent.status || {}
  const phoneVal = st.phone_paid_until ? new Date(st.phone_paid_until) : null
  const released = ['released', 'release_pending'].includes(agent.desired_lock_state)
  const deadman = agent.last_heartbeat ? new Date(new Date(agent.last_heartbeat).getTime() + 7 * 24 * 60 * 60 * 1000) : null
  const due = plan?.next_due_date ? new Date(plan.next_due_date) : null
  // Later than the due date by more than half a day: a manual unlock's 7-day window.
  const manual = server && due && server.getTime() - due.getTime() > 12 * 60 * 60 * 1000
  const passed = server && server.getTime() < Date.now()
  const locked = agent.applied_state === 'locked'

  let phoneLine = null
  if (!released && server) {
    if (!phoneVal) {
      phoneLine = <p className="text-[11px] text-gray-500">The phone hasn't reported its saved time yet (it does from lock app 1.147, which it installs by itself).</p>
    } else if (phoneVal.getTime() === 0) {
      phoneLine = <p className="text-[11px] text-red-700">⚠ At its last check-in ({ago(st.at)}) the phone had <strong>no lock time saved</strong>, so it can't lock itself offline. It gets this one at its next check-in, which needs internet.</p>
    } else if (Math.abs(phoneVal.getTime() - server.getTime()) < 60 * 1000) {
      phoneLine = <p className="text-[11px] text-green-700">✓ The phone has this time saved (checked {ago(st.at)}).</p>
    } else {
      phoneLine = <p className="text-[11px] text-amber-700">At its last check-in ({ago(st.at)}) the phone had <strong>{fmt(phoneVal)}</strong>. It gets the time above at its next check-in, which needs internet.</p>
    }
  }

  return (
    <div className="pt-1">
      <div className="flex justify-between items-start gap-3">
        <span className="text-gray-500">Locks itself offline</span>
        <span className="text-xs font-semibold text-gray-800 text-right">
          {released ? 'Never (released to the customer)' : server ? fmt(server) : 'No time set'}
          {!released && server && passed && !locked && <span className="block text-[11px] font-normal text-red-600">Time has passed: the phone should lock as soon as it notices.</span>}
          {!released && !server && <span className="block text-[11px] font-normal text-gray-500">Set when the plan is activated or a payment comes in.</span>}
        </span>
      </div>
      {!released && manual && (
        <p className="text-[11px] text-gray-500">Later than the due date ({fmt(due)}) because the phone was <strong>unlocked by hand</strong>: that gives 7 days.</p>
      )}
      {phoneLine}
      {!released && server && deadman && (
        <p className="text-[11px] text-gray-500">Also locks if it stays without internet until {fmt(deadman)} (7 days after its last check-in).</p>
      )}
    </div>
  )
}

/** Cancel a payment, waive late fees, or give extra days (admin). */
function AdjustPlanModal({ adjust, plan, onClose, onDone }) {
  const [reason, setReason] = React.useState('')
  const [amount, setAmount] = React.useState(adjust.type === 'waive' ? String(plan.penalty_balance || '') : '')
  const [days, setDays] = React.useState('3')
  const [busy, setBusy] = React.useState(false)
  const t = adjust.type
  const title = t === 'void' ? 'Cancel this payment?' : t === 'waive' ? 'Waive late fees' : 'Give extra days'
  const submit = async () => {
    if (t === 'void' && reason.trim().length < 3) { toast.error('Give a reason.'); return }
    setBusy(true)
    try {
      const res = t === 'void'
        ? await api.post(`/admin/payments/${adjust.payment._id}/void`, { reason })
        : t === 'waive'
          ? await api.post(`/admin/plans/${plan._id}/waive-late-fees`, { amount, reason })
          : await api.post(`/admin/plans/${plan._id}/extra-days`, { days, reason })
      toast.success(res.data?.message || 'Done.', { duration: 9000 })
      onDone()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center px-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-md bg-white rounded-3xl p-6 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <p className="text-lg font-black text-gray-900">{title}</p>
        {t === 'void' && (
          <p className="mt-2 text-sm text-gray-600">
            GHS {Number(adjust.payment.amount).toLocaleString()} ({adjust.payment.payment_method === 'paystack' ? 'Paystack' : 'recorded by hand'}) will be removed from
            this customer's payments and put back on their balance. If that means they're behind, the phone locks. It stays in the
            history marked "Cancelled".
            {adjust.payment.payment_method === 'paystack' && <span className="block mt-1 text-amber-700">This doesn't refund the money — do that in your Paystack dashboard if needed.</span>}
          </p>
        )}
        {t === 'waive' && (
          <div className="mt-3">
            <label className="text-sm font-semibold text-gray-700">Amount to waive (GHS) — owed: {Number(plan.penalty_balance).toLocaleString()}</label>
            <input type="number" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)}
              className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-orange-500 outline-none" />
          </div>
        )}
        {t === 'days' && (
          <div className="mt-3">
            <label className="text-sm font-semibold text-gray-700">How many extra days? (moves the next payment and all later ones)</label>
            <input type="number" inputMode="numeric" min="1" max="60" value={days} onChange={(e) => setDays(e.target.value)}
              className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-orange-500 outline-none" />
            {plan.next_due_date && Number(days) > 0 && (
              <p className="mt-1 text-xs text-gray-500">
                New due date: {format(new Date(new Date(plan.next_due_date).getTime() + Number(days) * 86400000), 'dd MMM yyyy')}
              </p>
            )}
          </div>
        )}
        <div className="mt-3">
          <label className="text-sm font-semibold text-gray-700">Reason {t === 'void' ? '(required)' : '(optional)'}</label>
          <input type="text" value={reason} onChange={(e) => setReason(e.target.value)}
            placeholder={t === 'void' ? 'e.g. Recorded twice' : 'e.g. Customer in hospital'}
            className="mt-1 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl focus:border-orange-500 outline-none" />
        </div>
        <button type="button" onClick={submit} disabled={busy}
          className={`mt-5 w-full py-3 rounded-2xl text-white font-bold disabled:opacity-60 ${t === 'void' ? 'bg-red-600' : 'bg-orange-600'}`}>
          {busy ? 'Saving…' : t === 'void' ? 'Cancel payment' : t === 'waive' ? 'Waive' : 'Give extra days'}
        </button>
        <button type="button" onClick={onClose} disabled={busy}
          className="mt-2 w-full py-3 rounded-2xl border border-gray-200 text-gray-700 font-semibold">Close</button>
      </div>
    </div>
  )
}

