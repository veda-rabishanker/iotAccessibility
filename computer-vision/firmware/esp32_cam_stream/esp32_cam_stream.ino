// Strider collar camera: Wi-Fi MJPEG only (AI-Thinker ESP32-CAM).
// GPIO 4 is the flash LED and is tied to the camera data/SD lines.
// Do not drive it; toggling it can crash the sensor.
//
// Port 80: GET /status (JSON), GET /control?size=VGA&quality=12&flip=1 (flip saved, default on),
//          GET /wifi (setup page: pick a hotspot, saved on the board; no reflash needed)
// Port 81: GET /stream (multipart MJPEG), on its own server so port 80 stays responsive.
//
// Wi-Fi: tries the hotspots saved from /wifi (most recent first), then config.h's WIFI_SSID.
// If none is in range it starts its own Strider-CAM hotspot with the setup page (a phone that
// joins it is sent to the page automatically), and keeps looking for a known hotspot in the
// background, so it joins one turned on later without a reset.

#include <DNSServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <WiFi.h>
#include <esp_camera.h>
#include <esp_http_server.h>
#include <esp_wifi.h>
#include <lwip/sockets.h>

#if __has_include("config.h")
#include "config.h"
#endif
#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif

// AI-Thinker ESP32-CAM pins.
#define PWDN_GPIO_NUM 32
#define RESET_GPIO_NUM -1
#define XCLK_GPIO_NUM 0
#define SIOD_GPIO_NUM 26
#define SIOC_GPIO_NUM 27
#define Y9_GPIO_NUM 35
#define Y8_GPIO_NUM 34
#define Y7_GPIO_NUM 39
#define Y6_GPIO_NUM 36
#define Y5_GPIO_NUM 21
#define Y4_GPIO_NUM 19
#define Y3_GPIO_NUM 18
#define Y2_GPIO_NUM 5
#define VSYNC_GPIO_NUM 25
#define HREF_GPIO_NUM 23
#define PCLK_GPIO_NUM 22

// Every Strider board announces itself as strider-<role>-<id>.local and as a
// _strider._tcp mDNS service, so the app can find it without a fixed IP.
static const char *DEVICE_ROLE = "cam";
static const char *AP_SSID = "Strider-CAM";
static const char *AP_PASSWORD = "strider-cam";
static const unsigned long STA_TIMEOUT_MS = 20000;
static const uint16_t STREAM_PORT = 81;
// Wi-Fi sends in current spikes on top of the camera's draw. On a laptop USB port the board
// streamed 3-6 fps (~25 KB/s); on a 1 A phone charger, 12-22 fps. Give it a solid 5 V supply
// (and ideally 470-1000 uF across 5V/GND). Low TX power trims the spikes; the phone is close.
static const wifi_power_t TX_POWER = WIFI_POWER_8_5dBm;
// Camera clock. At 20 MHz the sensor's clock and data lines disturb the Wi-Fi radio on
// this board (camera off: ~1 MB/s; camera on: ~12-25 KB/s). 8 MHz is the commonly reported
// fix; it also lowers the sensor's own top frame rate, which Wi-Fi limits anyway.
static const int XCLK_MHZ = 8;

// VGA matches the detector's 640 px input and streams a steady 10 fps at 8 MHz on a
// charger (~180 KB/s, half the link). QVGA gives 20 fps but the detector misses small
// things in it; SVGA and up drop to 5 fps or less (the OV2640's own timing) for detail the
// 640 px detector mostly can't use. See README "Frame size".
static const framesize_t DEFAULT_SIZE = FRAMESIZE_VGA;
static const int DEFAULT_QUALITY = 12;  // 4..63, lower = sharper and bigger

struct SizeOption {
  const char *name;
  framesize_t size;
};
static const SizeOption SIZE_OPTIONS[] = {
    {"QQVGA", FRAMESIZE_QQVGA},  // 160x120
    {"QVGA", FRAMESIZE_QVGA},    // 320x240
    {"HVGA", FRAMESIZE_HVGA},    // 480x320
    {"VGA", FRAMESIZE_VGA},      // 640x480
    {"SVGA", FRAMESIZE_SVGA},    // 800x600
    {"XGA", FRAMESIZE_XGA},      // 1024x768
    {"HD", FRAMESIZE_HD},        // 1280x720
    {"SXGA", FRAMESIZE_SXGA},    // 1280x1024
    {"UXGA", FRAMESIZE_UXGA},    // 1600x1200 (OV2640 maximum)
};

