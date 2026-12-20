# Dan & Dor Tracker

GPS trackers (ESP32 + SIM800L + NEO-6M) sold to customers. A separate module:
its own collections (`tracker_devices`, `tracker_points`, `tracker_audit`), its
own pages, and an on/off switch. It does not touch the phone hire-purchase or
SmartLock data.

## Switching it on (Render → Environment)

| Variable | Value |
|---|---|
| `TRACKER_ENABLED` | `true` |
| `TRACKER_HISTORY_DAYS` | optional, default 60 (older route points delete themselves) |
| `TRACKER_OFFLINE_MINUTES` | optional, default 25 (a parked board reports every 10 min) |
| `TOMTOM_API_KEY` | Phase 2 (map) |

Then **Admin → Tracker** appears in the menu (admins and superadmins only).

## Phases (all built)

1. **Board talks to the server**: add trackers, settings file (config.h) with a
   per-tracker key, report endpoint, board health, latest points, switch off /
   new key / delete. Board code in `firmware/dandor-tracker/`.
2. **TomTom map**: Admin → Tracker → Map (every tracker, live), and on each
   tracker a map with its route for any day (distance, time moving, top
   speed). Street and satellite. Without `TOMTOM_API_KEY` it falls back to
   OpenStreetMap. Tiles load in the browser, so restrict the key to your
   domain in the TomTom dashboard.
3. **Customer login** at `dandorsolar.site/track`: Tracker ID + 6-digit PIN
   (admin taps "Send login by SMS"; "Forgot PIN?" texts a new one, 3 an hour).
   5 wrong PINs lock it for 30 minutes. A new PIN logs out old sessions. The
   login only opens that one tracker; it can't be used on the staff API.
   Live map (15 s), route by day, directions, Guard, safe area, SMS alert
   switches, change PIN, renew.
4. **Alerts** (`tracker/alerts.js`), saved and texted to the owner:
   power cut, stopped reporting (checked every 5 min), Guard (moved 150 m
   while parked), left the safe area, over speed (off by default, at most
   every 30 min). Each problem is told once until it clears. No SMS when the
   subscription has ended, and at most N per tracker per day (Settings).
   Power cuts and Guard alerts can also go to the company number.
5. **Subscriptions** (`tracker/billing.js`): plans and prices in Admin →
   Tracker → Settings (default 1 month GHS 30, 3 months GHS 80, 1 year
   GHS 300 — change them), free months with a new tracker (default 1), grace
   days (default 3). Customers pay with Paystack from /track (reference
   TRK-…, recorded by the existing Paystack webhook or when they come back);
   admins record cash / MoMo / bank. Reminders by SMS 3 days before and on
   the last day. Admin → Tracker → Money: paying / ending / not paying and
   money per month. When it ends the customer can still log in and pay, but
   sees no map, route or alerts.

Collections: `tracker_devices`, `tracker_points` (auto-deleted after
TRACKER_HISTORY_DAYS), `tracker_alerts` (1 year), `tracker_payments`,
`tracker_settings`, `tracker_audit`.

## Board report

```
POST /api/tracker/device/report
X-Tracker-Id: DDT0001
Authorization: Bearer <device key>
Content-Type: application/json

{"v":"1.0","q":18,"b":4012,"x":12.6,"s":9,"u":3600,"n":0,
 "p":[[1766200000,5.301234,-2.001234,31.5,90,8,1.1]]}
```

`p` rows are `[unix time, lat, lng, km/h, course, satellites, hdop]`;
`q` signal (0–31), `b` SIM800L supply (mV or V), `x` vehicle battery (V),
`s` satellites in view, `u` uptime (s), `n` points still waiting on the board.

Answer: `{"ok":1,"n":<saved>,"k":<skipped>,"se":60,"ss":10,"ts":<server time>}`
— `se`/`ss` are the send and sample times the board should use.

- Only the SHA-256 of each device key is stored; the key is shown once.
- Bad points (0,0, out of range, future, older than 14 days) are skipped;
  points already saved are ignored, so a board can safely resend.
- 20 reports a minute per tracker; these reports are outside the site-wide
  limit, because many trackers can share one mobile-network address.
- A refused report (wrong key, switched off) is shown on the tracker's page.
