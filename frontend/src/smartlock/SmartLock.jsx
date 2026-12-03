import React, { useEffect, useState } from 'react'
import { Routes, Route, NavLink, Navigate } from 'react-router-dom'
import { sl, SmartlockCtx } from './shared'
import Dashboard from './pages/Dashboard'
import Pay from './pages/Pay'
import Customers from './pages/Customers'
import CustomerDetail from './pages/CustomerDetail'
import Devices from './pages/Devices'
import NewDevice from './pages/NewDevice'
import DeviceDetail from './pages/DeviceDetail'
import Reports from './pages/Reports'
import Settings from './pages/Settings'

/**
 * The SmartLock section: solar equipment on installment, with offline unlock
 * codes. Its own tabs and pages, inside the app's normal layout.
 */
export default function SmartLock({ base }) {
  const [me, setMe] = useState(undefined)
  useEffect(() => { sl.get('/me').then((r) => setMe(r.data?.data || null)).catch(() => setMe(null)) }, [])

  if (me === undefined) return <div className="p-6 text-sm text-gray-500">Loading SmartLock…</div>
  if (me === null) return <div className="p-6 text-sm text-gray-600">SmartLock is not switched on for this account.</div>

  const tabs = [
    ['', 'Dashboard'], ['pay', 'Record payment'], ['customers', 'Customers'], ['devices', 'Devices'],
    ...(me.staff ? [] : [['reports', 'Reports']]),
    ...(me.admin || me.technician ? [['settings', me.admin ? 'Settings' : 'Technician']] : []),
  ]
  return (
    <SmartlockCtx.Provider value={{ me, base }}>
      <div className="max-w-4xl mx-auto px-4 pt-4 pb-32 lg:pb-8">
        <div className="flex items-center gap-2 mb-1">
          <span className="text-xl" aria-hidden>🔐</span>
          <h1 className="text-xl font-black text-gray-900">SmartLock</h1>
        </div>
        <p className="text-xs text-gray-500 mb-3">Solar equipment on installment · offline unlock codes</p>
        {!me.keys_ready && (
          <p className="mb-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-xl p-3">SmartLock is not fully set up: the server has no SMARTLOCK_MASTER_KEY, so devices can't be registered and codes can't be made. Ask whoever manages Render to add it.</p>
        )}
        <nav className="flex gap-1.5 overflow-x-auto pb-2 mb-3 -mx-1 px-1" aria-label="SmartLock">
          {tabs.map(([to, label]) => (
            <NavLink key={to} end={to === ''} to={to ? `${base}/${to}` : base}
              className={({ isActive }) => `shrink-0 px-3.5 py-2 rounded-xl text-sm font-bold ${isActive ? 'bg-orange-600 text-white' : 'bg-white text-gray-600 border border-gray-200'}`}>
              {label}
            </NavLink>
          ))}
        </nav>
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="pay" element={<Pay />} />
          <Route path="customers" element={<Customers />} />
          <Route path="customers/:id" element={<CustomerDetail />} />
          <Route path="devices" element={<Devices />} />
          <Route path="devices/new" element={<NewDevice />} />
          <Route path="devices/:id" element={<DeviceDetail />} />
          {!me.staff && <Route path="reports" element={<Reports />} />}
          {(me.admin || me.technician) && <Route path="settings" element={<Settings />} />}
          <Route path="*" element={<Navigate to={base} replace />} />
        </Routes>
      </div>
    </SmartlockCtx.Provider>
  )
}