static char g_ip[16] = "0.0.0.0";
static char g_id[5] = "0000";
static char g_hostname[32] = "strider-cam";
static const char *g_mode = "ap";
static const char *g_framesize = "VGA";
// Rotate the picture 180 degrees. On by default: in Rohan's case the board sits upside down
// (cable in from the top). Saved in flash (NVS namespace "camera"), changed by /control?flip=.
static bool g_flip = true;
static framesize_t g_max_size = FRAMESIZE_UXGA;  // Largest size the frame buffers can hold.
static const char *g_sensor = "unknown";        // Camera chip, from its product id.
static int g_quality = DEFAULT_QUALITY;

// ---- Wi-Fi ----------------------------------------------------------------

static const int MAX_SAVED = 5;               // hotspots remembered from the setup page
static const unsigned long RETRY_MS = 20000;  // while in fallback, look for a known hotspot this often
static const unsigned long RESTART_DELAY_MS = 1500;
// After "Save and connect", look for the hotspot this long before bringing Strider-CAM back.
// The phone that saved it is usually that hotspot, and an iPhone cannot broadcast while it is
// joined to Strider-CAM; it rejoins Strider-CAM within seconds if the camera's hotspot is up,
// so the camera stays off the air meanwhile (first hardware test, 2026-12-02).
static const unsigned long FRESH_SEARCH_MS = 120000;

struct SavedNetwork {
  String ssid;
  String password;
};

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
  // Answer every DNS name with the camera, so a phone that joins opens the setup page.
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
    Serial.printf("Hotspot just saved: looking for it for %lu s before Strider-CAM comes back\n",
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
  return start_softap("No known hotspot; starting Strider-CAM hotspot with the setup page");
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
  Serial.printf("Mode: sta\nIP: %s\nStream: http://%s:%u/stream\n", g_ip, g_ip, (unsigned)STREAM_PORT);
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

// ---- Camera ---------------------------------------------------------------

static bool start_camera() {
  camera_config_t config = {};
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = XCLK_MHZ * 1000000;
  config.pixel_format = PIXFORMAT_JPEG;
  // Buffers are sized for the frame size given here, so allocate for UXGA (two JPEG buffers
  // fit easily in the 4 MB PSRAM) and then drop to the default size; /control can then
  // switch to any size up to UXGA live without overflowing them.
  config.frame_size = FRAMESIZE_UXGA;
  config.jpeg_quality = DEFAULT_QUALITY;
  config.fb_count = 2;
  config.fb_location = CAMERA_FB_IN_PSRAM;
  config.grab_mode = CAMERA_GRAB_LATEST;  // Always hand out the newest frame; drop stale ones.

  if (!psramFound()) {
    Serial.println("No PSRAM: one QVGA buffer in DRAM");
    g_max_size = FRAMESIZE_QVGA;
    config.frame_size = FRAMESIZE_QVGA;
    config.fb_count = 1;
    config.fb_location = CAMERA_FB_IN_DRAM;
    config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  }

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    Serial.printf("Camera init failed: 0x%x\n", err);
    return false;
  }
  sensor_t *sensor = esp_camera_sensor_get();
  switch (sensor->id.PID) {
    case OV2640_PID: g_sensor = "OV2640"; break;
    case OV3660_PID: g_sensor = "OV3660"; break;
    case OV5640_PID: g_sensor = "OV5640"; break;
    default: g_sensor = "unknown"; break;
  }
  sensor->set_framesize(sensor, DEFAULT_SIZE);
  {
    Preferences prefs;
    prefs.begin("camera", true);
    g_flip = prefs.getBool("flip", true);
    prefs.end();
  }
  sensor->set_vflip(sensor, g_flip ? 1 : 0);
  sensor->set_hmirror(sensor, g_flip ? 1 : 0);
  Serial.printf("Flip: %d\n", g_flip ? 1 : 0);
  Serial.printf("Camera: %s (PID 0x%x), xclk %d MHz\n", g_sensor, sensor->id.PID, XCLK_MHZ);
  return true;
}

