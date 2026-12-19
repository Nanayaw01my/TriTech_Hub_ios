import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../api/axios'
import LegalLayout from '../components/LegalLayout'
import CameraCapture from '../components/CameraCapture'
import LoadingSpinner from '../components/LoadingSpinner'
import shrinkImage from '../utils/shrinkImage'

const EMPTY = {
  name: '', email: '', phone: '', branch: '', ghana_card_id: '', password: '', password2: '', note: '',
  photo: null, ghana_card_front: null, ghana_card_back: null, website: '',
}

const PHOTOS = [
  ['photo', 'A clear photo of your face'],
  ['ghana_card_front', 'Ghana Card — front'],
  ['ghana_card_back', 'Ghana Card — back'],
]

/**
 * Public "Join as a DSR / staff" form (dandorsolar.site/join).
 * Sends an application; an admin approves it in Staff → Applications, and only
 * then is the staff account created.
 */
export default function Join() {
  const [info, setInfo] = useState(null) // { open, branches } | { error }
  const [form, setForm] = useState(EMPTY)
  const [errors, setErrors] = useState({})
  const [sending, setSending] = useState(false)
  const [serverError, setServerError] = useState('')
  const [done, setDone] = useState(false)
  const [showPw, setShowPw] = useState(false)

  useEffect(() => {
    const prev = document.title
    document.title = 'Join Dan & Dor Solar as a DSR'
    return () => { document.title = prev }
  }, [])

  const loadInfo = () => {
    setInfo(null)
    api.get('/apply/info')
      .then(({ data }) => setInfo(data.data))
      .catch(() => setInfo({ error: true }))
  }
  useEffect(loadInfo, [])

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }))
  const setPhoto = (k) => async (img) => {
    const small = img ? await shrinkImage(img) : null
    setForm((f) => ({ ...f, [k]: small }))
  }

  const validate = () => {
    const e = {}
    const name = form.name.trim()
    if (name.length < 3 || !/\s/.test(name)) e.name = 'Enter your full name (first and last name)'
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = 'Enter a valid email address'
    const digits = form.phone.replace(/\D/g, '')
    if (!(/^0\d{9}$/.test(digits) || /^233\d{9}$/.test(digits))) e.phone = 'Enter your phone number, e.g. 0244123456'
    if (form.ghana_card_id.toUpperCase().replace(/[^A-Z0-9]/g, '').length !== 13) e.ghana_card_id = 'Enter the full number, e.g. GHA-123456789-0'
    if (form.password.length < 6) e.password = 'At least 6 characters'
    else if (form.password !== form.password2) e.password2 = 'The two passwords are not the same'
    PHOTOS.forEach(([k, label]) => { if (!form[k]) e[k] = `Add: ${label.toLowerCase()}` })
    setErrors(e)
    return Object.keys(e).length === 0
  }

  const submit = async (ev) => {
    ev.preventDefault()
    setServerError('')
    if (!validate()) {
      setServerError('Please fix the boxes marked in red.')
      return
    }
    setSending(true)
    try {
      const { password2, ...body } = form
      await api.post('/apply/staff', body, { timeout: 180000 })
      setDone(true)
      window.scrollTo(0, 0)
    } catch (err) {
      const r = err.response
      setServerError(
        r?.data?.network || r?.status === 0
          ? 'No internet connection. Your details are still here — try again when you have network.'
          : r?.data?.message || 'Something went wrong. Please try again.'
      )
    } finally {
      setSending(false)
    }
  }

  if (done) {
    return (
      <LegalLayout title="Application sent">
        <div className="text-center space-y-3 py-4">
          <div className="text-5xl" aria-hidden="true">✅</div>
          <p className="text-base font-bold text-gray-900">Thank you, {form.name.trim().split(/\s+/)[0]}!</p>
          <p>
            Your application to join Dan &amp; Dor Solar has been received. We will review it and send a text message
            to <strong>{form.phone}</strong>.
          </p>
          <p>
            When you are approved, log in at <strong>dandorsolar.site</strong> with your <strong>Staff ID</strong> (in the
            text message) or your email, and the password you just chose.
          </p>
        </div>
      </LegalLayout>
    )
  }

  const input = (k) =>
    `w-full px-4 py-3 border-2 rounded-2xl text-sm focus:outline-none focus:border-orange-500 ${errors[k] ? 'border-red-400' : 'border-gray-200'}`
  const Err = ({ k }) => (errors[k] ? <p className="text-xs text-red-500 mt-1">{errors[k]}</p> : null)
  const Label = ({ children, req = true }) => (
    <label className="block text-sm font-semibold text-gray-700 mb-1.5">
      {children} {req && <span className="text-red-500">*</span>}
    </label>
  )

  return (
    <LegalLayout title="Join Dan & Dor Solar as a DSR">
      {!info ? (
        <div className="flex justify-center py-10"><LoadingSpinner /></div>
      ) : info.error ? (
        <div className="text-center space-y-3 py-6">
          <p>Could not load the form. Check your internet connection.</p>
          <button onClick={loadInfo} className="px-5 py-2.5 bg-orange-600 text-white font-semibold rounded-2xl">↻ Try again</button>
        </div>
      ) : !info.open ? (
        <div className="text-center space-y-2 py-6">
          <p className="text-base font-bold text-gray-900">We are not taking new applications right now.</p>
          <p>Please check again later, or contact the office.</p>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="space-y-4">
          <p>
            Fill in your details to apply as a <strong>DSR (sales representative)</strong>. Nothing is set up until the
            office reviews and approves your application. We will text you the result.
          </p>

          {/* Bots fill this in; people never see it. */}
          <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px', width: 1, height: 1, overflow: 'hidden' }}>
            <label>Website <input tabIndex={-1} autoComplete="off" value={form.website} onChange={set('website')} /></label>
          </div>

          <div>
            <Label>Full name</Label>
            <input className={input('name')} value={form.name} onChange={set('name')} autoComplete="name" placeholder="e.g. Kwame Mensah" />
            <Err k="name" />
          </div>
          <div>
            <Label>Phone number</Label>
            <input className={input('phone')} value={form.phone} onChange={set('phone')} inputMode="tel" autoComplete="tel" placeholder="0244123456" />
            <p className="text-xs text-gray-500 mt-1">We will text the result to this number.</p>
            <Err k="phone" />
          </div>
          <div>
            <Label>Email</Label>
            <input className={input('email')} value={form.email} onChange={set('email')} type="email" inputMode="email" autoComplete="email" autoCapitalize="none" placeholder="you@gmail.com" />
            <Err k="email" />
          </div>
          <div>
            <Label req={false}>Branch / town you will work in</Label>
            <input className={input('branch')} value={form.branch} onChange={set('branch')} list="join-branches" placeholder="e.g. Bogoso" />
            <datalist id="join-branches">
              {(info.branches || []).map((b) => <option key={b} value={b} />)}
            </datalist>
          </div>
          <div>
            <Label>Ghana Card number</Label>
            <input className={input('ghana_card_id')} value={form.ghana_card_id}
              onChange={(e) => setForm((f) => ({ ...f, ghana_card_id: e.target.value.toUpperCase() }))}
              autoCapitalize="characters" placeholder="GHA-000000000-0" />
            <Err k="ghana_card_id" />
          </div>

          {PHOTOS.map(([k, label]) => (
            <div key={k}>
              <CameraCapture label={label} required onCapture={setPhoto(k)} />
              <Err k={k} />
            </div>
          ))}

          <div>
            <Label>Choose a password</Label>
            <input className={input('password')} value={form.password} onChange={set('password')}
              type={showPw ? 'text' : 'password'} autoComplete="new-password" placeholder="At least 6 characters" />
            <Err k="password" />
          </div>
          <div>
            <Label>Type the password again</Label>
            <input className={input('password2')} value={form.password2} onChange={set('password2')}
              type={showPw ? 'text' : 'password'} autoComplete="new-password" />
            <Err k="password2" />
            <label className="flex items-center gap-2 mt-2 text-xs text-gray-600">
              <input type="checkbox" checked={showPw} onChange={(e) => setShowPw(e.target.checked)} /> Show password
            </label>
            <p className="text-xs text-gray-500 mt-1">You will use this password to log in once you are approved.</p>
          </div>
          <div>
            <Label req={false}>Anything else we should know?</Label>
            <textarea className={input('note')} rows={3} maxLength={500} value={form.note} onChange={set('note')}
              placeholder="e.g. who told you about us, sales experience" />
          </div>

          <p className="text-xs text-gray-500">
            By applying you agree that Dan &amp; Dor Solar may keep these details to review your application. See
            our <Link to="/privacy" className="text-orange-700 underline">Privacy Policy</Link>.
          </p>

          {serverError && (
            <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">{serverError}</div>
          )}

          <button type="submit" disabled={sending}
            className="w-full py-3.5 bg-orange-600 text-white font-bold rounded-2xl hover:bg-orange-700 disabled:opacity-60 flex items-center justify-center gap-2">
            {sending && <LoadingSpinner size="sm" color="white" />}
            {sending ? 'Sending… (photos can take a minute)' : 'Send application'}
          </button>
        </form>
      )}
    </LegalLayout>
  )
}
