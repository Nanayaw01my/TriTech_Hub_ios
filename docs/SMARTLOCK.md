# SmartLock module

SmartLock manages solar equipment (power stations, batteries, hybrid inverters,
solar home systems) sold on installment, and makes the **offline unlock codes**
the SmartLock controller (ESP32 + keypad) accepts. It is self-contained:

- Server: `backend/smartlock/` at `/api/smartlock/*`
- Web app: `frontend/src/smartlock/` at `/admin/smartlock` (admins, collectors)
  and `/staff/smartlock` (DSRs)
- Data: its own `smartlock_*` collections. No phone-locking collection, route or
  feature is changed.

## 1. Turn it on

On Render → your web service → **Environment**, add:

| Variable | Value |
|---|---|
| `SMARTLOCK_ENABLED` | `true` |
| `SMARTLOCK_MASTER_KEY` | 64 hex characters (see below) |

Save and redeploy. The **SmartLock** menu item appears for admins, collectors and
DSRs. To switch the module off, set `SMARTLOCK_ENABLED` to `false` (or delete it):
the menu item disappears and every SmartLock address answers 404. Data is kept.

On first start with the module on, the migrations in
`backend/smartlock/migrations/` create the collections and indexes once. They are
recorded in `smartlock_meta`.

## 2. The encryption master key

Every device's secret key is stored encrypted (AES-256-GCM) with
`SMARTLOCK_MASTER_KEY`. It is **not** in the code or the database.

Make one once, on any computer with Node.js:

```
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

- Paste it into Render as `SMARTLOCK_MASTER_KEY`.
- **Write it down and keep it somewhere safe offline** (e.g. sealed in the office
  safe). If it is lost, no device can ever get a code again, and the backups
  can't be opened either.
- Never change it once devices exist (their keys were sealed with it).

Without the key the module shows a red warning and will not register devices or
make codes. There is no default key.

## 3. Register and set up a new device

1. **SmartLock → Customers → ＋ New**: name, phone, location (Ghana Card optional).
2. **SmartLock → Devices → ＋ Register**: choose the customer, the product, and the
   installment plan (total, deposit, installment, every how many days).
   - The serial (`DD-0001`, `DD-0002`, …) and the 16-byte secret key are made
     automatically.
   - If there is a deposit, it is recorded and its **first code** is made at once.
3. **Provisioning** (admin or technician): open the device's page →
   **Show ID and key** → copy the two lines into the ESP32 firmware:
   ```
   const char* DEVICE_ID      = "DD-0001";
   const char* DEVICE_KEY_HEX = "<32 hex characters>";
   ```
   Every view of a key is written to the SmartLock audit log.
4. Flash the controller, enter the first code on its keypad, press `#`.

## 4. Daily use

**Record payment** → find the device → amount and method → the days are suggested
(`floor(amount / installment × period)`, 1–365) → **Record & make code**. The code
shows large with Copy, WhatsApp, the SMS app, and **Send SMS now** (uses the
company's SMS credit). When a payment clears the balance, a **PAID OFF** code can
be given instead.

- **Show again** re-shows an old code. It never makes a new one.
- **Customer entered it**: tick when the customer confirms. The device only accepts
  codes up to 10 ahead of the last one entered, so the app warns at 8 unconfirmed
  codes and asks for "I understand" at 10.
- **Void** (admin) only marks a code in our records. It cannot be cancelled on the
  device.
- **Special codes** (admin/technician, reason required): Lock now, Paid off, Test
  (1–60 minutes).

"Paid until" and the status are the office's estimate from the codes issued.
The device is offline, so the office can't see when a code was actually entered.

## 5. Who can do what

Everyone uses their existing login.

| Role | SmartLock |
|---|---|
| Superadmin / Admin | Everything: keys, special codes, void, payment edits, reports, settings, audit log |
| Collector | Customers, devices, payments and normal codes, reports |
| DSR (staff) | Their own customers and devices, payments and normal codes |
| + Technician | Any collector or DSR an admin ticks in **SmartLock → Settings**: test, lock-now and paid-off codes, provisioning |

## 6. The code formula

`backend/smartlock/codes.js`. It must stay exactly as it is, or the hardware
rejects the codes.

```
message = deviceId + "|" + counter + "|" + type + "|" + value      (ASCII)
code    = (first 4 bytes of HMAC-SHA256(key, message), big-endian) mod 1,000,000,000
          as 9 digits with leading zeros, shown "519 017 276"
```

Types: `D` days (1–365), `M` minutes (1–60, tests), `L` lock now (0), `F` paid off (0).

The counter is raised with one atomic update inside a transaction with the payment.
`(device, counter)` is unique, so two staff can never make codes with the same
counter. Code making is limited to 30 a minute per user.

Tests: `cd backend && npx jest __tests__/smartlock.test.js`. They include the five
hardware test vectors (`DD-0001`, key `00112233445566778899aabbccddeeff`).

## 7. Backups

Every night at 02:30, the SmartLock collections are exported (`.json.gz`, device
keys still encrypted) and emailed to the monthly-report address (Settings), or to
`ADMIN_EMAIL`. Keep those emails, and keep the master key safe as well. A backup
is useless without it.
