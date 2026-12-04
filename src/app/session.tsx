import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CameraFrameSource } from '@/components/camera-frame-source';
import { IndicatorCaption, SessionStage, type StageState } from '@/components/session-stage';
import { ActionButton } from '@/components/strider-ui';
import { colors, screenGlow, spacing, type } from '@/constants/strider-theme';
import { useCrossingAssist } from '@/hooks/use-crossing-assist';
import { deliverLiveCue, useLiveCues } from '@/hooks/use-live-cues';
import { useOnDeviceCues } from '@/hooks/use-on-device-cues';
import { useRouteWarnings } from '@/hooks/use-route-warnings';
import { useSightingBridge } from '@/hooks/use-sighting-bridge';
import { useTurnGuide } from '@/hooks/use-turn-guide';
import { deliver } from '@/hooks/use-veer';
import { useWalkFix } from '@/hooks/use-walk-fix';
import { useWristSession } from '@/hooks/use-wrist';
import type { LiveCue } from '@/lib/live-cues';
import { getLiveDetectorSource, type LiveDetectorSource } from '@/lib/live-detector-setting';
import { getActiveRoute } from '@/lib/routing/active-route';
import { obstacleIndicator, SHOW_MS, veerIndicator } from '@/lib/session-indicators';

type Phase = 'active' | 'paused' | 'completed';

/** Modes that watch for drifting off course while crossing (general means everything). */
const CROSSING_MODES = new Set(['crosswalk', 'general']);
const CROSSING_TEXT = {
  off: '',
  walking: 'Crossing help: on, waiting for you to stop at a curb.',
  standing: 'Crossing help: at the curb. Walk when ready.',
  crossing: 'Crossing help: watching your direction.',
} as const;
const MODE_TITLES: Record<string, string> = {
  general: 'General guidance',
  crosswalk: 'Crosswalk assistance',
  depth: 'Depth perception',
};
/** Design screen 16: said once under the title in crosswalk mode. */
const CROSSWALK_NOTE = 'Strider helps you line up with a crosswalk. It does not say when it is safe to cross.';

/** Long-press the mascot (sighted presenter only; the stage is hidden from VoiceOver): plays a
 * short scripted run of real cues (voice, phone and wristband buzz, both indicators). */
const DEMO_STEPS: { atMs: number; cue?: Omit<LiveCue, 'timestamp' | 'ageS'>; drift?: 'left' | 'right' }[] = [
  { atMs: 0, cue: { speech: 'Chair right. Keep left.', reason: 'pass', side: 'right', className: 'chair', distance: 'near' } },
  { atMs: 4000, drift: 'left' },
  { atMs: 8000, cue: { speech: 'Person approaching.', reason: 'approaching', side: 'center', className: 'person', distance: 'very near' } },
  { atMs: 12000, drift: 'right' },
  { atMs: 16000, cue: { speech: 'Watch out, left.', reason: 'approaching', side: 'left', className: null, distance: 'near' } },
];

function firstParam(value: string | string[] | undefined, fallback: string) {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw ? raw : fallback;
}

function formatClock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function speakClock(totalSeconds: number) {
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const minuteLabel = minutes === 1 ? '1 minute' : `${minutes} minutes`;
  const secondLabel = seconds === 1 ? '1 second' : `${seconds} seconds`;
  return `${minuteLabel} ${secondLabel}`;
}

