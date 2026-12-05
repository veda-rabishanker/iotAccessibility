import { useMemo, useRef, useState } from 'react';
import { Image } from 'expo-image';
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { hostFromInput, streamUrl, useStriderDevices, type StriderDevice } from '@/hooks/use-strider-devices';
import { originOf, streamHtml } from '@/lib/camera-stream-html';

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
    letterSpacing: 0,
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
