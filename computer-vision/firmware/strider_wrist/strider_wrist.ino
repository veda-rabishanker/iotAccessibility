// Strider wrist unit: vibration cues over Wi-Fi (Seeed XIAO ESP32C3, or S3, + DRV2605L haptic driver).
//
// The phone is the hub: it works out veer and crossing cues itself and relays the laptop's
// obstacle cues, then tells this board which pattern to play. Same hotspot as the camera.
//
// Port 80: GET /status                 JSON; device "strider", role "haptic" (the app's device search finds it)
//          GET /cue?name=correct-left  play a named pattern (list in /status and PATTERNS below)
//          GET /pulse?ms=200&strength=80  one raw pulse, for bench tests
//          GET /alive                  keep-alive from the phone during a session; /alive?end=1 ends it
//          GET /control?strength=80&motor=erm|lra   saved in flash
//          GET /wifi                   setup page (pick a hotspot, saved on the board; no reflash needed)
// Serial (115200): type a pattern name (e.g. "obstacle") or "scan" / "status" for bench tests without Wi-Fi.
//
// Wi-Fi: identical to the collar camera (computer-vision/firmware/esp32_cam_stream; tested on
// hardware 2026-12-02): saved hotspots, then config.h's WIFI_SSID, else its own Strider-WRIST
// hotspot with the setup page; retries known hotspots every 20 s. That code is copied from the
// camera sketch; change both together.
//
// Wiring (as built): XIAO ESP32C3 D2 = GPIO4 = SDA, D3 = GPIO5 = SCL -> DRV2605L (I2C 0x5A). Motor on
// the DRV2605L's OUT+/OUT-. One motor, so direction is told by the pattern's rhythm, not where
// it buzzes (strider-info.txt "Vibration Feedback").

#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <WiFi.h>
#include <Wire.h>
#include <esp_http_server.h>
#include <esp_wifi.h>

#include "strider_types.h"

#if __has_include("config.h")
#include "config.h"
#endif
#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif

static const char *DEVICE_ROLE = "haptic";
static const char *AP_SSID = "Strider-WRIST";
static const char *AP_PASSWORD = "strider-wrist";
static const unsigned long STA_TIMEOUT_MS = 20000;
// The phone is close; low TX power saves battery and trims current spikes.
static const wifi_power_t TX_POWER = WIFI_POWER_8_5dBm;

static char g_ip[16] = "0.0.0.0";
static char g_id[5] = "0000";
static char g_hostname[32] = "strider-haptic";
static const char *g_mode = "ap";

// ---- Haptic driver (DRV2605L) ------------------------------------------------

// Our unit is a XIAO ESP32C3 (the parts list said S3; esptool found a C3) with the DRV2605L on
// D2 = GPIO4 (SDA) and D3 = GPIO5 (SCL), found with the "scanall" serial command (the parts
// list said D4/D5). The S3 branch keeps the parts list's D4/D5.
#if CONFIG_IDF_TARGET_ESP32C3
static const int SDA_PIN = 4;
static const int SCL_PIN = 5;
#else
static const int SDA_PIN = 5;
static const int SCL_PIN = 6;
#endif
static const uint8_t DRV_ADDR = 0x5A;
static const uint8_t REG_STATUS = 0x00, REG_MODE = 0x01, REG_RTP = 0x02, REG_LIBRARY = 0x03,
                     REG_FEEDBACK = 0x1A, REG_CONTROL3 = 0x1D;
static const uint8_t MODE_RTP = 0x05;  // Real-time playback: the RTP register sets the drive level.

static bool g_drv_found = false;
static uint8_t g_drv_id = 0;       // STATUS bits 7:5; 7 = DRV2605L, 3 = DRV2605.
static bool g_motor_lra = false;   // false = ERM (coin/bar motor), true = LRA. /control?motor=
static int g_strength = 80;        // 0-100, user's vibration strength. /control?strength=

static bool drv_write(uint8_t reg, uint8_t value) {
  Wire.beginTransmission(DRV_ADDR);
  Wire.write(reg);
  Wire.write(value);
  return Wire.endTransmission() == 0;
}

static int drv_read(uint8_t reg) {
  Wire.beginTransmission(DRV_ADDR);
  Wire.write(reg);
  if (Wire.endTransmission(false) != 0) return -1;
  if (Wire.requestFrom((int)DRV_ADDR, 1) != 1) return -1;
  return Wire.read();
}

static void i2c_scan() {
  Serial.print("I2C devices:");
  int found = 0;
  for (uint8_t addr = 1; addr < 127; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      Serial.printf(" 0x%02X", addr);
      found++;
    }
  }
  Serial.println(found ? "" : " none (check SDA/SCL pins, 3V3 and GND to the DRV2605L; try the scanall command)");
}