// ---- HTTP -----------------------------------------------------------------

static bool send_all(int fd, const void *data, size_t len) {
  const uint8_t *p = static_cast<const uint8_t *>(data);
  while (len > 0) {
    int sent = send(fd, p, len, 0);
    if (sent <= 0) {
      return false;
    }
    p += sent;
    len -= sent;
  }
  return true;
}

// Writes straight to the socket: one small part header, then the whole JPEG in one call.
// The http server's chunked writes split every frame into ~6 tiny packets, which stalls
// on delayed ACKs. TCP_NODELAY sends each write at once.
static esp_err_t stream_handler(httpd_req_t *req) {
  int fd = httpd_req_to_sockfd(req);
  char ua[96] = "";
  httpd_req_get_hdr_value_str(req, "User-Agent", ua, sizeof(ua));
  Serial.printf("Stream viewer connected (%s): %s\n", req->uri, ua[0] ? ua : "(no user agent)");
  unsigned long opened = millis();
  unsigned total_frames = 0;
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));

  // /stream?raw=1 sends the same bytes labelled as plain binary. iOS splits a
  // multipart/x-mixed-replace response into separate responses, which breaks the app's
  // fetch() reader (it hangs up after one frame); browsers keep the multipart type.
  char query[32] = "";
  char raw[4] = "";
  bool raw_mode = httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
                  httpd_query_key_value(query, "raw", raw, sizeof(raw)) == ESP_OK && raw[0] == '1';
  char header[192];
  int header_len = snprintf(header, sizeof(header),
                            "HTTP/1.1 200 OK\r\n"
                            "Content-Type: %s\r\n"
                            "Access-Control-Allow-Origin: *\r\n"
                            "Cache-Control: no-cache\r\n"
                            "Connection: close\r\n\r\n",
                            raw_mode ? "application/octet-stream" : "multipart/x-mixed-replace;boundary=frame");
  if (!send_all(fd, header, header_len)) {
    return ESP_FAIL;
  }

  char part[96];
  unsigned long window_start = millis();
  unsigned frames = 0;
  size_t bytes = 0;
  unsigned long capture_ms = 0, send_ms = 0;  // Where the time goes: camera vs Wi-Fi.
  while (true) {
    unsigned long t0 = millis();
    camera_fb_t *fb = esp_camera_fb_get();
    capture_ms += millis() - t0;
    if (!fb) {
      Serial.println("Camera capture failed");
      break;
    }
    int n = snprintf(part, sizeof(part),
                     "\r\n--frame\r\nContent-Type: image/jpeg\r\nContent-Length: %u\r\n\r\n",
                     (unsigned)fb->len);
    unsigned long t1 = millis();
    bool ok = send_all(fd, part, n) && send_all(fd, fb->buf, fb->len);
    send_ms += millis() - t1;
    frames++;
    total_frames++;
    bytes += fb->len;
    esp_camera_fb_return(fb);
    if (!ok) {
      Serial.printf("Stream viewer left after %lu ms, %u frames\n", millis() - opened, total_frames);
      break;  // Viewer went away.
    }
    unsigned long elapsed = millis() - window_start;
    if (elapsed >= 5000) {
      Serial.printf("Stream: %.1f fps, %u KB/s, %s q%d, per frame: capture %lu ms, send %lu ms, %u B, RSSI %d\n",
                    frames * 1000.0f / elapsed, (unsigned)(bytes / elapsed), g_framesize, g_quality,
                    capture_ms / frames, send_ms / frames, (unsigned)(bytes / frames), WiFi.RSSI());
      window_start = millis();
      frames = 0;
      bytes = 0;
      capture_ms = 0;
      send_ms = 0;
    }
  }
  return ESP_FAIL;  // We wrote the response ourselves; tell the server to close the socket.
}

