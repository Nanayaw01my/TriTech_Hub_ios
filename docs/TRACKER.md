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

## Phases

1. **Board talks to the server** (done): add trackers, settings file with a
   per-tracker key, board report endpoint, last position, board health,
   latest points, switch off / new key / delete. Board code in
   `firmware/dandor-tracker/`.
2. TomTom map: all trackers on one map, route for a day.
3. Customer login (Tracker ID + PIN by SMS), their own live map.
4. SMS alerts: power cut, offline, leaves an area, overspeed.
5. Subscriptions (Paystack), expiry, reports.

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
