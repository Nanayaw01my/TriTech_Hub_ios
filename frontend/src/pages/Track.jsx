import React, { useCallback, useEffect, useMemo, useState } from 'react'
import axios from 'axios'
import toast from 'react-hot-toast'
import { formatDistanceToNowStrict } from 'date-fns'
import useLogo from '../hooks/useLogo'
import LoadingSpinner from '../components/LoadingSpinner'
import TrackerMap, { summarize, today, shiftDay, dayLabel, fmtMinutes, navigateUrl, ALERT_ICONS } from '../tracker/TrackerMap'
import { Toggle, Modal } from '../tracker/AdminExtras'

/**
 * Dan & Dor Tracker — the customer's page (dandorsolar.site/track).
 * Log in with Tracker ID + PIN (sent by SMS). Live map, route by day,
 * Guard, safe area, SMS alert switches, subscription renewal (Paystack).
 * Uses its own login (not the staff/customer accounts of the main app).
 */
const TOKEN = 'dd_trk_token'
const store = {
  get: () => { try { return localStorage.getItem(TOKEN) } catch { return null } },
  set: (v) => { try { v ? localStorage.setItem(TOKEN, v) : localStorage.removeItem(TOKEN) } catch { /* private mode */ } },
}
const ownerApi = axios.create({ baseURL: `${import.meta.env.VITE_API_URL || '/api'}/tracker/owner`, timeout: 30000 })
ownerApi.interceptors.request.use((c) => {
  const t = store.get()
  if (t) c.headers.Authorization = `Bearer ${t}`
  return c
})
const msg = (err, fallback) => (!err?.response ? 'No internet or the network is weak. Try again.' : err.response.data?.message || fallback)
const ago = (d) => (d ? `${formatDistanceToNowStrict(new Date(d))} ago` : 'never')
const date = (d) => (d ? new Date(d).toLocaleDateString('en-GH', { day: 'numeric', month: 'short', year: 'numeric' }) : '—')
const ghs = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH')}`

export default function Track() {
  const [token, setToken] = useState(store.get())
  useEffect(() => {
    const prev = document.title
    document.title = 'Track your vehicle | Dan & Dor Tracker'
    return () => { document.title = prev }
  }, [])
  const logout = () => { store.set(null); setToken(null) }
  return (
    <div className="min-h-screen bg-gray-50">
      {token ? <Home onLogout={logout} /> : <Login onIn={(t) => { store.set(t); setToken(t) }} />}
    </div>
  )
}

// ── Login ───────────────────────────────────────────────────────────────────
function Login({ onIn }) {
  const logo = useLogo()
  const [id, setId] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [forgot, setForgot] = useState(false)
  const [note, setNote] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    setError(''); setNote('')
    setBusy(true)
    try {
      if (forgot) {
        const { data } = await ownerApi.post('/forgot', { tracker_id: id })
        setNote(data.message)
        setForgot(false)
      } else {
        const { data } = await ownerApi.post('/login', { tracker_id: id, pin })
        onIn(data.data.token)
      }
    } catch (err) {
      setError(msg(err, 'Could not log in.'))
    } finally {
      setBusy(false)
    }
  }
  const input = 'w-full px-4 py-3.5 border-2 border-gray-200 rounded-2xl text-base focus:outline-none focus:border-orange-500'
  return (
    <div className="max-w-sm mx-auto px-4 py-10">
      <div className="text-center mb-6">
        <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-gradient-to-br from-orange-400 to-orange-500 overflow-hidden shadow-lg">
          <img src={logo} alt="Dan & Dor Solar" className="w-full h-full object-cover" onError={(e) => { e.currentTarget.style.display = 'none' }} />
        </div>
        <h1 className="text-2xl font-black text-gray-900">Dan &amp; Dor Tracker</h1>
        <p className="text-sm text-gray-500 mt-1">See where your vehicle is</p>
      </div>
      <form onSubmit={submit} className="bg-white rounded-3xl shadow-lg p-6 space-y-4">
        <div>
          <label className="block text-sm font-semibold text-gray-700 mb-1.5">Tracker ID</label>
          <input className={input} value={id} onChange={(e) => setId(e.target.value.toUpperCase())} placeholder="DDT0001" autoCapitalize="characters" autoComplete="username" />
        </div>
        {!forgot && (
          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-1.5">PIN</label>
            <input className={input} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} inputMode="numeric" type="password" autoComplete="current-password" placeholder="From your SMS" maxLength={8} />
          </div>
        )}
        {error && <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-2.5">{error}</p>}
        {note && <p className="text-sm text-green-800 bg-green-50 border border-green-200 rounded-xl p-2.5">{note}</p>}
        <button type="submit" disabled={busy} className="w-full py-3.5 bg-orange-600 text-white font-bold rounded-2xl disabled:opacity-60 flex items-center justify-center gap-2">
          {busy && <LoadingSpinner size="sm" color="white" />}{forgot ? 'Send me a new PIN' : 'Log in'}
        </button>
        <button type="button" onClick={() => { setForgot((f) => !f); setError(''); setNote('') }} className="w-full text-sm text-orange-700 font-semibold">
          {forgot ? '← Back to log in' : 'Forgot PIN?'}
        </button>
      </form>
      <p className="text-xs text-gray-500 text-center mt-6">Your Tracker ID and PIN came by SMS when you bought your tracker. Need help? Call Dan &amp; Dor Solar.</p>
    </div>
  )
}

