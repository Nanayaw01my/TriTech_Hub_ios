import React, { useState } from 'react'
import api from '../api/axios'
import toast from 'react-hot-toast'
import { saveBlob } from '../utils/download'

/** Button that downloads a file (PDF / Excel) from the API. */
export default function DownloadPdfButton({ url, filename, label, busyLabel = 'Making the file…', className = '', type = 'application/pdf' }) {
  const [busy, setBusy] = useState(false)
  const go = async () => {
    setBusy(true)
    try {
      const res = await api.get(url, { responseType: 'blob', timeout: 180000 })
      await saveBlob(new Blob([res.data], { type }), filename)
    } catch (err) {
      let msg = 'Could not make the file. Try again.'
      try { const t = await err?.response?.data?.text?.(); if (t) msg = JSON.parse(t).message || msg } catch { /* keep default */ }
      toast.error(msg)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button type="button" onClick={go} disabled={busy} className={className}>
      {busy ? busyLabel : label}
    </button>
  )
}
