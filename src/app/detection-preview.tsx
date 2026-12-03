import { useCallback, useState } from 'react';
import { Image } from 'expo-image';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { CameraFrameSource, type CameraFeedState } from '@/components/camera-frame-source';
import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { deliverLiveCue } from '@/hooks/use-live-cues';
import { useOnDeviceCues, type DetectionPreview, type SpokenEntry } from '@/hooks/use-on-device-cues';
import { CORRIDOR_X, GROUND_Y, HEAD_Y, PATH_Y } from '@/lib/detector/corridor';
import type { DepthFinding } from '@/lib/detector/policy';
import { isConfirmed } from '@/lib/detector/tracker';
import type { Box } from '@/lib/detector/types';

// Same colours as the laptop viewer's boxes (pipeline.py `_annotate`): movers orange, the rest
// green; a track that is approaching is red.
const MOVER_COLOUR = 'rgb(255, 200, 90)';
const STATIC_COLOUR = 'rgb(180, 235, 215)';
const APPROACH_COLOUR = 'rgb(255, 90, 80)';
const WEAK_COLOUR = 'rgba(255, 255, 255, 0.6)';

const FEED_TEXT: Record<CameraFeedState, string> = {
  searching: 'Looking for the collar camera…',
  'no-camera': 'Camera not found. Join its Wi-Fi or hotspot; retrying.',
  loading: 'Camera found, waiting for video…',
  live: 'Camera video is live.',
  stopped: 'Camera video stopped; retrying.',
};