export default function SessionScreen() {
  const params = useLocalSearchParams<{ mode?: string | string[]; destination?: string | string[] }>();
  const destination = firstParam(params.destination, 'Home to Class');
  const modeKey = firstParam(params.mode, 'general');
  const modeTitle = MODE_TITLES[modeKey] ?? MODE_TITLES.general;
  const { fontScale } = useWindowDimensions();
  const largeText = fontScale >= 1.5;

  const [phase, setPhase] = useState<Phase>('active');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const walking = phase === 'active';

  // Veer detection runs on the phone's own sensors, so it keeps going without the camera.
  // With a chosen route, it arms only near that route's crossings (GPS).
  const [activeRoute] = useState(() => getActiveRoute(destination));
  const crossing = useCrossingAssist(walking && CROSSING_MODES.has(modeKey), activeRoute);
  const nextCrossing =
    crossing.routeAware && crossing.nearestCrossingM !== null && crossing.state !== 'crossing'
      ? ` Nearest crossing ${crossing.nearestCrossingM} m.`
      : '';
  // GPS for the map: the laptop places what the collar camera sees (upload bridge), and
  // obstacles already on the map along the route are announced before the walker reaches them.
  const walkFix = useWalkFix(walking);
  const bridge = useSightingBridge(walking, walkFix.fix);
  const warnings = useRouteWarnings(walking, activeRoute, walkFix.fix, crossing.state === 'crossing');
  // Spoken directions: the phone is in a pocket, so the route is told, not shown.
  const turns = useTurnGuide(walking, activeRoute, walkFix.fix, crossing.state === 'crossing');
  // Live camera warnings ("Chair ahead. Keep right."); no GPS needed. From the laptop by
  // default; from this phone's own detector when chosen in Camera settings (falls back to the
  // laptop when this build cannot run the models).
  const [detectorSource, setDetectorSource] = useState<LiveDetectorSource>('laptop');
  useEffect(() => {
    void getLiveDetectorSource().then(setDetectorSource);
  }, []);
  const onPhone = useOnDeviceCues(walking && detectorSource === 'phone', crossing.state === 'crossing');
  const laptopOn = walking && (detectorSource === 'laptop' || onPhone.fallbackToLaptop);
  const live = useLiveCues(laptopOn, crossing.state === 'crossing');
  // The wristband: found on the hotspot, buzzes every cue above (see use-wrist.ts).
  const wrist = useWristSession(walking);

  // Indicators: the newest cue from either source, shown for a few seconds.
  const [demo, setDemo] = useState<{ cue: LiveCue | null; cueAtMs: number | null; drift: 'left' | 'right' | null; driftAtMs: number | null }>({
    cue: null,
    cueAtMs: null,
    drift: null,
    driftAtMs: null,
  });
  const cueSources: { cue: LiveCue | null; atMs: number | null }[] = [
    { cue: live.last, atMs: live.lastAtMs },
    { cue: onPhone.last, atMs: onPhone.spoken[0]?.atMs ?? null },
    { cue: demo.cue, atMs: demo.cueAtMs },
  ];
  const newestCue = cueSources.reduce((a, b) => ((b.atMs ?? -1) > (a.atMs ?? -1) ? b : a));
  const driftSources = [
    { side: crossing.lastCue?.side ?? null, atMs: crossing.lastCueAtMs },
    { side: demo.drift, atMs: demo.driftAtMs },
  ];
  const newestDrift = driftSources.reduce((a, b) => ((b.atMs ?? -1) > (a.atMs ?? -1) ? b : a));
  // Re-render when an indicator should disappear.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const latestMs = Math.max(newestCue.atMs ?? 0, newestDrift.atMs ?? 0);
  useEffect(() => {
    if (!latestMs) return undefined;
    const timer = setTimeout(() => setNowMs(Date.now()), Math.max(0, latestMs + SHOW_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [latestMs]);
  const now = Math.max(nowMs, latestMs);
  const obstacle = walking ? obstacleIndicator(newestCue.cue, newestCue.atMs, now) : null;
  const veer = walking ? veerIndicator(newestDrift.side, newestDrift.atMs, now) : null;

  const demoTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => () => demoTimers.current.forEach(clearTimeout), []);
  const runDemo = () => {
    demoTimers.current.forEach(clearTimeout);
    demoTimers.current = DEMO_STEPS.map((step) =>
      setTimeout(() => {
        const at = Date.now();
        if (step.cue) {
          const cue: LiveCue = { ...step.cue, timestamp: at / 1000, ageS: 0 };
          deliverLiveCue(cue);
          setDemo((d) => ({ ...d, cue, cueAtMs: at }));
        }
        if (step.drift) {
          void deliver({ t: at / 1000, side: step.drift, offByDeg: 15, speech: `Veering ${step.drift}.` });
          setDemo((d) => ({ ...d, drift: step.drift ?? null, driftAtMs: at }));
        }
        setNowMs(at);
      }, step.atMs),
    );
  };

  // Camera state as the design shows it: from the laptop's answers (or the phone's own detector).
  const cameraLost = walking && laptopOn && (live.link === 'no-camera' || live.link === 'no-laptop');
  const stageState: StageState = phase === 'paused' ? 'paused' : cameraLost ? 'off' : 'active';
  const cameraLine =
    live.link === 'on' || onPhone.ready
      ? 'Camera connected'
      : live.link === 'connecting'
        ? 'Connecting to the camera…'
        : live.link === 'no-camera'
          ? 'The laptop has no camera picture.'
          : 'Camera warnings unavailable: the laptop is not answering.';
  const title = phase === 'completed' ? 'Walk complete' : phase === 'paused' ? 'Session paused' : cameraLost ? 'Camera disconnected' : 'Guidance is on';
  const subtitle =
    phase === 'completed'
      ? destination
      : phase === 'paused'
        ? 'Guidance is off.'
        : cameraLost
          ? 'Camera warnings are off until it reconnects. Directions and crossing help still work.'
          : `${cameraLine}${wrist.connected ? ' · Wristband connected' : ''}`;

  const warningsText =
    warnings.count === null
      ? ''
      : `Route obstacles: ${warnings.count} on the map along this route.${warnings.last ? ` Last: ${warnings.last.speech}` : ''}`;
  const crossingText =
    crossing.error ??
    (crossing.state === 'crossing' && crossing.lastCue
      ? `${CROSSING_TEXT.crossing} Last: veering ${crossing.lastCue.side}.`
      : `${CROSSING_TEXT[crossing.state]}${crossing.state === 'off' ? '' : nextCrossing}`);
  // For a sighted helper during testing; every cue itself is spoken and buzzed.
  const details = [turns.text ?? '', crossingText, onPhone.text, live.text, wrist.text, walkFix.error ?? '', bridge.text, warningsText]
    .filter(Boolean)
    .join('\n');

  useEffect(() => {
    if (phase !== 'active') return undefined;
    const timer = setInterval(() => setElapsedSeconds((current) => current + 1), 1000);
    return () => clearInterval(timer);
  }, [phase]);

  const togglePause = () => {
    if (phase === 'paused') {
      setPhase('active');
      AccessibilityInfo.announceForAccessibility('Session resumed');
      return;
    }
    setPhase('paused');
    AccessibilityInfo.announceForAccessibility('Session paused');
  };

  const stopSession = () => {
    Alert.alert('Stop this walk?', 'This ends guidance for this route.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Stop session',
        style: 'destructive',
        onPress: () => {
          setPhase('completed');
          AccessibilityInfo.announceForAccessibility('Session ended');
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe}>
      {/* The on-phone detector reads the collar camera itself (hidden). */}
      {onPhone.ready ? <CameraFrameSource onFrame={onPhone.onFrame} /> : null}
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.topRow}>
          <View style={[styles.pill, phase === 'paused' && styles.pillPaused, cameraLost && styles.pillBad]}>
            <View style={[styles.pillDot, phase === 'paused' && styles.dotPaused, cameraLost && styles.dotBad]} />
            <Text allowFontScaling style={styles.pillText}>
              {modeTitle}
            </Text>
          </View>
          <Text accessibilityLabel={`Session time ${speakClock(elapsedSeconds)}`} allowFontScaling style={styles.timer}>
            {formatClock(elapsedSeconds)}
          </Text>
        </View>

        <View accessible accessibilityRole="header" accessibilityLabel={`${title}. ${subtitle}`} style={styles.textZone}>
          <Text allowFontScaling style={styles.title}>
            {title}
          </Text>
          <Text allowFontScaling style={styles.subtitle}>
            {subtitle}
          </Text>
          {modeKey === 'crosswalk' && phase === 'active' ? (
            <Text allowFontScaling style={styles.caption}>
              {CROSSWALK_NOTE}
            </Text>
          ) : null}
        </View>

        <Pressable accessible={false} delayLongPress={800} onLongPress={walking ? runDemo : undefined}>
          <SessionStage compact={largeText} obstacle={obstacle} state={stageState} veer={veer} />
        </Pressable>
        <IndicatorCaption obstacle={obstacle} veer={veer} />

        {details && phase !== 'completed' ? (
          <Text allowFontScaling style={styles.details}>
            {details}
          </Text>
        ) : null}
      </ScrollView>

      <View style={styles.dock}>
        {phase === 'completed' ? (
          <ActionButton label="Give feedback" onPress={() => router.replace('/feedback' as never)} />
        ) : (
          <>
            {cameraLost ? (
              <ActionButton
                accessibilityHint="Opens the collar camera screen."
                label="Check camera"
                onPress={() => router.push('/camera' as never)}
              />
            ) : (
              <ActionButton
                accessibilityHint={phase === 'paused' ? 'Restarts guidance and vibration.' : 'Pauses guidance and vibration until you resume.'}
                icon={
                  phase === 'paused' ? (
                    <Text accessibilityElementsHidden style={styles.resumeGlyph}>
                      ▶
                    </Text>
                  ) : (
                    <View accessibilityElementsHidden style={styles.pauseGlyph}>
                      <View style={styles.pauseBar} />
                      <View style={styles.pauseBar} />
                    </View>
                  )
                }
                label={phase === 'paused' ? 'Resume session' : 'Pause session'}
                onPress={togglePause}
                tone={phase === 'paused' ? 'primary' : 'pause'}
              />
            )}
            <ActionButton
              accessibilityHint="Ends the session and opens route feedback."
              icon={<View accessibilityElementsHidden style={styles.stopGlyph} />}
              label="Stop session"
              onPress={stopSession}
              tone="stop"
            />
          </>
        )}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.base, backgroundImage: screenGlow },
  body: { flexGrow: 1, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, gap: spacing.sm },
  topRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.sm, flexWrap: 'wrap' },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 999,
    backgroundColor: colors.card,
    flexShrink: 1,
  },
  pillPaused: { backgroundColor: colors.warnSurface },
  pillBad: { backgroundColor: colors.badSurface },
  pillDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.primary },
  dotPaused: { backgroundColor: colors.pause },
  dotBad: { backgroundColor: colors.stop },
  pillText: { color: colors.text, fontSize: type.body, fontWeight: '800', flexShrink: 1 },
  timer: { color: colors.textSecondary, fontSize: type.body, fontWeight: '800', fontVariant: ['tabular-nums'] },
  textZone: { gap: spacing.xs, minHeight: 96 },
  title: { color: colors.text, fontSize: type.display, lineHeight: 38, fontWeight: '800' },
  subtitle: { color: colors.textSecondary, fontSize: type.body, lineHeight: 24 },
  caption: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 22 },
  details: { color: colors.textSecondary, fontSize: 15, lineHeight: 20, textAlign: 'center', opacity: 0.85 },
  dock: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md },
  pauseGlyph: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  pauseBar: { width: 6, height: 20, borderRadius: 1, backgroundColor: colors.pauseInk },
  resumeGlyph: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  stopGlyph: { width: 16, height: 16, borderRadius: 3, backgroundColor: colors.stopInk },
});
