import React, { useCallback, useEffect, useState } from 'react'
import { Routes, Route, Link, useNavigate, useParams } from 'react-router-dom'
import toast from 'react-hot-toast'
import { formatDistanceToNowStrict } from 'date-fns'
import api from '../api/axios'
import LoadingSpinner from '../components/LoadingSpinner'
import { saveBlob } from '../utils/download'
import { Tabs, MapTab, AlertsTab, MoneyTab, SettingsTab, RouteCard, OwnerLoginCard, SubscriptionCard, AlertsCard, SubChip, useMapKey } from './AdminExtras'

/**
 * Dan & Dor Tracker (admin): trackers and their boards, the TomTom map,
 * alerts, subscriptions (money) and settings. Customers use /track.
 */
export default function Tracker({ base = '/admin/tracker' }) {
  const withTabs = (el, title) => (
    <>
      <div className="flex items-center gap-2 mb-3">
        <span className="text-xl" aria-hidden>📍</span>
        <h1 className="text-xl font-black text-gray-900">{title}</h1>
      </div>
      <Tabs base={base} />
      {el}
    </>
  )
  return (
    <div className="max-w-4xl mx-auto px-4 pt-4 pb-32 lg:pb-8">
      <Routes>
        <Route index element={<TrackerList base={base} />} />
        <Route path="map" element={withTabs(<MapTab base={base} />, 'Map')} />
        <Route path="alerts" element={withTabs(<AlertsTab />, 'Alerts')} />
        <Route path="money" element={withTabs(<MoneyTab base={base} />, 'Money')} />
        <Route path="settings" element={withTabs(<SettingsTab />, 'Tracker settings')} />
        <Route path=":id" element={<TrackerDetail base={base} />} />
      </Routes>
    </div>
  )
}

const VEHICLES = [['motorbike', 'Motorbike'], ['tricycle', 'Tricycle (aboboyaa / pragya)'], ['car', 'Car'], ['bus', 'Bus'], ['truck', 'Truck'], ['other', 'Other']]
const ago = (d) => (d ? `${formatDistanceToNowStrict(new Date(d))} ago` : 'never')
const msg = (err, fallback) => err?.response?.data?.message || fallback
const gmaps = (lat, lng) => `https://www.google.com/maps?q=${lat},${lng}`

