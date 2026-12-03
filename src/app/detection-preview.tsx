import { useCallback, useState } from 'react';
import { Image } from 'expo-image';
import { StyleSheet, Text, View } from 'react-native';

import { CameraFrameSource, type CameraFeedState } from '@/components/camera-frame-source';
import { BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { useOnDeviceCues, type DetectionPreview } from '@/hooks/use-on-device-cues';

// Same colours as the laptop viewer's boxes (pipeline.py `_annotate`): movers orange, the rest green.
const MOVER_COLOUR = 'rgb(255, 200, 90)';
const STATIC_COLOUR = 'rgb(180, 235, 215)';

const FEED_TEXT: Record<CameraFeedState, string> = {
  searching: 'Looking for the collar camera…',
  'no-camera': 'Camera not found. Join its Wi-Fi or hotspot; retrying.',
  loading: 'Camera found, waiting for video…',
  live: 'Camera video is live.',
  stopped: 'Camera video stopped; retrying.',
};

function cueText(preview: DetectionPreview | null): string {
  if (!preview) return 'No result yet.';
  const { cue } = preview;
  if (cue.kind === 'obstacle') {
    const extra = [cue.distance, cue.confidence !== null ? `confidence ${cue.confidence.toFixed(2)}` : null]
      .filter(Boolean)
      .join(' · ');
    return `Warning: ${cue.speech}${extra ? ` (${extra})` : ''}`;
  }
  return `Quiet: ${cue.reason}`;
}

/**
 * The phone's own obstacle detector, shown like the laptop viewer: the frame it last looked at
 * with its boxes, the warning it chose, and how long each frame takes. Warnings are spoken as
 * in a session. For testing with a sighted helper; needs a development build with the model.
 */
export default function DetectionPreviewScreen() {
  const detector = useOnDeviceCues(true, false, { preview: true });
  const [feed, setFeed] = useState<CameraFeedState>('searching');
  const onState = useCallback((state: CameraFeedState) => setFeed(state), []);
  const { preview, timing, provider } = detector;

  const modelText = detector.ready
    ? `Model on this phone (${provider === 'coreml' ? 'Core ML' : 'CPU'}).${
        timing ? ` ${Math.round(timing.preMs)} + ${Math.round(timing.inferMs)} ms per frame.` : ''
      }`
    : detector.fallbackToLaptop
      ? detector.text.replace('; using the laptop.', '.')
      : 'Loading the model…';

  return (
    <Screen>
      <BackButton fallback="/camera" />
      <Heading>Detection preview</Heading>
      <Body style={styles.note}>
        What this phone&apos;s obstacle detector sees. Stop the laptop viewer first: the camera serves one viewer at a time.
      </Body>

      <Text accessibilityRole="text" allowFontScaling style={styles.status}>
        {modelText}
      </Text>
      {detector.ready ? (
        <Text accessibilityRole="text" allowFontScaling style={styles.feed}>
          {FEED_TEXT[feed]}
        </Text>
      ) : null}

      <View
        accessible
        accessibilityLabel={preview ? `Camera frame with ${preview.boxes.length} detections` : 'Detection area'}
        style={[styles.stage, preview ? { aspectRatio: preview.width / preview.height } : null]}>
        {preview ? (
          <>
            <Image source={{ uri: preview.frameUri }} cachePolicy="none" transition={null} contentFit="fill" style={styles.fill} />
            {preview.boxes.map((box, i) => {
              const colour = box.mover ? MOVER_COLOUR : STATIC_COLOUR;
              const left = (box.x0 / preview.width) * 100;
              const top = (box.y0 / preview.height) * 100;
              return (
                <View
                  key={`${box.className}-${i}`}
                  pointerEvents="none"
                  style={[
                    styles.box,
                    {
                      borderColor: colour,
                      left: `${left}%`,
                      top: `${top}%`,
                      width: `${((box.x1 - box.x0) / preview.width) * 100}%`,
                      height: `${((box.y1 - box.y0) / preview.height) * 100}%`,
                    },
                  ]}>
                  <Text allowFontScaling={false} style={[styles.boxLabel, { backgroundColor: colour }]}>
                    {box.className} {box.confidence.toFixed(2)}
                  </Text>
                </View>
              );
            })}
          </>
        ) : (
          <Text allowFontScaling style={styles.stageText}>
            {detector.ready ? 'Waiting for the first frame…' : 'No detector'}
          </Text>
        )}
      </View>

      <Card>
        <Text accessibilityRole="text" accessibilityLiveRegion="polite" allowFontScaling style={styles.cue}>
          {cueText(preview)}
        </Text>
        {detector.last ? <Body style={styles.note}>Last spoken: {detector.last.speech}</Body> : null}
      </Card>

      {detector.ready ? <CameraFrameSource onFrame={detector.onFrame} onState={onState} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: type.caption, lineHeight: 22 },
  status: { color: colors.primary, fontSize: type.body, fontWeight: '800' },
  feed: { color: colors.text, fontSize: type.caption },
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
  fill: { position: 'absolute', top: 0, left: 0, width: '100%', height: '100%' },
  box: { position: 'absolute', borderWidth: 2 },
  boxLabel: {
    position: 'absolute',
    top: 0,
    left: 0,
    paddingHorizontal: spacing.xs,
    color: '#000',
    fontSize: 12,
    fontWeight: '700',
  },
  stageText: { color: colors.textSecondary, fontSize: type.body },
  cue: { color: colors.text, fontSize: type.body, fontWeight: '800' },
});
