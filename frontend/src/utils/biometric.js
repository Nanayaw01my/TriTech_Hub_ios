/**
 * Fingerprint / face login for staff, in the Android app only (the website in
 * a browser keeps the password login).
 *
 * The server gives this phone its own login key; the key is kept in the
 * phone's biometric-protected storage (hardware Keystore when the phone has a
 * strong fingerprint/face sensor) and only comes out after a scan.
 */
import { Capacitor } from '@capacitor/core'
import { NativeBiometric, AccessControl, BiometryType } from '@capgo/capacitor-native-biometric'
import api from '../api/axios'

const SERVER = 'dandorsolar.site/staff-login'
const KEY = 'dd_bio'

/** In the app, and the app has the fingerprint feature (older app versions don't). */
export const bioSupported = () => {
  try { return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('NativeBiometric') } catch { return false }
}

/** What the phone can do, or null if no fingerprint/face is set up on it. */
export async function bioCheck() {
  if (!bioSupported()) return null
  try {
    const r = await NativeBiometric.isAvailable({ useFallback: false })
    return r.isAvailable ? r : null
  } catch { return null }
}

/** "fingerprint", "face" or "fingerprint or face", for button text. */
export function bioWord(r) {
  const t = r?.biometryType
  if (t === BiometryType.FINGERPRINT || t === BiometryType.TOUCH_ID) return 'fingerprint'
  if (t === BiometryType.FACE_AUTHENTICATION || t === BiometryType.FACE_ID) return 'face'
  return 'fingerprint or face'
}

/** This phone's saved fingerprint login: { key_id, name, staff_id, mode, user_id } or null. */
export function bioSaved() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null }
}
const save = (v) => { try { v ? localStorage.setItem(KEY, JSON.stringify(v)) : localStorage.removeItem(KEY) } catch { /* private mode */ } }

const cancelled = (e) => /cancel|negative|user/i.test(String(e?.message || '')) || [10, 13, 16].includes(Number(e?.code))

/** Turn it on for the logged-in DSR (one scan). Throws with a readable message. */
export async function bioEnroll(user) {
  const avail = await bioCheck()
  if (!avail) throw new Error('This phone has no fingerprint or face unlock set up. Add one in the phone Settings first.')
  const cancel = () => Object.assign(new Error('Cancelled.'), { cancelled: true })
  const model = (navigator.userAgent.match(/Android [\d.]+; ([^;)]+)/) || [])[1] || 'Android phone'
  const getKey = async () => (await api.post('/auth/biometric/enroll', { device: model.trim() })).data.data
  let key = null
  let mode = null

  // Strong sensor: the key goes into the phone's hardware Keystore, unlocked by a scan.
  if (avail.strongBiometryIsAvailable) {
    key = await getKey()
    try {
      await NativeBiometric.setCredentials({
        username: key.key_id, password: key.secret, server: SERVER, accessControl: AccessControl.BIOMETRY_ANY,
        title: 'Scan to turn on fingerprint / face login', negativeButtonText: 'Cancel', maxAttempts: 5,
      })
      mode = 'secure'
    } catch (e) {
      if (cancelled(e)) { await api.delete(`/auth/biometric/${key.key_id}`).catch(() => {}); throw cancel() }
      // otherwise fall back to the basic way below
    }
  }
  // Face unlock that Android counts as "weak": scan first, then keep the key in the app's encrypted storage.
  if (!mode) {
    try {
      await NativeBiometric.verifyIdentity({ title: 'Turn on fingerprint / face login', subtitle: user?.name || '', negativeButtonText: 'Cancel', maxAttempts: 5 })
    } catch (e) {
      if (key) await api.delete(`/auth/biometric/${key.key_id}`).catch(() => {})
      if (cancelled(e)) throw cancel()
      throw new Error('The scan did not work. Try again.')
    }
    if (!key) key = await getKey()
    await NativeBiometric.setCredentials({ username: key.key_id, password: key.secret, server: SERVER })
    mode = 'basic'
  }
  save({ key_id: key.key_id, name: user?.name || '', staff_id: user?.staff_id || '', user_id: user?._id || '', mode, word: bioWord(avail) })
  return { word: bioWord(avail) }
}

/**
 * Scan and log in. Returns { token, user }, or null if the DSR cancelled.
 * Throws with a readable message otherwise.
 */
export async function bioLogin() {
  const s = bioSaved()
  if (!s) throw new Error('Fingerprint / face login is not set up on this phone.')
  const prompt = { title: 'Log in to Dan & Dor Solar', subtitle: s.name || s.staff_id || '', negativeButtonText: 'Use password', maxAttempts: 5 }
  let creds
  try {
    if (s.mode === 'secure') {
      creds = await NativeBiometric.getSecureCredentials({ server: SERVER, ...prompt })
    } else {
      await NativeBiometric.verifyIdentity(prompt)
      creds = await NativeBiometric.getCredentials({ server: SERVER })
    }
  } catch (e) {
    if (cancelled(e)) return null
    if (Number(e?.code) === 21) { await bioForget(); throw new Error('Your fingerprints / face changed on this phone. Log in with your password and turn it on again.') }
    throw new Error('The scan did not work. Try again, or use your password.')
  }
  try {
    const { data } = await api.post('/auth/biometric/login', { key_id: creds.username, secret: creds.password })
    return data.data
  } catch (err) {
    if (err?.response?.data?.code === 'bio_invalid') await bioForget()
    throw new Error(err?.response?.data?.message || 'Could not log in. Check your internet and try again.')
  }
}

/** Turn it off on this phone (and tell the server, if logged in). */
export async function bioForget({ server = false } = {}) {
  const s = bioSaved()
  if (server && s?.key_id) await api.delete(`/auth/biometric/${s.key_id}`).catch(() => {})
  save(null)
  try { await NativeBiometric.deleteCredentials({ server: SERVER }) } catch { /* nothing saved */ }
}

// "Not now" on the offer: ask again after a week.
const OFFER = 'dd_bio_offer_later'
export const offerSnoozed = () => { try { return Date.now() < Number(localStorage.getItem(OFFER) || 0) } catch { return false } }
export const snoozeOffer = () => { try { localStorage.setItem(OFFER, String(Date.now() + 7 * 86400000)) } catch { /* ignore */ } }
