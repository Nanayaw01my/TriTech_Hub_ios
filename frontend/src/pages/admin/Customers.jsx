import React, { useState, useEffect, useCallback } from 'react'
import { openPayPage } from '../../utils/openPayPage'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import api from '../../api/axios'
import { saveBlob } from '../../utils/download'
import LoadingSpinner from '../../components/LoadingSpinner'
import StatusBadge from '../../components/StatusBadge'
import { format } from 'date-fns'
import toast from 'react-hot-toast'
import ConfirmModal from '../../components/ConfirmModal'
import ContactsExportModal from '../../components/ContactsExportModal'

export default function AdminCustomers() {
  const navigate = useNavigate()
  const { user: me } = useAuth()
  const isCollector = me?.role === 'collector'
  const [customers, setCustomers] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [total, setTotal] = useState(0)
  const PER_PAGE = 20
  const [contactsOpen, setContactsOpen] = useState(false)
  const isAdmin = ['admin', 'superadmin'].includes(me?.role)
  const [toDelete, setToDelete] = useState(null) // customer awaiting delete confirmation
  const [deleting, setDeleting] = useState(false)

  const confirmDelete = async () => {
    if (!toDelete) return
    setDeleting(true)
    try {
      const res = await api.delete(`/admin/customers/${toDelete._id || toDelete.id}`)
      toast.success(res.data?.message || 'Customer deleted.')
      setToDelete(null)
      fetchCustomers()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not delete the customer.')
    } finally {
      setDeleting(false)
    }
  }

  const fetchCustomers = useCallback(async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams({
        page,
        limit: PER_PAGE,
        ...(search && { search }),
        ...(statusFilter && { status: statusFilter }),
      })
      const res = await api.get(`/admin/customers?${params}`)
      const d = res.data?.data || res.data
      setCustomers(Array.isArray(d.customers) ? d.customers : [])
      const t = d.pagination?.total ?? d.total ?? 0
      setTotal(t)
      setTotalPages(d.pagination?.pages || Math.ceil(t / PER_PAGE) || 1)
    } catch (err) {
      console.error(err)
    } finally {
      setLoading(false)
    }
  }, [page, search, statusFilter])

  useEffect(() => {
    fetchCustomers()
  }, [fetchCustomers])

  const handleSearch = (e) => {
    setSearch(e.target.value)
    setPage(1)
  }

  const handleStatusFilter = (e) => {
    setStatusFilter(e.target.value)
    setPage(1)
  }

  const handleExportCSV = async () => {
    try {
      const res = await api.get('/admin/customers/export', { responseType: 'blob' })
      await saveBlob(new Blob([res.data], { type: 'text/csv' }), `customers_${new Date().toISOString().split('T')[0]}.csv`)
      toast.success('Customers exported!')
    } catch {
      toast.error('Failed to export customers')
    }
  }

  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">

      {/* Mobile Hero */}
      <div className="lg:hidden px-5 pt-6 pb-12 bg-gradient-to-br from-gray-50 to-orange-50">
        <p className="text-orange-500 text-xs font-semibold uppercase tracking-widest">Admin Portal</p>
        <div className="flex items-start justify-between mt-1">
          <div>
            <h1 className="text-gray-900 text-2xl font-black">Customers</h1>
            <p className="text-gray-600 text-sm mt-1">{total} registered</p>
          </div>
          <div className="flex items-start">
          <button
            onClick={handleExportCSV}
            className="flex items-center gap-1.5 px-3 py-2 bg-orange-50 border border-orange-200 text-orange-600 text-xs font-semibold rounded-xl active:scale-95 transition-all"
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
            </svg>
            Export
          </button>
          {isAdmin && (
            <button onClick={() => setContactsOpen(true)}
              className="ml-2 flex items-center gap-1.5 px-3 py-2 bg-white border border-gray-200 text-gray-700 text-xs font-semibold rounded-xl active:scale-95 transition-all">
              📇 Contacts
            </button>
          )}
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto px-4 -mt-5 lg:mt-0 lg:pt-4">

      {/* Desktop Header */}
      <div className="hidden lg:flex items-center justify-between mb-4">
        <div>
          <h1 className="text-2xl font-black text-gray-900">Customers</h1>
          <p className="text-sm text-gray-500 mt-0.5">{total} total customers</p>
        </div>
        <div className="flex items-center">
        <button
          onClick={handleExportCSV}
          className="flex items-center gap-2 px-4 py-2.5 bg-orange-50 border border-orange-200 text-orange-600 font-semibold text-sm rounded-xl
                     hover:bg-orange-100 active:scale-95 transition-all"
        >
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
          </svg>
          Export CSV
        </button>
        {isAdmin && (
          <button onClick={() => setContactsOpen(true)}
            className="ml-2 flex items-center gap-2 px-4 py-2.5 bg-white border border-gray-200 text-gray-700 font-semibold text-sm rounded-xl hover:bg-gray-50 active:scale-95 transition-all">
            📇 Download contacts
          </button>
        )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex gap-2 mb-4">
        <div className="flex-1 relative">
          <svg className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <input
            type="search"
            value={search}
            onChange={handleSearch}
            placeholder="Search by name, email, account..."
            className="w-full pl-10 pr-4 py-3 border border-gray-200 rounded-xl text-sm
                       focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-transparent bg-white"
          />
        </div>
        <select
          value={statusFilter}
          onChange={handleStatusFilter}
          className="px-3 py-3 border border-gray-200 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-orange-500 bg-white"
        >
          <option value="">All Status</option>
          <option value="active">Active</option>
          <option value="overdue">Overdue</option>
          <option value="locked">Locked</option>
          <option value="completed">Completed</option>
        </select>
      </div>

      {/* Customer List */}
      {loading ? (
        <div className="flex justify-center py-16">
          <LoadingSpinner size="lg" />
        </div>
      ) : customers.length === 0 ? (
        <div className="bg-white rounded-2xl p-12 text-center shadow-card">
          <svg className="w-16 h-16 mx-auto text-gray-300 mb-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          <p className="text-gray-500 font-medium">No customers found</p>
          {search && <p className="text-sm text-gray-400 mt-1">Try a different search term</p>}
        </div>
      ) : (
        <>
          <div className="bg-white rounded-2xl shadow-card overflow-hidden mb-4">
            {/* Desktop table header */}
            <div className="hidden sm:grid sm:grid-cols-6 gap-2 px-4 py-2.5 bg-gray-50 border-b border-gray-100 text-xs font-semibold text-gray-500 uppercase tracking-wider">
              <div className="col-span-2">Customer</div>
              <div>Account</div>
              <div>Device</div>
              <div>Status</div>
              <div>Next Due</div>
            </div>

            <div className="divide-y divide-gray-50">
              {customers.map((c) => (
                <div
                  key={c._id || c.id}
                  onClick={() => navigate(`/admin/customers/${c._id || c.id}`)}
                  className="flex items-center gap-3 px-4 py-3.5 cursor-pointer hover:bg-gray-50 transition-colors active:bg-gray-100"
                >
                  {/* Avatar */}
                  <div className="w-10 h-10 rounded-full bg-orange-100 flex items-center justify-center flex-shrink-0">
                    {c.photo_url ? (
                      <img src={c.photo_url} alt="" className="w-10 h-10 rounded-full object-cover" />
                    ) : (
                      <span className="text-orange-600 font-bold text-sm">
                        {(c.full_name || c.name || 'C').charAt(0).toUpperCase()}
                      </span>
                    )}
                  </div>

                  {/* Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="text-sm font-semibold text-gray-900 truncate">
                        {c.full_name || c.name}
                      </p>
                      <StatusBadge status={c.plan_status || c.status || 'active'} />
                    </div>
                    <p className="text-xs text-gray-500 truncate mt-0.5">
                      {c.user_id?.account_number || c.account_number} • {c.phone}
                    </p>
                    {c.device_model && (
                      <p className="text-xs text-gray-400 truncate">{c.device_model}</p>
                    )}
                    {c.createdAt && (
                      <p className="text-[11px] text-gray-400">Registered {format(new Date(c.createdAt), 'dd MMM, HH:mm')}</p>
                    )}
                  </div>

                  {/* Pay now through Paystack (MoMo / card) */}
                  {['active', 'defaulted'].includes(c.plan_status) && (
                    <button
                      type="button"
                      aria-label={`Pay for ${c.full_name || c.name}`}
                      onClick={(e) => { e.stopPropagation(); openPayPage(navigate, c._id || c.id, '/admin/customers') }}
                      className="px-3 py-1.5 rounded-xl text-xs font-bold text-white bg-orange-600 hover:bg-orange-500 flex-shrink-0"
                    >
                      Pay
                    </button>
                  )}

                  {/* Delete (e.g. a duplicate made on a weak network) */}
                  {!isCollector && <button
                    type="button"
                    aria-label={`Delete ${c.full_name || c.name}`}
                    onClick={(e) => { e.stopPropagation(); setToDelete(c) }}
                    className="p-2 rounded-xl text-red-500 hover:bg-red-50 flex-shrink-0"
                  >
                    <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>}

                  {/* Right: due date */}
                  <div className="text-right flex-shrink-0 hidden sm:block">
                    {c.next_due_date && (
                      <p className="text-xs text-gray-500">
                        {format(new Date(c.next_due_date), 'dd MMM')}
                      </p>
                    )}
                    <svg className="w-4 h-4 text-gray-300 ml-auto mt-1" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between">
              <button
                onClick={() => setPage(p => Math.max(1, p - 1))}
                disabled={page === 1}
                className="px-4 py-2 rounded-xl bg-white border border-gray-200 text-sm font-medium
                           disabled:opacity-40 hover:bg-gray-50 transition-colors"
              >
                Previous
              </button>
              <span className="text-sm text-gray-600 font-medium">
                Page {page} of {totalPages}
              </span>
              <button
                onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                disabled={page === totalPages}
                className="px-4 py-2 rounded-xl bg-white border border-gray-200 text-sm font-medium
                           disabled:opacity-40 hover:bg-gray-50 transition-colors"
              >
                Next
              </button>
            </div>
          )}
        </>
      )}
      </div>{/* end max-w-6xl */}
      {contactsOpen && <ContactsExportModal onClose={() => setContactsOpen(false)} />}
      <ConfirmModal
        isOpen={!!toDelete}
        onClose={() => !deleting && setToDelete(null)}
        onConfirm={confirmDelete}
        title="Delete this customer?"
        message={toDelete ? `${toDelete.full_name || toDelete.name} (${toDelete.user_id?.account_number || toDelete.account_number || ''}) will be removed and their sale cancelled. If another sale uses the same phone, the phone stays with that sale; otherwise it goes back to stock. This is kept in the audit log.` : ''}
        confirmText={deleting ? 'Deleting…' : 'Delete'}
      />
    </div>
  )
}
