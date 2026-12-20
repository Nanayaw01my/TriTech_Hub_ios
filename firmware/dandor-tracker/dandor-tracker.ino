/*
 * Dan & Dor Tracker — firmware 1.1
 * ESP32 + SIM800L (2G data) + NEO-6M GPS
 *
 * What it does
 *   - Reads the GPS all the time.
 *   - Every SAMPLE seconds, saves a point if the bike moved (or every 5 min
 *     when parked, so the route shows where it stood).
 *   - Every SEND seconds (while moving) or every 10 min (parked), sends the
 *     saved points to dandorsolar.site over the SIM card's mobile data.
 *   - With no network, points wait on the board (up to MAX_POINTS) and go
 *     out when the network comes back.
 *
 * The SIM800L's own HTTPS is too old for the server, so the ESP32 does the
 * encryption itself (ESP_SSLClient) over a plain connection from the SIM800L.
 *
 * Libraries (Arduino IDE → Tools → Manage Libraries):
 *   TinyGSM        by Volodymyr Shymanskyy
 *   TinyGPSPlus    by Mikal Hart
 *   ESP_SSLClient  by Mobizt
 * Board: "ESP32 Dev Module" (esp32 by Espressif).
 *
 * Settings: config.h (download it from Admin → Tracker when you add the
 * tracker; it holds the Tracker ID and its secret key). See README.md.
 */

#define TINY_GSM_MODEM_SIM800
#define TINY_GSM_RX_BUFFER 1024

#include <Arduino.h>
#include <TinyGsmClient.h>
#include <TinyGPSPlus.h>
#include <ESP_SSLClient.h>
#include "config.h"

#define FW_VERSION "1.1"

// ── Pins (change here if your wiring is different) ──────────────────────────
#define GPS_RX_PIN    16   // ESP32 RX2  ← GPS TX
#define GPS_TX_PIN    17   // ESP32 TX2  → GPS RX (not really needed)
#define MODEM_RX_PIN  26   // ESP32 RX   ← SIM800L TXD
#define MODEM_TX_PIN  27   // ESP32 TX   → SIM800L RXD
#define MODEM_RST_PIN 5    // → SIM800L RST   (-1 if not wired)
#define LED_PIN       2    // on-board LED: on while sending
// Vehicle battery voltage through a divider (e.g. 47k top, 10k bottom → 5.7).
// -1 = not wired. Use an ADC1 pin (32-39); never feed more than 3.3 V to it.
#define EXT_V_PIN     -1
#define EXT_V_RATIO   5.7

// ── Behaviour ───────────────────────────────────────────────────────────────
#define MAX_POINTS        600   // kept on the board while there is no network
#define POINTS_PER_SEND   40    // per request (keeps each request small)
#define MOVE_METRES       15    // moved this far (and not crawling) = new point
#define JUMP_METRES       50    // moved this far = new point whatever the speed
#define PARKED_POINT_S    300   // parked: one point every 5 min
#define PARKED_SEND_S     600   // nothing new: still say "I'm here" every 10 min
#define RESTART_AFTER_S   1800  // nothing sent for 30 min → restart everything

#ifndef SEND_EVERY_S
#define SEND_EVERY_S 60
#endif
#ifndef SAMPLE_EVERY_S
#define SAMPLE_EVERY_S 10
#endif
#ifndef SERVER_PORT
#define SERVER_PORT 443
#endif

HardwareSerial SerialGPS(2);
HardwareSerial SerialAT(1);
TinyGsm modem(SerialAT);
TinyGsmClient gsmClient(modem);
ESP_SSLClient ssl;
TinyGPSPlus gps;

struct Point {
  uint32_t t;      // GPS time, Unix seconds (UTC)
  double lat, lng;
  float spd;       // km/h
  uint16_t crs;    // degrees
  uint8_t sat;
  float hdop;
};

Point points[MAX_POINTS];
int first = 0;   // index of the oldest point
int count = 0;   // how many are waiting