// Bench helper: try every pair of XIAO pins as SDA/SCL and report what answers, for when the
// driver is not on D4/D5. Restores the normal pins afterwards.
static void i2c_scan_all_pins() {
#if CONFIG_IDF_TARGET_ESP32C3
  const int pins[] = {2, 3, 4, 5, 6, 7, 21, 20, 8, 9, 10};  // XIAO C3 D0..D10
#else
  const int pins[] = {1, 2, 3, 4, 5, 6, 43, 44, 7, 8, 9};  // XIAO S3 D0..D10
#endif
  const int n = sizeof(pins) / sizeof(pins[0]);
  int hits = 0;
  for (int a = 0; a < n; a++) {
    for (int b = 0; b < n; b++) {
      if (a == b) continue;
      Wire.end();
      Wire.begin(pins[a], pins[b]);
      Wire.setClock(100000);
      for (uint8_t addr = 1; addr < 127; addr++) {
        Wire.beginTransmission(addr);
        if (Wire.endTransmission() == 0) {
          Serial.printf("  0x%02X with SDA=D%d (GPIO%d), SCL=D%d (GPIO%d)\n", addr, a, pins[a], b, pins[b]);
          hits++;
        }
      }
    }
  }
  Serial.println(hits ? "Scan done" : "Nothing answered on any pin pair: no I2C device is connected");
  Wire.end();
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);
}

static void drv_configure() {
  if (!g_drv_found) return;
  drv_write(REG_MODE, 0x00);  // Out of standby, internal trigger.
  int feedback = drv_read(REG_FEEDBACK);
  if (feedback < 0) feedback = 0x36;
  feedback = g_motor_lra ? (feedback | 0x80) : (feedback & 0x7F);
  drv_write(REG_FEEDBACK, (uint8_t)feedback);
  drv_write(REG_LIBRARY, g_motor_lra ? 6 : 1);  // LRA library, or ERM library A.
  int control3 = drv_read(REG_CONTROL3);
  if (control3 >= 0) drv_write(REG_CONTROL3, (uint8_t)(control3 & ~0x08));  // Signed RTP data.
  drv_write(REG_RTP, 0);
  drv_write(REG_MODE, MODE_RTP);
}

static bool drv_begin() {
  Wire.begin(SDA_PIN, SCL_PIN);
  Wire.setClock(400000);
  i2c_scan();
  int status = drv_read(REG_STATUS);
  g_drv_found = status >= 0;
  if (!g_drv_found) {
    Serial.println("DRV2605L not found at 0x5A: patterns are only printed, nothing vibrates");
    return false;
  }
  g_drv_id = (uint8_t)status >> 5;
  drv_configure();
  Serial.printf("DRV2605%s ready (id %u), motor %s, strength %d%%\n", g_drv_id == 7 ? "L" : "", g_drv_id,
                g_motor_lra ? "LRA" : "ERM", g_strength);
  return true;
}

// Bench: print the registers that matter, with the fault bits decoded.
static void drv_dump() {
  if (!g_drv_found) {
    Serial.println("No DRV2605L");
    return;
  }
  int st = drv_read(REG_STATUS);
  Serial.printf("STATUS 0x%02X (id %d, diag %d, over-temp %d, over-current %d)\n", st, st >> 5, (st >> 3) & 1,
                (st >> 1) & 1, st & 1);
  const uint8_t regs[] = {0x01, 0x02, 0x03, 0x16, 0x17, 0x1A, 0x1B, 0x1C, 0x1D, 0x18, 0x19, 0x22};
  const char *names[] = {"MODE", "RTP", "LIBRARY", "RATED_V", "OD_CLAMP", "FEEDBACK", "CONTROL1",
                         "CONTROL2", "CONTROL3", "A_CAL_COMP", "A_CAL_BEMF", "LRA_PERIOD"};
  for (int i = 0; i < 12; i++) Serial.printf("  %-10s 0x%02X = 0x%02X\n", names[i], regs[i], drv_read(regs[i]));
}

// Bench: play one of the chip's built-in library effects (1 = strong click, 47 = buzz 100%,
// 118 = long buzz) with the internal trigger, then return to real-time playback.
static void drv_effect(int effect) {
  if (!g_drv_found) return;
  drv_write(REG_MODE, 0x00);
  drv_write(0x04, (uint8_t)effect);  // WAVESEQ1
  drv_write(0x05, 0);                 // end of sequence
  drv_write(0x0C, 1);                 // GO
  unsigned long started = millis();
  while ((drv_read(0x0C) & 1) && millis() - started < 3000) delay(5);
  drv_write(REG_MODE, MODE_RTP);
  Serial.printf("Effect %d played (%lu ms)\n", effect, millis() - started);
}

// Drive level 0-100 (scaled by the user's strength); 0 stops the motor.
static void motor_level(int level) {
  if (!g_drv_found) return;
  int scaled = level * g_strength / 100;
  drv_write(REG_RTP, (uint8_t)(scaled * 127 / 100));  // Signed RTP: 0x7F is full forward.
}

static void load_settings() {
  Preferences prefs;
  prefs.begin("haptic", true);
  g_strength = constrain((int)prefs.getUChar("strength", 80), 0, 100);
  g_motor_lra = prefs.getBool("lra", false);
  prefs.end();
}

static void save_settings() {
  Preferences prefs;
  prefs.begin("haptic", false);
  prefs.putUChar("strength", (uint8_t)g_strength);
  prefs.putBool("lra", g_motor_lra);
  prefs.end();
}

// ---- Patterns ----------------------------------------------------------------
// Starting set from strider-info.txt ("a starting point for testing, not a finalized cue
// language"). Patterns name the CORRECTION ("correct-left" = turn back to the left): Rohan's
// research found a user turned the wrong way when told the drift side.



