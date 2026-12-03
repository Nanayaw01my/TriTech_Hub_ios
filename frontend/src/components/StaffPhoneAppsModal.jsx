import React, { useEffect, useMemo, useState } from 'react'
import api from '../api/axios'
import toast from 'react-hot-toast'
import { formatDistanceToNow } from 'date-fns'

const ago = (d) => (d ? formatDistanceToNow(new Date(d), { addSuffix: true }) : 'never')

/**
 * Every app on one staff phone, each with an on/off switch. The phone applies
 * a change at its next check-in (it is told straight away when it is online).
 */
export default function StaffPhoneAppsModal({ phone, onClose }) {
  const [data, setData] = useState(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(null)

  const load = () => api.get(`/admin/staff-phones/${phone._id}/apps`)
    .then((r) => setData(r.data?.data || { apps: [] }))
    .catch(() => { setData({ apps: [] }); toast.error('Could not load the apps.') })
  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const setRule = async (app, rule) => {
    setBusy(app.package)
    try {
      const r = await api.put(`/admin/staff-phones/${phone._id}/apps`, { package: app.package, rule })
      toast.success(r.data?.message || 'Saved.')
      setData((d) => ({ ...d, apps: d.apps.map((a) => (a.package === app.package ? { ...a, rule } : a)) }))
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not save.')
    } finally {
      setBusy(null)
    }
  }

  const apps = useMemo(() => {
    const term = q.trim().toLowerCase()
    return (data?.apps || []).filter((a) => !term || a.name.toLowerCase().includes(term) || a.package.toLowerCase().includes(term))
  }, [data, q])

  // What the switch shows: what the admin chose, else what the phone is doing.
  const isOn = (a) => (a.rule === 'allow' ? true : a.rule === 'block' ? false : !a.hidden)
  const waiting = (a) => (a.rule === 'allow' && a.hidden) || (a.rule === 'block' && !a.hidden)
  const onCount = (data?.apps || []).filter(isOn).length

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
      <div className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-5 pt-5 pb-3 border-b border-gray-100">
          <h2 className="text-lg font-black text-gray-900">Apps on {phone.model}{phone.used_by ? ` · ${phone.used_by.name}` : ''}</h2>
          {data && (
            <p className="text-xs text-gray-500 mt-0.5">
              {data.apps.length ? `${onCount} of ${data.apps.length} on · list from the phone ${ago(data.reported_at)}` : ''}
              {data.restrict ? ' · Company rule: only allowed apps' : ' · Company rule: all apps'}
            </p>
          )}
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps"
            className="mt-3 w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-orange-500 outline-none" />
        </div>

        <div className="px-5 py-3 overflow-y-auto flex-1">
          {!data ? (
            <p className="text-sm text-gray-500 py-6 text-center">Loading…</p>
          ) : data.apps.length === 0 ? (
            <div className="py-6 text-center text-sm text-gray-600">
              <p className="font-bold">No app list from this phone yet.</p>
              <p className="mt-1">It sends one after it updates to lock app 1.146 or newer and checks in. Make sure it's on and online, then open this again.</p>
            </div>
          ) : apps.length === 0 ? (
            <p className="text-sm text-gray-500 py-6 text-center">No apps match.</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {apps.map((a) => {
                const on = isOn(a)
                return (
                  <li key={a.package} className="py-3 flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-bold text-gray-900 truncate">{a.name}</p>
                      <p className="text-[11px] text-gray-400 truncate">{a.package}</p>
                      <p className="text-[11px] mt-0.5">
                        {a.kept ? <span className="text-gray-500">Always on: the phone needs it</span>
                          : waiting(a) ? <span className="text-amber-700">Waiting for the phone to check in…</span>
                            : a.rule === 'default' ? <span className="text-gray-500">Company rule</span>
                              : <span className="text-orange-700">Set for this phone · <button className="underline" disabled={busy === a.package} onClick={() => setRule(a, 'default')}>use company rule</button></span>}
                        {a.missing && <span className="text-gray-400"> · not on the phone now</span>}
                      </p>
                    </div>
                    {a.kept ? (
                      <span className="text-xs font-bold text-gray-400">ON</span>
                    ) : (
                      <button type="button" role="switch" aria-checked={on} aria-label={`${a.name} ${on ? 'on' : 'off'}`}
                        disabled={busy === a.package} onClick={() => setRule(a, on ? 'block' : 'allow')}
                        className={`relative w-12 h-7 rounded-full flex-shrink-0 transition-colors disabled:opacity-50 ${on ? 'bg-green-600' : 'bg-gray-300'}`}>
                        <span className={`absolute top-0.5 w-6 h-6 bg-white rounded-full shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`} />
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </div>

        <div className="px-5 py-4 border-t border-gray-100">
          <p className="text-[11px] text-gray-500 mb-2">An app switched off disappears from the phone; switched on, it comes back. New apps can't be installed while the company rule is on.</p>
          <button type="button" onClick={onClose} className="w-full py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Done</button>
        </div>
      </div>
    </div>
  )
}