// ── Logged in ───────────────────────────────────────────────────────────────
function Home({ onLogout }) {
  const [me, setMe] = useState(null)
  const [mapKey, setMapKey] = useState(undefined)
  const [day, setDay] = useState(today())
  const [points, setPoints] = useState(null)
  const [alerts, setAlerts] = useState([])
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState(null) // 'alerts' | 'area' | 'pin' | 'renew'
  const [payNote, setPayNote] = useState('')

  const handle = useCallback((err, fallback) => {
    if (err?.response?.data?.relogin) { onLogout(); return }
    toast.error(msg(err, fallback))
  }, [onLogout])

  const loadMe = useCallback(async () => {
    try {
      const { data } = await ownerApi.get('/me')
      setMe(data.data)
      return data.data
    } catch (err) { handle(err, 'Could not load your tracker.'); return null }
  }, [handle])

  const loadRoute = useCallback(async () => {
    try {
      const { data } = await ownerApi.get(`/points?date=${day}`)
      setPoints(data.data.points)
    } catch (err) {
      if (err?.response?.status !== 402) handle(err, 'Could not load the route.')
      setPoints([])
    }
  }, [day, handle])

  const loadAlerts = useCallback(() => ownerApi.get('/alerts').then((r) => setAlerts(r.data.data.alerts)).catch(() => {}), [])

  useEffect(() => {
    ownerApi.get('/map-config').then((r) => setMapKey(r.data.data.tomtom_key || null)).catch(() => setMapKey(null))
    loadMe()
  }, [loadMe])

  // Back from Paystack: /track?reference=TRK-…
  useEffect(() => {
    const ref = new URLSearchParams(window.location.search).get('reference')
    if (!ref) return
    window.history.replaceState(null, '', '/track')
    setPayNote('Checking your payment…')
    ownerApi.get(`/pay/verify/${encodeURIComponent(ref)}`)
      .then(({ data }) => { setPayNote(data.message); loadMe() })
      .catch((err) => setPayNote(msg(err, 'Could not check the payment yet. Refresh in a minute.')))
  }, [loadMe])

  const active = !!me?.subscription?.active
  useEffect(() => { if (active) { setPoints(null); loadRoute(); loadAlerts() } }, [active, loadRoute, loadAlerts])
  useEffect(() => {
    if (!active) return undefined
    const i = setInterval(() => { loadMe(); if (day === today()) loadRoute() }, 15000)
    return () => clearInterval(i)
  }, [active, day, loadMe, loadRoute])

  const sum = useMemo(() => summarize(points || []), [points])

  if (!me) return <div className="flex justify-center py-24"><LoadingSpinner size="lg" /></div>

  const name = me.label || [me.vehicle?.model, me.vehicle?.plate].filter(Boolean).join(' · ') || me.tracker_id
  const last = me.last
  const live = day === today() && last?.lat != null
  const markers = live ? [{ id: 'now', lat: last.lat, lng: last.lng, label: me.online ? 'Now' : `Last seen ${ago(me.last_seen_at)}`, color: me.online ? '#16a34a' : '#dc2626' }] : []
  const moving = me.online && (last?.speed_kmh || 0) > 3

  const call = async (fn, ok) => {
    setBusy(true)
    try { const { data } = await fn(); toast.success(ok || data.message); await loadMe() } catch (err) { handle(err, 'Could not save.') } finally { setBusy(false) }
  }

  return (
    <div className="max-w-lg mx-auto pb-10">
      <div className="bg-gradient-to-br from-orange-600 to-orange-500 text-white px-4 pt-5 pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-orange-100">Dan &amp; Dor Tracker · {me.tracker_id}</p>
            <h1 className="text-xl font-black truncate">{name}</h1>
            {me.owner_name && <p className="text-xs text-orange-100">{me.owner_name}</p>}
          </div>
          <button onClick={onLogout} className="px-3 py-1.5 text-xs font-semibold rounded-xl bg-white/15">Log out</button>
        </div>
      </div>

      <div className="px-4 -mt-1 space-y-3 pt-3">
        {payNote && <p className="text-sm bg-blue-50 border border-blue-200 text-blue-800 rounded-2xl p-3">{payNote}</p>}

        {!active ? (
          <div className="bg-white rounded-3xl shadow-card p-5 text-center space-y-3">
            <p className="text-4xl" aria-hidden>⏳</p>
            <p className="text-lg font-black text-gray-900">{me.subscription.status === 'none' ? 'Tracking is not paid yet' : 'Your tracking has ended'}</p>
            <p className="text-sm text-gray-600">
              {me.subscription.paid_until ? `It ended on ${date(me.subscription.paid_until)}. ` : ''}
              Renew to see your vehicle on the map and get alerts again.
            </p>
            <Plans plans={me.plans} onDone={setPayNote} handle={handle} />
          </div>
        ) : (
          <>
            {/* Status */}
            <div className="bg-white rounded-2xl shadow-card p-4 flex items-center gap-3">
              <span className={`w-3 h-3 rounded-full ${me.online ? 'bg-green-500' : 'bg-red-500'}`} />
              <div className="flex-1 min-w-0">
                <p className="font-bold text-gray-900">{!me.last_seen_at ? 'Waiting for the first report' : me.online ? (moving ? `Moving · ${Math.round(last.speed_kmh)} km/h` : 'Parked') : 'Not reporting'}</p>
                <p className="text-xs text-gray-500">Updated {ago(me.last_seen_at)}{me.battery_v != null ? ` · battery ${me.battery_v} V` : ''}</p>
              </div>
              {me.guard?.on && <span className="px-2 py-1 rounded-lg bg-purple-50 text-purple-700 text-[11px] font-bold">🛡️ GUARD</span>}
            </div>

            {me.guard?.tripped_at && (
              <div className="rounded-2xl bg-red-50 border border-red-200 p-3 text-sm text-red-700">
                🚨 <strong>Your vehicle moved while Guard was on</strong> ({ago(me.guard.tripped_at)}). Turn Guard off and on again to reset it.
              </div>
            )}

            {/* Map */}
            <div className="bg-white rounded-2xl shadow-card p-3 space-y-2">
              <div className="flex items-center justify-between">
                <button onClick={() => setDay((d) => shiftDay(d, -1))} className="px-3 py-1.5 rounded-xl border border-gray-200 text-sm" aria-label="Day before">‹</button>
                <span className="text-sm font-bold text-gray-800">{dayLabel(day)}</span>
                <button onClick={() => setDay((d) => shiftDay(d, 1))} disabled={day >= today()} className="px-3 py-1.5 rounded-xl border border-gray-200 text-sm disabled:opacity-40" aria-label="Next day">›</button>
              </div>
              {mapKey === undefined || points === null ? (
                <div className="h-[380px] flex items-center justify-center"><LoadingSpinner /></div>
              ) : (
                <TrackerMap tomtomKey={mapKey} markers={markers} route={points}
                  circle={me.area?.on ? me.area : null} ring={me.guard?.on ? { ...me.guard, radius_m: me.guard_metres || 150 } : null}
                  fitKey={`${day}-${points.length > 0}`} height={380} />
              )}
              {points && (
                <p className="text-xs text-gray-600 px-1">
                  {points.length === 0 ? 'No trips recorded this day.' : `${sum.km.toFixed(1)} km · moving ${fmtMinutes(sum.moving_min)} · top speed ${sum.top_kmh} km/h`}
                </p>
              )}
            </div>

            {/* Actions */}
            <div className="grid grid-cols-2 gap-2">
              <button disabled={busy || last?.lat == null} onClick={() => call(() => ownerApi.put('/guard', { on: !me.guard?.on }))}
                className={`py-3.5 rounded-2xl font-bold text-sm disabled:opacity-50 ${me.guard?.on ? 'bg-purple-600 text-white' : 'bg-white shadow-card text-gray-900'}`}>
                🛡️ {me.guard?.on ? 'Guard is ON' : 'Turn on Guard'}
              </button>
              {last?.lat != null ? (
                <a href={navigateUrl(last.lat, last.lng)} target="_blank" rel="noreferrer" className="py-3.5 rounded-2xl font-bold text-sm bg-white shadow-card text-gray-900 text-center">🧭 Directions</a>
              ) : <span />}
              <button onClick={() => setSheet('area')} className="py-3 rounded-2xl font-semibold text-sm bg-white shadow-card text-gray-800">🏠 Safe area {me.area?.on ? '(on)' : ''}</button>
              <button onClick={() => setSheet('alerts')} className="py-3 rounded-2xl font-semibold text-sm bg-white shadow-card text-gray-800">🔔 SMS alerts</button>
            </div>
            <p className="text-[11px] text-gray-500 px-1">Guard: when your vehicle is parked (e.g. at night), turn it on. You get an SMS if it moves more than {me.guard_metres || 150} m.</p>

            {/* Alerts */}
            <div className="bg-white rounded-2xl shadow-card p-4">
              <p className="text-sm font-bold text-gray-900 mb-1">Alerts</p>
              {alerts.length === 0 ? <p className="text-xs text-gray-500">No alerts.</p> : (
                <div className="divide-y divide-gray-50">
                  {alerts.slice(0, 15).map((a, i) => (
                    <div key={i} className="py-2 flex gap-2 text-sm">
                      <span aria-hidden>{ALERT_ICONS[a.type] || '🔔'}</span>
                      <div><p className="text-gray-800">{a.message}</p><p className="text-xs text-gray-400">{ago(a.at)}</p></div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Subscription */}
            <div className="bg-white rounded-2xl shadow-card p-4 flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-gray-900">Subscription</p>
                <p className="text-xs text-gray-500">
                  {me.subscription.status === 'grace' ? `Ended ${date(me.subscription.paid_until)} — renew now` : `Paid until ${date(me.subscription.paid_until)}`}
                </p>
              </div>
              <button onClick={() => setSheet('renew')} className="px-4 py-2 text-sm font-semibold rounded-xl bg-orange-600 text-white">Renew</button>
            </div>
          </>
        )}

        <button onClick={() => setSheet('pin')} className="w-full py-3 text-sm font-semibold text-gray-600">Change my PIN</button>
      </div>

      {sheet === 'alerts' && <AlertSheet me={me} onClose={() => setSheet(null)} call={call} />}
      {sheet === 'area' && <AreaSheet me={me} onClose={() => setSheet(null)} call={call} />}
      {sheet === 'pin' && <PinSheet onClose={() => setSheet(null)} handle={handle} />}
      {sheet === 'renew' && (
        <Modal title="Renew tracking" onClose={() => setSheet(null)}>
          <Plans plans={me.plans} onDone={(t) => { setPayNote(t); setSheet(null) }} handle={handle} />
        </Modal>
      )}
    </div>
  )
}

function Plans({ plans, onDone, handle }) {
  const [busy, setBusy] = useState(null)
  const pay = async (p) => {
    setBusy(p.id)
    try {
      const { data } = await ownerApi.post('/pay', { plan: p.id })
      onDone?.('Opening Paystack…')
      window.location.href = data.data.authorization_url
    } catch (err) { handle(err, 'Could not open Paystack.'); setBusy(null) }
  }
  if (!plans?.length) return <p className="text-sm text-gray-500">Call Dan &amp; Dor Solar to renew.</p>
  return (
    <div className="space-y-2 text-left">
      {plans.map((p) => (
        <button key={p.id} onClick={() => pay(p)} disabled={busy !== null}
          className="w-full flex items-center justify-between px-4 py-3.5 rounded-2xl border-2 border-gray-200 hover:border-orange-400 disabled:opacity-60">
          <span className="font-semibold text-gray-900">{p.label}</span>
          <span className="font-black text-orange-700">{busy === p.id ? 'Opening…' : ghs(p.price)}</span>
        </button>
      ))}
      <p className="text-[11px] text-gray-500 text-center">Pay with Mobile Money or card through Paystack.</p>
    </div>
  )
}

function AlertSheet({ me, onClose, call }) {
  const a = me.alerts || {}
  const save = (body) => call(() => ownerApi.put('/alerts', body), 'Saved')
  return (
    <Modal title="SMS alerts" onClose={onClose}>
      <div className="space-y-3">
        <Toggle label="Send me SMS alerts" on={a.sms !== false} onChange={(v) => save({ sms: v })} />
        <div className={`space-y-3 ${a.sms === false ? 'opacity-50' : ''}`}>
          <Toggle label="Power cut" hint="The tracker loses the vehicle battery" on={a.power !== false} onChange={(v) => save({ power: v })} />
          <Toggle label="Stopped reporting" hint="Switched off, removed, or no network for a while" on={a.offline !== false} onChange={(v) => save({ offline: v })} />
          <Toggle label="Guard" hint="Moves while Guard is on" on={a.guard !== false} onChange={(v) => save({ guard: v })} />
          <Toggle label="Leaves the safe area" on={a.area !== false} onChange={(v) => save({ area: v })} />
          <Toggle label="Over speed" on={!!a.overspeed} onChange={(v) => save({ overspeed: v })} />
          {a.overspeed && (
            <label className="flex items-center gap-2 text-sm text-gray-700">Speed limit
              <input type="number" min={20} max={250} defaultValue={a.speed_limit || 80} onBlur={(e) => save({ speed_limit: e.target.value })} className="w-20 px-2 py-1 border-2 border-gray-200 rounded-lg" /> km/h
            </label>
          )}
        </div>
        <button onClick={onClose} className="w-full mt-2 py-3 rounded-2xl bg-gray-900 text-white font-semibold text-sm">Done</button>
      </div>
    </Modal>
  )
}

function AreaSheet({ me, onClose, call }) {
  const [r, setR] = useState(me.area?.radius_m || 1000)
  return (
    <Modal title="Safe area" onClose={onClose}>
      <p className="text-sm text-gray-600">Draw a circle around where your vehicle is now. You get an SMS when it goes outside.</p>
      <select value={r} onChange={(e) => setR(Number(e.target.value))} className="mt-3 w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm">
        {[300, 500, 1000, 2000, 5000, 10000, 25000].map((x) => <option key={x} value={x}>{x >= 1000 ? `${x / 1000} km` : `${x} m`} around it</option>)}
      </select>
      <div className="flex gap-3 pt-4">
        {me.area?.on && <button onClick={() => call(() => ownerApi.put('/area', { on: false })).then(onClose)} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Turn off</button>}
        <button onClick={() => call(() => ownerApi.put('/area', { on: true, radius_m: r })).then(onClose)} className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl">Set it here</button>
      </div>
    </Modal>
  )
}

function PinSheet({ onClose, handle }) {
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    try {
      const { data } = await ownerApi.put('/pin', { current: cur, next })
      store.set(data.data.token)
      toast.success(data.message)
      onClose()
    } catch (err) { handle(err, 'Could not change it.') } finally { setBusy(false) }
  }
  const input = 'w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm'
  return (
    <Modal title="Change PIN" onClose={onClose}>
      <label className="block text-sm font-semibold text-gray-700 mb-1">Current PIN</label>
      <input className={input} type="password" inputMode="numeric" value={cur} onChange={(e) => setCur(e.target.value.replace(/\D/g, ''))} maxLength={8} />
      <label className="block text-sm font-semibold text-gray-700 mb-1 mt-3">New PIN (4–8 digits)</label>
      <input className={input} type="password" inputMode="numeric" value={next} onChange={(e) => setNext(e.target.value.replace(/\D/g, ''))} maxLength={8} />
      <div className="flex gap-3 pt-4">
        <button onClick={onClose} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
        <button onClick={save} disabled={busy} className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60">Save</button>
      </div>
    </Modal>
  )
}