static const uint16_t SHORT = 90, LONG = 450, GAP = 140;

static const Pattern PATTERNS[] = {
    {"ready", 1, "Session ready: two short", {{SHORT, 100}, {GAP, 0}, {SHORT, 100}}, 3},
    {"obstacle", 2, "Obstacle ahead: three short",
     {{SHORT, 100}, {GAP, 0}, {SHORT, 100}, {GAP, 0}, {SHORT, 100}}, 5},
    {"correct-left", 3, "Turn back to the left: short then long", {{SHORT, 100}, {GAP + 60, 0}, {LONG, 100}}, 3},
    {"correct-right", 3, "Turn back to the right: long then short", {{LONG, 100}, {GAP + 60, 0}, {SHORT, 100}}, 3},
    {"crossing", 2, "Crossing started: one long", {{700, 90}}, 1},
    {"urgent", 4, "Stop: drop or approaching vehicle, five fast strong",
     {{60, 100}, {60, 0}, {60, 100}, {60, 0}, {60, 100}, {60, 0}, {60, 100}, {60, 0}, {60, 100}}, 9},
    {"lost", 1, "Guidance unavailable: three medium, pause, three medium",
     {{220, 70}, {180, 0}, {220, 70}, {180, 0}, {220, 70}, {600, 0}, {220, 70}, {180, 0}, {220, 70}, {180, 0}, {220, 70}},
     11},
};
static const int PATTERN_COUNT = sizeof(PATTERNS) / sizeof(PATTERNS[0]);

static const Pattern *find_pattern(const String &name) {
  for (int i = 0; i < PATTERN_COUNT; i++) {
    if (name == PATTERNS[i].name) return &PATTERNS[i];
  }
  return nullptr;
}

// Non-blocking player, stepped from loop(). Guarded: HTTP handlers run on another task.
static portMUX_TYPE g_play_mux = portMUX_INITIALIZER_UNLOCKED;
static const Pattern *g_playing = nullptr;
static Pattern g_pulse_pattern = {"pulse", 2, "Raw pulse", {{0, 0}}, 1};
static int g_step = -1;
static unsigned long g_step_started = 0;
static volatile bool g_start_requested = false;

// Returns false if a more urgent pattern is playing.
static bool play(const Pattern *pattern) {
  bool ok = false;
  portENTER_CRITICAL(&g_play_mux);
  if (g_playing == nullptr || pattern->priority >= g_playing->priority) {
    g_playing = pattern;
    g_start_requested = true;
    ok = true;
  }
  portEXIT_CRITICAL(&g_play_mux);
  return ok;
}

static void player_tick() {
  const Pattern *pattern;
  bool start;
  portENTER_CRITICAL(&g_play_mux);
  pattern = g_playing;
  start = g_start_requested;
  g_start_requested = false;
  portEXIT_CRITICAL(&g_play_mux);
  if (pattern == nullptr) return;
  unsigned long now = millis();
  if (start) {
    g_step = 0;
    g_step_started = now;
    motor_level(pattern->steps[0].level);
    Serial.printf("Playing %s\n", pattern->name);
    return;
  }
  if (now - g_step_started < pattern->steps[g_step].ms) return;
  g_step++;
  g_step_started = now;
  if (g_step >= pattern->count) {
    motor_level(0);
    portENTER_CRITICAL(&g_play_mux);
    if (g_playing == pattern && !g_start_requested) g_playing = nullptr;
    portEXIT_CRITICAL(&g_play_mux);
    return;
  }
  motor_level(pattern->steps[g_step].level);
}

// ---- Session keep-alive ---------------------------------------------------------
// During a session the phone calls /alive every ~2 s. Silence would otherwise feel exactly
// like "nothing ahead", so a lost link plays "lost" (a few times, then stops, in case the
// app was simply closed without ending the session).

static const unsigned long LOST_AFTER_MS = 6000;
static const unsigned long LOST_REPEAT_MS = 15000;
static const int LOST_MAX_TIMES = 3;
static volatile bool g_session = false;
static volatile unsigned long g_last_alive = 0;
static unsigned long g_last_lost = 0;
static int g_lost_times = 0;

static void heard_from_phone() {
  g_last_alive = millis();
  g_session = true;
  g_lost_times = 0;
}

static void session_tick() {
  if (!g_session) return;
  unsigned long now = millis();
  if (now - g_last_alive < LOST_AFTER_MS) return;
  if (g_lost_times >= LOST_MAX_TIMES) {
    g_session = false;
    Serial.println("Phone silent; stopped the lost cue");
    return;
  }
  if (g_lost_times == 0 || now - g_last_lost >= LOST_REPEAT_MS) {
    play(find_pattern("lost"));
    g_last_lost = now;
    g_lost_times++;
    Serial.printf("No word from the phone for %lu s: lost cue %d/%d\n", (now - g_last_alive) / 1000, g_lost_times,
                  LOST_MAX_TIMES);
  }
}

// ---- Wi-Fi ----------------------------------------------------------------

