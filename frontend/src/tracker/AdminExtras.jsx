import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { NavLink, useNavigate } from 'react-router-dom'
import toast from 'react-hot-toast'
import { formatDistanceToNowStrict } from 'date-fns'
import api from '../api/axios'
import LoadingSpinner from '../components/LoadingSpinner'
import TrackerMap, { summarize, today, shiftDay, dayLabel, fmtMinutes, navigateUrl, ALERT_ICONS } from './TrackerMap'

/** Admin pieces for phases 2–5: tabs, map, alerts, money, settings and the cards on a tracker's page. */

const ago = (d) => (d ? `${formatDistanceToNowStrict(new Date(d))} ago` : 'never')
const msg = (err, fallback) => err?.response?.data?.message || fallback
const ghs = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`
const date = (d) => (d ? new Date(d).toLocaleDateString('en-GH', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const METHOD_LABELS = { paystack: 'Paystack', cash: 'Cash', mtn_momo: 'MTN MoMo', telecel_cash: 'Telecel Cash', at_money: 'AT Money', bank: 'Bank', free: 'Free / included' }

/** The TomTom key from the server (null = not set; undefined = loading). */
export function useMapKey(get = () => api.get('/tracker/map-config')) {
  const [key, setKey] = useState(undefined)
  useEffect(() => { get().then((r) => setKey(r.data?.data?.tomtom_key || null)).catch(() => setKey(null)) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return key
}

export function Tabs({ base }) {
  const tabs = [['', 'Trackers'], ['map', 'Map'], ['alerts', 'Alerts'], ['money', 'Money'], ['settings', 'Settings']]
  return (
    <div className="flex gap-1 bg-gray-100 p-1 rounded-2xl mb-4 overflow-x-auto">
      {tabs.map(([p, label]) => (
        <NavLink key={p} to={p ? `${base}/${p}` : base} end
          className={({ isActive }) => `flex-1 text-center whitespace-nowrap px-3 py-2 text-sm font-semibold rounded-xl ${isActive ? 'bg-white text-gray-900 shadow-sm' : 'text-gray-500'}`}>
          {label}
        </NavLink>
      ))}
    </div>
  )
}

export function SubChip({ sub }) {
  if (!sub) return null
  const [text, cls] = {
    active: [`Paid to ${date(sub.paid_until)}`, 'bg-blue-50 text-blue-700'],
    grace: ['Payment late', 'bg-amber-50 text-amber-700'],
    expired: ['Subscription ended', 'bg-red-50 text-red-600'],
    none: ['No subscription', 'bg-gray-100 text-gray-500'],
  }[sub.status] || ['', '']
  return <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold whitespace-nowrap ${cls}`}>{text}</span>
}

// ── Map tab: every tracker ──────────────────────────────────────────────────
export function MapTab({ base }) {
  const key = useMapKey()
  const [list, setList] = useState(null)
  const navigate = useNavigate()
  const load = useCallback(() => api.get('/tracker/trackers').then((r) => setList(r.data.data.trackers)).catch(() => setList((l) => l || [])), [])
  useEffect(() => { load(); const i = setInterval(load, 20000); return () => clearInterval(i) }, [load])
  const markers = useMemo(() => (list || []).filter((t) => t.last?.lat != null).map((t) => ({
    id: t._id, lat: t.last.lat, lng: t.last.lng,
    label: `${t.tracker_id}${t.vehicle?.plate ? ` · ${t.vehicle.plate}` : ''}`,
    color: t.status === 'disabled' ? '#9ca3af' : t.online ? '#16a34a' : '#dc2626',
    onClick: () => navigate(`${base}/${t._id}`),
  })), [list, base, navigate])
  if (key === undefined || !list) return <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
  return (
    <div className="space-y-3">
      {!key && <NoKeyNote />}
      <TrackerMap tomtomKey={key} markers={markers} fitKey={`all-${markers.length}`} height={520} />
      <p className="text-xs text-gray-500">
        {markers.length} of {list.length} tracker{list.length === 1 ? '' : 's'} on the map · green = online, red = offline · tap one to open it.
        Updates every 20 seconds.
      </p>
    </div>
  )
}

