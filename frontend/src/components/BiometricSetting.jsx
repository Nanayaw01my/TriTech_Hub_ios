import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { useAuth } from '../context/AuthContext'
import { bioCheck, bioSaved, bioEnroll, bioForget, bioWord } from '../utils/biometric'

/** Staff: fingerprint / face login on or off for this phone (app only). */
export default function BiometricSetting() {
  const { user } = useAuth()
  const [avail, setAvail] = useState(undefined)
  const [saved, setSaved] = useState(bioSaved())
  const [busy, setBusy] = useState(false)
  useEffect(() => { bioCheck().then(setAvail) }, [])
  if (user?.role !== 'staff' || avail === undefined) return null
  if (avail === null && !saved) return null // browser, old app, or no fingerprint on the phone

  const on = !!(saved && saved.user_id === user._id)
  const word = saved?.word || bioWord(avail)
  const toggle = async () => {
    setBusy(true)
    try {
      if (on) {
        await bioForget({ server: true })
        toast.success('Fingerprint / face login is off on this phone.')
      } else {
        await bioEnroll(user)
        toast.success(`On. Next time, log in with your ${word}.`)
      }
      setSaved(bioSaved())
    } catch (e) {
      if (!e.cancelled) toast.error(e.message || 'Could not change it.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="bg-white rounded-2xl shadow-card p-5 mb-4 flex items-center justify-between gap-3">
      <div>
        <p className="text-sm font-black text-gray-900">{word === 'face' ? '🙂' : '👆'} Log in with {word}</p>
        <p className="text-xs text-gray-500 mt-0.5">{on ? 'On for this phone.' : 'Use your fingerprint or face instead of your password on this phone.'}</p>
      </div>
      <button type="button" onClick={toggle} disabled={busy}
        className={`flex-shrink-0 w-12 h-7 rounded-full p-0.5 transition-colors disabled:opacity-50 ${on ? 'bg-green-500' : 'bg-gray-300'}`}
        aria-label={on ? 'Turn off' : 'Turn on'}>
        <span className={`block w-6 h-6 rounded-full bg-white shadow transition-transform ${on ? 'translate-x-5' : ''}`} />
      </button>
    </div>
  )
}