static const int MAX_SAVED = 5;               // hotspots remembered from the setup page
static const unsigned long RETRY_MS = 20000;  // while in fallback, look for a known hotspot this often
static const unsigned long RESTART_DELAY_MS = 1500;
// After "Save and connect", look for the hotspot this long before bringing Strider-WRIST back.
// The phone that saved it is usually that hotspot, and an iPhone cannot broadcast while it is
// joined to Strider-WRIST; it rejoins Strider-WRIST within seconds if the wrist unit's hotspot is up,
// so the wrist unit stays off the air meanwhile (first hardware test, 2026-12-02).
static const unsigned long FRESH_SEARCH_MS = 120000;


static SavedNetwork g_saved[MAX_SAVED];
static int g_saved_count = 0;
static String g_joined_ssid;
static DNSServer g_dns;
static bool g_dns_running = false;
static unsigned long g_last_retry = 0;
static bool g_restart_pending = false;
static unsigned long g_restart_at = 0;

static void format_ip(const IPAddress &ip) {
  snprintf(g_ip, sizeof(g_ip), "%u.%u.%u.%u", ip[0], ip[1], ip[2], ip[3]);
}

// Saved hotspots live in flash (NVS) and survive reflashing the sketch.
static void load_saved() {
  Preferences prefs;
  prefs.begin("wifi", true);
  g_saved_count = min((int)prefs.getUChar("n", 0), MAX_SAVED);
  for (int i = 0; i < g_saved_count; i++) {
    g_saved[i].ssid = prefs.getString(("s" + String(i)).c_str(), "");
    g_saved[i].password = prefs.getString(("p" + String(i)).c_str(), "");
  }
  prefs.end();
}

static void store_saved() {
  Preferences prefs;
  prefs.begin("wifi", false);
  prefs.clear();
  prefs.putUChar("n", (uint8_t)g_saved_count);
  for (int i = 0; i < g_saved_count; i++) {
    prefs.putString(("s" + String(i)).c_str(), g_saved[i].ssid);
    prefs.putString(("p" + String(i)).c_str(), g_saved[i].password);
  }
  prefs.end();
}

static void forget_network(const String &ssid) {
  int kept = 0;
  for (int i = 0; i < g_saved_count; i++) {
    if (g_saved[i].ssid != ssid) g_saved[kept++] = g_saved[i];
  }
  g_saved_count = kept;
  store_saved();
}

// Set when a hotspot was just saved, so the next boot keeps looking for it (FRESH_SEARCH_MS).
static void set_fresh_flag() {
  Preferences prefs;
  prefs.begin("wifi", false);
  prefs.putBool("fresh", true);
  prefs.end();
}

static bool take_fresh_flag() {
  Preferences prefs;
  prefs.begin("wifi", false);
  bool fresh = prefs.getBool("fresh", false);
  if (fresh) prefs.remove("fresh");
  prefs.end();
  return fresh;
}

// Newest first; saving one that exists moves it to the front with the new password.
static void remember_network(const String &ssid, const String &password) {
  forget_network(ssid);
  int count = min(g_saved_count, MAX_SAVED - 1);
  for (int i = count; i > 0; i--) g_saved[i] = g_saved[i - 1];
  g_saved[0] = {ssid, password};
  g_saved_count = count + 1;
  store_saved();
}

// Saved hotspots, then config.h's, without duplicates.
static int known_networks(SavedNetwork *out) {
  int n = 0;
  for (int i = 0; i < g_saved_count; i++) out[n++] = g_saved[i];
  if (WIFI_SSID[0] != '\0') {
    bool dup = false;
    for (int i = 0; i < n; i++) dup = dup || out[i].ssid == WIFI_SSID;
    if (!dup) out[n++] = {String(WIFI_SSID), String(WIFI_PASSWORD)};
  }
  return n;
}

static const char *join_failure(wl_status_t status) {
  return status == WL_NO_SSID_AVAIL     ? "network not found"
         : status == WL_CONNECT_FAILED ? "rejected (usually a wrong password)"
         : status == WL_DISCONNECTED   ? "disconnected (often a wrong password)"
                                       : "timed out";
}

// Scans once and joins the first known hotspot in range. `verbose` lists what the board can
// see, so a hidden, 5 GHz-only or misspelled hotspot shows up on the serial monitor.
static bool join_known_network(bool verbose) {
  SavedNetwork known[MAX_SAVED + 1];
  int count = known_networks(known);
  if (count == 0) return false;
  WiFi.setAutoReconnect(false);  // A pending reconnect makes the scan fail (-2).
  WiFi.disconnect(false, false);
  delay(100);
  int seen = WiFi.scanNetworks();
  if (verbose) {
    Serial.printf("Networks seen: %d\n", seen);
    for (int i = 0; i < seen; i++) {
      bool match = false;
      for (int k = 0; k < count; k++) match = match || WiFi.SSID(i) == known[k].ssid;
      Serial.printf("  %s\"%s\" %d dBm ch %d\n", match ? "KNOWN " : "", WiFi.SSID(i).c_str(), WiFi.RSSI(i),
                    WiFi.channel(i));
    }
  }
  for (int k = 0; k < count; k++) {
    bool visible = false;
    for (int i = 0; i < seen && !visible; i++) visible = WiFi.SSID(i) == known[k].ssid;
    if (!visible) continue;
    Serial.printf("Connecting to %s\n", known[k].ssid.c_str());
    WiFi.begin(known[k].ssid.c_str(), known[k].password.c_str());
    unsigned long started = millis();
    while (WiFi.status() != WL_CONNECTED && millis() - started < STA_TIMEOUT_MS) {
      delay(250);
    }
    if (WiFi.status() == WL_CONNECTED) {
      WiFi.scanDelete();
      g_joined_ssid = known[k].ssid;
      WiFi.setAutoReconnect(true);
      return true;
    }
    Serial.printf("Join %s failed: %s\n", known[k].ssid.c_str(), join_failure(WiFi.status()));
    WiFi.disconnect(false, false);  // Stop retrying; it hops channels and disturbs the hotspot.
  }
  WiFi.scanDelete();
  if (verbose) {
    Serial.println("No known hotspot in range. Known:");
    for (int k = 0; k < count; k++) Serial.printf("  \"%s\" (%u chars)\n", known[k].ssid.c_str(), known[k].ssid.length());
  }
  return false;
}