function StateChip({ t }) {
  const [text, cls] = t.status === 'disabled'
    ? ['Switched off', 'bg-gray-100 text-gray-500']
    : !t.last_seen_at
      ? ['Never reported', 'bg-amber-50 text-amber-700']
      : t.online
        ? ['Online', 'bg-green-50 text-green-700']
        : ['Offline', 'bg-red-50 text-red-600']
  return <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold whitespace-nowrap ${cls}`}>{text}</span>
}

function signalText(q) {
  if (q === null || q === undefined || q === 99) return 'unknown'
  if (q >= 20) return `${q}/31 (strong)`
  if (q >= 12) return `${q}/31 (good)`
  if (q >= 7) return `${q}/31 (weak)`
  return `${q}/31 (very weak)`
}

// ── List ────────────────────────────────────────────────────────────────────
function TrackerList({ base }) {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [adding, setAdding] = useState(false)
  const [keyInfo, setKeyInfo] = useState(null)
  const navigate = useNavigate()

  const load = useCallback(async (quiet) => {
    if (!quiet) setError('')
    try {
      const { data: r } = await api.get(`/tracker/trackers${q ? `?q=${encodeURIComponent(q)}` : ''}`)
      setData(r.data)
      setError('')
    } catch (err) {
      if (!quiet) setError(msg(err, 'Could not load trackers.'))
    }
  }, [q])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const i = setInterval(() => load(true), 20000)
    return () => clearInterval(i)
  }, [load])

  return (
    <>
      <div className="flex items-start justify-between gap-3 mb-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xl" aria-hidden>📍</span>
            <h1 className="text-xl font-black text-gray-900">Dan &amp; Dor Tracker</h1>
          </div>
          <p className="text-xs text-gray-500 mt-0.5">
            {data ? `${data.counts.online} online · ${data.counts.total} tracker${data.counts.total === 1 ? '' : 's'}` : 'GPS trackers'}
          </p>
        </div>
        <button onClick={() => setAdding(true)} className="px-4 py-2.5 bg-orange-600 text-white text-sm font-semibold rounded-2xl hover:bg-orange-700">
          + Add tracker
        </button>
      </div>

      <Tabs base={base} />
      <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search ID, name, plate or owner"
        className="w-full mb-4 px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500" />

      {error ? (
        <div className="bg-white rounded-2xl p-8 text-center shadow-card space-y-3">
          <p className="text-sm text-gray-600">{error}</p>
          <button onClick={() => load()} className="px-4 py-2 text-sm font-semibold rounded-xl bg-orange-600 text-white">↻ Try again</button>
        </div>
      ) : !data ? (
        <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
      ) : data.trackers.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center shadow-card">
          <p className="text-gray-700 font-semibold">{q ? 'No tracker matches.' : 'No trackers yet.'}</p>
          {!q && <p className="text-xs text-gray-500 mt-1">Tap “Add tracker” to get the settings file for your first board.</p>}
        </div>
      ) : (
        <div className="bg-white rounded-2xl shadow-card divide-y divide-gray-50">
          {data.trackers.map((t) => (
            <button key={t._id} onClick={() => navigate(`${base}/${t._id}`)} className="w-full text-left px-4 py-3.5 flex items-center gap-3 hover:bg-gray-50">
              <div className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${t.status === 'disabled' ? 'bg-gray-300' : t.online ? 'bg-green-500' : t.last_seen_at ? 'bg-red-400' : 'bg-amber-400'}`} />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="font-bold text-gray-900 truncate">{t.tracker_id}{t.label ? ` · ${t.label}` : ''}</p>
                </div>
                <p className="text-xs text-gray-500 truncate">
                  {[t.vehicle?.plate, t.owner?.name].filter(Boolean).join(' · ') || 'No details yet'}
                </p>
                <p className="text-xs text-gray-400">
                  Last report {ago(t.last_seen_at)}
                  {t.last?.speed_kmh > 2 ? ` · ${Math.round(t.last.speed_kmh)} km/h` : ''}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <StateChip t={t} />
                {t.sub && t.sub.status !== 'active' && <SubChip sub={t.sub} />}
              </div>
            </button>
          ))}
        </div>
      )}

      {adding && (
        <TrackerForm
          onClose={() => setAdding(false)}
          onSaved={(r) => { setAdding(false); setKeyInfo({ ...r, first: true }); load(true) }}
        />
      )}
      {keyInfo && <KeyModal info={keyInfo} onClose={() => { const id = keyInfo.tracker?._id; setKeyInfo(null); if (id) navigate(`${base}/${id}`) }} />}
    </>
  )
}

