# Dan & Dor Tracker — board code (v1.1)

ESP32 + SIM800L (2G mobile data) + NEO-6M GPS. The board reads the GPS, keeps
the points, and sends them to dandorsolar.site over the SIM card's data.

## 1. Parts and wiring

| From | To (ESP32) | Notes |
|---|---|---|
| NEO-6M **TX** | **GPIO16** | GPS data into the ESP32 |
| NEO-6M RX | GPIO17 | optional |
| NEO-6M VCC / GND | 3.3 V (or 5 V, check your board) / GND | |
| SIM800L **TXD** | **GPIO26** | |
| SIM800L **RXD** | **GPIO27** | |
| SIM800L RST | GPIO5 | optional; lets the ESP32 restart it |
| SIM800L VCC / GND | **4.0 V, 2 A** supply / GND | **not** the ESP32's 3.3 V or 5 V pin |
| All GNDs | joined together | ESP32, SIM800L, GPS and the supply |

Power on a motorbike: 12 V battery → fuse (2 A) → step-down (e.g. MP1584EN)
set to **4.0 V** for the SIM800L, and a second step-down at 5 V for the ESP32
VIN. A 1000 µF capacitor across the SIM800L power pins stops it restarting
when it transmits.

Optional — vehicle battery voltage: 47 kΩ from battery + to GPIO34, 10 kΩ from
GPIO34 to GND, then set `EXT_V_PIN 34` at the top of the .ino.

**Power-cut alert:** wire the battery voltage (above) and give the board a
small backup battery that keeps both the ESP32 and the SIM800L running for a
few minutes (e.g. an 18650 cell with a charge/power-path module, charged from
the bike). When the bike battery is cut, the board then says so at once.
Without a backup battery the board just switches off, and the customer gets
an "offline" alert about 25 minutes later instead.

Use a **data SIM without a PIN** (MTN works on 2G in Ghana). Put the GPS
antenna where it sees the sky.

## 2. Arduino IDE

1. Boards: install **esp32 by Espressif**, select **ESP32 Dev Module**.
2. Libraries (Tools → Manage Libraries): **TinyGSM** (Volodymyr Shymanskyy),
   **TinyGPSPlus** (Mikal Hart), **ESP_SSLClient** (Mobizt).
3. Open `dandor-tracker.ino`.

## 3. The settings file (config.h)

1. On the website: **Admin → Tracker → + Add tracker**.
2. Download **config.h** (the key is shown only once).
3. In the Arduino IDE, put `config.h` in the same folder as the .ino (it
   shows as a second tab). If you use a network other than MTN, change `APN`.
4. Upload. Open the **Serial Monitor at 115200** to watch it.

`config.h` is private (it holds the tracker's key) and is not stored in git.

## 4. What you should see

```
[1s] Dan & Dor Tracker 1.0 — DDT0001
[5s] Modem: SIM800 R14.18
[20s] Mobile data on.
[22s] Connecting to dandorsolar.site…
[30s] Sent 0 point(s). Waiting: 0
[60s] No GPS fix yet (satellites: 3 …). Take it outside.
[300s] Sent 4 point(s). Waiting: 0
```

On the website the tracker turns **Online** and shows its last position.

| Serial Monitor says | Fix |
|---|---|
| SIM800L did not answer | Power (4 V, 2 A) and TX/RX wires (TX→26, RX→27) |
| No network / Mobile data failed | SIM has data? Signal? APN right? |
| Could not connect to the server | Weak signal; it retries. If always: power dips when sending (add the capacitor) |
| Server refused the key | Download a fresh config.h (Admin → Tracker → New key) |
| data from GPS: NO | GPS TX must go to GPIO16; check GPS power |

## 5. Data use

Each send opens a secure connection (about 5–7 KB). Moving: one send per
minute; parked: one every 10 minutes. A bike that rides ~3 hours a day uses
roughly 2 MB a day (≈ 60 MB a month). Change the times in Admin → Tracker →
Settings.

## Security note

The board encrypts everything it sends (TLS), but in version 1.0 it does not
check the website's certificate (`ssl.setInsecure()`), because the SIM800L
board has no clock at start-up to check certificate dates. Someone who could
intercept the mobile data could pretend to be the server. A later version can
pin the server certificate.