static void use_station() {
  format_ip(WiFi.localIP());
  g_mode = "sta";
  WiFi.setTxPower(TX_POWER);  // Joining can reset it.
  Serial.printf("Joined %s. Signal: %d dBm, channel %d, TX power %.1f dBm\n", g_joined_ssid.c_str(), WiFi.RSSI(),
                WiFi.channel(), WiFi.getTxPower() / 4.0f);
}

// Own hotspot for setup. AP+STA so it can keep looking for a known hotspot meanwhile.
static bool start_softap(const char *reason) {
  Serial.println(reason);
  WiFi.mode(WIFI_AP_STA);
  WiFi.setSleep(false);
  IPAddress ap_ip(192, 168, 4, 1);
  WiFi.softAPConfig(ap_ip, ap_ip, IPAddress(255, 255, 255, 0));
  if (!WiFi.softAP(AP_SSID, AP_PASSWORD)) {
    Serial.println("SoftAP start failed");
    return false;
  }
  WiFi.setTxPower(TX_POWER);
  format_ip(WiFi.softAPIP());
  g_mode = "ap";
  // Answer every DNS name with the wrist unit, so a phone that joins opens the setup page.
  g_dns_running = g_dns.start(53, "*", ap_ip);
  g_last_retry = millis();
  Serial.printf("Hotspot %s password %s, TX power %.1f dBm. Setup page: http://192.168.4.1/wifi\n", AP_SSID,
                AP_PASSWORD, WiFi.getTxPower() / 4.0f);
  return true;
}

static bool start_wifi() {
  WiFi.persistent(false);
  load_saved();
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  esp_wifi_set_ps(WIFI_PS_NONE);                      // No modem sleep: it delays every packet.
  esp_wifi_set_bandwidth(WIFI_IF_STA, WIFI_BW_HT20);  // 20 MHz copes better with a busy 2.4 GHz band.
  WiFi.setTxPower(TX_POWER);
  bool fresh = take_fresh_flag();
  if (join_known_network(true)) {
    use_station();
    return true;
  }
  if (fresh) {
    Serial.printf("Hotspot just saved: looking for it for %lu s before Strider-WRIST comes back\n",
                  FRESH_SEARCH_MS / 1000);
    unsigned long started = millis();
    while (millis() - started < FRESH_SEARCH_MS) {
      delay(2000);
      if (join_known_network(false)) {
        use_station();
        return true;
      }
    }
  }
  return start_softap("No known hotspot; starting Strider-WRIST hotspot with the setup page");
}

static void start_mdns();

// In fallback, with nobody on the setup page, look for a known hotspot again.
static void retry_known_networks() {
  if (g_mode[0] != 'a' || millis() - g_last_retry < RETRY_MS || WiFi.softAPgetStationNum() > 0) return;
  g_last_retry = millis();
  if (!join_known_network(false)) {
    g_last_retry = millis();  // The attempt itself can take a while.
    return;
  }
  if (g_dns_running) {
    g_dns.stop();
    g_dns_running = false;
  }
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  use_station();
  MDNS.end();
  start_mdns();
  Serial.printf("Mode: sta\nIP: %s\n", g_ip);
}

static void start_mdns() {
  // Last two bytes of the factory MAC: stable per board, unique enough per network.
  uint64_t mac = ESP.getEfuseMac();
  snprintf(g_id, sizeof(g_id), "%02x%02x", (unsigned)((mac >> 32) & 0xff), (unsigned)((mac >> 40) & 0xff));
  snprintf(g_hostname, sizeof(g_hostname), "strider-%s-%s", DEVICE_ROLE, g_id);
  if (!MDNS.begin(g_hostname)) {
    Serial.println("mDNS failed; use the IP address");
    return;
  }
  MDNS.addService("strider", "tcp", 80);
  MDNS.addServiceTxt("strider", "tcp", "role", DEVICE_ROLE);
  MDNS.addServiceTxt("strider", "tcp", "id", (const char *)g_id);
}

// ---- Wi-Fi setup page ------------------------------------------------------

static String html_escape(const String &in) {
  String out;
  for (size_t i = 0; i < in.length(); i++) {
    char c = in[i];
    if (c == '&') out += "&amp;";
    else if (c == '<') out += "&lt;";
    else if (c == '>') out += "&gt;";
    else if (c == '"') out += "&quot;";
    else if (c == '\'') out += "&#39;";
    else out += c;
  }
  return out;
}