// GET :81/speed sends 1 MB of filler through the same raw-socket path as the stream, with
// no camera work, and logs the rate: a quick check of what the link can carry.
static esp_err_t speed_handler(httpd_req_t *req) {
  static const size_t TOTAL = 1024 * 1024;
  static uint8_t chunk[4096];
  // ?cam=off stops the camera first (until reboot) to see whether it slows the radio.
  char query[32] = "";
  char cam[8] = "";
  if (httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
      httpd_query_key_value(query, "cam", cam, sizeof(cam)) == ESP_OK && strcmp(cam, "off") == 0) {
    esp_camera_deinit();
    Serial.println("Speed test: camera stopped until reboot");
  }
  int fd = httpd_req_to_sockfd(req);
  int one = 1;
  setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof(one));
  char header[160];
  int header_len = snprintf(header, sizeof(header),
                            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n"
                            "Content-Length: %u\r\nConnection: close\r\n\r\n",
                            (unsigned)TOTAL);
  if (!send_all(fd, header, header_len)) {
    return ESP_FAIL;
  }
  memset(chunk, 'x', sizeof(chunk));
  unsigned long started = millis();
  size_t sent = 0;
  while (sent < TOTAL && send_all(fd, chunk, sizeof(chunk))) {
    sent += sizeof(chunk);
  }
  unsigned long elapsed = millis() - started;
  Serial.printf("Speed test: %u KB in %lu ms = %lu KB/s\n", (unsigned)(sent / 1024), elapsed,
                elapsed ? (unsigned long)(sent / elapsed) : 0);
  return ESP_FAIL;  // We wrote the response ourselves; close the socket.
}

