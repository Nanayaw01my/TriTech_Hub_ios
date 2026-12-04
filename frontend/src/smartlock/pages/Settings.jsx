import React, { useEffect, useState } from 'react'
import toast from 'react-hot-toast'
import { sl, errMsg, useSL, dateTime, Card } from '../shared'

const ACTION = {
  secret_key_viewed: 'Viewed a device key', special_code: 'Special code', code_voided: 'Voided a code', payment_edited: 'Edited a payment',
  payment_recorded: 'Payment + code', device_registered: 'Registered a device', device_updated: 'Edited a device', plan_updated: 'Changed a plan',
  customer_created: 'Added a customer', customer_deleted: 'Deleted a customer', customer_updated: 'Edited a customer', code_confirmed: 'Code confirmed entered',
  code_sms_sent: 'Code sent by SMS', code_sms_failed: 'Code SMS failed', technician_added: 'Made a technician', technician_removed: 'Removed a technician',
}
const SENSITIVE = new Set(['customer_deleted', 'secret_key_viewed', 'special_code', 'code_voided', 'payment_edited', 'plan_updated', 'technician_added', 'technician_removed'])

export default function Settings() {
  const { me } = useSL()
  const [people, setPeople] = useState(null)
  const [log, setLog] = useState(null)
  const [onlySensitive, setOnlySensitive] = useState(true)
  const load = () => sl.get('/people').then((r) => setPeople(r.data?.data || [])).catch(() => setPeople([]))
  useEffect(() => {
    load()
    if (me.admin) sl.get('/audit').then((r) => setLog(r.data?.data || [])).catch(() => setLog([]))
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = async (p) => {
    try { const r = await sl.put(`/people/${p._id}/technician`, { technician: !p.technician }); toast.success(r.data?.message); load() } catch (e) { toast.error(errMsg(e)) }
  }

  if (!me.admin) {
    return (
      <Card title="Technician">
        <p className="text-sm text-gray-700">You can make test, lock-now and paid-off codes, and see a device's ID and key for setting up its controller (on each device's page). Every key view is recorded.</p>
      </Card>
    )
  }
  const shown = (log || []).filter((l) => !onlySensitive || SENSITIVE.has(l.action))
  return (
    <div>
      <Card title="Who can use SmartLock">
        <p className="text-xs text-gray-500 mb-3">Everyone signs in with their usual account. Admins can do everything; collectors handle customers, devices, payments and codes; DSRs see only their own customers. Tick a collector or DSR as <b>technician</b> to let them make test / lock / paid-off codes and set up controllers.</p>
        {people === null ? <p className="text-sm text-gray-500">Loading…</p> : (
          <ul className="divide-y divide-gray-100">
            {people.map((p) => (
              <li key={p._id} className="py-2.5 flex items-center justify-between gap-3">
                <span className="min-w-0">
                  <span className="block text-sm font-bold text-gray-900 truncate">{p.name}</span>
                  <span className="block text-[11px] text-gray-500">{p.role === 'staff' ? `DSR${p.staff_id ? ` · ${p.staff_id}` : ''}` : p.role}</span>
                </span>
                {['superadmin', 'admin'].includes(p.role) ? <span className="text-[11px] font-bold text-gray-400">Admin: all</span> : (
                  <label className="flex items-center gap-2 text-xs font-bold text-gray-700">
                    <input type="checkbox" className="w-4 h-4 accent-orange-600" checked={p.technician} onChange={() => toggle(p)} /> Technician
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Audit log" action={<label className="text-xs text-gray-600 flex items-center gap-1.5"><input type="checkbox" checked={onlySensitive} onChange={(e) => setOnlySensitive(e.target.checked)} /> Sensitive only</label>}>
        {log === null ? <p className="text-sm text-gray-500">Loading…</p> : shown.length === 0 ? <p className="text-sm text-gray-500">Nothing yet.</p> : (
          <ul className="divide-y divide-gray-100">
            {shown.map((l) => (
              <li key={l._id} className="py-2 text-sm">
                <p><b className={SENSITIVE.has(l.action) ? 'text-red-700' : 'text-gray-900'}>{ACTION[l.action] || l.action}</b> · {l.user || 'System'}</p>
                <p className="text-[11px] text-gray-500">{dateTime(l.created_at)}{l.details?.serial ? ` · ${l.details.serial}` : ''}{l.details?.type ? ` · ${l.details.type}${l.details.value ? ` ${l.details.value}` : ''}` : ''}{l.details?.reason ? ` · "${l.details.reason}"` : ''}{l.details?.amount ? ` · GHS ${l.details.amount}` : ''}{l.details?.name ? ` · ${l.details.name}` : ''}{Array.isArray(l.details?.serials) && l.details.serials.length ? ` · ${l.details.serials.join(', ')}` : ''}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  )
}
