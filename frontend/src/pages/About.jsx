import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import LegalLayout, { Section } from '../components/LegalLayout'
import useBusinessInfo from '../hooks/useBusinessInfo'

// Kept in step with backend/utils/seo.js (the structured data Google reads).
const SERVICES = [
  ['☀️', 'Solar energy products and installations'],
  ['🔌', 'Electrical equipment and accessories'],
  ['📹', 'CCTV security systems'],
  ['📡', 'Starlink and networking solutions'],
  ['💻', 'IT services and software development'],
  ['🖥️', 'Computer hardware and accessories'],
  ['📱', 'Android and smartphone sales'],
  ['🗓️', 'Phone installment services'],
]

const LEADERS = [
  { name: 'Mr. Daniel Kwesi Ayamba', role: 'Chief Executive Officer (CEO)', initials: 'DA' },
  { name: 'Mr. Michael Atanga', role: 'Managing Director (MD)', initials: 'MA' },
]

/** Public About Us page: who the company is, what it does, its leadership and location. */
export default function About() {
  const b = useBusinessInfo()
  useEffect(() => {
    const prev = document.title
    document.title = 'About Us & Leadership | Dan & Dor Solar Company Limited'
    return () => { document.title = prev }
  }, [])

  return (
    <LegalLayout title="About Dan & Dor Solar Company Limited">
      <p className="text-base text-gray-800">
        <strong>Dan &amp; Dor Solar Company Limited</strong> is a company based in <strong>Bogoso, Western Region, Ghana</strong>.
        We supply and install solar energy systems, and provide electrical equipment, security, networking, IT and
        smartphone products and services to our customers.
      </p>

      <Section heading="What we do">
        <ul className="grid sm:grid-cols-2 gap-2">
          {SERVICES.map(([icon, label]) => (
            <li key={label} className="flex items-start gap-2 rounded-xl bg-orange-50/60 border border-orange-100 px-3 py-2">
              <span aria-hidden="true">{icon}</span>
              <span className="text-gray-800">{label}</span>
            </li>
          ))}
        </ul>
        <p>
          Our phone installment service lets customers own an Android smartphone and pay for it in small daily or weekly
          payments, managed through this website and our mobile app.
        </p>
      </Section>

      <Section heading="Our commitment">
        <p>
          We are committed to providing reliable products, careful installation and honest after-sales support, so that
          our customers can depend on the power, security and connectivity we deliver.
        </p>
      </Section>

      <Section heading="Company leadership" id="leadership">
        <div className="grid sm:grid-cols-2 gap-3">
          {LEADERS.map((l) => (
            <div key={l.name} className="flex items-center gap-3 rounded-2xl border border-gray-200 p-4">
              <div className="w-12 h-12 rounded-full bg-gradient-to-br from-orange-400 to-orange-600 text-white font-black flex items-center justify-center shrink-0" aria-hidden="true">
                {l.initials}
              </div>
              <div>
                <p className="font-bold text-gray-900">{l.name}</p>
                <p className="text-sm text-gray-600">{l.role}</p>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section heading="Where to find us">
        <p>
          <strong>Dan &amp; Dor Solar Company Limited</strong>
          <br />{b.contact_address && !/^\s*bogoso\s*(,.*)?$/i.test(b.contact_address) ? <>{b.contact_address}<br /></> : null}
          Bogoso, Western Region, Ghana
        </p>
        <p>
          {b.contact_phone ? <>Phone: <a className="font-semibold text-orange-700" href={`tel:${b.contact_phone}`}>{b.contact_phone}</a><br /></> : null}
          Email: <a className="font-semibold text-orange-700" href={`mailto:${b.contact_email || 'support@dandorsolar.site'}`}>{b.contact_email || 'support@dandorsolar.site'}</a>
          <br />Website: <a className="font-semibold text-orange-700" href="https://dandorsolar.site/">dandorsolar.site</a>
        </p>
      </Section>

      <p className="text-sm">
        Customers and staff can <Link to="/" className="font-semibold text-orange-700">log in here</Link>.
      </p>
    </LegalLayout>
  )
}
