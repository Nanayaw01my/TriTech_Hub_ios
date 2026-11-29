import React, { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import api from '../../api/axios'
import toast from 'react-hot-toast'
import Skeleton from '../../components/Skeleton'
import { saveBlob } from '../../utils/download'

const ghs = (n) => `GH₵${Number(n || 0).toLocaleString(undefined, { maximumFractionDigits: 0 })}`
const short = (n) => {
  const v = Number(n || 0)
  if (Math.abs(v) >= 1e6) return `₵${(v / 1e6).toFixed(1)}m`
  if (Math.abs(v) >= 1e4) return `₵${(v / 1e3).toFixed(1)}k`
  return `₵${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
}
const monthName = (key) => {
  const [y, m] = String(key || '').split('-').map(Number)
  return y ? new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : ''
}
const shift = (key, by) => {
  const [y, m] = key.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + by, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}
// Sequential: later = darker (one hue).
const LATE_SHADES = ['#fdba74', '#f97316', '#c2410c', '#7c2d12']

/** CEO reports: month or year, whole company or one branch, PDF or Excel; DSR statements. */
function ReportsCard({ month }) {
  const [busy, setBusy] = useState('')
  const [email, setEmail] = useState('')
  const [defaultEmail, setDefaultEmail] = useState('')
  const [branches, setBranches] = useState([])
  const [period, setPeriod] = useState('month') // month | year
  const [branch, setBranch] = useState('')
  const [staff, setStaff] = useState([])
  const [dsr, setDsr] = useState('')
  useEffect(() => {
    api.get('/admin/monthly-report/settings').then((r) => {
      setEmail(r.data?.data?.email || ''); setDefaultEmail(r.data?.data?.default_email || ''); setBranches(r.data?.data?.branches || [])
    }).catch(() => {})
    api.get('/admin/staff?limit=200').then((r) => setStaff((r.data?.data || r.data)?.staff || [])).catch(() => {})
  }, [])
  const year = String(month).slice(0, 4)
  const label = period === 'year' ? `Year ${year}` : monthName(month)
  const qs = () => {
    const p = new URLSearchParams(period === 'year' ? { year } : { month })
    if (branch) p.set('branch', branch)
    return p
  }
  const slug = `dan-dor-report-${period === 'year' ? year : month}${branch ? `-${branch.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : ''}`
  const download = async (format) => {
    setBusy(format)
    try {
      const p = qs(); if (format === 'xlsx') p.set('format', 'xlsx')
      const r = await api.get(`/admin/monthly-report?${p}`, { responseType: 'blob', timeout: 180000 })
      await saveBlob(r.data, `${slug}.${format}`)
      toast.success('Report downloaded.')
    } catch { toast.error('Could not make the report. Try again.') } finally { setBusy('') }
  }
  const changeEmail = async () => {
    const v = window.prompt('Email the monthly report to (on the 1st of each month):', email || defaultEmail)
    if (v === null) return
    try {
      const r = await api.put('/admin/monthly-report/settings', { email: v.trim() })
      setEmail(v.trim()); toast.success(r.data?.message || 'Saved.')
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not save.') }
  }
  const sendNow = async () => {
    if (!window.confirm(`Email the ${monthName(month)} report (PDF + Excel) now and text the summary to the company numbers?`)) return
    setBusy('send')
    try {
      const r = await api.post('/admin/monthly-report/send', { month })
      toast.success(r.data?.message || 'Sent.', { duration: 8000 })
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not send.') } finally { setBusy('') }
  }
  const dsrDownload = async () => {
    if (!dsr) { toast.error('Choose a DSR.'); return }
    setBusy('dsr')
    try {
      const r = await api.get(`/admin/staff/${dsr}/statement?month=${month}`, { responseType: 'blob', timeout: 120000 })
      const name = (staff.find((x) => x._id === dsr)?.name || 'dsr').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      await saveBlob(r.data, `dsr-statement-${month}-${name}.pdf`)
    } catch { toast.error('Could not make the statement.') } finally { setBusy('') }
  }
  const sel = 'bg-white/10 rounded-xl px-3 py-2 text-sm font-semibold text-white'
  return (
    <div className="bg-gray-900 text-white rounded-2xl p-4 mb-3">
      <p className="text-sm font-bold">📄 Reports for the CEO</p>
      <p className="text-xs text-white/70 mt-1">
        Summary with charts, profit and loss, money expected next month, who changed what, bad-debt watch, stock movement,
        every sale and payment, customers who owe, and phones in stock.
      </p>
      <div className="flex flex-wrap gap-2 mt-3">
        <select value={period} onChange={(e) => setPeriod(e.target.value)} className={sel} aria-label="Report period">
          <option className="text-gray-900" value="month">{monthName(month)}</option>
          <option className="text-gray-900" value="year">Whole year {year}</option>
        </select>
        <select value={branch} onChange={(e) => setBranch(e.target.value)} className={sel} aria-label="Branch">
          <option className="text-gray-900" value="">Whole company</option>
          {branches.map((b) => <option className="text-gray-900" key={b} value={b}>{b} branch</option>)}
          <option className="text-gray-900" value="Office">Office (admin sales)</option>
        </select>
      </div>
      <div className="flex flex-wrap gap-2 mt-2">
        <button onClick={() => download('pdf')} disabled={!!busy} className="flex-1 min-w-[150px] py-2.5 rounded-xl bg-orange-600 font-bold text-sm disabled:opacity-60">
          {busy === 'pdf' ? 'Making the PDF…' : `PDF: ${label}${branch ? ` · ${branch}` : ''}`}
        </button>
        <button onClick={() => download('xlsx')} disabled={!!busy} className="py-2.5 px-3 rounded-xl bg-green-700 font-bold text-sm disabled:opacity-60">
          {busy === 'xlsx' ? 'Making…' : 'Excel'}
        </button>
      </div>
      <div className="mt-3 pt-3 border-t border-white/10 text-xs text-white/70">
        Emailed automatically on the 1st (last month, PDF + Excel){email || defaultEmail ? ` to ${email || defaultEmail}` : ''}. The company numbers also get a short SMS then,
        and every Monday with last week's numbers.
        <div className="flex flex-wrap gap-2 mt-2">
          <button onClick={sendNow} disabled={!!busy} className="py-2 px-3 rounded-xl bg-white/10 font-semibold text-white disabled:opacity-60">
            {busy === 'send' ? 'Sending…' : `Email ${monthName(month)} now`}
          </button>
          <button onClick={changeEmail} className="py-2 px-3 rounded-xl bg-white/10 font-semibold text-white">{email ? 'Change email' : 'Set email'}</button>
        </div>
      </div>
      <div className="mt-3 pt-3 border-t border-white/10">
        <p className="text-xs font-bold">DSR statement ({monthName(month)})</p>
        <div className="flex flex-wrap gap-2 mt-2">
          <select value={dsr} onChange={(e) => setDsr(e.target.value)} className={`${sel} flex-1 min-w-[150px]`} aria-label="DSR">
            <option className="text-gray-900" value="">Choose a DSR…</option>
            {staff.map((x) => <option className="text-gray-900" key={x._id} value={x._id}>{x.name}{x.staff_id ? ` (${x.staff_id})` : ''}</option>)}
          </select>
          <button onClick={dsrDownload} disabled={!!busy} className="py-2 px-3 rounded-xl bg-white/10 font-bold text-sm disabled:opacity-60">
            {busy === 'dsr' ? 'Making…' : 'Download'}
          </button>
        </div>
        <p className="text-[11px] text-white/50 mt-1">Sales, commission earned / paid / still owed, their customers and who is late. DSRs can also download their own from their dashboard.</p>
      </div>
    </div>
  )
}

function Kpi({ label, value, note, tone }) {
  return (
    <div className="bg-white rounded-2xl p-4 shadow-card">
      <p className="text-xs font-semibold text-gray-500">{label}</p>
      <p className="text-2xl font-black text-gray-900 mt-0.5">{value}</p>
      {note && <p className={`text-xs font-bold mt-0.5 ${tone === 'up' ? 'text-green-700' : tone === 'down' ? 'text-red-600' : 'text-gray-500'}`}>{note}</p>}
    </div>
  )
}

export default function Business() {
  const [month, setMonth] = useState('')
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [openLate, setOpenLate] = useState(null)

  const load = useCallback(async (m) => {
    setLoading(true)
    try {
      const r = await api.get(`/admin/business-dashboard${m ? `?month=${m}` : ''}`)
      setData(r.data?.data || null)
      if (!m) setMonth(r.data?.data?.month || '')
    } catch (err) {
      toast.error(err?.response?.data?.message || 'Could not load the dashboard.')
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { load('') }, [load])

  const go = (by) => { const m = shift(month, by); setMonth(m); setOpenLate(null); load(m) }

  const setTarget = async () => {
    const v = window.prompt('How many phones should the company sell each month? (Leave empty to remove the target.)', data?.target?.phones ?? '')
    if (v === null) return
    try {
      const r = await api.put('/admin/business-dashboard/target', { phones: v.trim() === '' ? null : v.trim() })
      toast.success(r.data?.message || 'Saved.')
      load(month)
    } catch (err) { toast.error(err?.response?.data?.message || 'Could not save the target.') }
  }

  const d = data
  const lateTotal = d ? d.late.reduce((s, b) => s + b.count, 0) : 0
  const maxBranch = d ? Math.max(1, ...d.branches.map((b) => b.sold)) : 1
  const changeNote = (n, word) => (n == null ? null : n === 0 ? `same as ${word}` : `${n > 0 ? '▲' : '▼'} ${Math.abs(n)} vs ${word}`)

  return (
    <div className="pb-24 lg:pb-6 min-h-screen bg-gradient-to-br from-gray-50 via-white to-orange-50">
      <div className="max-w-3xl mx-auto px-4 pt-6">
        <p className="text-xs font-semibold text-orange-500 uppercase tracking-wider mb-1">Admin</p>
        <div className="flex items-center justify-between gap-2 mb-4">
          <h1 className="text-2xl font-black text-gray-900">Business</h1>
          <div className="flex items-center gap-1 bg-white rounded-xl border border-gray-200 p-1">
            <button onClick={() => go(-1)} disabled={!month || loading} className="px-2.5 py-1 rounded-lg text-gray-600 font-bold disabled:opacity-40" aria-label="Previous month">‹</button>
            <span className="text-sm font-bold text-gray-800 px-1 min-w-[120px] text-center">{monthName(month)}</span>
            <button onClick={() => go(1)} disabled={!month || loading || d?.is_current} className="px-2.5 py-1 rounded-lg text-gray-600 font-bold disabled:opacity-40" aria-label="Next month">›</button>
          </div>
        </div>

        {loading && !d ? <Skeleton className="h-96 w-full" rounded="rounded-2xl" /> : !d ? null : (
          <div className={loading ? 'opacity-60 pointer-events-none' : ''}>
            {month && <ReportsCard month={month} />}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
              <Kpi label="Phones sold" value={d.sold.count} note={changeNote(d.sold.change, 'last month')} tone={d.sold.change > 0 ? 'up' : d.sold.change < 0 ? 'down' : ''} />
              <Kpi label="Collected" value={short(d.collected.amount)}
                note={d.collected.change_pct == null ? `${d.collected.payments} payments` : `${d.collected.change_pct >= 0 ? '▲' : '▼'} ${Math.abs(d.collected.change_pct)}% vs last month`}
                tone={d.collected.change_pct > 0 ? 'up' : d.collected.change_pct < 0 ? 'down' : ''} />
              <Kpi label="Profit (known cost)" value={short(d.profit.amount)} note={`${d.profit.costed} of ${d.profit.of} phones costed`} />
              <Kpi label="Still owed (now)" value={short(d.owed.amount)} note={`${d.owed.plans} open plans`} />
            </div>

            <div className="bg-white rounded-2xl p-4 shadow-card mb-3">
              <div className="flex justify-between items-baseline">
                <p className="text-sm font-bold text-gray-800">Sales target</p>
                <button onClick={setTarget} className="text-xs font-bold text-orange-600">{d.target.phones ? `${d.target.phones} phones · Change` : 'Set a target'}</button>
              </div>
              {d.target.phones ? (
                <>
                  <p className="mt-1"><span className="text-4xl font-black text-gray-900">{d.target.sold}</span>
                    <span className="text-sm text-gray-500 ml-2">
                      sold{d.target.left > 0 ? ` · ${d.target.left} to go` : ' · target reached 🎉'}{d.is_current && d.target.left > 0 ? ` · ${d.target.days_left} day${d.target.days_left === 1 ? '' : 's'} left` : ''}
                    </span></p>
                  <div className="h-2.5 rounded-full bg-gray-100 mt-3 overflow-hidden" role="progressbar" aria-valuenow={d.target.sold} aria-valuemax={d.target.phones}
                    title={`${d.target.sold} of ${d.target.phones} phones`}>
                    <div className="h-full rounded-full bg-orange-600" style={{ width: `${Math.min(100, (d.target.sold / d.target.phones) * 100)}%` }} />
                  </div>
                </>
              ) : <p className="text-sm text-gray-500 mt-1">No monthly target yet. Set one to see progress here.</p>}
            </div>

            <div className="grid lg:grid-cols-2 gap-3">
              <div className="bg-white rounded-2xl p-4 shadow-card">
                <div className="flex justify-between items-baseline mb-3">
                  <p className="text-sm font-bold text-gray-800">Branches</p><span className="text-xs text-gray-400 font-semibold">phones sold</span>
                </div>
                {d.branches.length === 0 ? <p className="text-sm text-gray-400">No sales this month yet.</p> : (
                  <div className="space-y-2.5">
                    {d.branches.map((b) => (
                      <div key={b.branch} className="flex items-center gap-3" title={`${b.branch}: ${b.sold} phone${b.sold === 1 ? '' : 's'}`}>
                        <span className="w-24 text-sm text-gray-800 truncate">{b.branch}</span>
                        <div className="flex-1 h-4">
                          <div className="h-4 rounded bg-orange-600" style={{ width: `${Math.max(3, (b.sold / maxBranch) * 100)}%` }} />
                        </div>
                        <span className="w-8 text-sm font-bold text-gray-900 text-right">{b.sold}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white rounded-2xl p-4 shadow-card">
                <div className="flex justify-between items-baseline mb-3">
                  <p className="text-sm font-bold text-gray-800">Who is late, and how late</p><span className="text-xs text-gray-400 font-semibold">{lateTotal} customers now</span>
                </div>
                {lateTotal === 0 ? <p className="text-sm text-green-700 font-semibold">Nobody is late right now. ✓</p> : (
                  <>
                    <div className="flex gap-0.5 h-7 rounded-md overflow-hidden">
                      {d.late.map((b, i) => b.count > 0 && (
                        <button key={b.key} type="button" onClick={() => setOpenLate(openLate === b.key ? null : b.key)}
                          title={`${b.label}: ${b.count} customer${b.count === 1 ? '' : 's'}, ${ghs(b.amount)} due`}
                          className="h-full rounded" style={{ width: `${(b.count / lateTotal) * 100}%`, background: LATE_SHADES[i], minWidth: 14 }} />
                      ))}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1 mt-2">
                      {d.late.map((b, i) => (
                        <button key={b.key} type="button" onClick={() => b.count && setOpenLate(openLate === b.key ? null : b.key)}
                          className={`text-left rounded-lg px-1.5 py-1 ${openLate === b.key ? 'bg-orange-50 ring-1 ring-orange-300' : ''}`}>
                          <span className="flex items-center gap-1 text-[11px] text-gray-500"><i className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: LATE_SHADES[i] }} />{b.label}</span>
                          <span className="block text-base font-black text-gray-900">{b.count}</span>
                          <span className="block text-[10px] text-gray-400">{short(b.amount)} due</span>
                        </button>
                      ))}
                    </div>
                    <p className="text-[11px] text-gray-400 mt-1">Darker = later. Tap a group to see the customers.</p>
                    {openLate && (() => {
                      const b = d.late.find((x) => x.key === openLate)
                      return (
                        <div className="mt-3 border-t border-gray-100 pt-2 max-h-72 overflow-y-auto">
                          {b.customers.map((c, i) => (
                            <Link key={`${c.customer_id}-${i}`} to={c.customer_id ? `/admin/customers/${c.customer_id}` : '#'}
                              className="flex items-center justify-between py-2 border-b border-gray-50 last:border-0">
                              <span className="min-w-0">
                                <span className="block text-sm font-semibold text-gray-900 truncate">{c.name}</span>
                                <span className="block text-[11px] text-gray-500">{c.days_late} day{c.days_late === 1 ? '' : 's'} late · {c.dsr}</span>
                              </span>
                              <span className="text-sm font-bold text-gray-900 flex-shrink-0">{ghs(c.amount_due)}</span>
                            </Link>
                          ))}
                        </div>
                      )
                    })()}
                  </>
                )}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-4 shadow-card mt-3">
              <div className="flex justify-between items-baseline mb-1">
                <p className="text-sm font-bold text-gray-800">Top DSRs</p><span className="text-xs text-gray-400 font-semibold">{monthName(month)}</span>
              </div>
              {d.top_dsrs.length === 0 ? <p className="text-sm text-gray-400 py-2">No DSR sales yet.</p> : d.top_dsrs.map((s, i) => (
                <div key={s.id} className="flex items-center gap-3 py-2.5 border-t border-gray-100 first:border-0">
                  <span className={`w-8 h-8 rounded-xl flex items-center justify-center font-black text-sm ${i === 0 ? 'bg-orange-100 text-orange-800' : 'bg-gray-100 text-gray-700'}`}>{i + 1}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-bold text-gray-900 truncate">{s.name}</span>
                    <span className="block text-[11px] text-gray-500">
                      {s.branch || 'No branch'} · {s.sold} phone{s.sold === 1 ? '' : 's'}{s.on_time_pct != null ? ` · ${s.on_time_pct}% paying on time` : ''}
                    </span>
                  </span>
                  <span className="text-sm font-black text-gray-900">{ghs(s.commission)}</span>
                </div>
              ))}
              <p className="text-[11px] text-gray-400 mt-1">Amount = commission earned on this month's sales. "Paying on time" = their customers who are not late now.</p>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
