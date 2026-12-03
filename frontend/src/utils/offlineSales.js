/**
 * Product sales and payments made without internet.
 *
 * Kept on the phone (localStorage, per DSR) and sent when the phone is back
 * online. Every item carries its own id (client_ref), so if a send times out
 * after the server got it, sending again saves nothing twice.
 *
 * Also keeps the last stock and sales lists, so the Products page still opens
 * with no signal.
 */
import api, { isNetworkError as noAnswer } from '../api/axios'

const uid = () => {
  try { return JSON.parse(localStorage.getItem('user') || '{}')._id || 'anon' } catch { return 'anon' }
}
const key = (k) => `dd_off_${k}_${uid()}`
const read = (k, dflt) => {
  try { const v = JSON.parse(localStorage.getItem(key(k))); return v ?? dflt } catch { return dflt }
}
const write = (k, v) => { try { localStorage.setItem(key(k), JSON.stringify(v)) } catch { /* storage full or blocked */ } }

export const newRef = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 6)}`

/** No answer from the server at all (no signal, timeout): try again later. */
// (502-504 = the server is starting up or overloaded: also try later.)
export const isNetworkError = (err) => noAnswer(err) || !err?.response || err.response.status === 0 || err.response.status >= 502

// ── Last lists seen online ────────────────────────────────────────────────
export const cacheStock = (rows, pct) => write('stock', { rows, pct, at: Date.now() })
export const cachedStock = () => read('stock', null)
export const cacheSales = (rows) => write('sales', { rows, at: Date.now() })
export const cachedSales = () => read('sales', null)

// ── The queue ─────────────────────────────────────────────────────────────
export const queue = () => read('queue', [])
const saveQueue = (q) => {
  write('queue', q)
  try { window.dispatchEvent(new Event('dd-offline-queue')) } catch { /* old browser */ }
}

/** A sale to send later. `view` is what the DSR sees until it is sent. */
export function queueSale(body, view) {
  const item = { ref: body.client_ref, kind: 'sale', url: '/staff/product-sales', body, view, at: Date.now(), status: 'waiting', error: null }
  saveQueue([...queue(), item])
  return item
}

/** Money received for a sale already on the server, to send later. */
export function queuePayment(saleId, body, view) {
  const item = { ref: body.client_ref, kind: 'payment', url: `/staff/product-sales/${saleId}/payment`, sale_id: saleId, body, view, at: Date.now(), status: 'waiting', error: null }
  saveQueue([...queue(), item])
  return item
}

export function removeQueued(ref) { saveQueue(queue().filter((i) => i.ref !== ref)) }

/** How many of each product are in sales still waiting to be sent. */
export function queuedQty() {
  const m = {}
  for (const i of queue()) if (i.kind === 'sale' && i.status !== 'failed') m[i.body.product_id] = (m[i.body.product_id] || 0) + Number(i.body.qty || 0)
  return m
}

let sending = null
/**
 * Send everything waiting, oldest first. Stops at the first network failure
 * (still no signal); a sale the server refuses is kept with its reason for
 * the DSR to see. Returns { sent, failed, left }.
 */
export function sendQueued() {
  if (sending) return sending
  sending = (async () => {
    let sent = 0; let failed = 0
    for (const item of queue()) {
      if (item.status === 'failed') continue
      try {
        await api.post(item.url, item.body, { timeout: 30000 })
        removeQueued(item.ref); sent++
      } catch (err) {
        if (isNetworkError(err)) break
        const q = queue().map((i) => (i.ref === item.ref ? { ...i, status: 'failed', error: err?.response?.data?.message || 'The office system refused it.' } : i))
        saveQueue(q); failed++
      }
    }
    if (sent || failed) { try { window.dispatchEvent(new Event('dd-offline-sent')) } catch { /* old browser */ } }
    return { sent, failed, left: queue().length }
  })().finally(() => { sending = null })
  return sending
}

/** Put a refused item back in line (after the office fixed the cause). */
export function retryQueued(ref) {
  saveQueue(queue().map((i) => (i.ref === ref ? { ...i, status: 'waiting', error: null } : i)))
}

/** Send whenever the phone comes back online, and every minute while anything waits. */
let started = false
const listeners = new Set()
export function startOfflineSender(onDone) {
  if (onDone) listeners.add(onDone)
  if (started) return
  started = true
  const go = () => {
    if (!queue().some((i) => i.status !== 'failed')) return
    sendQueued().then((r) => { if (r.sent || r.failed) listeners.forEach((f) => { try { f(r) } catch { /* ignore */ } }) }).catch(() => {})
  }
  window.addEventListener('online', go)
  setInterval(go, 60 * 1000)
  go()
}
