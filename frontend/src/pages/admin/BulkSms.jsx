import React, { useCallback, useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { formatDistanceToNowStrict } from 'date-fns'
import api from '../../api/axios'
import LoadingSpinner from '../../components/LoadingSpinner'

/**
 * Admin → Bulk SMS: text customers, guarantors and staff at once.
 * Pick who, type the message ({name} = first name), check the count and the
 * SMS credit, send a test to yourself, then send. It sends in the background.
 */
const TEMPLATES = [
  ['Christmas', 'Merry Christmas {name}! Thank you for being part of Dan & Dor Solar. We wish you and your family a joyful and peaceful season. -Dan & Dor Solar'],
  ['New Year', 'Happy New Year {name}! Thank you for trusting Dan & Dor Solar. We wish you a blessed and prosperous year. -Dan & Dor Solar'],
  ['Payment reminder', 'Hello {name}, please remember to pay your installment on time to keep your phone unlocked. Pay at dandorsolar.site. Thank you. -Dan & Dor Solar'],
  ['Office closed', 'Hello {name}, our office will be closed on [day] and opens again on [day]. You can still pay at dandorsolar.site. -Dan & Dor Solar'],
]
const STATUS = [
  ['all', 'Everyone'],
  ['paying', 'Still paying (incl. overdue)'],
  ['overdue', 'Overdue only'],
  ['completed', 'Finished paying'],
]
const msg = (err, fallback) => err?.response?.data?.message || fallback
const n = (v) => Number(v || 0).toLocaleString()

export default function BulkSms() {
  const [who, setWho] = useState({ customers: true, guarantors: false, staff: false, status: 'all' })
  const [message, setMessage] = useState('')
  const [prev, setPrev] = useState(null)
  const [loadingPrev, setLoadingPrev] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState(null)
  const [open, setOpen] = useState(null) // broadcast details
  const box = useRef(null)

  const anyone = who.customers || who.guarantors || who.staff

  // Count who gets it (and SMS units) as the form changes.
  useEffect(() => {
    if (!anyone) { setPrev(null); return undefined }
    setLoadingPrev(true)
    const t = setTimeout(() => {
      api.post('/admin/bulk-sms/preview', { ...who, message })
        .then((r) => setPrev(r.data.data))
        .catch((err) => { setPrev(null); toast.error(msg(err, 'Could not count the people.')) })
        .finally(() => setLoadingPrev(false))
    }, 600)
    return () => clearTimeout(t)
  }, [who, message, anyone])

  const loadHistory = useCallback(() => api.get('/admin/bulk-sms').then((r) => setHistory(r.data.data.broadcasts)).catch(() => setHistory((h) => h || [])), [])
  useEffect(() => { loadHistory() }, [loadHistory])
  const sending = (history || []).some((b) => b.status === 'sending')
  useEffect(() => {
    if (!sending) return undefined
    const i = setInterval(loadHistory, 4000)
    return () => clearInterval(i)
  }, [sending, loadHistory])

  const insertName = () => {
    const el = box.current
    const at = el ? el.selectionStart : message.length
    const next = `${message.slice(0, at)}{name}${message.slice(at)}`
    setMessage(next.slice(0, 480))
    setTimeout(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + 6 } }, 0)
  }

  const test = async () => {
    setBusy(true)
    try { const { data } = await api.post('/admin/bulk-sms/test', { message }); toast.success(data.message) } catch (err) { toast.error(msg(err, 'Could not send the test.')) } finally { setBusy(false) }
  }

  const send = async () => {
    setBusy(true)
    try {
      const { data } = await api.post('/admin/bulk-sms', { ...who, message, confirm: typed })
      toast.success(data.message, { duration: 8000 })
      setConfirm(false); setTyped(''); setMessage('')
      loadHistory()
    } catch (err) { toast.error(msg(err, 'Could not send.')) } finally { setBusy(false) }
  }

  const short = prev && prev.balance != null && prev.credits_needed > prev.balance
  const canSend = anyone && message.trim().length >= 5 && prev && prev.total > 0 && !sending && !loadingPrev

  return (
    <div className="max-w-3xl mx-auto px-4 pt-4 pb-32 lg:pb-8 space-y-4">
      <div>
        <h1 className="text-2xl font-black text-gray-900">Bulk SMS</h1>
        <p className="text-sm text-gray-500">Text your customers, guarantors and staff at once. Each phone number gets it once.</p>
      </div>

      {/* Who */}
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
        <p className="text-sm font-bold text-gray-900">1. Who gets it</p>
        <div className="grid grid-cols-3 gap-2">
          {[['customers', 'Customers', '👤'], ['guarantors', 'Guarantors', '🤝'], ['staff', 'Staff (DSRs)', '🧑‍💼']].map(([k, label, icon]) => (
            <button key={k} type="button" onClick={() => setWho((w) => ({ ...w, [k]: !w[k] }))}
              className={`rounded-2xl border-2 p-3 text-center transition-colors ${who[k] ? 'border-orange-500 bg-orange-50' : 'border-gray-200 bg-white'}`}>
              <span className="block text-xl" aria-hidden>{icon}</span>
              <span className={`block text-xs font-bold mt-1 ${who[k] ? 'text-orange-700' : 'text-gray-600'}`}>{who[k] ? '✓ ' : ''}{label}</span>
              {prev && who[k] && <span className="block text-[11px] text-gray-500">{n(prev.counts[k])}</span>}
            </button>
          ))}
        </div>
        {(who.customers || who.guarantors) && (
          <label className="block text-xs font-semibold text-gray-700">Customers / guarantors of
            <select value={who.status} onChange={(e) => setWho((w) => ({ ...w, status: e.target.value }))}
              className="mt-1 w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm">
              {STATUS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
        )}
      </div>

      {/* Message */}
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
        <p className="text-sm font-bold text-gray-900">2. Message</p>
        <div className="flex flex-wrap gap-1.5">
          {TEMPLATES.map(([label, text]) => (
            <button key={label} type="button" onClick={() => setMessage(text)} className="px-2.5 py-1 text-xs font-semibold rounded-lg border border-gray-200 text-gray-600 hover:bg-gray-50">{label}</button>
          ))}
        </div>
        <textarea ref={box} rows={5} maxLength={480} value={message} onChange={(e) => setMessage(e.target.value)}
          placeholder="Type your message…  {name} becomes each person's first name."
          className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500" />
        <div className="flex items-center justify-between gap-2 text-xs">
          <button type="button" onClick={insertName} className="px-2.5 py-1 font-semibold rounded-lg bg-gray-100 text-gray-700">+ {'{name}'}</button>
          <span className={prev?.parts > 1 ? 'text-amber-700 font-semibold' : 'text-gray-500'}>
            {message.length}/480 characters{prev && message ? ` · ${prev.parts} SMS each` : ''}
          </span>
        </div>
        {prev?.unicode && message && (
          <p className="text-[11px] text-amber-800 bg-amber-50 rounded-lg p-2">Emoji or special characters (like ’ “ ”) make each SMS hold only 70 characters, so it costs more. Use plain text to save credit.</p>
        )}
        {prev?.example && (
          <div>
            <p className="text-[11px] text-gray-500 mb-1">What {prev.sample?.[0]?.name || 'they'} will see:</p>
            <div className="bg-gray-100 rounded-2xl rounded-tl-sm px-3 py-2 text-sm text-gray-800 whitespace-pre-wrap max-w-[90%]">{prev.example}</div>
          </div>
        )}
      </div>

      {/* Summary + send */}
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
        <p className="text-sm font-bold text-gray-900">3. Check and send</p>
        {!anyone ? <p className="text-sm text-gray-500">Pick who gets it.</p> : loadingPrev && !prev ? <LoadingSpinner /> : prev && (
          <>
            <p className="text-sm text-gray-800">
              <strong>{n(prev.total)}</strong> {prev.total === 1 ? 'person' : 'people'}
              {message ? <> · about <strong>{n(prev.credits_needed)}</strong> SMS credit{prev.credits_needed === 1 ? '' : 's'}</> : ''}
              {loadingPrev && <span className="text-gray-400"> · counting…</span>}
            </p>
            <p className={`text-xs ${short ? 'text-red-700 font-semibold' : 'text-gray-500'}`}>
              {prev.balance == null ? 'SMS credit: could not be read.' : `SMS credit left: ${n(prev.balance)}`}
              {short ? ' — not enough. Top up Arkesel first, or some people will not get it.' : ''}
            </p>
            {prev.sample?.length > 0 && (
              <details className="text-xs text-gray-600">
                <summary className="cursor-pointer font-semibold">See some of them</summary>
                <ul className="mt-1 space-y-0.5">
                  {prev.sample.map((s, i) => <li key={i}>{s.name || '—'} · {s.phone} · {s.roles}</li>)}
                  {prev.total > prev.sample.length && <li className="text-gray-400">… and {n(prev.total - prev.sample.length)} more</li>}
                </ul>
              </details>
            )}
          </>
        )}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <button onClick={test} disabled={busy || message.trim().length < 5} className="py-3 text-sm font-semibold rounded-2xl border-2 border-gray-200 text-gray-700 disabled:opacity-50">Send test to my phone</button>
          <button onClick={() => { setTyped(''); setConfirm(true) }} disabled={!canSend || busy} className="py-3 text-sm font-bold rounded-2xl bg-orange-600 text-white disabled:opacity-50">
            {prev?.total ? `Send to ${n(prev.total)}` : 'Send'}
          </button>
        </div>
        {sending && <p className="text-xs text-amber-700">A bulk SMS is still sending (below). Wait for it to finish before sending another.</p>}
      </div>

      {/* History */}
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900 mb-2">Sent before</p>
        {!history ? <LoadingSpinner /> : history.length === 0 ? <p className="text-xs text-gray-500">Nothing yet.</p> : (
          <div className="divide-y divide-gray-50">
            {history.map((b) => {
              const done = b.sent + b.failed
              const pct = b.total ? Math.round((done / b.total) * 100) : 0
              return (
                <button key={b._id} onClick={() => setOpen(b._id)} className="w-full text-left py-3 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-gray-500">{formatDistanceToNowStrict(new Date(b.createdAt))} ago{b.created_by?.name ? ` · ${b.created_by.name}` : ''}</span>
                    <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${b.status === 'sending' ? 'bg-blue-50 text-blue-700' : b.status === 'cancelled' ? 'bg-gray-100 text-gray-500' : 'bg-green-50 text-green-700'}`}>
                      {b.status === 'sending' ? `Sending ${pct}%` : b.status === 'cancelled' ? 'Stopped' : 'Done'}
                    </span>
                  </div>
                  <p className="text-sm text-gray-800 line-clamp-2">{b.message}</p>
                  <div className="h-1.5 bg-gray-100 rounded-full overflow-hidden"><div className="h-1.5 bg-green-500" style={{ width: `${b.total ? (b.sent / b.total) * 100 : 0}%` }} /></div>
                  <p className="text-[11px] text-gray-500">{n(b.sent)} sent{b.failed ? ` · ${n(b.failed)} failed` : ''} · {n(b.total)} people</p>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {confirm && prev && (
        <Modal title={`Send to ${n(prev.total)} people?`} onClose={() => !busy && setConfirm(false)}>
          <div className="bg-gray-100 rounded-2xl px-3 py-2 text-sm text-gray-800 whitespace-pre-wrap">{prev.example}</div>
          <p className="text-sm text-gray-700 mt-3">
            This uses about <strong>{n(prev.credits_needed)}</strong> SMS credits and can't be undone once sent.
          </p>
          <label className="block text-xs font-semibold text-gray-700 mt-3">Type <strong>SEND</strong> to confirm
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoCapitalize="characters" className="mt-1 w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm" />
          </label>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setConfirm(false)} disabled={busy} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
            <button onClick={send} disabled={busy || typed.trim().toUpperCase() !== 'SEND'} className="flex-1 py-3 bg-orange-600 text-white font-bold text-sm rounded-2xl disabled:opacity-50">
              {busy ? 'Starting…' : 'Send now'}
            </button>
          </div>
        </Modal>
      )}
      {open && <Details id={open} onClose={() => setOpen(null)} onChanged={loadHistory} />}
    </div>
  )
}

function Details({ id, onClose, onChanged }) {
  const [d, setD] = useState(null)
  const [busy, setBusy] = useState(false)
  const load = useCallback(() => api.get(`/admin/bulk-sms/${id}`).then((r) => setD(r.data.data)).catch(() => setD({ error: true })), [id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    if (d?.broadcast?.status !== 'sending') return undefined
    const i = setInterval(load, 4000)
    return () => clearInterval(i)
  }, [d, load])
  const act = async (path) => {
    setBusy(true)
    try { const { data } = await api.post(`/admin/bulk-sms/${id}/${path}`); toast.success(data.message); load(); onChanged() } catch (err) { toast.error(msg(err, 'Could not do that.')) } finally { setBusy(false) }
  }
  const b = d?.broadcast
  return (
    <Modal title="Bulk SMS" onClose={onClose}>
      {!d ? <LoadingSpinner /> : d.error ? <p className="text-sm text-gray-500">Could not load it.</p> : (
        <div className="space-y-3">
          <div className="bg-gray-100 rounded-2xl px-3 py-2 text-sm text-gray-800 whitespace-pre-wrap">{b.message}</div>
          <p className="text-sm text-gray-700">
            <strong>{n(b.sent)}</strong> sent · <strong>{n(b.failed)}</strong> failed · {n(b.total - b.sent - b.failed)} waiting · {n(b.total)} people · {b.parts} SMS each
          </p>
          <p className="text-xs text-gray-500">
            To: {[b.audience?.customers && 'customers', b.audience?.guarantors && 'guarantors', b.audience?.staff && 'staff'].filter(Boolean).join(', ')}
            {b.audience?.status && b.audience.status !== 'all' ? ` (${STATUS.find(([v]) => v === b.audience.status)?.[1]})` : ''}
            {b.created_by?.name ? ` · by ${b.created_by.name}` : ''} · {new Date(b.createdAt).toLocaleString('en-GH')}
          </p>
          {b.status === 'sending' && (
            <button onClick={() => act('stop')} disabled={busy} className="w-full py-2.5 text-sm font-semibold rounded-xl border-2 border-red-200 text-red-600">Stop sending</button>
          )}
          {d.failed.length > 0 && (
            <div>
              <p className="text-xs font-bold text-gray-900 mb-1">Did not go through ({d.failed.length})</p>
              <ul className="text-xs text-gray-600 max-h-40 overflow-y-auto space-y-0.5">
                {d.failed.map((f, i) => <li key={i}>{f.name || '—'} · {f.phone} · {f.roles}</li>)}
              </ul>
              {b.status !== 'sending' && (
                <button onClick={() => act('retry')} disabled={busy} className="mt-2 w-full py-2.5 text-sm font-semibold rounded-xl bg-orange-600 text-white">Try these again</button>
              )}
            </div>
          )}
          <button onClick={onClose} className="w-full py-2.5 text-sm font-semibold text-gray-500">Close</button>
        </div>
      )}
    </Modal>
  )
}

function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black text-gray-900 mb-3">{title}</h3>
        {children}
      </div>
    </div>
  )
}
