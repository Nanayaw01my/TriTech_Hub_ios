import React, { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import toast from 'react-hot-toast'
import api from '../api/axios'
import LegalLayout, { Section } from '../components/LegalLayout'
import { isNativeApp } from '../utils/download'

/**
 * Public page to get the Android app: dandorsolar.site/app
 * One big Download button, plus the steps Android asks for when an app
 * doesn't come from the Play Store.
 */
const APK = '/downloads/dandorsolar-app.apk'
const mb = (b) => `${(b / (1024 * 1024)).toFixed(1)} MB`

export default function GetApp() {
  const [info, setInfo] = useState(null)
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''
  const android = /Android/i.test(ua)
  const iphone = /iPhone|iPad|iPod/i.test(ua)
  const inApp = isNativeApp()

  useEffect(() => {
    const prev = document.title
    document.title = 'Download the Dan & Dor Solar app'
    api.get('/app/latest').then((r) => setInfo(r.data.data)).catch(() => setInfo({ available: true }))
    return () => { document.title = prev }
  }, [])

  const link = `${window.location.origin}/app`
  const share = async () => {
    const text = `Download the Dan & Dor Solar app: ${link}`
    if (navigator.share) {
      try { await navigator.share({ title: 'Dan & Dor Solar app', text, url: link }); return } catch { /* cancelled */ }
    }
    try { await navigator.clipboard.writeText(link); toast.success('Link copied') } catch { toast(link, { duration: 8000 }) }
  }

  return (
    <LegalLayout title="Get the Dan & Dor Solar app">
      {inApp ? (
        <p className="text-center text-base font-semibold text-gray-800 py-4">✅ You are already using the app.</p>
      ) : (
        <>
          <p className="text-base text-gray-800 text-center">
            Check your balance, pay your installments and get help — all from your phone.
          </p>

          {iphone && (
            <p className="text-sm bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-3">
              This app is for <strong>Android</strong> phones. On an iPhone, open <strong>dandorsolar.site</strong> in Safari,
              tap the <strong>Share</strong> button, then <strong>Add to Home Screen</strong>.
            </p>
          )}

          {info && info.available === false ? (
            <p className="text-sm text-center text-gray-600 py-4">The app is not available for download right now. Please check again later.</p>
          ) : (
            <div className="text-center">
              <a href={APK} download="dandorsolar-app.apk"
                className="inline-flex items-center justify-center gap-2 w-full sm:w-auto px-8 py-4 rounded-2xl bg-orange-600 hover:bg-orange-700 text-white text-lg font-black shadow-lg">
                ⬇️ Download for Android
              </a>
              <p className="text-xs text-gray-500 mt-2">
                {info?.version ? `Version ${info.version}` : ''}{info?.version && info?.size_bytes ? ' · ' : ''}{info?.size_bytes ? mb(info.size_bytes) : ''}
                {!android && !iphone ? ' · Open this page on your Android phone to install it.' : ''}
              </p>
            </div>
          )}

          <Section heading="How to install">
            <ol className="space-y-2 list-decimal pl-5 text-gray-800">
              <li>Tap <strong>Download for Android</strong> above.</li>
              <li>If Chrome says the file <em>“might be harmful”</em>, tap <strong>Download anyway</strong>. It shows this for every app that doesn't come from the Play Store.</li>
              <li>When it has downloaded, tap <strong>Open</strong> (or open it from your notifications, or <strong>Files → Downloads</strong>).</li>
              <li>If your phone says <em>“For your security, your phone is not allowed to install unknown apps”</em>, tap <strong>Settings</strong>, switch on <strong>Allow from this source</strong>, then go back.</li>
              <li>Tap <strong>Install</strong>. If Play Protect asks, tap <strong>More details → Install anyway</strong>.</li>
              <li>Tap <strong>Open</strong> and log in with your account number (customers) or Staff ID (DSRs).</li>
            </ol>
          </Section>

          <Section heading="Good to know">
            <ul className="space-y-1.5 list-disc pl-5">
              <li>The app is from <strong>Dan &amp; Dor Solar Company Limited</strong>. Only download it from <strong>dandorsolar.site</strong>.</li>
              <li>It keeps itself up to date — you don't need to download it again for new features.</li>
              <li>You can also use everything in your browser at <Link to="/login" className="text-orange-700 font-semibold">dandorsolar.site</Link>.</li>
            </ul>
          </Section>
        </>
      )}

      <div className="pt-2 text-center">
        <button type="button" onClick={share} className="px-5 py-2.5 rounded-xl border-2 border-gray-200 text-sm font-semibold text-gray-700">
          📤 Share this link
        </button>
      </div>
    </LegalLayout>
  )
}