uint32_t sendEvery = SEND_EVERY_S;
uint32_t sampleEvery = SAMPLE_EVERY_S;
unsigned long lastSample = 0, lastSend = 0, lastOk = 0;
bool sentOnce = false;

// Power-cut alert: the vehicle battery dropped from normal (>= 11 V) to
// below 9 V. Needs EXT_V_PIN wired and a small backup battery on the board,
// otherwise the board just switches off (the server then sends an
// "offline" alert instead).
bool powerAlert = false;
float lastExt = -1;

bool haveLast = false;
double lastLat = 0, lastLng = 0;
uint32_t lastT = 0;

// ── Small helpers ───────────────────────────────────────────────────────────
void say(const String &s) { Serial.println(String("[") + (millis() / 1000) + "s] " + s); }

void feedGps() {
  while (SerialGPS.available()) gps.encode(SerialGPS.read());
}

// Unix time from the GPS date and time (0 if not known yet).
uint32_t gpsEpoch() {
  if (!gps.date.isValid() || !gps.time.isValid() || gps.date.year() < 2024) return 0;
  long y = gps.date.year();
  unsigned m = gps.date.month(), d = gps.date.day();
  y -= m <= 2;
  long era = (y >= 0 ? y : y - 399) / 400;
  unsigned long yoe = (unsigned long)(y - era * 400);
  unsigned long doy = (153UL * (m > 2 ? m - 3 : m + 9) + 2) / 5 + d - 1;
  unsigned long doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  long days = era * 146097L + (long)doe - 719468L;
  return (uint32_t)(days * 86400L + gps.time.hour() * 3600L + gps.time.minute() * 60L + gps.time.second());
}

void addPoint(const Point &p) {
  if (count == MAX_POINTS) {          // full: forget the oldest
    first = (first + 1) % MAX_POINTS;
    count--;
  }
  points[(first + count) % MAX_POINTS] = p;
  count++;
}

void dropPoints(int n) {
  if (n > count) n = count;
  first = (first + n) % MAX_POINTS;
  count -= n;
}

float extVolts() {
  if (EXT_V_PIN < 0) return -1;
  uint32_t mv = 0;
  for (int i = 0; i < 8; i++) mv += analogReadMilliVolts(EXT_V_PIN);
  return (mv / 8.0f) / 1000.0f * EXT_V_RATIO;
}

// ── Taking points ───────────────────────────────────────────────────────────
void samplePoint() {
  if (!gps.location.isValid() || gps.location.age() > 3000) return;
  uint32_t t = gpsEpoch();
  if (!t) return;
  double lat = gps.location.lat(), lng = gps.location.lng();
  float spd = gps.speed.isValid() ? gps.speed.kmph() : 0;

  if (haveLast) {
    double moved = TinyGPSPlus::distanceBetween(lastLat, lastLng, lat, lng);
    bool driving = moved >= MOVE_METRES && spd >= 3;
    bool jumped = moved >= JUMP_METRES;
    bool parkedTick = (t - lastT) >= PARKED_POINT_S;
    if (!driving && !jumped && !parkedTick) return;
  }

  Point p;
  p.t = t;
  p.lat = lat;
  p.lng = lng;
  p.spd = spd;
  p.crs = gps.course.isValid() ? (uint16_t)gps.course.deg() : 0;
  p.sat = gps.satellites.isValid() ? gps.satellites.value() : 0;
  p.hdop = gps.hdop.isValid() ? gps.hdop.hdop() : 0;
  addPoint(p);
  haveLast = true;
  lastLat = lat; lastLng = lng; lastT = t;
}

// ── Mobile data ─────────────────────────────────────────────────────────────
void modemStart() {
  say("Starting SIM800L…");
  if (MODEM_RST_PIN >= 0) {
    pinMode(MODEM_RST_PIN, OUTPUT);
    digitalWrite(MODEM_RST_PIN, LOW);
    delay(300);
    digitalWrite(MODEM_RST_PIN, HIGH);
  }
  delay(3000);
  if (!modem.restart()) {
    say("SIM800L did not answer. Check its power (about 4 V, 2 A) and the TX/RX wires.");
    return;
  }
  say("Modem: " + modem.getModemInfo());
  if (modem.getSimStatus() != 1) say("No SIM card found (or it has a PIN). Put in a data SIM without a PIN.");
}

