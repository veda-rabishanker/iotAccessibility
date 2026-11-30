import { useMemo, useRef, useState } from 'react';
import { Image } from 'expo-image';
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { hostFromInput, streamUrl, useStriderDevices, type StriderDevice } from '@/hooks/use-strider-devices';

type StreamState = 'loading' | 'live' | 'stopped';

/**
 * Full stream URL for a typed address: keep an explicit path, otherwise use /stream,
 * on port 81 (where current firmware streams) unless a port was typed.
 */
function manualStreamUrl(input: string): string | null {
  const host = hostFromInput(input);
  if (!host) return null;
  const withoutScheme = input.trim().replace(/^https?:\/\//i, '');
  const hasPath = withoutScheme.includes('/') && withoutScheme.split('/').slice(1).join('/').length > 0;
  if (hasPath) return `http://${withoutScheme}`;
  const hasPort = /:\d+$/.test(host);
  return hasPort ? `http://${host}/stream` : `http://${host}:81/stream`;
}

/** "http://172.20.10.2:81/stream" -> "http://172.20.10.2:81/" */
function originOf(url: string): string {
  const match = /^https?:\/\/[^/]+/i.exec(url);
  return match ? `${match[0]}/` : url;
}

/**
 * The ESP32 sends MJPEG (multipart JPEG frames). React Native cannot read a streaming
 * response, so a hidden WebView reads it with fetch, cuts out each JPEG by its
 * Content-Length, and posts it to the app as a data URL; the app draws it with <Image>.
 * (The WebView itself is not shown: on iOS it ran but painted nothing.) Only the newest
 * frame is kept: while one is being sent, newer ones replace it, so the view never lags.
 */
function streamHtml(url: string): string {
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;background:#000}</style></head><body>
<script>
(function () {
  var state = '';
  function report(next) {
    if (next !== state) { state = next; window.ReactNativeWebView.postMessage(next); }
  }
  function fail(detail) {
    if (state !== 'live') window.ReactNativeWebView.postMessage('error:' + detail);
    report('stopped');
  }
  var received = 0;
  var buf = new Uint8Array(0);
  var pending = null, sending = false;
  var decoder = new TextDecoder();

  function showNext() {
    if (!pending || sending) return;
    var frame = pending;
    pending = null;
    sending = true;
    var reader = new FileReader();
    reader.onloadend = function () {
      if (typeof reader.result === 'string') {
        window.ReactNativeWebView.postMessage('frame:' + reader.result);
        report('live');
      }
      // A short gap lets the app draw before the next frame; newer frames replace pending.
      setTimeout(function () { sending = false; showNext(); }, 30);
    };
    reader.readAsDataURL(new Blob([frame], { type: 'image/jpeg' }));
  }

  function headerEnd(a) {
    for (var i = 0; i + 3 < a.length; i++) {
      if (a[i] === 13 && a[i + 1] === 10 && a[i + 2] === 13 && a[i + 3] === 10) return i;
    }
    return -1;
  }

  // Frames that arrived from the camera in the last second, so the app can show the rate.
  var arrived = 0;
  setInterval(function () {
    window.ReactNativeWebView.postMessage('stat:' + arrived);
    arrived = 0;
  }, 1000);

  function parse() {
    for (;;) {
      var end = headerEnd(buf);
      if (end < 0) return;
      var match = /content-length:\\s*(\\d+)/i.exec(decoder.decode(buf.subarray(0, end)));
      var start = end + 4;
      if (!match) { buf = buf.slice(start); continue; }
      var length = Number(match[1]);
      if (buf.length < start + length) return;
      pending = buf.slice(start, start + length);  // Replaces any frame not yet shown.
      buf = buf.slice(start + length);
      arrived++;
      showNext();
    }
  }

  // raw=1 asks the camera to label the stream as plain binary: iOS splits a
  // multipart/x-mixed-replace response into separate responses and fetch() then stalls.
  // Older firmware ignores it and still sends multipart, which this parser also reads.
  fetch(${JSON.stringify(url + (url.includes('?') ? '&' : '?') + 'raw=1')}, { cache: 'no-store' })
    .then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      if (!response.body) throw new Error('this WebView cannot read streams');
      var reader = response.body.getReader();
      function pump() {
        return reader.read().then(function (chunk) {
          if (chunk.done) { fail('camera closed the stream after ' + received + ' bytes'); return; }
          received += chunk.value.length;
          var joined = new Uint8Array(buf.length + chunk.value.length);
          joined.set(buf);
          joined.set(chunk.value, buf.length);
          buf = joined;
          parse();
          return pump();
        });
      }
      return pump();
    })
    .catch(function (err) { fail(String((err && err.message) || err)); });

  // No picture after 8 s counts as stopped; a later frame still switches back to live.
  setTimeout(function () {
    if (state !== 'live') fail(received ? received + ' bytes arrived but no picture decoded' : 'no data after 8 s');
  }, 8000);
})();
</script></body></html>`;
}

export default function LiveViewScreen() {
  const { state, devices, search } = useStriderDevices();
  const cameras = useMemo(() => devices.filter((d) => d.role === 'cam'), [devices]);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState('');
  const [manualUrl, setManualUrl] = useState<string | null>(null);
  const [streamState, setStreamState] = useState<StreamState>('loading');
  const [reloadKey, setReloadKey] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);

  const camera: StriderDevice | undefined = cameras.find((c) => c.id === chosenId) ?? cameras[0];
  const url = manualUrl ?? (camera ? streamUrl(camera) : null);
  const streamKey = `${url}-${reloadKey}`;

  // Newest frame as a data URL. expo-image keeps the previous frame on screen until the new
  // one has loaded, so frames never blank or flicker. A frame from an earlier stream is ignored.
  const [frame, setFrame] = useState<{ key: string; uri: string } | null>(null);
  const frameUri = frame?.key === streamKey ? frame.uri : null;

  // Frames per second: arriving from the camera (counted in the WebView) vs drawn on screen.
  // If drawn is well below arriving, the app is the bottleneck; if both are low, the camera.
  const shownCount = useRef(0);
  const [rates, setRates] = useState<{ key: string; camera: number; shown: number } | null>(null);
  const liveRates = rates?.key === streamKey ? rates : null;

  const statusText = (() => {
    if (manualUrl) {
      if (streamState === 'stopped') return `No video from ${manualUrl}`;
      return streamState === 'live' ? `Showing ${manualUrl}` : `Waiting for video from ${manualUrl}…`;
    }
    if (state === 'searching') return 'Looking for the collar camera…';
    if (!camera) return 'Camera not found';
    if (streamState === 'stopped') return `Found ${camera.name}, but no video is coming through`;
    if (streamState === 'loading') return `Found ${camera.name}, waiting for video…`;
    return `Connected to ${camera.name === camera.host ? camera.host : `${camera.name} (${camera.host})`}`;
  })();

  const onMessage = (event: WebViewMessageEvent) => {
    const data = event.nativeEvent.data;
    if (data.startsWith('frame:')) {
      setFrame({ key: streamKey, uri: data.slice('frame:'.length) });
      return;
    }
    if (data.startsWith('stat:')) {
      setRates({ key: streamKey, camera: Number(data.slice('stat:'.length)) || 0, shown: shownCount.current });
      shownCount.current = 0;
      return;
    }
    if (data.startsWith('error:')) {
      setStreamError(data.slice('error:'.length));
      return;
    }
    const next = data === 'live' ? 'live' : 'stopped';
    if (next === 'live') setStreamError(null);
    if (next !== streamState) {
      setStreamState(next);
      AccessibilityInfo.announceForAccessibility(next === 'live' ? 'Camera video is live' : 'Camera video stopped');
    }
  };

  const searchAgain = async () => {
    setManualUrl(null);
    setStreamState('loading');
    setStreamError(null);
    setReloadKey((k) => k + 1);
    const found = await search();
    AccessibilityInfo.announceForAccessibility(
      found.some((d) => d.role === 'cam') ? 'Camera found' : 'Camera not found',
    );
  };

  const connectManual = async () => {
    const next = manualStreamUrl(manualInput);
    if (!next) return;
    const host = hostFromInput(manualInput);
    setStreamState('loading');
    setStreamError(null);
    setReloadKey((k) => k + 1);
    // If the address is a Strider board, use its details; otherwise just try the stream.
    const found = host ? await search([host]) : [];
    const match = found.find((d) => d.host === host && d.role === 'cam');
    if (match) {
      setChosenId(match.id);
      setManualUrl(null);
    } else {
      setManualUrl(next);
    }
  };

  return (
    <Screen>
      <BackButton fallback="/home" />
      <Heading>Live camera view</Heading>
      <Body style={styles.note}>For setup and aim checks with a sighted helper. Guidance does not need this screen.</Body>

      <Text accessibilityRole="text" accessibilityLiveRegion="polite" allowFontScaling style={styles.status}>
        {statusText}
      </Text>
      {streamError && streamState !== 'live' ? <Body style={styles.note}>Detail: {streamError}</Body> : null}

      <View
        accessible
        accessibilityLabel={streamState === 'live' ? 'Live video from the collar camera' : 'Camera video area'}
        style={styles.stage}>
        {url ? (
          <>
            {/* Reads the stream only; the images drawn on top of it are what is seen. */}
            <WebView
              key={streamKey}
              originWhitelist={['*']}
              // Load the page as if it came from the camera, so fetching the stream is same-origin.
              // With no base URL the page has no origin, and the WebView can refuse the request.
              source={{ html: streamHtml(url), baseUrl: originOf(url) }}
              onMessage={onMessage}
              scrollEnabled={false}
              pointerEvents="none"
              style={styles.webview}
            />
            {frameUri ? (
              <Image
                source={{ uri: frameUri }}
                cachePolicy="none"
                transition={null}
                contentFit="contain"
                onDisplay={() => {
                  shownCount.current += 1;
                }}
                style={styles.frame}
              />
            ) : (
              <Text allowFontScaling style={[styles.stageText, styles.overlayText]}>
                {streamState === 'stopped' ? 'No video' : 'Waiting for video…'}
              </Text>
            )}
          </>
        ) : (
          <Text allowFontScaling style={styles.stageText}>
            {state === 'searching' ? 'Searching…' : 'No camera'}
          </Text>
        )}
      </View>
      {liveRates && streamState === 'live' ? (
        <Body style={styles.note}>
          Camera {liveRates.camera} fps · shown {liveRates.shown} fps
        </Body>
      ) : null}

      {cameras.length > 1 && !manualUrl ? (
        <Card style={styles.pickerCard}>
          <Text allowFontScaling style={styles.pickerTitle}>
            More than one camera found
          </Text>
          {cameras.map((c) => {
            const selected = c.id === camera?.id;
            return (
              <Pressable
                key={c.id}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected }}
                accessibilityLabel={`${c.name}${selected ? ', selected' : ''}`}
                onPress={() => {
                  setChosenId(c.id);
                  setStreamState('loading');
                }}
                style={({ pressed }) => [styles.pickerRow, selected && styles.pickerRowSelected, pressed && styles.pressed]}>
                <Text allowFontScaling style={styles.pickerText}>
                  {c.name}
                </Text>
              </Pressable>
            );
          })}
        </Card>
      ) : null}

      <ActionButton
        label={state === 'searching' ? 'Searching…' : 'Search again'}
        accessibilityHint="Looks for the collar camera on this Wi-Fi network"
        disabled={state === 'searching'}
        onPress={searchAgain}
        tone="outline"
        style={styles.button}
      />

      {state === 'done' && !camera && !manualUrl ? (
        <Card>
          <Body style={styles.help}>
            Join the Strider-CAM Wi-Fi, or put the camera on this phone&apos;s hotspot. On an iPhone, turn on
            Maximise Compatibility in Personal Hotspot so the camera can see it.
          </Body>
        </Card>
      ) : null}

      <Text nativeID="manual-label" allowFontScaling style={styles.label}>
        Camera address
      </Text>
      <TextInput
        accessibilityLabelledBy="manual-label"
        accessibilityLabel="Camera address"
        accessibilityHint="For example 172.20.10.3. Shown on the camera's serial monitor."
        value={manualInput}
        onChangeText={setManualInput}
        onSubmitEditing={connectManual}
        placeholder="172.20.10.3"
        placeholderTextColor={colors.textSecondary}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType="go"
        allowFontScaling
        style={styles.input}
      />
      <ActionButton label="Connect" onPress={connectManual} disabled={!manualInput.trim()} style={styles.button} />
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: type.caption, lineHeight: 22 },
  status: { color: colors.primary, fontSize: type.body, fontWeight: '800' },
  stage: {
    aspectRatio: 4 / 3,
    width: '100%',
    backgroundColor: colors.base,
    borderColor: colors.primary,
    borderWidth: 2,
    borderRadius: radii.md,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  webview: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.base },
  frame: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  stageText: { color: colors.textSecondary, fontSize: type.body },
  overlayText: { zIndex: 3 },
  pickerCard: { gap: spacing.xs },
  pickerTitle: { color: colors.text, fontSize: type.body, fontWeight: '800' },
  pickerRow: {
    minHeight: 56,
    justifyContent: 'center',
    paddingHorizontal: spacing.md,
    borderRadius: radii.sm,
    borderWidth: 2,
    borderColor: colors.divider,
  },
  pickerRowSelected: { borderColor: colors.primary },
  pickerText: { color: colors.text, fontSize: type.body },
  pressed: { opacity: 0.75 },
  help: { fontSize: type.caption, lineHeight: 22 },
  label: { color: colors.text, fontSize: type.body, fontWeight: '700', marginTop: spacing.sm },
  input: {
    minHeight: 56,
    borderRadius: radii.md,
    borderWidth: 2,
    borderColor: colors.primary,
    color: colors.text,
    fontSize: type.body,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.card,
  },
  button: { minHeight: 56 },
});
