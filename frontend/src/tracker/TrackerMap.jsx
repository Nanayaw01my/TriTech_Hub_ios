import React, { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'

/**
 * Map for the Dan & Dor Tracker: TomTom street and satellite tiles (with the
 * server's TOMTOM_API_KEY), or OpenStreetMap when no key is set.
 *
 * props
 *   tomtomKey   string | null (null = OpenStreetMap)
 *   markers     [{ id, lat, lng, label, color, onClick }]
 *   route       [{ lat, lng }]  drawn as a line with start (green) and end (red)
 *   circle      { lat, lng, radius_m, color }  safe area
 *   ring        { lat, lng, radius_m }  Guard position
 *   fitKey      change it to re-fit the view (auto-refresh keeps the user's zoom)
 *   height      px
 */
const BOGOSO = [5.5667, -2.0167]

export default function TrackerMap({ tomtomKey, markers = [], route = [], circle = null, ring = null, fitKey = '', height = 320 }) {
  const el = useRef(null)
  const map = useRef(null)
  const layer = useRef(null)
  const fitted = useRef(null)

  // Create the map once (and again if the key changes).
  useEffect(() => {
    if (!el.current) return undefined
    const m = L.map(el.current, { zoomControl: true, attributionControl: true }).setView(BOGOSO, 12)
    map.current = m
    let bases
    if (tomtomKey) {
      const k = encodeURIComponent(tomtomKey)
      const attribution = '© <a href="https://www.tomtom.com" target="_blank" rel="noreferrer">TomTom</a>'
      bases = {
        Street: L.tileLayer(`https://api.tomtom.com/map/1/tile/basic/main/{z}/{x}/{y}.png?key=${k}&tileSize=256`, { maxZoom: 22, maxNativeZoom: 22, attribution }),
        Satellite: L.tileLayer(`https://api.tomtom.com/map/1/tile/sat/main/{z}/{x}/{y}.jpg?key=${k}`, { maxZoom: 21, maxNativeZoom: 19, attribution }),
      }
    } else {
      bases = { Street: L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap' }) }
    }
    bases.Street.addTo(m)
    if (Object.keys(bases).length > 1) L.control.layers(bases, null, { position: 'topright' }).addTo(m)
    layer.current = L.layerGroup().addTo(m)
    fitted.current = null
    const t = setTimeout(() => m.invalidateSize(), 150)
    return () => { clearTimeout(t); m.remove(); map.current = null }
  }, [tomtomKey])

  // Draw markers, route and circles.
  useEffect(() => {
    const m = map.current
    const g = layer.current
    if (!m || !g) return
    g.clearLayers()
    const bounds = []

    if (circle && circle.lat != null) {
      L.circle([circle.lat, circle.lng], { radius: circle.radius_m, color: circle.color || '#16a34a', weight: 2, fillOpacity: 0.06, dashArray: '6 6' }).addTo(g)
      bounds.push(...circleBounds(circle))
    }
    if (ring && ring.lat != null) {
      L.circle([ring.lat, ring.lng], { radius: ring.radius_m || 150, color: '#7c3aed', weight: 2, fillOpacity: 0.08 }).addTo(g)
      bounds.push([ring.lat, ring.lng])
    }
    const line = route.filter((p) => p.lat != null).map((p) => [p.lat, p.lng])
    if (line.length > 1) {
      L.polyline(line, { color: '#ea580c', weight: 4, opacity: 0.85 }).addTo(g)
      L.circleMarker(line[0], { radius: 6, color: '#fff', weight: 2, fillColor: '#16a34a', fillOpacity: 1 }).bindTooltip('Start').addTo(g)
      L.circleMarker(line[line.length - 1], { radius: 6, color: '#fff', weight: 2, fillColor: '#dc2626', fillOpacity: 1 }).bindTooltip('End').addTo(g)
      bounds.push(...line)
    }
    for (const mk of markers) {
      if (mk.lat == null) continue
      const icon = L.divIcon({
        className: '',
        iconSize: null,
        html: `<div style="transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center;">
          ${mk.label ? `<div style="background:#111827;color:#fff;font:600 11px/1.2 system-ui,sans-serif;padding:3px 6px;border-radius:8px;white-space:nowrap;margin-bottom:2px;box-shadow:0 1px 3px rgba(0,0,0,.3)">${escapeHtml(mk.label)}</div>` : ''}
          <div style="width:18px;height:18px;border-radius:50%;background:${mk.color || '#ea580c'};border:3px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)"></div>
        </div>`,
      })
      const marker = L.marker([mk.lat, mk.lng], { icon, keyboard: false }).addTo(g)
      if (mk.onClick) marker.on('click', mk.onClick)
      bounds.push([mk.lat, mk.lng])
    }

    if (fitted.current !== fitKey && bounds.length) {
      fitted.current = fitKey
      if (bounds.length === 1) m.setView(bounds[0], 16)
      else m.fitBounds(L.latLngBounds(bounds), { paddingTopLeft: [70, 70], paddingBottomRight: [70, 40], maxZoom: 17 })
    }
  }, [markers, route, circle, ring, fitKey, tomtomKey])

  return <div ref={el} style={{ height }} className="w-full rounded-2xl overflow-hidden border border-gray-100 z-0 relative" />
}

function circleBounds(c) {
  const dLat = c.radius_m / 111320
  const dLng = c.radius_m / (111320 * Math.cos((c.lat * Math.PI) / 180))
  return [[c.lat - dLat, c.lng - dLng], [c.lat + dLat, c.lng + dLng]]
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]))
}

// ── Route helpers ───────────────────────────────────────────────────────────
export function metres(a, b) {
  const R = 6371000
  const rad = (d) => (d * Math.PI) / 180
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2
  return 2 * R * Math.asin(Math.sqrt(h))
}

/** Distance, top speed and time moving for a day's points. */
export function summarize(points = []) {
  let dist = 0
  let moving = 0
  let top = 0
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]
    const b = points[i]
    const dt = (new Date(b.t) - new Date(a.t)) / 1000
    const d = metres(a, b)
    if (dt > 0 && dt < 900 && d / dt < 70) { // ignore gaps and GPS jumps (>250 km/h)
      dist += d
      if (d > 20 || (b.spd || 0) > 3) moving += dt
    }
    if ((b.spd || 0) > top) top = b.spd
  }
  return {
    km: dist / 1000,
    top_kmh: Math.round(top),
    moving_min: Math.round(moving / 60),
    first: points[0]?.t || null,
    last: points[points.length - 1]?.t || null,
  }
}

export const today = () => new Date().toISOString().slice(0, 10)
export const shiftDay = (day, n) => new Date(new Date(`${day}T00:00:00Z`).getTime() + n * 86400000).toISOString().slice(0, 10)
export const dayLabel = (day) => (day === today() ? 'Today' : day === shiftDay(today(), -1) ? 'Yesterday'
  : new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GH', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }))
export const fmtMinutes = (m) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`)
export const navigateUrl = (lat, lng) => `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`

export const ALERT_ICONS = {
  power_cut: '🔌', power_back: '🔋', offline: '📵', back_online: '📶', guard: '🚨', left_area: '🚧', entered_area: '🏠', overspeed: '⚡',
}