bool dataUp() {
  if (modem.isGprsConnected()) return true;
  if (!modem.isNetworkConnected()) {
    say("Waiting for the mobile network…");
    if (!modem.waitForNetwork(60000L)) { say("No network."); return false; }
  }
  say(String("Connecting mobile data (APN ") + APN + ")…");
  if (!modem.gprsConnect(APN, APN_USER, APN_PASS)) { say("Mobile data failed. Check the APN and that the SIM has data."); return false; }
  say("Mobile data on.");
  return true;
}

// Read one HTTP answer. Fills status and body; false on timeout.
bool readAnswer(int &status, String &body, bool &serverClosed) {
  status = 0; body = ""; serverClosed = false;
  unsigned long start = millis();
  String line;
  while (millis() - start < 25000) {
    feedGps();
    if (ssl.available()) { line = ssl.readStringUntil('\n'); break; }
    if (!ssl.connected()) return false;
    delay(5);
  }
  if (!line.startsWith("HTTP/1.")) return false;
  status = line.substring(9, 12).toInt();

  long length = -1;
  while (millis() - start < 25000) {
    if (!ssl.available()) { if (!ssl.connected()) break; delay(5); continue; }
    line = ssl.readStringUntil('\n');
    line.trim();
    if (line.length() == 0) break;                 // end of headers
    String l = line; l.toLowerCase();
    if (l.startsWith("content-length:")) length = l.substring(15).toInt();
    if (l.startsWith("connection:") && l.indexOf("close") >= 0) serverClosed = true;
  }
  if (length >= 0) {
    while ((long)body.length() < length && millis() - start < 25000) {
      if (ssl.available()) body += (char)ssl.read();
      else if (!ssl.connected()) break;
      else delay(2);
    }
  } else {                                         // no length: read until quiet
    unsigned long quiet = millis();
    while (millis() - quiet < 1500 && millis() - start < 25000) {
      if (ssl.available()) { body += (char)ssl.read(); quiet = millis(); }
      else delay(5);
    }
    serverClosed = true;
  }
  return true;
}

long jsonNumber(const String &body, const char *name) {
  String key = String("\"") + name + "\":";
  int i = body.indexOf(key);
  if (i < 0) return -1;
  return body.substring(i + key.length()).toInt();
}

