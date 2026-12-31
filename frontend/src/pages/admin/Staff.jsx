import React, { useState, useEffect, useCallback } from 'react'
import api from '../../api/axios'
import LoadingSpinner from '../../components/LoadingSpinner'
import ConfirmModal from '../../components/ConfirmModal'
import CameraCapture from '../../components/CameraCapture'
import StaffApplications from './StaffApplications'
import toast from 'react-hot-toast'

const PERIODS = [
  { value: 'week', label: 'This Week' },
  { value: 'month', label: 'This Month' },
  { value: 'all', label: 'All Time' },
]

export default function AdminStaff() {
  const [tab, setTab] = useState(() => (new URLSearchParams(window.location.search).get('tab') === 'applications' ? 'applications' : 'team'))
  const [waitingApps, setWaitingApps] = useState(0)
  const [staff, setStaff] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAddModal, setShowAddModal] = useState(false)
  const [addLoading, setAddLoading] = useState(false)
  const [deleteModal, setDeleteModal] = useState(null)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [payoutFor, setPayoutFor] = useState(null) // DSR whose payout details are being edited
  const [idFor, setIdFor] = useState(null) // staff whose Ghana Card / photo is being viewed
  const [form, setForm] = useState({ name: '', email: '', phone: '', branch: '', password: '', ghana_card_id: '', ghana_card_front: null, ghana_card_back: null, photo: null })
  const [errors, setErrors] = useState({})

  // Commission tab state
  const [period, setPeriod] = useState('month')
  const [salesData, setSalesData] = useState([])
  const [salesLoading, setSalesLoading] = useState(false)
  const [rateModal, setRateModal] = useState(null) // { _id, name, commission_per_sale }
  const [rateValue, setRateValue] = useState('')
  const [rateLoading, setRateLoading] = useState(false)

  const fetchStaff = useCallback(async () => {
    setLoading(true)
    try {
      const res = await api.get('/admin/staff')
      const d = res.data?.data || res.data
      setStaff(Array.isArray(d.staff) ? d.staff : [])
    } catch {
      toast.error('Failed to load staff')
    } finally {
      setLoading(false)
    }
  }, [])

  const fetchSales = useCallback(async () => {
    setSalesLoading(true)
    try {
      const res = await api.get(`/admin/staff-sales?period=${period}`)
      const d = res.data?.data || res.data
      setSalesData(Array.isArray(d.salesData) ? d.salesData : [])
    } catch {
      toast.error('Failed to load sales data')
    } finally {
      setSalesLoading(false)
    }
  }, [period])

  useEffect(() => { fetchStaff() }, [fetchStaff])
  const fetchWaiting = useCallback(() => {
    api.get('/admin/staff-applications?status=pending')
      .then(({ data }) => setWaitingApps(data?.data?.counts?.pending || 0))
      .catch(() => {})
  }, [])
  useEffect(() => { fetchWaiting() }, [fetchWaiting])
  useEffect(() => { if (tab === 'commission') fetchSales() }, [tab, fetchSales])

  const validateForm = () => {
    const e = {}
    if (!form.name.trim()) e.name = 'Name is required'
    if (!form.email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) e.email = 'Valid email required'
    if (!form.phone.trim()) e.phone = 'Phone is required'
    if (!form.password || form.password.length < 6) e.password = 'Password must be at least 6 characters'
    if (!form.ghana_card_id.trim()) e.ghana_card_id = 'Ghana Card number is required'
    if (!form.photo) e.photo = 'Take or upload a photo of the staff member'
    if (!form.ghana_card_front) e.ghana_card_front = 'Ghana Card front photo is required'
    if (!form.ghana_card_back) e.ghana_card_back = 'Ghana Card back photo is required'
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const handleAddStaff = async (e) => {
    e.preventDefault()
    if (!validateForm()) return
    setAddLoading(true)
    try {
      const res = await api.post('/admin/staff', form)
      const sent = res.data?.data?.sms_sent
      const msg = res.data?.message || 'Staff member added successfully!'
      if (sent) toast.success(msg, { duration: 6000 })
      else toast(msg, { icon: '⚠️', duration: 10000 })
      setShowAddModal(false)
      setForm({ name: '', email: '', phone: '', branch: '', password: '', ghana_card_id: '', ghana_card_front: null, ghana_card_back: null, photo: null })
      setErrors({})
      fetchStaff()
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.response?.data?.error || 'Failed to add staff member')
    } finally {
      setAddLoading(false)
    }
  }

  const handleDelete = async () => {
    setDeleteLoading(true)
    try {
      await api.delete(`/admin/staff/${deleteModal._id || deleteModal.id}`)
      toast.success('Staff member removed')
      setDeleteModal(null)
      fetchStaff()
    } catch (err) {
      toast.error(err?.response?.data?.message || err?.response?.data?.error || 'Failed to remove staff')
    } finally {
      setDeleteLoading(false)
    }
  }

  const handleSaveRate = async () => {
    const val = Number(rateValue)
    if (isNaN(val) || val < 0) { toast.error('Enter a valid amount'); return }
    setRateLoading(true)
    try {
      await api.patch(`/admin/staff/${rateModal._id}/commission`, { commission_per_sale: val })
      toast.success('Commission rate updated')
      setRateModal(null)
      fetchSales()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Failed to update rate')
    } finally {
      setRateLoading(false)
    }
  }

  const totalCommission = salesData.reduce((s, d) => s + (d.commission_owed || 0), 0)
  const totalSales = salesData.reduce((s, d) => s + (d.period_sales || 0), 0)

  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">

      {/* Mobile Hero */}
      <div className="lg:hidden px-5 pt-6 pb-12 bg-gradient-to-br from-gray-50 to-orange-50">
        <p className="text-orange-500 text-xs font-semibold uppercase tracking-widest">Admin Portal</p>
        <div className="flex items-start justify-between mt-1">
          <div>
            <h1 className="text-gray-900 text-2xl font-black">Staff</h1>
            <p className="text-gray-600 text-sm mt-1">{staff.length} team members</p>
          </div>
          {tab === 'team' && (
            <button
              onClick={() => setShowAddModal(true)}
              className="flex items-center gap-1.5 px-3 py-2 bg-orange-50 border border-orange-200 text-orange-600 text-xs font-semibold rounded-xl active:scale-95 transition-all"
            >
              <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
              Add Staff
            </button>
          )}
        </div>
      </div>

      <div className="max-w-4xl mx-auto px-4 -mt-5 lg:mt-0 lg:pt-4">

      {/* Desktop Header */}
      <div className="hidden lg:flex items-center justify-between mb-5">
        <div>
          <h1 className="text-2xl font-black text-gray-900">Staff</h1>
          <p className="text-sm text-gray-500 mt-0.5">{staff.length} team members</p>
        </div>
        {tab === 'team' && (
          <button
            onClick={() => setShowAddModal(true)}
            className="flex items-center gap-2 px-4 py-2.5 bg-orange-600 text-white font-semibold text-sm rounded-2xl
                       hover:bg-orange-600 active:scale-95 transition-all"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Add Staff
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex gap-1 bg-gray-100 p-1 rounded-2xl mb-5">
        {[{ id: 'team', label: 'Team' }, { id: 'applications', label: 'Applications', badge: waitingApps }, { id: 'commission', label: 'Sales & Commission' }].map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`flex-1 py-2.5 text-sm font-semibold rounded-xl transition-all
              ${tab === t.id ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
          >
            {t.label}
            {t.badge > 0 && (
              <span className="ml-1.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full bg-red-500 text-white text-[10px] font-bold align-middle">{t.badge}</span>
            )}
          </button>
        ))}
      </div>

      {/* ── APPLICATIONS TAB (people who used the join link) ── */}
      {tab === 'applications' && (
        <StaffApplications onChanged={() => { fetchWaiting(); fetchStaff() }} />
      )}

      {/* ── TEAM TAB ── */}
      {tab === 'team' && (
        <>
          {loading ? (
            <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
          ) : staff.length === 0 ? (
            <div className="bg-white rounded-2xl p-12 text-center shadow-card">
              <svg className="w-14 h-14 mx-auto text-gray-300 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
              <p className="text-gray-500 font-medium">No staff members yet</p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl shadow-card divide-y divide-gray-50">
              {staff.map((s) => (
                <div key={s._id || s.id} className="flex items-center gap-3 px-4 py-4">
                  {s.identity?.photo ? (
                    <img src={s.identity.photo} alt="" className="w-11 h-11 rounded-full object-cover flex-shrink-0" />
                  ) : (
                    <div className="w-11 h-11 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
                      <span className="text-blue-700 font-bold">
                        {(s.full_name || s.name || 'S').charAt(0).toUpperCase()}
                      </span>
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold text-gray-900 text-sm">{s.full_name || s.name}</p>
                    <p className="text-xs text-gray-500 truncate">{s.email}</p>
                    <div className="flex items-center gap-2 flex-wrap mt-0.5">
                      {s.staff_id && (
                        <span className="text-xs font-mono bg-gray-100 text-gray-600 px-2 py-0.5 rounded-lg">{s.staff_id}</span>
                      )}
                      {s.branch && (
                        <span className="text-xs bg-blue-50 text-blue-600 font-medium px-2 py-0.5 rounded-lg">{s.branch}</span>
                      )}
                      {s.customers_count !== undefined && (
                        <span className="text-xs text-gray-400">{s.customers_count} customers</span>
                      )}
                      {s.payout?.active ? (
                        <span className="text-xs bg-green-50 text-green-700 font-semibold px-2 py-0.5 rounded-lg">
                          Auto-split ✓ GHS {s.payout.split_share ?? s.commission_per_sale ?? 85} → {s.payout.bank_name} …{String(s.payout.account_number || '').slice(-4)}
                        </span>
                      ) : (
                        <span className="text-xs bg-gray-100 text-gray-500 px-2 py-0.5 rounded-lg">No payout set</span>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {s.phone && <p className="text-xs text-gray-400 hidden sm:block">{s.phone}</p>}
                    {s.biometric_phones > 0 && (
                      <button
                        onClick={async () => {
                          if (!window.confirm(`${s.name} logs in with fingerprint / face on ${s.biometric_phones} phone(s). Turn it off (e.g. lost phone)? They will use their password.`)) return
                          try {
                            const r = await api.delete(`/admin/staff/${s._id}/biometric`)
                            toast.success(r.data?.message || 'Turned off.', { duration: 7000 })
                            fetchStaff()
                          } catch (err) { toast.error(err?.response?.data?.message || 'Could not turn it off.') }
                        }}
                        className="px-2.5 py-1.5 text-xs font-bold rounded-xl border border-gray-200 text-gray-600 hover:bg-gray-50"
                        title="Logs in with fingerprint / face. Tap to turn it off."
                      >
                        👆{s.biometric_phones > 1 ? ` ${s.biometric_phones}` : ''}
                      </button>
                    )}
                    <button
                      onClick={() => setIdFor(s)}
                      className={`px-3 py-1.5 text-xs font-bold rounded-xl border ${s.identity?.ghana_card_front ? 'text-gray-600 border-gray-200 hover:bg-gray-50' : 'text-red-600 border-red-200 hover:bg-red-50'}`}
                      title={s.identity?.ghana_card_front ? 'Ghana Card details' : 'Ghana Card details missing'}
                    >
                      ID{s.identity?.ghana_card_front ? '' : ' !'}
                    </button>
                    <button
                      onClick={() => setPayoutFor(s)}
                      className="px-3 py-1.5 text-xs font-bold text-orange-600 border border-orange-200 rounded-xl hover:bg-orange-50"
                    >
                      Payout
                    </button>
                    <button
                      onClick={() => setDeleteModal(s)}
                      className="p-2 text-red-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-colors"
                      title="Remove staff"
                    >
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* ── COMMISSION TAB ── */}
      {tab === 'commission' && (
        <>
          {/* Period filter */}
          <div className="flex gap-2 mb-4">
            {PERIODS.map(p => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                className={`px-4 py-2 rounded-xl text-sm font-semibold transition-all
                  ${period === p.value
                    ? 'bg-orange-600 text-white'
                    : 'bg-white text-gray-600 border border-gray-200 hover:border-orange-400'}`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Summary cards */}
          {!salesLoading && salesData.length > 0 && (
            <div className="grid grid-cols-2 gap-3 mb-4">
              <div className="bg-white rounded-2xl p-4 shadow-card">
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wide">Total Sales</p>
                <p className="text-3xl font-black text-gray-900 mt-1">{totalSales}</p>
                <p className="text-xs text-gray-400 mt-0.5">phones sold</p>
              </div>
              <div className="bg-white rounded-2xl p-4 shadow-card">
                <p className="text-xs text-gray-500 font-medium uppercase tracking-wide">Commission Due</p>
                <p className="text-3xl font-black text-orange-600 mt-1">GHS {totalCommission.toLocaleString()}</p>
                <p className="text-[11px] text-gray-400 mt-1">Sales whose deposit already paid the DSR by auto-split aren't counted here.</p>
                <p className="text-xs text-gray-400 mt-0.5">Total owed to staff</p>
              </div>
            </div>
          )}

          {salesLoading ? (
            <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
          ) : salesData.length === 0 ? (
            <div className="bg-white rounded-2xl p-12 text-center shadow-card">
              <p className="text-gray-500 font-medium">No staff data found</p>
            </div>
          ) : (
            <div>
              <p className="text-xs text-gray-400 font-semibold uppercase tracking-wide mb-3 px-1">
                Staff Sales — {PERIODS.find(p => p.value === period)?.label}
              </p>
              <div className="space-y-3">
                {salesData.map((s) => (
                  <div key={s._id} className="bg-white rounded-2xl border-2 border-gray-100 shadow-sm p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-blue-100 flex items-center justify-center flex-shrink-0">
                          <span className="text-blue-700 font-bold text-sm">
                            {(s.name || 'S').charAt(0).toUpperCase()}
                          </span>
                        </div>
                        <div className="min-w-0">
                          <p className="font-semibold text-gray-900 text-sm">{s.name}</p>
                          <div className="flex items-center gap-2 flex-wrap mt-0.5">
                            {s.staff_id && (
                              <span className="text-xs font-mono bg-gray-100 text-gray-500 px-2 py-0.5 rounded-lg">{s.staff_id}</span>
                            )}
                            {s.branch && (
                              <span className="text-xs bg-blue-50 text-blue-600 font-medium px-2 py-0.5 rounded-lg">{s.branch}</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <button
                        onClick={() => { setRateModal(s); setRateValue(String(s.commission_per_sale || 0)) }}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-orange-600
                                   bg-orange-50 hover:bg-orange-100 rounded-xl transition-colors flex-shrink-0"
                      >
                        <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                        </svg>
                        Set Rate
                      </button>
                    </div>

                    <div className="grid grid-cols-3 gap-1 mt-3">
                      <div className="bg-gray-50 rounded-xl px-2 py-2 text-center">
                        <p className="text-xl font-black text-gray-900">{s.period_sales}</p>
                        <p className="text-[10px] text-gray-500 font-medium uppercase mt-0.5">Sales</p>
                      </div>
                      <div className="bg-gray-50 rounded-xl px-2 py-2 text-center">
                        <p className="text-xs font-bold text-gray-700">GHS {(s.commission_per_sale || 0).toLocaleString()}</p>
                        <p className="text-[10px] text-gray-400 font-medium uppercase mt-0.5">Per Sale</p>
                      </div>
                      <div className="bg-orange-50 rounded-xl px-2 py-2 text-center">
                        <p className="text-xs font-black text-orange-600">GHS {(s.commission_owed || 0).toLocaleString()}</p>
                        <p className="text-[10px] text-orange-500 font-medium uppercase mt-0.5">Owed</p>
                      </div>
                    </div>

                    <div className="mt-2 text-xs text-gray-600 space-y-0.5">
                      {(s.split_paid_sales || 0) > 0 && (
                        <p className="text-green-700 font-semibold">✓ {s.split_paid_sales} commission{s.split_paid_sales > 1 ? 's' : ''} paid automatically by Paystack split</p>
                      )}
                      {(s.owed_sales || 0) > 0 && (
                        <p className="text-orange-700 font-semibold">{s.owed_sales} commission{s.owed_sales > 1 ? 's' : ''} to pay by hand</p>
                      )}
                      {(s.awaiting_sales || 0) > 0 && (
                        <p>{s.awaiting_sales} sale{s.awaiting_sales > 1 ? 's' : ''} waiting for approval or deposit</p>
                      )}
                      <p className="text-gray-500">{s.total_sales} customer{s.total_sales === 1 ? '' : 's'} registered (all time)</p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {idFor && (
        <IdentityModal
          staff={idFor}
          onClose={() => setIdFor(null)}
          onSaved={() => { setIdFor(null); fetchStaff() }}
        />
      )}

      {payoutFor && (
        <PayoutModal
          staff={payoutFor}
          onClose={() => setPayoutFor(null)}
          onSaved={() => { setPayoutFor(null); fetchStaff() }}
        />
      )}

      {/* Add Staff Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black bg-opacity-50" onClick={() => setShowAddModal(false)} />
          <div className="relative bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl shadow-xl p-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-5">
              <h2 className="text-xl font-bold text-gray-900">Add Staff Member</h2>
              <button onClick={() => setShowAddModal(false)} className="p-2 text-gray-400 hover:text-gray-600 rounded-xl">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <p className="text-sm text-gray-500 mb-4">A Staff ID will be auto-generated.</p>

            <form onSubmit={handleAddStaff} className="space-y-4" noValidate>
              {/* Pick an existing branch so it's spelled the same (capitals don't matter). */}
              <datalist id="staff-branches">
                {[...new Set(staff.map((x) => x.branch).filter(Boolean))].sort().map((b) => <option key={b} value={b} />)}
              </datalist>
              {[
                { key: 'name', label: 'Full Name', type: 'text', placeholder: 'Enter full name' },
                { key: 'email', label: 'Email Address', type: 'email', placeholder: 'staff@example.com' },
                { key: 'phone', label: 'Phone Number', type: 'tel', placeholder: '0244000000' },
              { key: 'branch', label: 'Branch / Location', type: 'text', placeholder: 'e.g. Bogoso, Tarkwa, Accra' },
              ].map(({ key, label, type, placeholder }) => (
                <div key={key}>
                  <label className="block text-sm font-semibold text-gray-700 mb-1.5">{label}</label>
                  <input
                    type={type}
                    value={form[key]}
                    onChange={(e) => setForm(f => ({ ...f, [key]: e.target.value }))}
                    list={key === 'branch' ? 'staff-branches' : undefined}
                    placeholder={placeholder}
                    className={`w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500
                      ${errors[key] ? 'border-red-400' : 'border-gray-200'}`}
                  />
                  {errors[key] && <p className="text-xs text-red-500 mt-1">{errors[key]}</p>}
                </div>
              ))}

              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">
                  Password <span className="text-gray-400 font-normal text-xs">(min 6 characters)</span>
                </label>
                <input
                  type="text"
                  value={form.password}
                  onChange={(e) => setForm(f => ({ ...f, password: e.target.value.slice(0, 20) }))}
                  placeholder="Set password"
                  className={`w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500
                    ${errors.password ? 'border-red-400' : 'border-gray-200'}`}
                />
                {errors.password && <p className="text-xs text-red-500 mt-1">{errors.password}</p>}
              </div>

              <div className="pt-2 border-t border-gray-100">
                <p className="text-sm font-bold text-gray-800 mb-3">Identity (Ghana Card)</p>
                <label className="block text-sm font-semibold text-gray-700 mb-1.5">Ghana Card number</label>
                <input
                  type="text"
                  value={form.ghana_card_id}
                  onChange={(e) => setForm(f => ({ ...f, ghana_card_id: e.target.value.toUpperCase() }))}
                  placeholder="GHA-000000000-0"
                  autoCapitalize="characters"
                  className={`w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500
                    ${errors.ghana_card_id ? 'border-red-400' : 'border-gray-200'}`}
                />
                {errors.ghana_card_id && <p className="text-xs text-red-500 mt-1">{errors.ghana_card_id}</p>}
              </div>
              {[['photo', 'Staff photo'], ['ghana_card_front', 'Ghana Card — front'], ['ghana_card_back', 'Ghana Card — back']].map(([key, label]) => (
                <div key={key}>
                  <CameraCapture label={label} required onCapture={(img) => setForm(f => ({ ...f, [key]: img }))} />
                  {errors[key] && <p className="text-xs text-red-500 mt-1">{errors[key]}</p>}
                </div>
              ))}

              <div className="flex gap-3 pt-2">
                <button type="button" onClick={() => setShowAddModal(false)}
                  className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm hover:bg-gray-50">
                  Cancel
                </button>
                <button type="submit" disabled={addLoading}
                  className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl
                             hover:bg-orange-600 disabled:opacity-60 flex items-center justify-center gap-2">
                  {addLoading && <LoadingSpinner size="sm" color="white" />}
                  Add Staff
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Set Commission Rate Modal */}
      {rateModal && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
          <div className="absolute inset-0 bg-black bg-opacity-50" onClick={() => setRateModal(null)} />
          <div className="relative bg-white w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl shadow-xl p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-bold text-gray-900">Commission Rate</h2>
              <button onClick={() => setRateModal(null)} className="p-2 text-gray-400 hover:text-gray-600 rounded-xl">
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            <p className="text-sm text-gray-500 mb-4">
              Set how much <span className="font-semibold text-gray-700">{rateModal.name}</span> earns per phone sold (in GHS).
            </p>

            <div className="relative mb-4">
              <span className="absolute left-4 top-1/2 -translate-y-1/2 text-sm font-bold text-gray-400">GHS</span>
              <input
                type="number"
                min="0"
                step="0.01"
                value={rateValue}
                onChange={(e) => setRateValue(e.target.value)}
                className="w-full pl-14 pr-4 py-3.5 border-2 border-gray-200 rounded-2xl text-sm
                           focus:outline-none focus:border-orange-500 font-semibold"
                placeholder="0.00"
                autoFocus
              />
            </div>

            {Number(rateValue) > 0 && (
              <p className="text-xs text-orange-600 bg-orange-50 rounded-xl px-3 py-2 mb-4">
                At {rateModal.owed_sales ?? rateModal.period_sales} unpaid sales this period → <strong>GHS {((rateModal.owed_sales ?? rateModal.period_sales) * Number(rateValue)).toLocaleString()}</strong> commission owed
              </p>
            )}

            <div className="flex gap-3">
              <button onClick={() => setRateModal(null)}
                className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={handleSaveRate} disabled={rateLoading}
                className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl
                           hover:bg-orange-600 disabled:opacity-60 flex items-center justify-center gap-2">
                {rateLoading && <LoadingSpinner size="sm" color="white" />}
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmModal
        isOpen={!!deleteModal}
        onClose={() => setDeleteModal(null)}
        onConfirm={handleDelete}
        title="Remove Staff Member"
        message={`Are you sure you want to remove ${deleteModal?.full_name || deleteModal?.name}? This action cannot be undone.`}
        confirmText="Remove"
        confirmVariant="danger"
        loading={deleteLoading}
      />
      </div>{/* end max-w-4xl */}
    </div>
  )
}

// Admin enters where a DSR's commission should be paid. Saving creates (or
// updates) their Paystack subaccount and split, so their commission is paid
// automatically from every deposit they collect.
function PayoutModal({ staff, onClose, onSaved }) {
  const p = staff.payout || {}
  const [banks, setBanks] = useState([])
  const [banksLoading, setBanksLoading] = useState(true)
  const [method, setMethod] = useState(p.method || 'mobile_money')
  const [bankCode, setBankCode] = useState(p.bank_code || '')
  const [accountNumber, setAccountNumber] = useState(p.account_number || '')
  const [accountName, setAccountName] = useState(p.account_name || staff.name || '')
  const [saving, setSaving] = useState(false)
  const share = p.split_share ?? staff.commission_per_sale ?? 85

  useEffect(() => {
    api.get('/admin/paystack/banks')
      .then((res) => setBanks(res.data?.data?.banks || []))
      .catch((err) => toast.error(err?.response?.data?.message || 'Could not load banks from Paystack'))
      .finally(() => setBanksLoading(false))
  }, [])

  const options = banks.filter((b) => b.type === method)

  const save = async () => {
    if (!bankCode || !accountNumber.trim() || !accountName.trim()) {
      toast.error('Fill in all the payout details.')
      return
    }
    setSaving(true)
    try {
      const res = await api.put(`/admin/staff/${staff._id || staff.id}/payout`, {
        bank_code: bankCode, account_number: accountNumber.trim(), account_name: accountName.trim(),
      })
      toast.success(res.data?.message || 'Payout saved.', { duration: 6000 })
      onSaved()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save the payout details.', { duration: 8000 })
    } finally {
      setSaving(false)
    }
  }

  const turnOff = async () => {
    setSaving(true)
    try {
      const res = await api.delete(`/admin/staff/${staff._id || staff.id}/payout`)
      toast.success(res.data?.message || 'Automatic split turned off.')
      onSaved()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not turn it off.')
    } finally {
      setSaving(false)
    }
  }

  const field = 'w-full px-4 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-400'
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={() => !saving && onClose()} />
      <div className="relative bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 max-h-[92vh] overflow-y-auto">
        <h2 className="text-lg font-bold text-gray-900">Payout — {staff.name}</h2>
        <p className="text-sm text-gray-500 mt-1">
          GHS {share} per phone is paid to {staff.name} automatically from each deposit they collect.
          Change the amount in <span className="font-semibold">Sales &amp; Commission</span>.
        </p>

        <div className="flex gap-2 mt-5">
          {[['mobile_money', 'Mobile Money'], ['bank', 'Bank account']].map(([id, label]) => (
            <button key={id} type="button" onClick={() => { setMethod(id); setBankCode('') }}
              className={`flex-1 py-2.5 rounded-xl text-sm font-semibold border-2 ${method === id ? 'border-orange-500 bg-orange-50 text-orange-600' : 'border-gray-200 text-gray-600'}`}>
              {label}
            </button>
          ))}
        </div>

        <label className="block text-sm font-semibold text-gray-700 mt-4 mb-1.5">{method === 'mobile_money' ? 'Network' : 'Bank'}</label>
        <select value={bankCode} onChange={(e) => setBankCode(e.target.value)} className={field} disabled={banksLoading}>
          <option value="">{banksLoading ? 'Loading from Paystack…' : options.length ? 'Choose…' : 'None available'}</option>
          {options.map((b) => <option key={b.code} value={b.code}>{b.name}</option>)}
        </select>
        {!banksLoading && method === 'mobile_money' && options.length === 0 && (
          <p className="text-xs text-amber-700 mt-1">Paystack doesn't list Mobile Money for payouts on your account — use a bank account.</p>
        )}

        <label className="block text-sm font-semibold text-gray-700 mt-4 mb-1.5">{method === 'mobile_money' ? 'MoMo number' : 'Account number'}</label>
        <input value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} inputMode="numeric"
          placeholder={method === 'mobile_money' ? '024 000 0000' : 'Account number'} className={field} />

        <label className="block text-sm font-semibold text-gray-700 mt-4 mb-1.5">Account name</label>
        <input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Name on the account" className={field} />

        <div className="flex gap-3 mt-6">
          <button type="button" onClick={onClose} disabled={saving}
            className="flex-1 py-3 rounded-xl border-2 border-gray-200 font-semibold text-gray-700">Cancel</button>
          <button type="button" onClick={save} disabled={saving}
            className="flex-1 py-3 rounded-xl bg-orange-600 text-white font-bold disabled:opacity-60">
            {saving ? 'Saving…' : p.active ? 'Update' : 'Save & activate'}
          </button>
        </div>
        {p.active && (
          <button type="button" onClick={turnOff} disabled={saving}
            className="w-full mt-3 text-sm font-semibold text-gray-500 hover:text-red-600">
            Turn off automatic split
          </button>
        )}
      </div>
    </div>
  )
}

// Shows a staff member's Ghana Card details and photos; lets the admin add or
// replace them (e.g. for staff registered before ID photos were required).
function IdentityModal({ staff, onClose, onSaved }) {
  const id = staff.identity || {}
  const [cardId, setCardId] = useState(id.ghana_card_id || '')
  const [imgs, setImgs] = useState({})
  const [editing, setEditing] = useState(!id.ghana_card_front)
  const [zoom, setZoom] = useState(null)
  const [saving, setSaving] = useState(false)
  const items = [['photo', 'Staff photo'], ['ghana_card_front', 'Ghana Card — front'], ['ghana_card_back', 'Ghana Card — back']]

  const save = async () => {
    const missing = items.filter(([k]) => !id[k] && !imgs[k]).map(([, l]) => l)
    if (!cardId.trim()) missing.unshift('Ghana Card number')
    if (missing.length) { toast.error(`Please add the ${missing.join(', ')}.`); return }
    setSaving(true)
    try {
      await api.put(`/admin/staff/${staff._id || staff.id}/identity`, { ghana_card_id: cardId.trim(), ...imgs })
      toast.success('ID details saved.')
      onSaved()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save the ID details.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black bg-opacity-50" onClick={() => !saving && onClose()} />
      <div className="relative bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 max-h-[92vh] overflow-y-auto">
        <h2 className="text-lg font-bold text-gray-900">ID — {staff.name}</h2>
        <p className="text-sm text-gray-500 mt-1">{staff.staff_id || ''}</p>

        {!editing ? (
          <>
            <p className="text-[11px] font-semibold text-gray-400 uppercase tracking-wide mt-4">Ghana Card number</p>
            <p className="font-mono font-semibold text-gray-900">{id.ghana_card_id || '—'}</p>
            <div className="grid grid-cols-3 gap-2 mt-4">
              {items.map(([k, label]) => (
                <div key={k}>
                  <p className="text-[11px] font-semibold text-gray-500 mb-1">{label}</p>
                  {id[k] ? (
                    <button onClick={() => setZoom(id[k])} className="block w-full">
                      <img src={id[k]} alt={label} className="h-24 w-full object-cover rounded-xl border border-gray-100" />
                    </button>
                  ) : (
                    <div className="h-24 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center text-xs font-semibold text-red-600">Missing</div>
                  )}
                </div>
              ))}
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={onClose} className="flex-1 py-3 rounded-xl border-2 border-gray-200 font-semibold text-gray-700">Close</button>
              <button onClick={() => setEditing(true)} className="flex-1 py-3 rounded-xl bg-orange-600 text-white font-bold">Update</button>
            </div>
          </>
        ) : (
          <>
            <label className="block text-sm font-semibold text-gray-700 mt-4 mb-1.5">Ghana Card number</label>
            <input value={cardId} onChange={(e) => setCardId(e.target.value.toUpperCase())} placeholder="GHA-000000000-0"
              className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500" />
            <div className="space-y-3 mt-4">
              {items.map(([k, label]) => (
                <div key={k}>
                  {id[k] && !imgs[k] && <p className="text-xs text-gray-500 mb-1">Current photo kept unless you retake it.</p>}
                  <CameraCapture label={label} required={!id[k]} onCapture={(img) => setImgs((p) => ({ ...p, [k]: img }))} />
                </div>
              ))}
            </div>
            <div className="flex gap-3 mt-6">
              <button onClick={() => (id.ghana_card_front ? setEditing(false) : onClose())} disabled={saving}
                className="flex-1 py-3 rounded-xl border-2 border-gray-200 font-semibold text-gray-700">Cancel</button>
              <button onClick={save} disabled={saving} className="flex-1 py-3 rounded-xl bg-orange-600 text-white font-bold disabled:opacity-60">
                {saving ? 'Saving…' : 'Save'}
              </button>
            </div>
          </>
        )}
      </div>
      {zoom && (
        <div className="fixed inset-0 z-[60] bg-black/90 flex items-center justify-center p-4" onClick={() => setZoom(null)}>
          <img src={zoom} alt="" className="max-w-full max-h-full rounded-xl" />
        </div>
      )}
    </div>
  )
}
