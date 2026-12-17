import React, { useState } from 'react'
import api from '../api/axios'
import toast from 'react-hot-toast'
import { saveBlob } from '../utils/download'

/** Download customer / guarantor phone contacts (admins). */
export default function ContactsExportModal({ onClose }) {
  const [who, setWho] = useState('all')
  const [busy, setBusy] = useState(null)
  const download = async (format) => {
    setBusy(format)
    try {
      const res = await api.get(`/admin/contacts/export?format=${format}&who=${who}`, { responseType: 'blob', timeout: 120000 })
      const n = res.headers?.['x-contact-count']
      const day = new Date().toISOString().slice(0, 10)
      const name = `dan-dor-${who === 'all' ? 'contacts' : who}-${day}.${format}`
      await saveBlob(new Blob([res.data], { type: format === 'csv' ? 'text/csv' : 'text/vcard' }), name)
      toast.success(n ? `${n} contacts downloaded.` : 'Contacts downloaded.')
    } catch {
      toast.error('Could not download the contacts.')
    } finally {
      setBusy(null)
    }
  }
  const OPTIONS = [['all', 'Customers and guarantors'], ['customers', 'Customers only'], ['guarantors', 'Guarantors only']]
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center sm:p-4" onClick={() => !busy && onClose()}>
      <div className="w-full max-w-md bg-white rounded-t-3xl sm:rounded-3xl shadow-2xl p-5" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-black text-gray-900">Download contacts</h2>
        <p className="text-xs text-gray-500 mt-0.5">Names and phone numbers from phone sales and product sales. Each number appears once.</p>
        <div className="mt-4 space-y-2">
          {OPTIONS.map(([k, l]) => (
            <label key={k} className={`flex items-center gap-3 px-3 py-2.5 rounded-xl border-2 cursor-pointer ${who === k ? 'border-orange-500 bg-orange-50' : 'border-gray-200'}`}>
              <input type="radio" name="who" checked={who === k} onChange={() => setWho(k)} className="accent-orange-600" />
              <span className="text-sm font-semibold text-gray-800">{l}</span>
            </label>
          ))}
        </div>
        <div className="grid grid-cols-1 gap-2 mt-4">
          <button type="button" onClick={() => download('vcf')} disabled={!!busy}
            className="py-3 rounded-xl bg-orange-600 text-white text-sm font-bold disabled:opacity-60">
            {busy === 'vcf' ? 'Preparing…' : '📱 Phone contacts (.vcf)'}
            <span className="block text-[11px] font-normal text-white/80">Open it on a phone to add them all to Contacts</span>
          </button>
          <button type="button" onClick={() => download('csv')} disabled={!!busy}
            className="py-3 rounded-xl bg-gray-900 text-white text-sm font-bold disabled:opacity-60">
            {busy === 'csv' ? 'Preparing…' : '📊 Spreadsheet (.csv)'}
            <span className="block text-[11px] font-normal text-white/70">For Excel or Google Sheets</span>
          </button>
        </div>
        <p className="text-[11px] text-red-700 bg-red-50 rounded-xl p-2.5 mt-3">
          This file holds customers' personal details. Keep it on company devices only, don't share it, and delete it when done. Each download is recorded in the audit log.
        </p>
        <button type="button" onClick={onClose} disabled={!!busy} className="mt-3 w-full py-2.5 rounded-xl border border-gray-300 text-sm font-semibold text-gray-700">Close</button>
      </div>
    </div>
  )
}