function NoKeyNote() {
  return (
    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-2.5">
      TomTom is not set up yet (no TOMTOM_API_KEY on the server), so this map uses OpenStreetMap.
    </p>
  )
}

// ── A tracker's map with its route for a day ────────────────────────────────
export function RouteCard({ t, mapKey }) {
  const [day, setDay] = useState(today())
  const [points, setPoints] = useState(null)
  const load = useCallback(async () => {
    const from = `${day}T00:00:00.000Z`
    const to = new Date(new Date(from).getTime() + 86400000 - 1).toISOString()
    try {
      const { data } = await api.get(`/tracker/trackers/${t._id}/points?from=${from}&to=${to}`)
      setPoints(data.data.points)
    } catch { setPoints((p) => p || []) }
  }, [t._id, day])
  useEffect(() => { setPoints(null); load() }, [load])
  useEffect(() => { if (day !== today()) return undefined; const i = setInterval(load, 20000); return () => clearInterval(i) }, [day, load])

  const sum = useMemo(() => summarize(points || []), [points])
  const live = day === today() && t.last?.lat != null
  const markers = live ? [{ id: 'now', lat: t.last.lat, lng: t.last.lng, label: t.online ? 'Now' : `Last seen ${ago(t.last_seen_at)}`, color: t.online ? '#16a34a' : '#dc2626' }] : []

  return (
    <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-gray-900">Map</p>
        <div className="flex items-center gap-1">
          <button onClick={() => setDay((d) => shiftDay(d, -1))} className="px-2.5 py-1 rounded-lg border border-gray-200 text-sm" aria-label="Day before">‹</button>
          <span className="text-xs font-semibold text-gray-700 w-24 text-center">{dayLabel(day)}</span>
          <button onClick={() => setDay((d) => shiftDay(d, 1))} disabled={day >= today()} className="px-2.5 py-1 rounded-lg border border-gray-200 text-sm disabled:opacity-40" aria-label="Next day">›</button>
        </div>
      </div>
      {mapKey === undefined || points === null ? (
        <div className="h-[340px] flex items-center justify-center"><LoadingSpinner /></div>
      ) : (
        <TrackerMap tomtomKey={mapKey} markers={markers} route={points}
          circle={t.area?.on ? t.area : null} ring={t.guard?.on ? { ...t.guard, radius_m: 150 } : null}
          fitKey={`${t._id}-${day}-${points.length > 0}`} height={340} />
      )}
      {points && (
        <p className="text-xs text-gray-600">
          {points.length === 0 ? 'No route recorded this day.'
            : `${sum.km.toFixed(1)} km · moving ${fmtMinutes(sum.moving_min)} · top speed ${sum.top_kmh} km/h · ${new Date(sum.first).toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit' })}–${new Date(sum.last).toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit' })}`}
        </p>
      )}
      {t.last?.lat != null && (
        <div className="flex gap-2">
          <a href={navigateUrl(t.last.lat, t.last.lng)} target="_blank" rel="noreferrer" className="px-3 py-2 text-xs font-semibold rounded-xl bg-orange-600 text-white">Directions to it</a>
          <a href={`https://www.google.com/maps?q=${t.last.lat},${t.last.lng}`} target="_blank" rel="noreferrer" className="px-3 py-2 text-xs font-semibold rounded-xl border border-gray-200 text-gray-700">Google Maps</a>
        </div>
      )}
      {mapKey === null && <NoKeyNote />}
    </div>
  )
}

