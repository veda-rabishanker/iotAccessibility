import * as Haptics from 'expo-haptics';
import { router, useLocalSearchParams } from 'expo-router';
import * as Speech from 'expo-speech';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Alert, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp } from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CameraFrameSource } from '@/components/camera-frame-source';
import { Icon } from '@/components/icon';
import { IndicatorCaption, SessionStage, type StageDot, type StageState } from '@/components/session-stage';
import { ActionButton } from '@/components/strider-ui';
import { colors, screenGlow, spacing, type } from '@/constants/strider-theme';
import { useCrossingAssist } from '@/hooks/use-crossing-assist';
import { deliverLiveCue, useLiveCues } from '@/hooks/use-live-cues';
import { useOnDeviceCues } from '@/hooks/use-on-device-cues';
import { useRouteWarnings } from '@/hooks/use-route-warnings';
import { useSessionReports } from '@/hooks/use-session-reports';
import { useSightingBridge } from '@/hooks/use-sighting-bridge';
import { useTurnGuide } from '@/hooks/use-turn-guide';
import { deliver } from '@/hooks/use-veer';
import { useWalkFix } from '@/hooks/use-walk-fix';
import { sendWrist, useWristSession } from '@/hooks/use-wrist';
import type { LiveCue } from '@/lib/live-cues';
import { getLiveDetectorSource, type LiveDetectorSource } from '@/lib/live-detector-setting';
import { getActiveRoute } from '@/lib/routing/active-route';
import {
  dotLabel,
  obstacleIndicator,
  type ObstacleIndicator,
  SHOW_MS,
  sideOf,
  sideX,
  veerIndicator,
} from '@/lib/session-indicators';

type Phase = 'active' | 'paused' | 'completed';

/** Modes that watch for drifting off course while crossing (general means everything). */
const CROSSING_MODES = new Set(['crosswalk', 'general']);
const MODE_TITLES: Record<string, string> = {
  general: 'General guidance',
  crosswalk: 'Crosswalk assistance',
};
/** How long "Added to Route Alerts" stays on screen (ms). */
const REPORT_SHOW_MS = 6000;
/** Design screen 16: said once under the title in crosswalk mode. */
const CROSSWALK_NOTE = 'Strider helps you line up with a crosswalk. It does not say when it is safe to cross.';

/** The crossing banner above the stage: where the walker is in a crossing. */
type CrossingBanner = 'ahead' | 'curb' | 'crossing' | 'done';
const BANNER_TEXT: Record<CrossingBanner, string> = {
  ahead: 'Crossing ahead',
  curb: 'At the curb: walk when ready',
  crossing: 'Crossing: watching your direction',
  done: 'Crossing complete',
};
/** "Crossing ahead" shows from this far before a crossing on the route (m), like the voice. */
const BANNER_AHEAD_M = 25;
/** "At the curb" only this close to one of the route's crossings. */
const CURB_M = 15;

/** Long-press the mascot (sighted presenter only; the stage is hidden from VoiceOver): plays a
 * scripted run with the same voice, buzzes, banner and indicators as the real thing. First a
 * crosswalk (ahead, at the curb, crossing, drifting left then right, done), then a chair in
 * the way, which goes on the community map like a real camera warning. */