// ── Add / edit form ─────────────────────────────────────────────────────────
function TrackerForm({ tracker, onClose, onSaved }) {
  const [f, setF] = useState({
    label: tracker?.label || '',
    type: tracker?.vehicle?.type || 'motorbike',
    plate: tracker?.vehicle?.plate || '',
    model: tracker?.vehicle?.model || '',
    color: tracker?.vehicle?.color || '',
    owner_name: tracker?.owner?.name || '',
    owner_phone: tracker?.owner?.phone || '',
    notes: tracker?.notes || '',
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((s) => ({ ...s, [k]: e.target.value }))
  const input = 'w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm focus:outline-none focus:border-orange-500'

  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    const body = {
      label: f.label, notes: f.notes,
      vehicle: { type: f.type, plate: f.plate, model: f.model, color: f.color },
      owner: { name: f.owner_name, phone: f.owner_phone },
    }
    try {
      const { data } = tracker
        ? await api.put(`/tracker/trackers/${tracker._id}`, body)
        : await api.post('/tracker/trackers', body)
      toast.success(data.message)
      onSaved(data.data)
    } catch (err) {
      toast.error(msg(err, 'Could not save.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={tracker ? `Edit ${tracker.tracker_id}` : 'Add a tracker'} onClose={() => !busy && onClose()}>
      <form onSubmit={save} className="space-y-3">
        {!tracker && <p className="text-xs text-gray-500">The Tracker ID (DDT0001 …) is given automatically. You can fill the owner in later.</p>}
        <Field label="Name on the list (optional)"><input className={input} value={f.label} onChange={set('label')} placeholder="e.g. Kofi's motorbike" /></Field>
        <Field label="Vehicle">
          <select className={input} value={f.type} onChange={set('type')}>
            {VEHICLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Number plate"><input className={input} value={f.plate} onChange={set('plate')} placeholder="M-24-WR 1234" autoCapitalize="characters" /></Field>
          <Field label="Colour"><input className={input} value={f.color} onChange={set('color')} placeholder="Red" /></Field>
        </div>
        <Field label="Make / model"><input className={input} value={f.model} onChange={set('model')} placeholder="e.g. Haojue 125" /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Owner's name"><input className={input} value={f.owner_name} onChange={set('owner_name')} /></Field>
          <Field label="Owner's phone"><input className={input} value={f.owner_phone} onChange={set('owner_phone')} inputMode="tel" placeholder="0244123456" /></Field>
        </div>
        <Field label="Notes"><textarea className={input} rows={2} value={f.notes} onChange={set('notes')} /></Field>
        <div className="flex gap-3 pt-2">
          <button type="button" onClick={onClose} disabled={busy} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
          <button type="submit" disabled={busy} className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60 flex items-center justify-center gap-2">
            {busy && <LoadingSpinner size="sm" color="white" />} {tracker ? 'Save' : 'Add tracker'}
          </button>
        </div>
      </form>
    </Modal>
  )
}

// ── The settings file (key shown once) ─────────────────────────────────────
function KeyModal({ info, onClose }) {
  const copy = async () => {
    try { await navigator.clipboard.writeText(info.config_h); toast.success('Copied') } catch { toast.error('Copy did not work: use Download') }
  }
  const download = () => saveBlob(new Blob([info.config_h], { type: 'text/plain' }), 'config.h')
  return (
    <Modal title={info.first ? `${info.tracker?.tracker_id} added` : 'New device key'} onClose={onClose}>
      <p className="text-sm text-gray-700">
        Put this file on the board as <strong>config.h</strong> (next to dandor-tracker.ino), then upload the code.
      </p>
      <p className="mt-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-xl p-2.5">
        The key is shown only now. Copy or download it before closing. If you lose it, make a new key.
      </p>
      <pre className="mt-3 p-3 bg-gray-900 text-green-200 text-[11px] leading-relaxed rounded-xl overflow-x-auto whitespace-pre">{info.config_h}</pre>
      <div className="grid grid-cols-2 gap-2 mt-3">
        <button onClick={copy} className="py-2.5 text-sm font-semibold rounded-xl border-2 border-gray-200 text-gray-700">Copy</button>
        <button onClick={download} className="py-2.5 text-sm font-semibold rounded-xl bg-orange-600 text-white">Download config.h</button>
      </div>
      <button onClick={onClose} className="w-full mt-2 py-2.5 text-sm font-semibold rounded-xl text-gray-500">I have saved it — close</button>
    </Modal>
  )
}

// ── One tracker ─────────────────────────────────────────────────────────────
function TrackerDetail({ base }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [editing, setEditing] = useState(false)
  const [timing, setTiming] = useState(null)
  const [keyInfo, setKeyInfo] = useState(null)
  const [busy, setBusy] = useState(false)
  const mapKey = useMapKey()

  const load = useCallback(async (quiet) => {
    try {
      const { data: r } = await api.get(`/tracker/trackers/${id}`)
      setData(r.data)
      setError('')
    } catch (err) {
      if (!quiet) setError(msg(err, 'Could not load this tracker.'))
    }
  }, [id])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    const i = setInterval(() => load(true), 15000)
    return () => clearInterval(i)
  }, [load])

  if (error) return (
    <div className="bg-white rounded-2xl p-8 text-center shadow-card space-y-3">
      <p className="text-sm text-gray-600">{error}</p>
      <Link to={base} className="text-orange-700 font-semibold text-sm">← All trackers</Link>
    </div>
  )
  if (!data) return <div className="flex justify-center py-16"><LoadingSpinner size="lg" /></div>
  const t = data.tracker
  const last = t.last || {}
  const refusedRecently = t.last_refused?.at && (!t.last_seen_at || new Date(t.last_refused.at) > new Date(t.last_seen_at))

  const put = async (body, done) => {
    setBusy(true)
    try {
      const { data: r } = await api.put(`/tracker/trackers/${t._id}`, body)
      toast.success(r.message)
      done?.()
      load(true)
    } catch (err) {
      toast.error(msg(err, 'Could not save.'))
    } finally {
      setBusy(false)
    }
  }

  const newKey = async () => {
    if (!window.confirm(`Make a new key for ${t.tracker_id}? The board stops reporting until you put the new config.h on it.`)) return
    setBusy(true)
    try {
      const { data: r } = await api.post(`/tracker/trackers/${t._id}/new-key`)
      setKeyInfo({ ...r.data, tracker: t })
      load(true)
    } catch (err) {
      toast.error(msg(err, 'Could not make a new key.'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    const typed = window.prompt(`Delete ${t.tracker_id} and all its route history? Type DELETE to confirm.`)
    if (!typed) return
    setBusy(true)
    try {
      const { data: r } = await api.delete(`/tracker/trackers/${t._id}`, { data: { confirm: typed } })
      toast.success(r.message)
      navigate(base)
    } catch (err) {
      toast.error(msg(err, 'Could not delete.'))
      setBusy(false)
    }
  }

  return (
    <div className="space-y-4">
      <Link to={base} className="text-sm text-orange-700 font-semibold">← All trackers</Link>

      <div className="bg-white rounded-2xl shadow-card p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-black text-gray-900">{t.tracker_id}</h1>
            {t.label && <p className="text-sm text-gray-700">{t.label}</p>}
            <p className="text-xs text-gray-500 mt-0.5">
              {[VEHICLES.find(([v]) => v === t.vehicle?.type)?.[1], t.vehicle?.model, t.vehicle?.color, t.vehicle?.plate].filter(Boolean).join(' · ')}
            </p>
          </div>
          <StateChip t={t} />
        </div>
        <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-sm mt-3">
          <dt className="text-gray-500">Owner</dt>
          <dd>{t.owner?.name || <span className="text-gray-400">Not set</span>}{t.owner?.phone ? <> · <a className="text-orange-700 font-semibold" href={`tel:${t.owner.phone}`}>{t.owner.phone}</a></> : ''}</dd>
          <dt className="text-gray-500">Last report</dt>
          <dd>{ago(t.last_seen_at)}{t.last_seen_at ? <span className="text-gray-400"> · {new Date(t.last_seen_at).toLocaleString('en-GH')}</span> : ''}</dd>
          {t.notes && (<><dt className="text-gray-500">Notes</dt><dd className="text-gray-700">{t.notes}</dd></>)}
        </dl>
        <button onClick={() => setEditing(true)} className="mt-3 px-3 py-1.5 text-xs font-bold rounded-xl border border-gray-200 text-gray-700">✏️ Edit details</button>
      </div>

      {refusedRecently && (
        <div className="rounded-2xl bg-red-50 border border-red-200 p-3 text-sm text-red-700">
          <strong>Board refused {ago(t.last_refused.at)}:</strong> {t.last_refused.reason}
        </div>
      )}
      {!t.last_seen_at && !refusedRecently && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-800">
          This board has not reported yet. Put its config.h on the board, upload the code, and watch the Serial Monitor (115200).
          The first report comes about a minute after it gets mobile data.
        </div>
      )}

      <RouteCard t={t} mapKey={mapKey} />
      {last.lat != null && (
        <p className="text-xs text-gray-500 -mt-2 px-1">
          Last fix {ago(last.fix_at)}: <span className="font-mono">{last.lat.toFixed(6)}, {last.lng.toFixed(6)}</span>
          {last.speed_kmh != null ? ` · ${Math.round(last.speed_kmh)} km/h` : ''}
          {last.sats != null ? ` · ${last.sats} satellites` : ''}
        </p>
      )}

      <SubscriptionCard t={t} payments={data.payments} plans={data.plans} onDone={() => load(true)} />
      <OwnerLoginCard t={t} onDone={() => load(true)} />
      <AlertsCard t={t} alerts={data.alerts} onDone={() => load(true)} put={(body) => api.put(`/tracker/trackers/${t._id}/alerts`, body)} />

      {/* Board health */}
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900 mb-2">Board</p>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
          <Stat label="Mobile signal" value={signalText(t.device?.signal)} />
          <Stat label="GPS satellites" value={t.device?.gps_sats ?? '—'} />
          <Stat label="SIM800L power" value={t.device?.module_v != null ? `${t.device.module_v} V${t.device.module_v < 3.6 ? ' (too low!)' : ''}` : '—'} />
          <Stat label="Vehicle battery" value={t.device?.ext_v != null ? `${t.device.ext_v} V` : 'not wired'} />
          <Stat label="Points waiting on board" value={t.device?.queued ?? '—'} />
          <Stat label="Running for" value={t.device?.uptime_s != null ? formatDistanceToNowStrict(Date.now() - t.device.uptime_s * 1000) : '—'} />
          <Stat label="Firmware" value={t.device?.fw || '—'} />
          <Stat label="Reports / points" value={`${t.reports || 0} / ${t.points_total || 0}`} />
        </dl>
      </div>

      {/* Recent points */}
      <div className="bg-white rounded-2xl shadow-card p-4">
        <p className="text-sm font-bold text-gray-900 mb-2">Latest points</p>
        {data.points.length === 0 ? (
          <p className="text-sm text-gray-500">None yet.</p>
        ) : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-gray-500">
                  <th className="px-1 py-1 font-semibold">Time</th>
                  <th className="px-1 py-1 font-semibold">Speed</th>
                  <th className="px-1 py-1 font-semibold">Sats</th>
                  <th className="px-1 py-1 font-semibold">Position</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-50">
                {data.points.map((p) => (
                  <tr key={p._id || p.t}>
                    <td className="px-1 py-1.5 whitespace-nowrap">{new Date(p.t).toLocaleTimeString('en-GH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</td>
                    <td className="px-1 py-1.5">{p.spd != null ? `${Math.round(p.spd)} km/h` : '—'}</td>
                    <td className="px-1 py-1.5">{p.sat ?? '—'}</td>
                    <td className="px-1 py-1.5"><a className="font-mono text-orange-700" href={gmaps(p.lat, p.lng)} target="_blank" rel="noreferrer">{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</a></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Settings */}
      <div className="bg-white rounded-2xl shadow-card p-4 space-y-3">
        <p className="text-sm font-bold text-gray-900">Settings</p>
        <div className="flex items-center justify-between gap-3 text-sm">
          <div>
            <p className="text-gray-800">Send every <strong>{t.send_every_s}s</strong> while moving · position every <strong>{t.sample_every_s}s</strong></p>
            <p className="text-xs text-gray-500">Parked: one report every 10 min. Faster sending uses more SIM data.</p>
          </div>
          <button onClick={() => setTiming({ send: t.send_every_s, sample: t.sample_every_s })} className="px-3 py-1.5 text-xs font-bold rounded-xl border border-gray-200 text-gray-700 flex-shrink-0">Change</button>
        </div>
        <p className="text-xs text-gray-500">Device key ends in <span className="font-mono">…{t.key_hint}</span> (made {ago(t.key_set_at)}).</p>
        <div className="grid grid-cols-3 gap-2">
          <button disabled={busy} onClick={() => put({ status: t.status === 'active' ? 'disabled' : 'active' })}
            className="py-2.5 text-xs font-semibold rounded-xl border-2 border-gray-200 text-gray-700 disabled:opacity-60">
            {t.status === 'active' ? 'Switch off' : 'Switch on'}
          </button>
          <button disabled={busy} onClick={newKey} className="py-2.5 text-xs font-semibold rounded-xl border-2 border-gray-200 text-gray-700 disabled:opacity-60">New key</button>
          <button disabled={busy} onClick={remove} className="py-2.5 text-xs font-semibold rounded-xl border-2 border-red-200 text-red-600 disabled:opacity-60">Delete</button>
        </div>
      </div>

      {editing && <TrackerForm tracker={t} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(true) }} />}
      {keyInfo && <KeyModal info={keyInfo} onClose={() => setKeyInfo(null)} />}
      {timing && (
        <Modal title="Reporting times" onClose={() => !busy && setTiming(null)}>
          <Field label="Send to the server every (seconds, while moving)">
            <input type="number" min={15} max={3600} value={timing.send} onChange={(e) => setTiming((s) => ({ ...s, send: e.target.value }))}
              className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm" />
          </Field>
          <Field label="Take a position every (seconds)">
            <input type="number" min={2} max={600} value={timing.sample} onChange={(e) => setTiming((s) => ({ ...s, sample: e.target.value }))}
              className="w-full px-4 py-3 border-2 border-gray-200 rounded-2xl text-sm mt-0" />
          </Field>
          <p className="text-xs text-gray-500 mt-2">The board picks up the change on its next report.</p>
          <div className="flex gap-3 pt-4">
            <button onClick={() => setTiming(null)} className="flex-1 py-3 border-2 border-gray-200 rounded-2xl text-gray-700 font-semibold text-sm">Cancel</button>
            <button disabled={busy} onClick={() => put({ send_every_s: timing.send, sample_every_s: timing.sample }, () => setTiming(null))}
              className="flex-1 py-3 bg-orange-600 text-white font-semibold text-sm rounded-2xl disabled:opacity-60">Save</button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function Stat({ label, value }) {
  return (
    <div>
      <dt className="text-[11px] text-gray-500">{label}</dt>
      <dd className="text-gray-900 font-semibold">{value}</dd>
    </div>
  )
}

function Field({ label, children }) {
  return (
    <div className="mt-2 first:mt-0">
      <label className="block text-xs font-semibold text-gray-700 mb-1">{label}</label>
      {children}
    </div>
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