// ── Owner login (PIN by SMS) ────────────────────────────────────────────────
export function OwnerLoginCard({ t, onDone }) {
  const [busy, setBusy] = useState(false)
  const send = async () => {
    if (t.has_pin && !window.confirm('Send a new PIN? The owner\'s old PIN stops working.')) return
    setBusy(true)
    try {
      const { data } = await api.post(`/tracker/trackers/${t._id}/send-pin`)
      if (data.data?.sms_sent) toast.success(data.message, { duration: 7000 }); else toast(data.message, { icon: '⚠️', duration: 9000 })
      onDone?.()
    } catch (err) { toast.error(msg(err, 'Could not send.')) } finally { setBusy(false) }
  }
  return (
    <div className="bg-white rounded-2xl shadow-card p-4">
      <p className="text-sm font-bold text-gray-900">Customer login</p>
      <p className="text-xs text-gray-500 mt-0.5">
        The owner tracks at <strong>dandorsolar.site/track</strong> with Tracker ID <strong>{t.tracker_id}</strong> and a PIN sent to their phone.
      </p>
      <p className="text-xs mt-2">{t.has_pin ? <>PIN sent {ago(t.owner?.pin_set_at)}.</> : <span className="text-amber-700 font-semibold">No PIN sent yet.</span>}</p>
      <button onClick={send} disabled={busy || !t.owner?.phone}
        className="mt-3 px-4 py-2 text-sm font-semibold rounded-xl bg-gray-900 text-white disabled:opacity-50">
        {busy ? 'Sending…' : t.has_pin ? 'Send a new PIN by SMS' : 'Send login by SMS'}
      </button>
      {!t.owner?.phone && <p className="text-xs text-red-600 mt-1">Add the owner's phone first (Edit details).</p>}
    </div>
  )
}

// ── Subscription ────────────────────────────────────────────────────────────
export function SubscriptionCard({ t, payments, plans, onDone }) {
  const [form, setForm] = useState(null)
  const [busy, setBusy] = useState(false)
  const sub = t.sub || {}
  const save = async () => {
    setBusy(true)
    try {
      const { data } = await api.post(`/tracker/trackers/${t._id}/payments`, form)
      toast.success(data.message)
      setForm(null)
      onDone?.()
    } catch (err) { toast.error(msg(err, 'Could not record.')) } finally { setBusy(false) }
  }
  const input = 'w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm'
  return (
    <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="text-sm font-bold text-gray-900">Subscription</p>
          <p className="text-xs text-gray-500 mt-0.5">
            {sub.status === 'none' ? 'Not paid yet: the owner cannot see the tracker.'
              : sub.status === 'expired' ? `Ended ${date(sub.paid_until)}: the owner cannot see the tracker or get alerts.`
                : sub.status === 'grace' ? `Ended ${date(sub.paid_until)} — ${sub.grace_days} grace days, then it stops.`
                  : `Active until ${date(sub.paid_until)} (${sub.days_left} day${sub.days_left === 1 ? '' : 's'} left).`}
          </p>
        </div>
        <SubChip sub={sub} />
      </div>
      <button onClick={() => setForm({ months: plans?.[0]?.months || 1, amount: plans?.[0]?.price || '', method: 'cash', note: '' })}
        className="px-4 py-2 text-sm font-semibold rounded-xl bg-orange-600 text-white">Record a payment</button>
      <p className="text-[11px] text-gray-400">The owner can also renew themselves with Paystack on the /track page.</p>
      {payments?.length > 0 && (
        <div className="divide-y divide-gray-50 border-t border-gray-100 pt-2">
          {payments.slice(0, 8).map((p) => (
            <div key={p._id} className="py-1.5 flex items-center justify-between text-xs gap-2">
              <span className="text-gray-700">{date(p.paid_at)} · {METHOD_LABELS[p.method] || p.method}{p.months ? ` · ${p.months} mo` : ''}{p.note && p.method !== 'paystack' ? ` · ${p.note}` : ''}</span>
              <span className="font-semibold text-gray-900 whitespace-nowrap">{ghs(p.amount)}</span>
            </div>
          ))}
        </div>
      )}
      {form && (
        <Modal title={`Payment for ${t.tracker_id}`} onClose={() => !busy && setForm(null)}>
          {plans?.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3">
              {plans.map((p) => (
                <button key={p.id} type="button" onClick={() => setForm((f) => ({ ...f, months: p.months, amount: p.price }))}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-xl border ${Number(form.months) === p.months && Number(form.amount) === p.price ? 'border-orange-500 bg-orange-50 text-orange-700' : 'border-gray-200 text-gray-600'}`}>
                  {p.label} · {ghs(p.price)}
                </button>
              ))}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <label className="text-xs font-semibold text-gray-700">Months<input className={input} type="number" min={1} max={60} value={form.months} onChange={(e) => setForm((f) => ({ ...f, months: e.target.value }))} /></label>
            <label className="text-xs font-semibold text-gray-700">Amount (GHS)<input className={input} type="number" min={0} step="0.01" value={form.amount} disabled={form.method === 'free'} onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))} /></label>
          </div>
          <label className="block text-xs font-semibold text-gray-700 mt-3">Paid by
            <select className={input} value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value }))}>
              {Object.entries(METHOD_LABELS).filter(([k]) => k !== 'paystack').map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </label>
          <label className="block text-xs font-semibold text-gray-700 mt-3">Note (optional)<input className={input} value={form.note} maxLength={200} onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))} /></label>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setForm(null)} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
            <button onClick={save} disabled={busy} className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60">Record</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ── Alerts, Guard, safe area ────────────────────────────────────────────────
const ALERT_SWITCHES = [
  ['power', 'Power cut', 'The tracker loses the vehicle battery'],
  ['offline', 'Stopped reporting', 'No report for a while (switched off, removed, no network)'],
  ['guard', 'Guard', 'Moves while Guard is on'],
  ['area', 'Safe area', 'Leaves the safe area'],
  ['overspeed', 'Over speed', 'Faster than the speed limit'],
]

export function AlertsCard({ t, alerts, onDone, put }) {
  const [radius, setRadius] = useState(t.area?.radius_m || 1000)
  const a = t.alerts || {}
  const save = (body, ok) => put(body).then(() => { if (ok) toast.success(ok); onDone?.() }).catch((err) => toast.error(msg(err, 'Could not save.')))
  return (
    <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
      <p className="text-sm font-bold text-gray-900">Alerts to the owner (SMS)</p>
      <Toggle label="Send SMS alerts" on={a.sms !== false} onChange={(v) => save({ sms: v })} />
      <div className={`space-y-2 ${a.sms === false ? 'opacity-50' : ''}`}>
        {ALERT_SWITCHES.map(([k, label, hint]) => (
          <Toggle key={k} label={label} hint={hint} on={k === 'overspeed' ? !!a[k] : a[k] !== false} onChange={(v) => save({ [k]: v })} />
        ))}
        {a.overspeed && (
          <label className="flex items-center gap-2 text-xs text-gray-700 pl-1">Speed limit
            <input type="number" min={20} max={250} defaultValue={a.speed_limit || 80} onBlur={(e) => save({ speed_limit: e.target.value }, 'Speed limit saved')}
              className="w-20 px-2 py-1 border-2 border-gray-200 rounded-lg" /> km/h
          </label>
        )}
      </div>

      <div className="grid grid-cols-2 gap-2 pt-2 border-t border-gray-100">
        <div className="rounded-xl border border-gray-100 p-3">
          <p className="text-xs font-bold text-gray-900">🛡️ Guard {t.guard?.on ? <span className="text-purple-700">ON</span> : <span className="text-gray-400">off</span>}</p>
          <p className="text-[11px] text-gray-500 mt-0.5">{t.guard?.tripped_at ? `Moved ${ago(t.guard.tripped_at)}!` : 'SMS if it moves 150 m'}</p>
          <button onClick={() => save({ guard: !t.guard?.on }, t.guard?.on ? 'Guard off' : 'Guard on')} className="mt-2 w-full py-1.5 text-xs font-semibold rounded-lg border border-gray-200">
            {t.guard?.on ? 'Turn off' : 'Turn on here'}
          </button>
        </div>
        <div className="rounded-xl border border-gray-100 p-3">
          <p className="text-xs font-bold text-gray-900">🏠 Safe area {t.area?.on ? <span className="text-green-700">ON</span> : <span className="text-gray-400">off</span>}</p>
          <select value={radius} onChange={(e) => setRadius(Number(e.target.value))} className="mt-1 w-full text-[11px] border border-gray-200 rounded-lg px-1 py-1">
            {[300, 500, 1000, 2000, 5000, 10000, 25000].map((r) => <option key={r} value={r}>{r >= 1000 ? `${r / 1000} km` : `${r} m`} around it</option>)}
          </select>
          <button onClick={() => save({ area: t.area?.on ? { on: false } : { on: true, radius_m: radius } }, t.area?.on ? 'Safe area off' : 'Safe area set')}
            className="mt-2 w-full py-1.5 text-xs font-semibold rounded-lg border border-gray-200">
            {t.area?.on ? 'Turn off' : 'Set here'}
          </button>
        </div>
      </div>

      <div className="pt-2 border-t border-gray-100">
        <p className="text-xs font-bold text-gray-900 mb-1">Recent alerts</p>
        {(!alerts || alerts.length === 0) ? <p className="text-xs text-gray-500">None yet.</p> : (
          <div className="divide-y divide-gray-50">
            {alerts.slice(0, 10).map((x) => <AlertRow key={x._id} a={x} />)}
          </div>
        )}
      </div>
    </div>
  )
}

function AlertRow({ a, showTracker }) {
  return (
    <div className="py-2 flex gap-2 text-xs">
      <span aria-hidden className="text-base leading-none">{ALERT_ICONS[a.type] || '🔔'}</span>
      <div className="min-w-0 flex-1">
        {showTracker && a.tracker && <p className="font-bold text-gray-900">{a.tracker.tracker_id}{a.tracker.owner?.name ? ` · ${a.tracker.owner.name}` : ''}</p>}
        <p className="text-gray-800">{a.message}</p>
        <p className="text-gray-400">
          {ago(a.at)} · {a.sms_sent ? 'SMS sent' : a.sms_note ? `No SMS: ${a.sms_note}` : 'Not texted'}
          {a.lat != null && <> · <a className="text-orange-700" href={`https://www.google.com/maps?q=${a.lat},${a.lng}`} target="_blank" rel="noreferrer">map</a></>}
        </p>
      </div>
    </div>
  )
}

export function AlertsTab() {
  const [alerts, setAlerts] = useState(null)
  useEffect(() => { api.get('/tracker/alerts').then((r) => setAlerts(r.data.data.alerts)).catch(() => setAlerts([])) }, [])
  if (!alerts) return <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
  return (
    <div className="bg-white rounded-2xl shadow-card px-4 py-2">
      {alerts.length === 0 ? <p className="text-sm text-gray-500 py-6 text-center">No alerts yet.</p>
        : <div className="divide-y divide-gray-50">{alerts.map((a) => <AlertRow key={a._id} a={a} showTracker />)}</div>}
    </div>
  )
}

// ── Money tab ───────────────────────────────────────────────────────────────
export function MoneyTab({ base }) {
  const [d, setD] = useState(null)
  const navigate = useNavigate()
  useEffect(() => { api.get('/tracker/reports').then((r) => setD(r.data.data)).catch(() => setD({ error: true })) }, [])
  if (!d) return <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
  if (d.error) return <p className="text-sm text-gray-500 text-center py-10">Could not load the figures.</p>
  const max = Math.max(1, ...d.months.map((m) => m.total))
  const Row = ({ r }) => (
    <button onClick={() => navigate(`${base}/${r._id}`)} className="w-full text-left py-2 flex items-center justify-between gap-2 text-sm">
      <span className="min-w-0 truncate"><strong>{r.tracker_id}</strong>{r.owner ? ` · ${r.owner}` : ''}{r.plate ? ` · ${r.plate}` : ''}</span>
      <SubChip sub={r.sub} />
    </button>
  )
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {[['Trackers', d.counts.trackers], ['Paying', d.counts.paying], ['Ending in 7 days', d.counts.expiring_7d], ['Not paying', d.counts.expired]].map(([l, v]) => (
          <div key={l} className="bg-white rounded-2xl shadow-card p-3">
            <p className="text-[11px] text-gray-500">{l}</p>
            <p className="text-xl font-black text-gray-900">{v}</p>
          </div>
        ))}
      </div>
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900 mb-3">Subscription money (last 6 months)</p>
        <div className="space-y-1.5">
          {d.months.map((m) => (
            <div key={m.month} className="flex items-center gap-2 text-xs">
              <span className="w-16 text-gray-500">{new Date(`${m.month}-01T00:00:00Z`).toLocaleDateString('en-GH', { month: 'short', year: '2-digit', timeZone: 'UTC' })}</span>
              <div className="flex-1 h-4 bg-gray-50 rounded"><div className="h-4 bg-orange-500 rounded" style={{ width: `${(m.total / max) * 100}%` }} /></div>
              <span className="w-24 text-right font-semibold text-gray-900">{ghs(m.total)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900">Ending in the next 7 days</p>
        {d.expiring.length === 0 ? <p className="text-xs text-gray-500 mt-1">None.</p> : <div className="divide-y divide-gray-50">{d.expiring.map((r) => <Row key={r._id} r={r} />)}</div>}
      </div>
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900">Not paying (ended or never paid)</p>
        {d.expired.length === 0 ? <p className="text-xs text-gray-500 mt-1">None.</p> : <div className="divide-y divide-gray-50">{d.expired.map((r) => <Row key={r._id} r={r} />)}</div>}
      </div>
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900 mb-1">Latest payments</p>
        {d.recent.length === 0 ? <p className="text-xs text-gray-500">None yet.</p> : (
          <div className="divide-y divide-gray-50">
            {d.recent.map((p) => (
              <div key={p._id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                <span className="text-gray-700 min-w-0 truncate"><strong>{p.tracker_id}</strong> · {date(p.paid_at)} · {METHOD_LABELS[p.method] || p.method}{p.months ? ` · ${p.months} mo` : ''}{p.recorded_by?.name ? ` · by ${p.recorded_by.name}` : ''}</span>
                <span className="font-semibold whitespace-nowrap">{ghs(p.amount)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ── Settings tab ────────────────────────────────────────────────────────────
export function SettingsTab() {
  const [s, setS] = useState(null)
  const [busy, setBusy] = useState(false)
  const mapKey = useMapKey()
  useEffect(() => { api.get('/tracker/settings').then((r) => setS(r.data.data)).catch(() => setS({ error: true })) }, [])
  if (!s) return <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
  if (s.error) return <p className="text-sm text-gray-500 text-center py-10">Could not load settings.</p>
  const set = (k) => (e) => setS((x) => ({ ...x, [k]: e.target.value }))
  const setPlan = (i, k, v) => setS((x) => ({ ...x, plans: x.plans.map((p, j) => (j === i ? { ...p, [k]: v } : p)) }))
  const save = async () => {
    setBusy(true)
    try {
      const { data } = await api.put('/tracker/settings', {
        plans: s.plans, free_months_new: s.free_months_new, grace_days: s.grace_days, power_low_v: s.power_low_v, sms_per_day: s.sms_per_day, company_copy: s.company_copy,
      })
      setS(data.data)
      toast.success('Saved')
    } catch (err) { toast.error(msg(err, 'Could not save.')) } finally { setBusy(false) }
  }
  const input = 'w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm'
  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-2">
        <p className="text-sm font-bold text-gray-900">Subscription plans</p>
        <p className="text-xs text-gray-500">What customers pay to keep tracking (shown on their /track page, paid by Paystack).</p>
        {s.plans.map((p, i) => (
          <div key={i} className="grid grid-cols-[1fr,1fr,1.4fr,auto] gap-2 items-end">
            <label className="text-[11px] text-gray-600">Months<input className={input} type="number" min={1} max={60} value={p.months} onChange={(e) => setPlan(i, 'months', e.target.value)} /></label>
            <label className="text-[11px] text-gray-600">Price GHS<input className={input} type="number" min={1} value={p.price} onChange={(e) => setPlan(i, 'price', e.target.value)} /></label>
            <label className="text-[11px] text-gray-600">Name<input className={input} value={p.label} onChange={(e) => setPlan(i, 'label', e.target.value)} placeholder="e.g. 3 months" /></label>
            <button onClick={() => setS((x) => ({ ...x, plans: x.plans.filter((_, j) => j !== i) }))} className="mb-1 px-2 py-2 text-red-600 text-sm" aria-label="Remove plan">✕</button>
          </div>
        ))}
        {s.plans.length < 6 && <button onClick={() => setS((x) => ({ ...x, plans: [...x.plans, { months: 6, price: 150, label: '6 months' }] }))} className="text-xs font-semibold text-orange-700">+ Add a plan</button>}
      </div>
      <div className="bg-white rounded-2xl shadow-card p-4 grid grid-cols-2 gap-3">
        <label className="text-xs font-semibold text-gray-700">Free months with a new tracker<input className={input} type="number" min={0} max={24} value={s.free_months_new} onChange={set('free_months_new')} /></label>
        <label className="text-xs font-semibold text-gray-700">Grace days after it ends<input className={input} type="number" min={0} max={30} value={s.grace_days} onChange={set('grace_days')} /></label>
        <label className="text-xs font-semibold text-gray-700">Power cut below (volts)<input className={input} type="number" min={3} max={30} step="0.5" value={s.power_low_v} onChange={set('power_low_v')} /></label>
        <label className="text-xs font-semibold text-gray-700">Most alert SMS per tracker per day<input className={input} type="number" min={0} max={100} value={s.sms_per_day} onChange={set('sms_per_day')} /></label>
        <div className="col-span-2"><Toggle label="Also text the company number for power cuts and Guard alerts" on={!!s.company_copy} onChange={(v) => setS((x) => ({ ...x, company_copy: v }))} /></div>
      </div>
      <button onClick={save} disabled={busy} className="w-full py-3 bg-orange-600 text-white font-semibold rounded-2xl disabled:opacity-60">{busy ? 'Saving…' : 'Save settings'}</button>
      <div className="bg-white rounded-2xl shadow-card p-4 text-xs text-gray-600 space-y-1">
        <p className="text-sm font-bold text-gray-900">Map</p>
        <p>{mapKey === undefined ? 'Checking…' : mapKey ? '✅ TomTom is set up (TOMTOM_API_KEY).' : '⚠️ No TOMTOM_API_KEY on the server: maps use OpenStreetMap.'}</p>
        <p>Customers log in at <strong>dandorsolar.site/track</strong>.</p>
      </div>
    </div>
  )
}

// ── Small parts ─────────────────────────────────────────────────────────────
export function Toggle({ label, hint, on, onChange }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="w-full flex items-center justify-between gap-3 text-left">
      <span>
        <span className="block text-sm text-gray-800">{label}</span>
        {hint && <span className="block text-[11px] text-gray-500">{hint}</span>}
      </span>
      <span className={`flex-shrink-0 w-11 h-6 rounded-full p-0.5 transition-colors ${on ? 'bg-green-500' : 'bg-gray-300'}`}>
        <span className={`block w-5 h-5 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
      </span>
    </button>
  )
}

export function Modal({ title, onClose, children }) {
  return (
    <div className="fixed inset-0 z-[1000] bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="bg-white w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl p-6 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-black text-gray-900 mb-3">{title}</h3>
        {children}
      </div>
    </div>
  )
}
