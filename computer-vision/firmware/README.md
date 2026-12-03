# ESP32-CAM firmware

Wi-Fi MJPEG stream for the Strider collar camera. The sketch targets the AI-Thinker ESP32-CAM and serves video on port 81 and status/control on port 80. It does not run detection.

## Arduino IDE

1. **File → Preferences → Additional boards manager URLs**, add:
   `https://espressif.github.io/arduino-esp32/package_esp32_index.json`
2. **Tools → Board → Boards Manager**, install **esp32** by Espressif Systems.
3. **Tools → Board → AI Thinker ESP32-CAM**. That board option enables PSRAM, which this sketch uses for two VGA frame buffers.
4. **Tools → Partition Scheme → Huge APP (3MB No OTA/1MB SPIFFS)**.
5. **Tools → Port**: select the serial port that appears when the USB-serial adapter is plugged in.
6. Open `esp32_cam_stream/esp32_cam_stream.ino` and click **Upload**. If the upload fails, set **Tools → Upload Speed** to 115200 and try again.

## Flashing

The camera module has no USB connector. Use a USB-serial adapter (FTDI or similar):

- Adapter 5V → board 5V, GND → GND, adapter TX → board U0R, adapter RX → board U0T. Power the **5V** pin. The adapter's 3.3V pin often browns out when the sensor starts.
- To enter the flash bootloader, connect **GPIO0 to GND**, then press **RST**.
- After upload succeeds, disconnect GPIO0 from GND and press **RST**. GPIO0 is also the camera clock, so it must be free when the sketch runs.
- Open the Serial Monitor at **115200**. It prints the IP and the stream URL.

## Camera clock

The sketch runs the camera at **8 MHz** (`XCLK_MHZ`), not the usual 20 MHz. At 20 MHz the camera's clock and data lines disturb this board's Wi-Fi: with the camera on, it sent ~12-25 KB/s; with it off, ~1 MB/s. Measured from a laptop over an iPhone hotspot, on a phone charger:

| | 20 MHz | 8 MHz |
|---|---|---|
| QVGA stream | 9.6 fps, gaps up to 1.2 s | 19.9 fps, worst gap 0.14 s |
| VGA stream | 4.3 fps, gaps up to 0.9 s | 10.0 fps, worst gap 0.15 s |
| 1 MB plain data, camera on | 12 KB/s | 346 KB/s |

## Frame size

Default **VGA (640×480), quality 12**: it matches the obstacle detector's 640 px input and streams a steady 10 fps. Measured from a laptop over an iPhone hotspot, on a phone charger, OV2640 at 8 MHz (10 s per setting):

| Size | Pixels | fps | KB/s | KB/frame (q12) | Worst gap |
|---|---|---|---|---|---|
| QVGA | 320×240 | 20 | 120–150 | 8 | 0.1 s |
| HVGA / VGA | 480×320 / 640×480 | 10 | 80–180 | 11 / 18 | 0.2 s |
| SVGA | 800×600 | 7–10 | ~200 | 27 | 0.5 s |
| XGA / HD | 1024×768 / 1280×720 | 5 | 150–230 | 36 / 45 | 0.4 s |
| SXGA | 1280×1024 | 4 | 200–230 | 55 | 0.6 s |
| UXGA | 1600×1200 | 2–3 | up to 240 | 78 | 1.8 s |

The steps (20 → 10 → 5 fps) are the OV2640's own timing at this clock, not Wi-Fi (the link carries ~350 KB/s). QVGA is too small for the detector (it missed a bottle at arm's length that VGA and up found). Above VGA the detector shrinks frames to 640 px anyway; larger sizes may help mapping distant things, untested on real walks. The firmware allocates buffers for UXGA, so any size can be switched live.

**Orientation matters more than size**: with the picture upside down the detector scored that bottle 0.01–0.11; the right way up, 0.46–0.85. If the board ever has to be mounted upside down, use `/control?flip=1`.

## Power