static String url_decode(const char *in) {
  String out;
  for (size_t i = 0; in[i]; i++) {
    if (in[i] == '+') {
      out += ' ';
    } else if (in[i] == '%' && isxdigit((unsigned char)in[i + 1]) && isxdigit((unsigned char)in[i + 2])) {
      char hex[3] = {in[i + 1], in[i + 2], 0};
      out += (char)strtol(hex, nullptr, 16);
      i += 2;
    } else {
      out += in[i];
    }
  }
  return out;
}

static const char *PAGE_HEAD =
    "<!doctype html><html lang=en><head><meta charset=utf-8>"
    "<meta name=viewport content='width=device-width,initial-scale=1'><title>Strider wrist Wi-Fi</title>"
    "<style>body{font:18px system-ui,sans-serif;margin:0 auto;max-width:34em;padding:16px;background:#111;color:#eee}"
    "label{display:block;margin:16px 0 6px;font-weight:600}input,select,button{font:inherit;width:100%;"
    "box-sizing:border-box;min-height:56px;padding:12px;border-radius:10px;border:2px solid #888;background:#222;"
    "color:#eee}button{background:#ffd23f;color:#111;border:0;font-weight:700;margin-top:20px}"
    ".forget{background:#333;color:#eee;margin-top:8px}p{line-height:1.5}</style></head><body>";

static esp_err_t send_page(httpd_req_t *req, const String &body) {
  String page = String(PAGE_HEAD) + body + "</body></html>";
  httpd_resp_set_type(req, "text/html; charset=utf-8");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, page.c_str(), page.length());
}

// GET /wifi: the hotspots in range, a form to save one, and the saved list.
static esp_err_t wifi_page_handler(httpd_req_t *req) {
  int seen = WiFi.scanNetworks();
  String body = "<h1>Wrist unit Wi-Fi</h1>";
  if (g_mode[0] == 's') {
    body += "<p>Connected to <b>" + html_escape(g_joined_ssid) + "</b>.</p>";
  } else {
    body += "<p>Not connected. Choose your phone's hotspot. On iPhone: Settings, Personal Hotspot, turn on "
            "Allow Others to Join and Maximize Compatibility.</p>";
  }
  body += "<form method=post action='/wifi/save'><label for=ssid>Hotspot name</label>"
          "<input id=ssid name=ssid list=seen maxlength=32 required autocomplete=off autocapitalize=none>"
          "<datalist id=seen>";
  // A building's access points share names; list each name once.
  String names[20];
  int unique = 0;
  for (int i = 0; i < seen && unique < 20; i++) {
    String name = WiFi.SSID(i);
    bool dup = name.length() == 0;
    for (int k = 0; k < unique && !dup; k++) dup = names[k] == name;
    if (!dup) names[unique++] = name;
  }
  for (int i = 0; i < unique; i++) body += "<option value=\"" + html_escape(names[i]) + "\">";
  body += "</datalist><label for=password>Hotspot password</label>"
          "<input id=password name=password type=password maxlength=63 autocomplete=off>"
          "<button type=submit>Save and connect</button></form>";
  if (unique > 0) {
    body += "<p>In range now: ";
    for (int i = 0; i < unique; i++) body += (i ? ", " : "") + html_escape(names[i]);
    body += ".</p>";
  }
  WiFi.scanDelete();
  if (g_saved_count > 0) {
    body += "<h2>Saved hotspots</h2><p>The wrist unit tries these in order, newest first.</p>";
    for (int i = 0; i < g_saved_count; i++) {
      String name = html_escape(g_saved[i].ssid);
      body += "<form method=post action='/wifi/forget'><input type=hidden name=ssid value=\"" + name +
              "\"><button class=forget type=submit aria-label=\"Forget " + name + "\">Forget " + name +
              "</button></form>";
    }
  }
  return send_page(req, body);
}

// Reads a small form body (application/x-www-form-urlencoded).
static bool read_form(httpd_req_t *req, char *buf, size_t size) {
  if (req->content_len == 0 || req->content_len >= size) return false;
  size_t got = 0;
  while (got < req->content_len) {
    int n = httpd_req_recv(req, buf + got, req->content_len - got);
    if (n <= 0) return false;
    got += n;
  }
  buf[got] = '\0';
  return true;
}

static void schedule_restart() {
  g_restart_pending = true;
  g_restart_at = millis() + RESTART_DELAY_MS;
}

// POST /wifi/save: remember the hotspot and restart to join it.
static esp_err_t wifi_save_handler(httpd_req_t *req) {
  char body[400];
  char raw_ssid[100] = "";
  char raw_password[200] = "";
  if (!read_form(req, body, sizeof(body)) ||
      httpd_query_key_value(body, "ssid", raw_ssid, sizeof(raw_ssid)) != ESP_OK) {
    return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Hotspot name missing");
  }
  httpd_query_key_value(body, "password", raw_password, sizeof(raw_password));
  String ssid = url_decode(raw_ssid);
  String password = url_decode(raw_password);
  if (ssid.length() == 0 || ssid.length() > 32 || password.length() > 63 ||
      (password.length() > 0 && password.length() < 8)) {
    return send_page(req, "<h1>Not saved</h1><p>The name must be 1 to 32 characters and the password 8 to 63 "
                          "(or empty for an open network).</p><p><a href='/wifi'>Back</a></p>");
  }
  remember_network(ssid, password);
  set_fresh_flag();
  Serial.printf("Saved hotspot %s; restarting to join it\n", ssid.c_str());
  schedule_restart();
  String name = html_escape(ssid);
  return send_page(req, "<h1>Saved</h1><p>The wrist unit restarts now and looks for <b>" + name +
                            "</b> for 2 minutes.</p><h2>If " + name + " is this phone's hotspot</h2>"
                            "<ol><li>Leave Strider-WRIST: open Settings, Wi-Fi, and choose another network or turn "
                            "Wi-Fi off. A phone cannot share its hotspot while it is on Strider-WRIST.</li>"
                            "<li>Open Settings, Personal Hotspot, and stay on that screen until the wrist unit "
                            "joins.</li></ol><p>If it does not join within 2 minutes, Strider-WRIST comes back so "
                            "you can check the name and password.</p>");
}

