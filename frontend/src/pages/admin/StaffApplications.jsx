import React, { useCallback, useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../../api/axios'
import LoadingSpinner from '../../components/LoadingSpinner'

const when = (d) => (d ? new Date(d).toLocaleString('en-GH', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '')
const local = (p) => (p && /^233\d{9}$/.test(p) ? `0${p.slice(3)}` : p || '')

/**
 * Staff → Applications: people who applied through dandorsolar.site/join.
 * Approve creates their staff account (Staff ID, the password they chose);
 * reject can text them the reason.
 */
export default function StaffApplications({ onChanged }) {
  const [status, setStatus] = useState('pending')
  const [list, setList] = useState([])
  const [counts, setCounts] = useState({})
  const [open, setOpen] = useState(true)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [approveFor, setApproveFor] = useState(null) // { app, branch }
  const [rejectFor, setRejectFor] = useState(null) // { app, reason, notify }
  const [busy, setBusy] = useState(false)
  const [viewImg, setViewImg] = useState(null)
  const link = `${window.location.origin}/join`

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const { data } = await api.get(`/admin/staff-applications?status=${status}`)
      setList(data.data.applications || [])
      setCounts(data.data.counts || {})
      setOpen(data.data.open !== false)
    } catch (err) {
      setError(err?.response?.data?.message || 'Could not load applications.')
    } finally {
      setLoading(false)
    }
  }, [status])
  useEffect(() => { load() }, [load])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link)
      toast.success('Link copied')
    } catch {
      toast(link, { duration: 8000 })
    }
  }
  const whatsapp = `https://wa.me/?text=${encodeURIComponent(`Apply to work with Dan & Dor Solar as a DSR: ${link}`)}`

  const toggleOpen = async () => {
    setBusy(true)
    try {
      const { data } = await api.put('/admin/staff-applications/settings', { open: !open })
      setOpen(data.data.open)
      toast.success(data.message)
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not change it.')
    } finally {
      setBusy(false)
    }
  }

  const approve = async () => {
    setBusy(true)
    try {
      const { data } = await api.post(`/admin/staff-applications/${approveFor.app._id}/approve`, { branch: approveFor.branch })
      if (data.data?.sms_sent) toast.success(data.message, { duration: 8000 })
      else toast(data.message, { icon: '⚠️', duration: 12000 })
      setApproveFor(null)
      load()
      onChanged?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not approve.')
      if (err?.response?.status === 409) load()
    } finally {
      setBusy(false)
    }
  }

  const reject = async () => {
    setBusy(true)
    try {
      const { data } = await api.post(`/admin/staff-applications/${rejectFor.app._id}/reject`, {
        reason: rejectFor.reason, notify: rejectFor.notify,
      })
      toast.success(data.message)
      setRejectFor(null)
      load()
      onChanged?.()
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not reject.')
      if (err?.response?.status === 409) load()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* The link to share */}
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold text-gray-900">Join link</p>
            <p className="text-xs text-gray-500">Send this to anyone who wants to work as a DSR. They fill in their details; nothing is created until you approve.</p>
          </div>
          <span className={`flex-shrink-0 px-2 py-1 rounded-lg text-[11px] font-bold ${open ? 'bg-green-50 text-green-700' : 'bg-gray-100 text-gray-500'}`}>
            {open ? 'OPEN' : 'CLOSED'}
          </span>
        </div>
        <div className="flex items-center gap-2 bg-gray-50 border border-gray-200 rounded-xl px-3 py-2">
          <span className="flex-1 text-sm font-mono text-gray-800 truncate">{link}</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <button onClick={copy} className="py-2.5 text-sm font-semibold rounded-xl bg-orange-600 text-white hover:bg-orange-700">Copy link</button>
          <a href={whatsapp} target="_blank" rel="noreferrer" className="py-2.5 text-sm font-semibold rounded-xl bg-green-600 text-white text-center hover:bg-green-700">WhatsApp</a>
          <button onClick={toggleOpen} disabled={busy}
            className="py-2.5 text-sm font-semibold rounded-xl border-2 border-gray-200 text-gray-700 hover:bg-gray-50 disabled:opacity-60">
            {open ? 'Close link' : 'Open link'}
          </button>
        </div>
      </div>

      {/* Filter */}
      <div className="flex gap-2">
        {[['pending', 'Waiting'], ['approved', 'Approved'], ['rejected', 'Rejected']].map(([id, label]) => (
          <button key={id} onClick={() => setStatus(id)}
            className={`px-3 py-1.5 text-xs font-bold rounded-xl border ${status === id ? 'bg-gray-900 text-white border-gray-900' : 'bg-white text-gray-600 border-gray-200'}`}>
            {label}{counts[id] ? ` (${counts[id]})` : ''}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex justify-center py-12"><LoadingSpinner size="lg" /></div>
      ) : error ? (
        <div className="bg-white rounded-2xl p-8 text-center shadow-card space-y-3">
          <p className="text-sm text-gray-600">{error}</p>
          <button onClick={load} className="px-4 py-2 text-sm font-semibold rounded-xl bg-orange-600 text-white">↻ Try again</button>
        </div>
      ) : list.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center shadow-card">
          <p className="text-gray-500 font-medium">
            {status === 'pending' ? 'No applications waiting.' : status === 'approved' ? 'No approved applications yet.' : 'No rejected applications.'}
          </p>
          {status === 'pending' && <p className="text-xs text-gray-400 mt-1">Share the join link above to get some.</p>}
        </div>
      ) : (
        <div className="space-y-3">
          {list.map((a) => (
            <div key={a._id} className="bg-white rounded-2xl shadow-card p-4 space-y-3">
              <div className="flex items-start gap-3">
                <button onClick={() => setViewImg({ src: a.photo, label: `${a.name} — photo` })} className="flex-shrink-0">
                  <img src={a.photo} alt="" className="w-14 h-14 rounded-full object-cover border border-gray-100" />
                </button>
                <div className="min-w-0 flex-1">
                  <p className="font-bold text-gray-900 truncate">{a.name}</p>
                  <p className="text-xs text-gray-500">Applied {when(a.createdAt)}</p>
                  {status === 'approved' && (
                    <p className="text-xs font-semibold text-green-700 mt-0.5">
                      Approved{a.user_id?.staff_id ? ` · Staff ID ${a.user_id.staff_id}` : ''}{a.reviewed_by?.name ? ` · by ${a.reviewed_by.name}` : ''}
                    </p>
                  )}
                  {status === 'rejected' && (
                    <p className="text-xs font-semibold text-red-600 mt-0.5">
                      Rejected{a.reject_reason ? `: ${a.reject_reason}` : ''}{a.reviewed_by?.name ? ` · by ${a.reviewed_by.name}` : ''}
                    </p>
                  )}
                </div>
              </div>

              <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm">
                <dt className="text-gray-500">Phone</dt>
                <dd><a href={`tel:${local(a.phone)}`} className="text-orange-700 font-semibold">{local(a.phone)}</a></dd>
                <dt className="text-gray-500">Email</dt>
                <dd className="break-all">{a.email}</dd>
                <dt className="text-gray-500">Branch</dt>
                <dd>{a.branch || <span className="text-gray-400">Not given</span>}</dd>
                <dt className="text-gray-500">Ghana Card</dt>
                <dd className="font-mono">{a.ghana_card_id}</dd>
                {a.note && (<><dt className="text-gray-500">Note</dt><dd className="text-gray-700">{a.note}</dd></>)}
              </dl>

              <div className="grid grid-cols-2 gap-2">
                {[['ghana_card_front', 'Card front'], ['ghana_card_back', 'Card back']].map(([k, label]) => (
                  <button key={k} onClick={() => setViewImg({ src: a[k], label: `${a.name} — ${label}` })}
                    className="relative rounded-xl overflow-hidden border border-gray-100 bg-gray-50 aspect-[16/10]">
                    <img src={a[k]} alt={label} className="w-full h-full object-cover" />
                    <span className="absolute bottom-1 left-1 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px] font-semibold">{label}</span>
                  </button>
                ))}
              </div>

              {status === 'pending' && (
                <div className="grid grid-cols-2 gap-2 pt-1">
                  <button onClick={() => setRejectFor({ app: a, reason: '', notify: true })}
                    className="py-2.5 text-sm font-semibold rounded-xl border-2 border-red-200 text-red-600 hover:bg-red-50">
                    Reject
                  </button>
                  <button onClick={() => setApproveFor({ app: a, branch: a.branch || '' })}
                    className="py-2.5 text-sm font-semibold rounded-xl bg-green-600 text-white hover:bg-green-700">
                    ✓ Approve
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Approve */}
      {approveFor && (
        <Modal title={`Approve ${approveFor.app.name}?`} onClose={() => !busy && setApproveFor(null)}>
          <p className="text-sm text-gray-600">
            This creates their staff account with a new Staff ID. They log in with the password they chose on the form,
            and get a text with their Staff ID.
          </p>
          <label className="block text-sm font-semibold text-gray-700 mt-3 mb-1.5">Branch</label>
          <input value={approveFor.branch} onChange={(e) => setApproveFor((s) => ({ ...s, branch: e.target.value }))}
            placeholder="e.g. Bogoso"
            className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500" />
          <p className="text-xs text-gray-500 mt-1">Check the Ghana Card photos match the person before approving.</p>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setApproveFor(null)} disabled={busy}
              className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
            <button onClick={approve} disabled={busy}
              className="flex-1 py-3 bg-green-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60 flex items-center justify-center gap-2">
              {busy && <LoadingSpinner size="sm" color="white" />} Approve
            </button>
          </div>
        </Modal>
      )}

      {/* Reject */}
      {rejectFor && (
        <Modal title={`Reject ${rejectFor.app.name}?`} onClose={() => !busy && setRejectFor(null)}>
          <label className="block text-sm font-semibold text-gray-700 mb-1.5">Reason (optional)</label>
          <textarea rows={3} maxLength={300} value={rejectFor.reason}
            onChange={(e) => setRejectFor((s) => ({ ...s, reason: e.target.value }))}
            placeholder="e.g. The Ghana Card photo is not clear. Please apply again."
            className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500" />
          <label className="flex items-center gap-2 mt-3 text-sm text-gray-700">
            <input type="checkbox" checked={rejectFor.notify} onChange={(e) => setRejectFor((s) => ({ ...s, notify: e.target.checked }))} />
            Text them that they were not accepted{rejectFor.reason.trim() ? ' (with the reason)' : ''}
          </label>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setRejectFor(null)} disabled={busy}
              className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
            <button onClick={reject} disabled={busy}
              className="flex-1 py-3 bg-red-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60 flex items-center justify-center gap-2">
              {busy && <LoadingSpinner size="sm" color="white" />} Reject
            </button>
          </div>
        </Modal>
      )}

      {viewImg && (
        <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-center p-4" onClick={() => setViewImg(null)}>
          <p className="text-white text-sm font-semibold mb-3">{viewImg.label}</p>
          <img src={viewImg.src} alt={viewImg.label} className="max-w-full max-h-[80vh] rounded-xl" />
          <p className="text-white/60 text-xs mt-3">Tap anywhere to close</p>
        </div>
      )}
    </div>
  )
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black text-gray-900 mb-2">{title}</h3>
        {children}
      </div>
    </div>
  )
}
