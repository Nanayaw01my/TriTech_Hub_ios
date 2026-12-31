import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import { bioCheck, bioSaved, bioEnroll, bioWord, offerSnoozed, snoozeOffer } from '../utils/biometric'

/**
 * After a DSR logs in with their password in the app: offer fingerprint / face
 * login for next time (once; "Not now" asks again in a week).
 */
export default function BiometricOffer() {
  const { user } = useAuth()
  const [avail, setAvail] = useState(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (user?.role !== 'staff') return
    const saved = bioSaved()
    if (saved && saved.user_id === user._id) return
    if (offerSnoozed()) return
    bioCheck().then((r) => setAvail(r))
  }, [user])

  if (!avail) return null
  const word = bioWord(avail)

  const yes = async () => {
    setBusy(true)
    try {
      await bioEnroll(user)
      toast.success(`Done. Next time, log in with your ${word}.`, { duration: 6000 })
      setAvail(null)
    } catch (e) {
      if (!e.cancelled) toast.error(e.message || 'Could not turn it on.')
    } finally {
      setBusy(false)
    }
  }
  const later = () => { snoozeOffer(); setAvail(null) }

  return (
    <div className="fixed inset-0 z-[60] bg-black/50 flex items-end sm:items-center justify-center" onClick={later}>
      <div className="w-full sm:max-w-sm bg-white rounded-t-3xl sm:rounded-3xl p-6 text-center" onClick={(e) => e.stopPropagation()}>
        <div className="text-5xl" aria-hidden>{word === 'face' ? '🙂' : '👆'}</div>
        <p className="mt-2 text-lg font-black text-gray-900">Log in with your {word}?</p>
        <p className="mt-1 text-sm text-gray-600">Next time, open the app and use your {word} instead of typing your password.</p>
        <button onClick={yes} disabled={busy} className="mt-5 w-full py-3.5 rounded-2xl bg-orange-600 text-white font-bold disabled:opacity-60">
          {busy ? 'Setting up…' : `Use my ${word}`}
        </button>
        <button onClick={later} disabled={busy} className="mt-2 w-full py-3 rounded-2xl text-gray-500 font-semibold">Not now</button>
      </div>
    </div>
  )
}