// POST /wifi/forget: drop a saved hotspot.
static esp_err_t wifi_forget_handler(httpd_req_t *req) {
  char body[200];
  char raw_ssid[100] = "";
  if (read_form(req, body, sizeof(body)) &&
      httpd_query_key_value(body, "ssid", raw_ssid, sizeof(raw_ssid)) == ESP_OK) {
    forget_network(url_decode(raw_ssid));
  }
  httpd_resp_set_status(req, "303 See Other");
  httpd_resp_set_hdr(req, "Location", "/wifi");
  return httpd_resp_send(req, nullptr, 0);
}

// On the Strider-WRIST hotspot every unknown page (DNS sends every name here) answers with a
// small page that leads to the setup page, so a phone's "sign in to network" check opens it.
// A plain 200 page, not a redirect: with a 302 the iPhone did not show its sign-in sheet in
// the first hardware test (Safari still reached the page).
static esp_err_t not_found_handler(httpd_req_t *req, httpd_err_code_t err) {
  if (g_mode[0] != 'a') {
    return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "Not found");
  }
  return send_page(req, "<meta http-equiv=refresh content='0;url=http://192.168.4.1/wifi'>"
                        "<h1>Strider wrist</h1><p><a href='http://192.168.4.1/wifi'>Open wrist unit Wi-Fi "
                        "setup</a></p>");
}

// ---- HTTP: cues --------------------------------------------------------------------

static esp_err_t send_json(httpd_req_t *req, const String &body, const char *status = "200 OK") {
  httpd_resp_set_status(req, status);
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Cache-Control", "no-store");
  return httpd_resp_send(req, body.c_str(), body.length());
}

static String query_value(httpd_req_t *req, const char *key) {
  char query[160];
  char value[64];
  if (httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK) return "";
  if (httpd_query_key_value(query, key, value, sizeof(value)) != ESP_OK) return "";
  return url_decode(value);
}