const DEPTH_WORDS: Record<DepthFinding['kind'], string> = {
  head: 'high obstacle',
  path: 'obstacle in the path',
  drop: 'drop',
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

function depthText(preview: DetectionPreview | null, depthProvider: string | null, depthMissing: string | null): string {
  if (!depthProvider) return `Depth: off (${depthMissing ?? 'not loaded'}).`;
  const depth = preview?.depth;
  if (!depth) return 'Depth: waiting for the first pass.';
  if (depth.confirmed) return `Depth: ${DEPTH_WORDS[depth.confirmed.kind]} (confirmed).`;
  if (depth.raw) return `Depth: maybe ${DEPTH_WORDS[depth.raw.kind]} (needs 3 passes in a row).`;
  return 'Depth: path clear.';
}

function approachText(preview: DetectionPreview | null): string {
  const coming = (preview?.tracks ?? []).filter((t) => t.approaching);
  if (coming.length === 0) return 'Nothing approaching.';
  return coming
    .map((t) => `${t.box.className} approaching${t.secondsToContact !== null ? `, about ${t.secondsToContact.toFixed(1)} s away` : ''}`)
    .join('; ');
}

function clock(atMs: number): string {
  const d = new Date(atMs);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

/** A big on/off switch row (56 px touch target), like the camera settings switches. */
function Toggle({ label, hint, value, onChange }: { label: string; hint: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={({ pressed }) => [styles.toggle, value && styles.toggleOn, pressed && styles.pressed]}>
      <Text allowFontScaling style={[styles.toggleText, value && styles.toggleTextOn]}>
        {label}: {value ? 'On' : 'Off'}
      </Text>
    </Pressable>
  );
}

function pct(v: number, of: number): `${number}%` {
  return `${(v / of) * 100}%`;
}

function BoxFrame({ box, width, height, colour, label, dashed }: { box: Box; width: number; height: number; colour: string; label: string | null; dashed?: boolean }) {
  return (
    <View
      pointerEvents="none"
      style={[
        styles.box,
        {
          borderColor: colour,
          borderStyle: dashed ? 'dashed' : 'solid',
          borderWidth: dashed ? 1 : 3,
          left: pct(box.x0, width),
          top: pct(box.y0, height),
          width: pct(box.x1 - box.x0, width),
          height: pct(box.y1 - box.y0, height),
        },
      ]}>
      {label ? (
        <Text allowFontScaling={false} style={[styles.boxLabel, { backgroundColor: colour }]}>
          {label}
        </Text>
      ) : null}
    </View>
  );
}

/** The depth check's regions: corridor sides, and where head height, path and ground begin. */
function CorridorLines() {
  const xs = CORRIDOR_X.map((x) => `${x * 100}%` as const);
  const ys = [HEAD_Y[1], PATH_Y[1], GROUND_Y[0]].map((y) => `${y * 100}%` as const);
  return (
    <>
      {xs.map((left) => (
        <View key={`x${left}`} pointerEvents="none" style={[styles.lineV, { left }]} />
      ))}
      {ys.map((top) => (
        <View key={`y${top}`} pointerEvents="none" style={[styles.lineH, { top, left: xs[0], width: '40%' }]} />
      ))}
    </>
  );
}

/**
 * Test screen for the phone's obstacle warnings, with a sighted helper. Shows the frame the
 * detector last looked at, its tracks (id, hits, approaching with seconds-to-contact), weak
 * boxes, the depth map and corridor, the warning it chose, every warning spoken, and how
 * long each stage takes. Warnings are spoken and buzzed as in a session (switchable).
 * Needs a development build with the models (docs/IPHONE-BUILD.md).
 */
export default function DetectionPreviewScreen() {
  const [speak, setSpeak] = useState(true);
  const [depthOn, setDepthOn] = useState(true);
  const [overlay, setOverlay] = useState(true);
  const detector = useOnDeviceCues(true, false, { preview: true, speak, depth: depthOn, depthImage: overlay && depthOn });
  const [feed, setFeed] = useState<CameraFeedState>('searching');
  const onState = useCallback((state: CameraFeedState) => setFeed(state), []);
  const { preview, timing, provider, depthProvider, depthMissing } = detector;

  const engine = (p: string | null) => (p === 'coreml' ? 'Core ML' : p === 'cpu' ? 'CPU' : 'off');
  const modelText = detector.ready
    ? `Detector: ${engine(provider)}. Depth: ${engine(depthProvider)}.`
    : detector.fallbackToLaptop
      ? detector.text.replace('; using the laptop.', '.')
      : 'Loading the models…';
  const timingText = timing
    ? `${timing.passesPerSecond.toFixed(1)} frames/s · prepare ${Math.round(timing.preMs)} ms · detector ${Math.round(timing.inferMs)} ms` +
      `${timing.depthMs !== null && depthProvider ? ` · depth ${Math.round(timing.depthMs)} ms` : ''} · frame to decision ${Math.round(timing.frameAgeMs)} ms`
    : null;

  const testAlert = () =>
    deliverLiveCue({
      speech: 'Person approaching.',
      reason: 'approaching',
      side: 'center',
      className: 'person',
      distance: null,
      timestamp: Date.now() / 1000,
      ageS: 0,
    });

  const tracked = new Set(preview?.tracks.map((t) => t.box) ?? []);

  return (
    <Screen>
      <BackButton fallback="/camera" />
      <Heading>Detection test</Heading>
      <Body style={styles.note}>
        What this phone&apos;s obstacle detector sees and says. Stop the laptop viewer first: the camera serves one viewer at a time.
      </Body>

      <Text accessibilityRole="text" allowFontScaling style={styles.status}>
        {modelText}
      </Text>
      {timingText ? (
        <Text accessibilityRole="text" allowFontScaling style={styles.feed}>
          {timingText}
        </Text>
      ) : null}
      {detector.ready ? (
        <Text accessibilityRole="text" allowFontScaling style={styles.feed}>
          {FEED_TEXT[feed]}
        </Text>
      ) : null}

      <View
        accessible
        accessibilityLabel={
          preview ? `Camera frame with ${preview.tracks.length} tracked objects. ${approachText(preview)}` : 'Detection area'
        }
        style={[styles.stage, preview ? { aspectRatio: preview.width / preview.height } : null]}>
        {preview ? (
          <>
            <Image source={{ uri: preview.frameUri }} cachePolicy="none" transition={null} contentFit="fill" style={styles.fill} />
            {overlay && preview.depthUri ? (
              <Image source={{ uri: preview.depthUri }} cachePolicy="none" transition={null} contentFit="fill" style={[styles.fill, styles.depth]} />
            ) : null}
            {overlay ? <CorridorLines /> : null}
            {overlay
              ? preview.low
                  .filter((b) => !tracked.has(b))
                  .map((box, i) => (
                    <BoxFrame key={`low-${i}`} box={box} width={preview.width} height={preview.height} colour={WEAK_COLOUR} label={null} dashed />
                  ))
              : null}
            {preview.tracks.map((track) => {
              const colour = track.approaching ? APPROACH_COLOUR : track.box.mover ? MOVER_COLOUR : STATIC_COLOUR;
              const state = track.approaching
                ? ` approaching${track.secondsToContact !== null ? ` ${track.secondsToContact.toFixed(1)}s` : ''}`
                : isConfirmed(track)
                  ? ''
                  : ` ${track.hits}/3`;
              return (
                <BoxFrame
                  key={track.trackId}
                  box={track.box}
                  width={preview.width}
                  height={preview.height}
                  colour={colour}
                  label={`#${track.trackId} ${track.box.className} ${track.box.confidence.toFixed(2)}${state}`}
                />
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
        <Body style={styles.note}>{approachText(preview)}</Body>
        <Body style={styles.note}>{depthText(preview, depthProvider, depthMissing)}</Body>
        {preview && (preview.shift[0] || preview.shift[1]) ? (
          <Body style={styles.note}>
            Camera moved {Math.round(preview.shift[0])}, {Math.round(preview.shift[1])} px since the last frame.
          </Body>
        ) : null}
      </Card>

      <View style={styles.toggles}>
        <Toggle label="Speak" hint="Speak and buzz the warnings. Off still lists them below." value={speak} onChange={setSpeak} />
        <Toggle label="Depth" hint="Run the depth model for obstacles the detector cannot name." value={depthOn} onChange={setDepthOn} />
        <Toggle label="Overlay" hint="Draw the depth map, the walking corridor and weak boxes on the picture." value={overlay} onChange={setOverlay} />
      </View>

      <ActionButton
        label="Test alert"
        accessibilityHint="Speaks and buzzes a sample urgent warning, to check sound and vibration."
        onPress={testAlert}
        tone="outline"
      />

      <Card accessible accessibilityLabel={`Spoken warnings: ${detector.spoken.map((e) => e.speech).join(', ') || 'none yet'}`}>
        <Text allowFontScaling style={styles.cue}>
          Spoken warnings
        </Text>
        {detector.spoken.length === 0 ? <Body style={styles.note}>None yet.</Body> : null}
        {detector.spoken.map((entry: SpokenEntry) => (
          <Body key={`${entry.atMs}-${entry.speech}`} style={entry.urgent ? styles.urgentNote : styles.note}>
            {clock(entry.atMs)} {entry.urgent ? '(urgent) ' : ''}
            {entry.speech}
          </Body>
        ))}
      </Card>

      {detector.ready ? <CameraFrameSource onFrame={detector.onFrame} onState={onState} /> : null}
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: type.caption, lineHeight: 22 },
  urgentNote: { fontSize: type.caption, lineHeight: 22, color: colors.stop, fontWeight: '800' },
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
  depth: { opacity: 0.45 },
  lineV: { position: 'absolute', top: 0, bottom: 0, width: 1, backgroundColor: 'rgba(47, 232, 210, 0.8)' },
  lineH: { position: 'absolute', height: 1, backgroundColor: 'rgba(47, 232, 210, 0.8)' },
  box: { position: 'absolute' },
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
  toggles: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  toggle: {
    minHeight: 56,
    flexGrow: 1,
    paddingHorizontal: spacing.md,
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  toggleOn: { backgroundColor: colors.primary },
  toggleText: { color: colors.primary, fontSize: type.body, fontWeight: '800' },
  toggleTextOn: { color: colors.base },
  pressed: { opacity: 0.7 },
});