Give the board a solid **5 V, 1 A** supply. The camera plus Wi-Fi draw current spikes that a laptop USB port does not hold: on one, this board streamed **3–6 fps (~25 KB/s)**; on a 1 A phone charger, **12–22 fps**, with the same firmware. Starved, the board still connects and answers `/status`, so it looks like a Wi-Fi or app problem. A **470–1000 µF capacitor across 5V and GND** at the board smooths the spikes. On the collar, use a 5 V regulator or power-bank module rated for at least 1 A.

To check a setup, fetch `http://<camera>:81/speed` from a laptop on the same network (`curl -o /dev/null -w "%{speed_download}\n" ...`). It sends 1 MB with no camera work and logs the rate on Serial; `?cam=off` stops the camera first (until reboot), which shows what the link alone can do (~1 MB/s on this board).

## Wi-Fi

**Setup page (any phone's hotspot, no reflash).** At boot the camera tries the hotspots saved from its setup page (newest first, up to 5), then `config.h`'s `WIFI_SSID`. If none is in range it starts `Strider-CAM` (password `strider-cam`). Join that from a phone: the setup page opens by itself (every address on that network leads to it), or go to **http://192.168.4.1/wifi**. Pick or type your hotspot's name, enter its password, tap **Save and connect**; the camera restarts and joins it. Saved hotspots live in the board's flash and survive reflashing the sketch; **Forget** removes one. The page also works while the camera is on a hotspot (`http://<camera-ip>/wifi`), to add a teammate's. While on `Strider-CAM` with no phone joined, the camera looks for a known hotspot every 20 s, so turning your hotspot on later is enough (no RST). **Saving your own phone's hotspot:** after tapping Save, leave `Strider-CAM` in Wi-Fi settings (or turn off its Auto-Join) and open Personal Hotspot; an iPhone can't share its hotspot while joined to `Strider-CAM`. The camera keeps looking for a just-saved hotspot for 2 minutes before `Strider-CAM` comes back.

**Hotspot.** Flash with no `config.h`, or with `WIFI_SSID` left empty. The board starts a SoftAP named `Strider-CAM`, password `strider-cam`, at **192.168.4.1**. Join that network from the PC.


- Stream: `http://192.168.4.1:81/stream`

**Home network.** Copy `config.h.example` to `config.h` in the same folder (that file is gitignored; do not commit it). Set `WIFI_SSID` and `WIFI_PASSWORD`, then flash again. The board joins that network (about 20 seconds). Serial prints `http://<lan-ip>:81/stream`. If the join fails, it starts the same `Strider-CAM` hotspot and says so on Serial.

- Stream on the LAN: `http://<lan-ip>:81/stream`

**iPhone hotspot (recommended with the app).** The phone keeps its mobile internet and the camera joins it.

1. On the iPhone: **Settings → Personal Hotspot → Allow Others to Join**, and turn on **Maximise Compatibility**. The ESP32 only sees 2.4 GHz networks.
2. In `config.h`, set `WIFI_SSID` to the hotspot name (usually the iPhone's name) and `WIFI_PASSWORD` to its password. Flash again.
3. Keep the Personal Hotspot screen open while the camera starts the first time; iOS only advertises the hotspot while that screen is open or a device is already joined.

The iPhone hands out addresses from `172.20.10.2` to `172.20.10.14`, so the camera's address can change between sessions. You do not need to know it: the app finds the camera (see below).

## How the app finds the camera

Every Strider board names itself `strider-<role>-<id>.local`, where `id` is the last two bytes of its MAC address (e.g. `strider-cam-3fa2.local`). Serial prints it as `Name: http://strider-cam-3fa2.local:81/stream`. It also announces a `_strider._tcp` mDNS service with `role` and `id` in its TXT record, so later boards with other roles can be listed without knowing their names.

The app's **Live camera view** probes, all at once: addresses that worked earlier in the session (IP and `.local` name), `192.168.4.1` (Strider-CAM hotspot), and `172.20.10.2`–`.14` (iPhone hotspot). A board counts when its `/status` says `"device":"strider"`. If nothing answers, type the address from Serial into the screen.

A new board role only needs a different `DEVICE_ROLE` and the same `/status` fields.

## HTTP routes

Two servers, so a running stream never blocks status or control:

| Port | Path | Response |
| --- | --- | --- |
| 81 | `/stream` | multipart MJPEG (`boundary=frame`), always the newest frame |
| 81 | `/stream?raw=1` | The same bytes labelled `application/octet-stream`. The app uses this: iOS splits a multipart response into separate responses, which stalls `fetch()` after one frame. |
| 81 | `/speed` | 1 MB of filler for a throughput check (see Power). `?cam=off` stops the camera first. |
| 80 | `/status` | JSON `{"ok":true,"device":"strider","role":"cam","id":"3fa2","name":"strider-cam-3fa2.local","ip":"...","mode":"ap"\|"sta","framesize":"VGA","quality":12,"stream_port":81,"rssi":-45,"sensor":"OV2640","xclk_mhz":8,"flip":false}` |
| 80 | `/control?size=VGA&quality=12&flip=0` | Changes resolution (`QQVGA`, `QVGA`, `HVGA`, `VGA`, `SVGA`, `XGA`, `HD`, `SXGA`, `UXGA`), JPEG quality (4–63, lower is sharper and bigger) and `flip` (1 = turn the picture 180°, for a board mounted upside down) live; not saved across reboots. Returns `/status`. |

Defaults: VGA (640×480), quality 12, not flipped (see Frame size). `rssi` is the Wi-Fi signal in dBm (−40 to −60 is normal; above about −20 the board is too close to the phone). Serial prints `Stream: X fps, Y KB/s` every 5 seconds while someone is watching.

Open `http://<camera-ip>:81/stream` in Safari or Chrome to watch the raw stream.

The onboard flash LED is GPIO 4, shared with the camera data lines. This sketch does not drive GPIO 4.

## Wrist unit (`strider_wrist/`)

Vibration cues over Wi-Fi: **Seeed XIAO ESP32C3** (esptool says C3; the parts list said S3) + **DRV2605L** haptic driver on **D2 = SDA, D3 = SCL** (found with `scanall`; the parts list said D4/D5), one motor on the driver's OUT+/OUT−. The phone is the hub: it sends `/cue?name=…` for veer and crossing cues it works out itself, and for the laptop's obstacle cues.

```bash
arduino-cli compile --fqbn esp32:esp32:XIAO_ESP32C3 --output-dir build .
arduino-cli upload  -p COM4 --fqbn esp32:esp32:XIAO_ESP32C3 --input-dir build .
```

- **HTTP (port 80):** `GET /status` (`"device":"strider","role":"haptic"`, so the app's device search finds it), `/cue?name=<pattern>`, `/pulse?ms=200&strength=80`, `/alive` (phone keep-alive every ~2 s during a session; silence for 6 s plays `lost`, up to 3 times; `/alive?end=1` ends the session), `/control?strength=0-100&motor=erm|lra` (saved), `/wifi` (setup page).
- **Patterns** (starting set from `strider-info.txt`, named by the *correction*): `ready` 2 short · `obstacle` 3 short · `correct-left` short+long · `correct-right` long+short · `crossing` 1 long · `urgent` 5 fast strong · `lost` 3+3 medium. A cue interrupts the one playing only if it's at least as urgent.
- **Wi-Fi:** the camera's code, copied (change both together): saved hotspots, then `config.h`, else its own `Strider-WRIST` hotspot (password `strider-wrist`, 192.168.4.1/wifi).
- **Serial bench commands (115200):** a pattern name, `status`, `scan`, `scanall` (every pin pair), `regs` (driver registers + fault bits), `motor erm|lra`, `effect <1-123>` (the chip's built-in effects).
- **Status 2026-12-02:** flashed; the driver answers (DRV2605L, no faults) and every pattern plays, but **nothing has been felt yet**: a motor wire's solder joint had broken. **Motor type (ERM or LRA) still unknown**; in LRA mode the driver measured a ~250 Hz period on its output, a hint of an LRA. After re-soldering, run `motor erm` + `effect 47`, then `motor lra` + `effect 47`, and keep whichever buzzes.
- Types live in `strider_types.h` because the Arduino build puts its generated prototypes above the first function, before structs declared in the sketch.
