import React, { useState } from 'react'
import api from '../api/axios'
import toast from 'react-hot-toast'
import { displayEmail } from '../utils/customerEmail'

const input = 'mt-1 w-full px-3 py-2.5 border-2 border-gray-200 rounded-xl text-sm focus:border-orange-500 outline-none'

function Field({ label, children, hint }) {
  return (
    <label className="block text-xs font-bold text-gray-700">
      {label}
      {children}
      {hint && <span className="block mt-1 text-[11px] font-normal text-gray-500">{hint}</span>}
    </label>
  )
}

/**
 * Correct a customer's details. Phone, name and email also change on their
 * login, so SMS codes, reminders and receipts go to the new details.
 */
export default function EditCustomerModal({ customer, onClose, onSaved }) {
  const loc = customer.location || {}
  const g = customer.guarantor || {}
  const [f, setF] = useState({
    full_name: customer.full_name || '',
    phone: customer.phone || '',
    email: displayEmail(customer.email) || '',
    ghana_card_id: customer.ghana_card_id || '',
    occupation: customer.occupation || '',
    income_amount: customer.income?.amount ? String(customer.income.amount) : '',
    income_source: customer.income?.source || '',
    region: loc.region || '', district: loc.district || '', town: loc.town || '',
    landmark: loc.landmark || '', gps_address: loc.gps_address || '',
    g_name: g.full_name || '', g_phone: g.phone || '', g_card: g.ghana_card_id || '', g_rel: g.relationship || '',
  })
  const [busy, setBusy] = useState(false)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))

  const save = async (confirm = false) => {
    setBusy(true)
    try {
      const r = await api.put(`/admin/customers/${customer._id}`, {
        full_name: f.full_name, phone: f.phone, email: f.email, ghana_card_id: f.ghana_card_id,
        occupation: f.occupation, income: { amount: f.income_amount, source: f.income_source },
        location: { region: f.region, district: f.district, town: f.town, landmark: f.landmark, gps_address: f.gps_address },
        guarantor: { full_name: f.g_name, phone: f.g_phone, ghana_card_id: f.g_card, relationship: f.g_rel },
        confirm,
      })
      toast.success(r.data?.message || 'Saved.')
      onSaved?.()
      onClose()
    } catch (err) {
      const d = err?.response?.data
      if (err?.response?.status === 409 && d?.needs_confirm) {
        setBusy(false)
        if (window.confirm(`${d.message}\n\nSave anyway?`)) return save(true)
        return
      }
      toast.error(d?.message || 'Could not save the changes.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-lg bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl max-h-[92vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-5 pb-3 border-b border-gray-100">
          <h2 className="text-lg font-black text-gray-900">Edit customer details</h2>
          <p className="text-xs text-gray-500 mt-0.5">{customer.account_number || ''} · every change is kept in the customer's history.</p>
        </div>

        <div className="px-6 py-4 overflow-y-auto space-y-5">
          <section className="space-y-3">
            <h3 className="text-sm font-bold text-gray-800">Personal</h3>
            <Field label="Full name"><input className={input} value={f.full_name} onChange={set('full_name')} /></Field>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Phone" hint="Login codes, reminders and receipts go here.">
                <input className={input} type="tel" inputMode="tel" value={f.phone} onChange={set('phone')} placeholder="0244123456" />
              </Field>
              <Field label="Email (optional)"><input className={input} type="email" value={f.email} onChange={set('email')} /></Field>
            </div>
            <Field label="Ghana Card number">
              <input className={`${input} font-mono`} value={f.ghana_card_id} onChange={set('ghana_card_id')} placeholder="GHA-123456789-0" autoCapitalize="characters" />
            </Field>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field label="Occupation"><input className={input} value={f.occupation} onChange={set('occupation')} /></Field>
              <Field label="Income (GHS)"><input className={input} type="number" inputMode="decimal" value={f.income_amount} onChange={set('income_amount')} /></Field>
              <Field label="Income source"><input className={input} value={f.income_source} onChange={set('income_source')} /></Field>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-gray-800">Location</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <Field label="Town"><input className={input} value={f.town} onChange={set('town')} /></Field>
              <Field label="District"><input className={input} value={f.district} onChange={set('district')} /></Field>
              <Field label="Region"><input className={input} value={f.region} onChange={set('region')} /></Field>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Landmark"><input className={input} value={f.landmark} onChange={set('landmark')} /></Field>
              <Field label="GPS address"><input className={`${input} font-mono`} value={f.gps_address} onChange={set('gps_address')} placeholder="WS-123-4567" /></Field>
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-bold text-gray-800">Guarantor</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Field label="Name"><input className={input} value={f.g_name} onChange={set('g_name')} /></Field>
              <Field label="Phone"><input className={input} type="tel" inputMode="tel" value={f.g_phone} onChange={set('g_phone')} /></Field>
              <Field label="Ghana Card number"><input className={`${input} font-mono`} value={f.g_card} onChange={set('g_card')} autoCapitalize="characters" /></Field>
              <Field label="Relationship"><input className={input} value={f.g_rel} onChange={set('g_rel')} placeholder="e.g. Brother" /></Field>
            </div>
          </section>
        </div>

        <div className="px-6 py-4 border-t border-gray-100 grid grid-cols-2 gap-2">
          <button type="button" onClick={onClose} disabled={busy} className="py-3 rounded-xl border border-gray-300 text-gray-700 font-semibold text-sm">Cancel</button>
          <button type="button" onClick={() => save(false)} disabled={busy} className="py-3 rounded-xl bg-orange-600 text-white font-bold text-sm disabled:opacity-60">
            {busy ? 'Saving…' : 'Save changes'}
          </button>
        </div>
      </div>
    </div>
  )
}
