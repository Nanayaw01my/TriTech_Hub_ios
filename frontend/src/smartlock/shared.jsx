import React, { createContext, useContext, useState } from 'react'
import toast from 'react-hot-toast'
import api from '../api/axios'
import { saveBlob } from '../utils/download'

/** SmartLock pieces shared by its pages. */
export const sl = {
  get: (u, o) => api.get(`/smartlock${u}`, o),
  post: (u, b) => api.post(`/smartlock${u}`, b),
  put: (u, b) => api.put(`/smartlock${u}`, b),
  del: (u, b) => api.delete(`/smartlock${u}`, { data: b }),
}
export const errMsg = (e, d = 'Something went wrong.') => e?.response?.data?.message || d

export const ghs = (n) => `GHS ${Number(n || 0).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const ddmmyyyy = (d) => {
  if (!d) return '—'
  const x = new Date(d)
  return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`
}
export const dateTime = (d) => (d ? `${ddmmyyyy(d)} ${String(new Date(d).getUTCHours()).padStart(2, '0')}:${String(new Date(d).getUTCMinutes()).padStart(2, '0')}` : '—')
export const today = () => new Date().toISOString().slice(0, 10)

export const PRODUCT_LABEL = { power_station: 'Power station', battery: 'Battery', hybrid_inverter: 'Hybrid inverter', solar_home_system: 'Solar home system', other: 'Other' }
export const METHOD_LABEL = { cash: 'Cash', mtn_momo: 'MTN MoMo', telecel_cash: 'Telecel Cash', at_money: 'AT Money', bank: 'Bank' }
export const TYPE_LABEL = { D: 'Days', M: 'Test minutes', L: 'LOCK NOW', F: 'PAID OFF' }
export const STATUS = {
  ACTIVE: ['Active', 'bg-green-100 text-green-800'],
  EXPIRED: ['Locked / expired', 'bg-red-100 text-red-700'],
  PAID_OFF: ['Paid off', 'bg-blue-100 text-blue-800'],
  NOT_ACTIVATED: ['Not activated', 'bg-gray-100 text-gray-600'],
}
export const StatusBadge = ({ status }) => (
  <span className={`inline-block text-[11px] font-bold px-2 py-1 rounded-full whitespace-nowrap ${STATUS[status]?.[1] || 'bg-gray-100'}`}>{STATUS[status]?.[0] || status}</span>
)

export const input = 'w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-orange-500 outline-none bg-white'
export const Field = ({ label, hint, children }) => (
  <label className="block text-xs font-bold text-gray-700">
    {label}
    <div className="mt-1">{children}</div>
    {hint && <span className="block mt-1 text-[11px] font-normal text-gray-500">{hint}</span>}
  </label>
)
export const Card = ({ title, action, children, className = '' }) => (
  <div className={`bg-white rounded-2xl shadow-card p-4 mb-4 ${className}`}>
    {(title || action) && (
      <div className="flex items-center justify-between gap-3 mb-3">
        {title && <h3 className="text-sm font-black text-gray-900">{title}</h3>}
        {action}
      </div>
    )}
    {children}
  </div>
)
export const Btn = ({ kind = 'primary', className = '', ...p }) => (
  <button type="button" {...p}
    className={`px-4 py-2.5 rounded-xl text-sm font-bold disabled:opacity-50 ${kind === 'primary' ? 'bg-orange-600 text-white hover:bg-orange-700' : kind === 'danger' ? 'bg-red-600 text-white' : kind === 'dark' ? 'bg-gray-900 text-white' : 'border border-gray-300 text-gray-700 bg-white'} ${className}`} />
)

export async function downloadCsv(path, name) {
  try {
    const r = await api.get(`/smartlock${path}`, { responseType: 'blob' })
    await saveBlob(r.data, `${name}.csv`)
  } catch (e) { toast.error('Could not download the file.') }
}

// Who is using SmartLock (admin / office / staff, technician) and where the pages live.
export const SmartlockCtx = createContext({ me: null, base: '/admin/smartlock' })
export const useSL = () => useContext(SmartlockCtx)

/** A code, big, with everything to send it to the customer. */
export function CodeResult({ code, device, customer, payment, plan, onDone }) {
  const [busy, setBusy] = useState(false)
  const copy = async (text, what = 'Copied.') => {
    try { await navigator.clipboard.writeText(text); toast.success(what) } catch { toast('Press and hold to copy.') }
  }
  const sms = async () => {
    setBusy(true)
    try { const r = await sl.post(`/codes/${code._id}/sms`); toast.success(r.data?.message || 'SMS sent.') }
    catch (e) { toast.error(errMsg(e, 'The SMS could not be sent.')) } finally { setBusy(false) }
  }
  const adds = code.type === 'D' ? `${code.value} day${code.value === 1 ? '' : 's'}` : code.type === 'M' ? `${code.value} minute${code.value === 1 ? '' : 's'} (test)` : code.type === 'F' ? 'PAID OFF: unlocked for good' : 'LOCKS the device now'
  return (
    <div>
      <p className="text-sm text-gray-600">Device: <b className="text-gray-900">{device?.serial}</b>{customer?.name ? ` · ${customer.name}` : ''}</p>
      {payment && <p className="text-sm text-gray-600">Payment: <b className="text-gray-900">{ghs(payment.amount)}</b> · {METHOD_LABEL[payment.method]}</p>}
      <div className="my-4 rounded-2xl bg-gray-900 text-white text-center py-5">
        <p className="text-[11px] uppercase tracking-widest text-gray-400">Code · No. {code.counter}</p>
        <p className="font-mono font-black tracking-wider text-4xl sm:text-5xl mt-1">{code.code_display}</p>
        <button onClick={() => copy(code.code, 'Code copied.')} className="mt-2 text-xs font-bold text-orange-300">Copy code</button>
      </div>
      <p className="text-sm text-gray-800">Adds: <b>{adds}</b>{code.type !== 'F' && code.paid_until_after ? <> → paid until <b>{ddmmyyyy(code.paid_until_after)}</b></> : null}</p>
      {plan && plan.balance > 0 && <p className="text-xs text-gray-500 mt-0.5">Balance still owed: {ghs(plan.balance)}</p>}
      {code.type !== 'L' && code.type !== 'M' && (
        <div className="mt-3 rounded-xl bg-orange-50 border border-orange-100 p-3">
          <p className="text-xs text-gray-800 whitespace-pre-wrap">{code.message}</p>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-3">
            <Btn kind="light" onClick={() => copy(code.message, 'Message copied.')}>Copy</Btn>
            {code.links?.whatsapp ? <a href={code.links.whatsapp} target="_blank" rel="noopener noreferrer" className="px-4 py-2.5 rounded-xl text-sm font-bold bg-green-600 text-white text-center">WhatsApp</a> : <span />}
            {code.links?.sms ? <a href={code.links.sms} className="px-4 py-2.5 rounded-xl text-sm font-bold border border-gray-300 text-gray-700 bg-white text-center">SMS app</a> : <span />}
            <Btn kind="dark" disabled={busy} onClick={sms}>{busy ? 'Sending…' : 'Send SMS now'}</Btn>
          </div>
        </div>
      )}
      {onDone && <Btn kind="light" className="w-full mt-4" onClick={onDone}>Done</Btn>}
    </div>
  )
}

export const Modal = ({ title, onClose, children, wide }) => (
  <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={onClose}>
    <div className={`w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[92vh] overflow-y-auto p-5`} onClick={(e) => e.stopPropagation()}>
      {title && <h2 className="text-lg font-black text-gray-900 mb-3">{title}</h2>}
      {children}
    </div>
  </div>
)