// Send up to POINTS_PER_SEND points (or just health if none). true = saved.
bool sendBatch() {
  int n = count < POINTS_PER_SEND ? count : POINTS_PER_SEND;

  String body;
  body.reserve(200 + n * 64);
  body += "{\"v\":\"" FW_VERSION "\"";
  body += ",\"q\":" + String(modem.getSignalQuality());
  body += ",\"b\":" + String(modem.getBattVoltage());
  body += ",\"s\":" + String(gps.satellites.isValid() ? gps.satellites.value() : 0);
  body += ",\"u\":" + String(millis() / 1000);
  body += ",\"n\":" + String(count - n);
  float x = extVolts();
  if (x >= 0) body += ",\"x\":" + String(x, 2);
  if (powerAlert) body += ",\"e\":\"power\"";
  body += ",\"p\":[";
  for (int i = 0; i < n; i++) {
    const Point &p = points[(first + i) % MAX_POINTS];
    if (i) body += ",";
    body += "[" + String(p.t) + "," + String(p.lat, 6) + "," + String(p.lng, 6) + "," + String(p.spd, 1) + ","
          + String(p.crs) + "," + String(p.sat) + "," + String(p.hdop, 1) + "]";
  }
  body += "]}";

  if (!ssl.connected()) {
    ssl.stop();
    say(String("Connecting to ") + SERVER_HOST + "…");
    if (!ssl.connect(SERVER_HOST, SERVER_PORT)) { say("Could not connect to the server."); return false; }
  }

  ssl.print(String("POST /api/tracker/device/report HTTP/1.1\r\n")
    + "Host: " + SERVER_HOST + "\r\n"
    + "User-Agent: DanDorTracker/" FW_VERSION "\r\n"
    + "X-Tracker-Id: " TRACKER_ID "\r\n"
    + "Authorization: Bearer " DEVICE_KEY "\r\n"
    + "Content-Type: application/json\r\n"
    + "Content-Length: " + String(body.length()) + "\r\n"
    + "Connection: keep-alive\r\n\r\n");
  ssl.print(body);

  int status; String answer; bool closed;
  if (!readAnswer(status, answer, closed)) { say("No answer from the server."); ssl.stop(); return false; }
  if (closed) ssl.stop();

  if (status == 200 && answer.indexOf("\"ok\":1") >= 0) {
    long se = jsonNumber(answer, "se"), ss = jsonNumber(answer, "ss");
    if (se >= 15 && se <= 3600) sendEvery = se;
    if (ss >= 2 && ss <= 600) sampleEvery = ss;
    dropPoints(n);
    powerAlert = false;
    say("Sent " + String(n) + " point(s). Waiting: " + String(count));
    return true;
  }
  if (status == 401) say("Server refused the key. Put the current config.h from Admin → Tracker on the board.");
  else if (status == 403) say("Server says this tracker is switched off (Admin → Tracker).");
  else say("Server answered " + String(status) + ": " + answer);
  if (status == 400) dropPoints(n);   // bad data: don't keep sending it
  return false;
}

void sendAll() {
  if (!dataUp()) return;
  digitalWrite(LED_PIN, HIGH);
  int rounds = 0;
  do {
    if (!sendBatch()) break;
    lastOk = millis();
    feedGps();
  } while (count > 0 && ++rounds < 5);
  digitalWrite(LED_PIN, LOW);
}

// ── Arduino ─────────────────────────────────────────────────────────────────
void setup() {
  Serial.begin(115200);
  delay(200);
  say("Dan & Dor Tracker " FW_VERSION " — " TRACKER_ID);
  pinMode(LED_PIN, OUTPUT);

  SerialGPS.setRxBufferSize(2048);   // keeps GPS data while a send is busy
  SerialGPS.begin(9600, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);
  SerialAT.begin(9600, SERIAL_8N1, MODEM_RX_PIN, MODEM_TX_PIN);

  modemStart();

  ssl.setInsecure();                 // see README: "Security note"
  ssl.setBufferSizes(16384, 1024);
  ssl.setDebugLevel(1);
  ssl.setClient(&gsmClient);

  lastOk = millis();
}

void loop() {
  feedGps();
  unsigned long now = millis();

  if (now - lastSample >= sampleEvery * 1000UL) {
    lastSample = now;
    samplePoint();
    float ext = extVolts();
    if (ext >= 0) {
      if (lastExt >= 11 && ext < 9) { powerAlert = true; say("Vehicle power cut! (" + String(ext, 1) + " V)"); }
      lastExt = ext;
    }
    if (!gps.location.isValid()) {
      static unsigned long lastHint = 0;
      if (now - lastHint > 30000) {
        lastHint = now;
        say("No GPS fix yet (satellites: " + String(gps.satellites.value()) + ", data from GPS: "
            + String(gps.charsProcessed() > 0 ? "yes" : "NO - check GPS TX → GPIO16") + "). Take it outside.");
      }
    }
  }

  bool due = !sentOnce || (powerAlert && now - lastSend >= 15000UL)
    || (count > 0 && now - lastSend >= sendEvery * 1000UL)
    || (now - lastSend >= PARKED_SEND_S * 1000UL);
  if (due) {
    lastSend = now;
    sentOnce = true;
    sendAll();
  }

  if (now - lastOk > RESTART_AFTER_S * 1000UL) {
    say("Nothing sent for 30 minutes: restarting.");
    delay(200);
    ESP.restart();
  }
}
