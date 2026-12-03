import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import { streamUrl, useStriderDevices } from '@/hooks/use-strider-devices';
import { originOf, streamHtml } from '@/lib/camera-stream-html';

/** Look for the camera again this often while none is found or its stream stopped. */
const RETRY_MS = 5000;

export type CameraFeedState = 'searching' | 'no-camera' | 'loading' | 'live' | 'stopped';

/**
 * Reads the collar camera's video without showing it, with the same WebView reader as the
 * live camera view, and hands each newest JPEG frame (a data URL) to `onFrame`. Finds the
 * camera itself and retries when it disappears.
 *
 * The camera serves one viewer at a time: while this is mounted the laptop viewer cannot
 * read the stream (and the other way round).
 */
export function CameraFrameSource({
  onFrame,
  onState,
}: {
  onFrame: (dataUrl: string) => void;
  onState?: (state: CameraFeedState) => void;
}) {
  const { state: discovery, devices, search } = useStriderDevices();
  const camera = useMemo(() => devices.find((d) => d.role === 'cam'), [devices]);
  const url = camera ? streamUrl(camera) : null;
  const [streamState, setStreamState] = useState<'loading' | 'live' | 'stopped'>('loading');
  const [reloadKey, setReloadKey] = useState(0);

  const feedState: CameraFeedState =
    discovery === 'searching' && !camera ? 'searching' : !url ? 'no-camera' : streamState;

  useEffect(() => {
    onState?.(feedState);
  }, [feedState, onState]);

  // No camera, or its stream stopped: search again and restart the reader.
  useEffect(() => {
    if (feedState !== 'no-camera' && feedState !== 'stopped') return undefined;
    const timer = setTimeout(() => {
      setStreamState('loading');
      setReloadKey((k) => k + 1);
      void search();
    }, RETRY_MS);
    return () => clearTimeout(timer);
  }, [feedState, search]);

  if (!url) return null;

  const onMessage = (event: WebViewMessageEvent) => {
    const data = event.nativeEvent.data;
    if (data.startsWith('frame:')) {
      onFrame(data.slice('frame:'.length));
      return;
    }
    if (data === 'live' || data === 'stopped') setStreamState(data);
  };

  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.hidden}>
      <WebView
        key={`${url}-${reloadKey}`}
        originWhitelist={['*']}
        source={{ html: streamHtml(url), baseUrl: originOf(url) }}
        onMessage={onMessage}
        scrollEnabled={false}
        style={styles.webview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Kept on screen but invisible: a WebView that is not laid out may not run.
  hidden: { position: 'absolute', width: 2, height: 2, opacity: 0, overflow: 'hidden', left: 0, top: 0 },
  webview: { width: 2, height: 2 },
});