const DEMO_STEPS: {
  atMs: number;
  cue?: Omit<LiveCue, 'timestamp' | 'ageS'>;
  drift?: 'left' | 'right';
  banner?: CrossingBanner | null;
  say?: string;
}[] = [
  { atMs: 0, banner: 'ahead', say: 'Crossing ahead.' },
  { atMs: 3500, banner: 'curb', say: 'At the crossing.' },
  { atMs: 7000, banner: 'crossing', say: 'Crossing.' },
  { atMs: 10000, drift: 'left' },
  { atMs: 14000, drift: 'right' },
  { atMs: 18000, banner: 'done' },
  { atMs: 21000, banner: null },
  { atMs: 22000, cue: { speech: 'Chair ahead. Keep right.', reason: 'pass', side: 'center', className: 'chair', distance: 'near' } },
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
  // Crossing indicators (banner, veer arrow) only at real crosswalks: on a route, with GPS
  // placing the walker near one of its crossings.
  const atCrosswalk = crossing.routeAware && crossing.nearestCrossingM !== null;
  // GPS for the map: the laptop places what the collar camera sees (upload bridge), and
  // obstacles already on the map along the route are announced before the walker reaches them.
  const walkFix = useWalkFix(walking);
  useSightingBridge(walking, walkFix.fix);
  useRouteWarnings(walking, activeRoute, walkFix.fix, crossing.state === 'crossing');
  // Spoken directions: the phone is in a pocket, so the route is told, not shown.
  useTurnGuide(walking, activeRoute, walkFix.fix, crossing.state === 'crossing');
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
  const [demo, setDemo] = useState<{
    cue: LiveCue | null;
    cueAtMs: number | null;
    drift: 'left' | 'right' | null;
    driftAtMs: number | null;
    banner: CrossingBanner | null;
  }>({ cue: null, cueAtMs: null, drift: null, driftAtMs: null, banner: null });
  const cueSources: { cue: LiveCue | null; atMs: number | null }[] = [
    { cue: live.last, atMs: live.lastAtMs },
    { cue: onPhone.last, atMs: onPhone.spoken[0]?.atMs ?? null },
    { cue: demo.cue, atMs: demo.cueAtMs },
  ];
  const newestCue = cueSources.reduce((a, b) => ((b.atMs ?? -1) > (a.atMs ?? -1) ? b : a));
  // Re-render when an indicator should disappear.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const latestMs = Math.max(newestCue.atMs ?? 0, demo.driftAtMs ?? 0);
  useEffect(() => {
    if (!latestMs) return undefined;
    const timer = setTimeout(() => setNowMs(Date.now()), Math.max(0, latestMs + SHOW_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [latestMs]);
  const now = Math.max(nowMs, latestMs);
  const obstacle = walking ? obstacleIndicator(newestCue.cue, newestCue.atMs, now) : null;
  // Dots: everything the detector (this phone's, or the laptop's) is tracking, for as long as
  // it is in view, following it left and right. With nothing tracked (or the demo script),
  // the last spoken warning for a few seconds.
  const scene = !walking ? [] : onPhone.ready ? onPhone.scene : live.scene;
  const stageDots: StageDot[] =
    scene.length > 0
      ? scene.map((d) => ({ key: `t${d.id}`, x: d.x, kind: d.kind, urgent: d.urgent }))
      : obstacle
        ? [{ key: 'cue', x: sideX(obstacle.side), kind: obstacle.kind, urgent: obstacle.urgent }]
        : [];
  const nearest = scene[0];
  const caption: ObstacleIndicator | null =
    obstacle ??
    (nearest ? { side: sideOf(nearest.x), kind: nearest.kind, urgent: nearest.urgent, label: dotLabel(nearest) } : null);
  // Veer arrow: from the "Veering" cue until the walker is back near the line.
  const veer = !walking
    ? null
    : atCrosswalk && crossing.veering
      ? { side: crossing.veering, label: `Drifting ${crossing.veering}` }
      : veerIndicator(demo.drift, demo.driftAtMs, now);

  // Camera warnings about things that stay put (a chair...) go on the shared map.
  const report = useSessionReports(walking, newestCue.cue, newestCue.atMs, walkFix.fix);
  const reportShown = walking && report.text !== null && report.atMs !== null && now - report.atMs < REPORT_SHOW_MS;
  // A haptic tap when something goes on the map (or fails to), with the toast.
  useEffect(() => {
    if (report.atMs === null) return;
    void Haptics.notificationAsync(report.ok ? Haptics.NotificationFeedbackType.Success : Haptics.NotificationFeedbackType.Warning);
  }, [report.atMs, report.ok]);
  useEffect(() => {
    if (report.atMs === null) return undefined;
    const timer = setTimeout(() => setNowMs(Date.now()), Math.max(0, report.atMs + REPORT_SHOW_MS - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [report.atMs]);

  // Crossing banner: the demo script's, else the real crossing help's, and only at one of
  // the route's crosswalks (any stop on the pavement is not a curb).
  const realBanner: CrossingBanner | null = !atCrosswalk
    ? null
    : crossing.state === 'crossing'
      ? 'crossing'
      : crossing.state === 'standing' && crossing.nearestCrossingM !== null && crossing.nearestCrossingM <= CURB_M
        ? 'curb'
        : crossing.nearestCrossingM !== null && crossing.nearestCrossingM <= BANNER_AHEAD_M
          ? 'ahead'
          : null;
  const banner = walking ? (demo.banner ?? realBanner) : null;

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
        if (step.banner !== undefined) {
          const next = step.banner;
          setDemo((d) => ({ ...d, banner: next }));
          if (next === 'crossing') sendWrist('crossing');
        }
        if (step.say) Speech.speak(step.say, { rate: 1.05 });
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

        {banner ? (
          <View accessible accessibilityLabel={BANNER_TEXT[banner]} style={[styles.banner, banner === 'done' && styles.bannerDone]}>
            <View style={[styles.bannerDot, banner === 'done' && styles.bannerDotDone]} />
            <Text allowFontScaling style={styles.bannerText}>
              {BANNER_TEXT[banner]}
            </Text>
          </View>
        ) : null}

        <Pressable accessible={false} delayLongPress={800} onLongPress={walking ? runDemo : undefined}>
          <SessionStage compact={largeText} dots={stageDots} state={stageState} veer={veer} />
        </Pressable>
        <IndicatorCaption obstacle={caption} veer={veer} />
      </ScrollView>

      {reportShown ? (
        <Animated.View
          key={report.atMs}
          entering={FadeInUp.duration(300)}
          exiting={FadeOutUp.duration(250)}
          accessible
          accessibilityLabel={report.text ?? ''}
          pointerEvents="none"
          style={[styles.toast, !report.ok && styles.toastBad]}>
          <View style={[styles.toastIcon, !report.ok && styles.toastIconBad]}>
            <Icon name={report.ok ? 'pin' : 'alert'} size={22} color={colors.ink} />
          </View>
          <View style={styles.toastCopy}>
            <Text allowFontScaling style={styles.toastTitle}>
              {report.ok ? 'Added to the community map' : 'Not added to the map'}
            </Text>
            <Text allowFontScaling numberOfLines={2} style={styles.toastText}>
              {report.text}
            </Text>
          </View>
        </Animated.View>
      ) : null}

      <View style={styles.dock}>
        {phase === 'completed' ? (
          <ActionButton label="Back to home" onPress={() => router.replace('/home' as never)} />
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
              accessibilityHint="Ends guidance for this walk."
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
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 10,
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: colors.warnSurface,
    borderWidth: 2,
    borderColor: colors.pause,
  },
  bannerDone: { backgroundColor: colors.card, borderColor: colors.primary },
  bannerDot: { width: 12, height: 12, borderRadius: 6, backgroundColor: colors.pause },
  bannerDotDone: { backgroundColor: colors.primary },
  bannerText: { color: colors.text, fontSize: type.body, fontWeight: '800', flexShrink: 1 },
  toast: {
    position: 'absolute',
    top: 56,
    left: spacing.md,
    right: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 20,
    borderWidth: 2,
    borderColor: colors.primary,
    backgroundColor: colors.card,
    shadowColor: '#000',
    shadowOpacity: 0.45,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 10,
  },
  toastBad: { borderColor: colors.stop },
  toastIcon: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  toastIconBad: { backgroundColor: colors.stop },
  toastCopy: { flex: 1, gap: 2 },
  toastTitle: { color: colors.text, fontSize: 18, fontWeight: '800' },
  toastText: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 20 },
  dock: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md },
  pauseGlyph: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  pauseBar: { width: 6, height: 20, borderRadius: 1, backgroundColor: colors.pauseInk },
  resumeGlyph: { color: colors.ink, fontSize: 22, fontWeight: '800' },
  stopGlyph: { width: 16, height: 16, borderRadius: 3, backgroundColor: colors.stopInk },
});