static esp_err_t status_handler(httpd_req_t *req) {
  int rssi = (g_mode[0] == 's' && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  String patterns;
  for (int i = 0; i < PATTERN_COUNT; i++) patterns += String(i ? "," : "") + "\"" + PATTERNS[i].name + "\"";
  const Pattern *playing = g_playing;
  String body = String("{\"ok\":true,\"device\":\"strider\",\"role\":\"") + DEVICE_ROLE + "\",\"id\":\"" + g_id +
                "\",\"name\":\"" + g_hostname + ".local\",\"ip\":\"" + g_ip + "\",\"mode\":\"" + g_mode +
                "\",\"rssi\":" + rssi + ",\"driver\":\"" + (g_drv_found ? "drv2605" : "none") +
                "\",\"motor\":\"" + (g_motor_lra ? "lra" : "erm") + "\",\"strength\":" + g_strength +
                ",\"session\":" + (g_session ? "true" : "false") + ",\"playing\":" +
                (playing ? String("\"") + playing->name + "\"" : String("null")) + ",\"patterns\":[" + patterns +
                "]}";
  return send_json(req, body);
}

// GET /cue?name=obstacle. 409 if a more urgent pattern is playing (the phone can ignore it).
static esp_err_t cue_handler(httpd_req_t *req) {
  String name = query_value(req, "name");
  const Pattern *pattern = find_pattern(name);
  if (pattern == nullptr) {
    return send_json(req, "{\"ok\":false,\"detail\":\"unknown pattern\"}", "400 Bad Request");
  }
  heard_from_phone();
  if (!play(pattern)) {
    return send_json(req, "{\"ok\":false,\"detail\":\"a more urgent cue is playing\"}", "409 Conflict");
  }
  return send_json(req, String("{\"ok\":true,\"playing\":\"") + pattern->name + "\"}");
}

// GET /pulse?ms=200&strength=80 (strength defaults to 100, then scaled by the saved strength).
static esp_err_t pulse_handler(httpd_req_t *req) {
  int ms = constrain(query_value(req, "ms").toInt(), 20, 3000);
  String level = query_value(req, "strength");
  int strength = level.length() ? constrain(level.toInt(), 0, 100) : 100;
  if (g_playing == &g_pulse_pattern) {
    return send_json(req, "{\"ok\":false,\"detail\":\"pulse already playing\"}", "409 Conflict");
  }
  g_pulse_pattern.steps[0] = {(uint16_t)ms, (uint8_t)strength};
  if (!play(&g_pulse_pattern)) {
    return send_json(req, "{\"ok\":false,\"detail\":\"a more urgent cue is playing\"}", "409 Conflict");
  }
  return send_json(req, String("{\"ok\":true,\"ms\":") + ms + ",\"strength\":" + strength + "}");
}

// GET /alive during a session (~every 2 s); /alive?end=1 when the session ends normally.
static esp_err_t alive_handler(httpd_req_t *req) {
  if (query_value(req, "end") == "1") {
    g_session = false;
    return send_json(req, "{\"ok\":true,\"session\":false}");
  }
  heard_from_phone();
  return send_json(req, "{\"ok\":true,\"session\":true}");
}

// GET /control?strength=80&motor=erm (saved in flash).
static esp_err_t control_handler(httpd_req_t *req) {
  String strength = query_value(req, "strength");
  String motor = query_value(req, "motor");
  if (strength.length()) g_strength = constrain(strength.toInt(), 0, 100);
  if (motor == "lra" || motor == "erm") {
    g_motor_lra = motor == "lra";
    drv_configure();
  }
  save_settings();
  return send_json(req, String("{\"ok\":true,\"strength\":") + g_strength + ",\"motor\":\"" +
                            (g_motor_lra ? "lra" : "erm") + "\"}");
}

static void add_route(httpd_handle_t server, const char *path, esp_err_t (*handler)(httpd_req_t *),
                      httpd_method_t method = HTTP_GET) {
  httpd_uri_t uri = {};
  uri.uri = path;
  uri.method = method;
  uri.handler = handler;
  httpd_register_uri_handler(server, &uri);
}

static bool start_http() {
  httpd_handle_t api = NULL;
  httpd_config_t config = HTTPD_DEFAULT_CONFIG();
  config.server_port = 80;
  config.lru_purge_enable = true;
  config.max_uri_handlers = 12;
  if (httpd_start(&api, &config) != ESP_OK) {
    return false;
  }
  add_route(api, "/status", status_handler);
  add_route(api, "/cue", cue_handler);
  add_route(api, "/pulse", pulse_handler);
  add_route(api, "/alive", alive_handler);
  add_route(api, "/control", control_handler);
  add_route(api, "/wifi", wifi_page_handler);
  add_route(api, "/wifi/save", wifi_save_handler, HTTP_POST);
  add_route(api, "/wifi/forget", wifi_forget_handler, HTTP_POST);
  httpd_register_err_handler(api, HTTPD_404_NOT_FOUND, not_found_handler);
  return true;
}

// ---- Serial bench commands -------------------------------------------------------

static void serial_tick() {
  static String line;
  while (Serial.available()) {
    char c = (char)Serial.read();
    if (c != '\n' && c != '\r') {
      if (line.length() < 40) line += c;
      continue;
    }
    line.trim();
    if (line.length() == 0) continue;
    if (line == "scan") {
      i2c_scan();
    } else if (line == "scanall") {
      Serial.println("Trying every pin pair (about 20 s)...");
      i2c_scan_all_pins();
    } else if (line == "regs") {
      drv_dump();
    } else if (line == "motor lra" || line == "motor erm") {
      g_motor_lra = line == "motor lra";
      drv_configure();
      save_settings();
      Serial.printf("Motor set to %s (saved)\n", g_motor_lra ? "LRA" : "ERM");
    } else if (line.startsWith("effect ")) {
      drv_effect(constrain(line.substring(7).toInt(), 1, 123));
    } else if (line == "status") {
      Serial.printf("Mode %s, IP %s, driver %s, motor %s, strength %d%%, session %s\n", g_mode, g_ip,
                    g_drv_found ? "DRV2605" : "none", g_motor_lra ? "LRA" : "ERM", g_strength,
                    g_session ? "on" : "off");
    } else if (const Pattern *pattern = find_pattern(line)) {
      play(pattern);
    } else {
      Serial.print("Commands: scan, scanall, status, regs, motor erm|lra, effect <1-123>, or a pattern:");
      for (int i = 0; i < PATTERN_COUNT; i++) Serial.printf(" %s", PATTERNS[i].name);
      Serial.println();
    }
    line = "";
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Serial.println("\nStrider WRIST");
  load_settings();
  drv_begin();
  play(find_pattern("ready"));  // Felt at power-on: the motor and driver work.
  unsigned long until = millis() + 600;
  while (millis() < until) {
    player_tick();
    delay(5);
  }
  if (!start_wifi()) {
    Serial.println("Wi-Fi failed; serial commands still work");
  } else if (!start_http()) {
    Serial.println("HTTP server failed to start");
  } else {
    start_mdns();
    Serial.printf("Mode: %s\nIP: %s\n", g_mode, g_ip);
    Serial.printf("Try:  http://%s/cue?name=obstacle   (or http://%s.local/status)\n", g_ip, g_hostname);
  }
  Serial.println("Serial: type a pattern name, \"scan\" or \"status\"");
}

void loop() {
  if (g_dns_running) {
    g_dns.processNextRequest();
  }
  if (g_restart_pending && (long)(millis() - g_restart_at) >= 0) {
    ESP.restart();  // After the "Saved" page has gone out.
  }
  player_tick();
  session_tick();
  serial_tick();
  retry_known_networks();
  delay(2);
}