static esp_err_t status_handler(httpd_req_t *req) {
  // Signal strength in dBm (closer to 0 is stronger); 0 when the camera is the hotspot.
  int rssi = (g_mode[0] == 's' && WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  char body[320];
  int n = snprintf(body, sizeof(body),
                   "{\"ok\":true,\"device\":\"strider\",\"role\":\"%s\",\"id\":\"%s\",\"name\":\"%s.local\","
                   "\"ip\":\"%s\",\"mode\":\"%s\",\"framesize\":\"%s\",\"quality\":%d,"
                   "\"stream_port\":%u,\"rssi\":%d,\"sensor\":\"%s\",\"xclk_mhz\":%d,\"flip\":%s}",
                   DEVICE_ROLE, g_id, g_hostname, g_ip, g_mode, g_framesize, g_quality,
                   (unsigned)STREAM_PORT, rssi, g_sensor, XCLK_MHZ, g_flip ? "true" : "false");
  if (n < 0 || (size_t)n >= sizeof(body)) {
    return httpd_resp_send_500(req);
  }
  httpd_resp_set_type(req, "application/json");
  httpd_resp_set_hdr(req, "Access-Control-Allow-Origin", "*");
  httpd_resp_set_hdr(req, "Cache-Control", "no-cache");
  return httpd_resp_send(req, body, n);
}

// GET /control?size=QVGA&quality=15&flip=1 changes resolution / JPEG quality live (not saved)
// and the 180-degree flip (saved, so it survives a reboot).
static esp_err_t control_handler(httpd_req_t *req) {
  char query[64] = {0};
  char value[16] = {0};
  sensor_t *sensor = esp_camera_sensor_get();
  if (httpd_req_get_url_query_str(req, query, sizeof(query)) != ESP_OK) {
    return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "Use /control?size=VGA&quality=12&flip=0");
  }
  if (httpd_query_key_value(query, "size", value, sizeof(value)) == ESP_OK) {
    const SizeOption *match = nullptr;
    for (const SizeOption &option : SIZE_OPTIONS) {
      if (strcasecmp(value, option.name) == 0 && option.size <= g_max_size) {
        match = &option;
      }
    }
    if (match == nullptr || sensor->set_framesize(sensor, match->size) != 0) {
      return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "size must be QQVGA, QVGA, HVGA, VGA, SVGA, XGA, HD, SXGA or UXGA");
    }
    g_framesize = match->name;
  }
  if (httpd_query_key_value(query, "quality", value, sizeof(value)) == ESP_OK) {
    int quality = atoi(value);
    if (quality < 4 || quality > 63) {
      return httpd_resp_send_err(req, HTTPD_400_BAD_REQUEST, "quality must be 4..63");
    }
    sensor->set_quality(sensor, quality);
    g_quality = quality;
  }
  // flip=1 turns the picture 180 degrees in the sensor (no speed cost), for a board mounted
  // upside down. Detectors trained on upright photos miss nearly everything upside down.
  if (httpd_query_key_value(query, "flip", value, sizeof(value)) == ESP_OK) {
    g_flip = strcmp(value, "1") == 0;
    sensor->set_vflip(sensor, g_flip ? 1 : 0);
    sensor->set_hmirror(sensor, g_flip ? 1 : 0);
    Preferences prefs;
    prefs.begin("camera", false);
    prefs.putBool("flip", g_flip);
    prefs.end();
  }
  Serial.printf("Control: %s q%d flip %d\n", g_framesize, g_quality, g_flip ? 1 : 0);
  return status_handler(req);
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
    "<meta name=viewport content='width=device-width,initial-scale=1'><title>Strider camera Wi-Fi</title>"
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
  String body = "<h1>Camera Wi-Fi</h1>";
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
    body += "<h2>Saved hotspots</h2><p>The camera tries these in order, newest first.</p>";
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
  return send_page(req, "<h1>Saved</h1><p>The camera restarts now and looks for <b>" + name +
                            "</b> for 2 minutes.</p><h2>If " + name + " is this phone's hotspot</h2>"
                            "<ol><li>Leave Strider-CAM: open Settings, Wi-Fi, and choose another network or turn "
                            "Wi-Fi off. A phone cannot share its hotspot while it is on Strider-CAM.</li>"
                            "<li>Open Settings, Personal Hotspot, and stay on that screen until the camera "
                            "joins.</li></ol><p>If it does not join within 2 minutes, Strider-CAM comes back so "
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

// On the Strider-CAM hotspot every unknown page (DNS sends every name here) answers with a
// small page that leads to the setup page, so a phone's "sign in to network" check opens it.
// A plain 200 page, not a redirect: with a 302 the iPhone did not show its sign-in sheet in
// the first hardware test (Safari still reached the page).
static esp_err_t not_found_handler(httpd_req_t *req, httpd_err_code_t err) {
  if (g_mode[0] != 'a') {
    return httpd_resp_send_err(req, HTTPD_404_NOT_FOUND, "Not found");
  }
  return send_page(req, "<meta http-equiv=refresh content='0;url=http://192.168.4.1/wifi'>"
                        "<h1>Strider camera</h1><p><a href='http://192.168.4.1/wifi'>Open camera Wi-Fi "
                        "setup</a></p>");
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
  if (httpd_start(&api, &config) != ESP_OK) {
    return false;
  }
  add_route(api, "/status", status_handler);
  add_route(api, "/control", control_handler);
  add_route(api, "/wifi", wifi_page_handler);
  add_route(api, "/wifi/save", wifi_save_handler, HTTP_POST);
  add_route(api, "/wifi/forget", wifi_forget_handler, HTTP_POST);
  httpd_register_err_handler(api, HTTPD_404_NOT_FOUND, not_found_handler);

  httpd_handle_t stream = NULL;
  httpd_config_t stream_config = HTTPD_DEFAULT_CONFIG();
  stream_config.server_port = STREAM_PORT;
  stream_config.ctrl_port = config.ctrl_port + 1;  // Each server needs its own control port.
  stream_config.max_open_sockets = 2;
  stream_config.lru_purge_enable = true;
  if (httpd_start(&stream, &stream_config) != ESP_OK) {
    return false;
  }
  add_route(stream, "/stream", stream_handler);
  add_route(stream, "/speed", speed_handler);
  return true;
}

void setup() {
  Serial.begin(115200);
  Serial.println("\nStrider CAM");
  if (!start_camera() || !start_wifi()) {
    return;
  }
  if (!start_http()) {
    Serial.println("HTTP server failed to start");
    return;
  }
  start_mdns();
  Serial.printf("Mode: %s\nIP: %s\n", g_mode, g_ip);
  Serial.printf("Stream: http://%s:%u/stream\n", g_ip, (unsigned)STREAM_PORT);
  Serial.printf("Name:   http://%s.local:%u/stream\n", g_hostname, (unsigned)STREAM_PORT);
}

void loop() {
  if (g_dns_running) {
    g_dns.processNextRequest();
  }
  if (g_restart_pending && (long)(millis() - g_restart_at) >= 0) {
    ESP.restart();  // After the "Saved" page has gone out.
  }
  retry_known_networks();
  delay(10);
}
