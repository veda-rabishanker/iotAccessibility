import { useEffect, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, StyleSheet, Text, View } from 'react-native';

import { Mascot } from '@/components/strider-ui';
import { colors } from '@/constants/strider-theme';
import { ringPoint, type ObstacleIndicator, type VeerIndicator } from '@/lib/session-indicators';

/** Stage geometry (design `.stage`): one fixed size so the mascot never moves between states. */
const STAGE = 330;
const RING = 300;
const DOT = 26;
const WAVES = 3;

export type StageState = 'active' | 'paused' | 'off';

/**
 * The session screen's centre: Shaurya's mascot in its glowing ring, plus the two live
 * indicators: a dot with waves on the ring where the last obstacle warning came from, and an
 * arrow beside the mascot for the way the walker is drifting. Decorative for screen readers:
 * the captions below say the same thing in words.
 */
export function SessionStage({
  state,
  obstacle,
  veer,
  compact = false,
}: {
  state: StageState;
  obstacle: ObstacleIndicator | null;
  veer: VeerIndicator | null;
  compact?: boolean;
}) {
  const reduceMotion = useReduceMotion();
  const breathe = useLoop(state === 'active' && !reduceMotion, 4500);
  const ringOpacity = breathe.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0.5, 1, 0.5] });

  if (compact) {
    // Large text (design 160%): no halo or ring, a small mascot.
    return (
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.compact}>
        {veer ? <VeerArrow side={veer.side} reduceMotion={reduceMotion} size={56} /> : null}
        <Mascot dimmed={state !== 'active'} height={120} />
        {obstacle ? <View style={[styles.compactDot, obstacle.urgent && styles.urgentFill]} /> : null}
      </View>
    );
  }

  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.stage}>
      <View style={[styles.halo, state === 'paused' && styles.haloPaused, state === 'off' && styles.haloOff]} />
      <Animated.View
        style={[
          styles.ring,
          state === 'paused' && styles.ringPaused,
          state === 'off' && styles.ringOff,
          { opacity: state === 'active' && !reduceMotion ? ringOpacity : 0.8 },
        ]}
      />
      <Mascot dimmed={state !== 'active'} height={RING - 70} />
      {obstacle ? <ObstacleWave key={`${obstacle.side}-${obstacle.urgent}`} indicator={obstacle} reduceMotion={reduceMotion} /> : null}
      {veer ? (
        <View style={[styles.arrowSlot, veer.side === 'left' ? styles.arrowLeft : styles.arrowRight]}>
          <VeerArrow side={veer.side} reduceMotion={reduceMotion} size={72} />
        </View>
      ) : null}
    </View>
  );
}

/** A dot on the ring with waves spreading from it: where the warning came from. */
function ObstacleWave({ indicator, reduceMotion }: { indicator: ObstacleIndicator; reduceMotion: boolean }) {
  const t = useLoop(!reduceMotion, indicator.urgent ? 900 : 1400);
  const { x, y } = ringPoint(indicator.side, RING / 2);
  const color = indicator.urgent ? colors.stop : colors.pause;
  const at = { left: STAGE / 2 + x - DOT / 2, top: STAGE / 2 + y - DOT / 2 };
  return (
    <>
      {Array.from({ length: WAVES }, (_, i) => {
        // Each wave starts a third of a cycle after the last.
        const phase = Animated.modulo(Animated.add(t, i / WAVES), 1);
        return (
          <Animated.View
            key={i}
            style={[
              styles.wave,
              at,
              { borderColor: color },
              reduceMotion
                ? { transform: [{ scale: 1.6 + i * 0.7 }], opacity: 0.5 - i * 0.12 }
                : {
                    transform: [{ scale: phase.interpolate({ inputRange: [0, 1], outputRange: [1, 4] }) }],
                    opacity: phase.interpolate({ inputRange: [0, 0.2, 1], outputRange: [0, 0.9, 0] }),
                  },
            ]}
          />
        );
      })}
      <View style={[styles.dot, at, { backgroundColor: color }]} />
    </>
  );
}

/** A thick chevron pointing the way the walker is drifting, nudging that way. */
function VeerArrow({ side, reduceMotion, size }: { side: 'left' | 'right'; reduceMotion: boolean; size: number }) {
  const t = useLoop(!reduceMotion, 900);
  const shift = t.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, side === 'left' ? -10 : 10, 0] });
  const stroke = Math.round(size / 5);
  return (
    <Animated.View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center', transform: [{ translateX: shift }] }}>
      <View
        style={{
          width: size * 0.6,
          height: size * 0.6,
          borderColor: colors.pause,
          borderLeftWidth: side === 'left' ? stroke : 0,
          borderBottomWidth: side === 'left' ? stroke : 0,
          borderRightWidth: side === 'right' ? stroke : 0,
          borderTopWidth: side === 'right' ? stroke : 0,
          borderRadius: 4,
          transform: [{ translateX: side === 'left' ? size * 0.12 : -size * 0.12 }, { rotate: '45deg' }],
        }}
      />
    </Animated.View>
  );
}

/** A caption under the stage for both indicators (and for VoiceOver, which skips the stage). */
export function IndicatorCaption({ obstacle, veer }: { obstacle: ObstacleIndicator | null; veer: VeerIndicator | null }) {
  if (!obstacle && !veer) return <View style={styles.captionSpace} />;
  return (
    <View style={styles.captionRow}>
      {veer ? (
        <View style={[styles.chip, styles.veerChip]}>
          <Text allowFontScaling style={styles.chipText}>{`${veer.side === 'left' ? '←' : '→'} ${veer.label}`}</Text>
        </View>
      ) : null}
      {obstacle ? (
        <View style={[styles.chip, obstacle.urgent ? styles.urgentChip : styles.nearChip]}>
          <View style={[styles.chipDot, { backgroundColor: obstacle.urgent ? colors.stop : colors.pause }]} />
          <Text allowFontScaling style={styles.chipText}>{obstacle.label}</Text>
        </View>
      ) : null}
    </View>
  );
}

/** 0 -> 1 repeating every `periodMs` while `running` (native driver). */
function useLoop(running: boolean, periodMs: number) {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!running) {
      value.setValue(0);
      return undefined;
    }
    const loop = Animated.loop(
      Animated.timing(value, { toValue: 1, duration: periodMs, easing: Easing.linear, useNativeDriver: true }),
    );
    loop.start();
    return () => loop.stop();
  }, [running, periodMs, value]);
  return value;
}

function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setReduce);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => sub.remove();
  }, []);
  return reduce;
}

const styles = StyleSheet.create({
  stage: { width: STAGE, height: STAGE, alignSelf: 'center', alignItems: 'center', justifyContent: 'center' },
  compact: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 16, minHeight: 130 },
  compactDot: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.pause },
  urgentFill: { backgroundColor: colors.stop },
  halo: {
    position: 'absolute',
    width: STAGE,
    height: STAGE,
    borderRadius: STAGE / 2,
    backgroundImage: 'radial-gradient(circle closest-side, rgba(60,235,215,0.40), rgba(60,235,215,0.12) 62%, transparent 78%)',
  },
  haloPaused: { backgroundImage: 'radial-gradient(circle closest-side, rgba(180,216,210,0.16), transparent 72%)' },
  haloOff: { backgroundImage: 'radial-gradient(circle closest-side, rgba(255,122,107,0.20), transparent 72%)' },
  ring: {
    position: 'absolute',
    width: RING,
    height: RING,
    borderRadius: RING / 2,
    borderWidth: 3,
    borderColor: 'rgba(108,242,210,0.55)',
  },
  ringPaused: { borderStyle: 'dashed', borderColor: 'rgba(180,216,210,0.5)' },
  ringOff: { borderStyle: 'dashed', borderColor: 'rgba(255,122,107,0.65)' },
  wave: { position: 'absolute', width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 3 },
  dot: { position: 'absolute', width: DOT, height: DOT, borderRadius: DOT / 2, borderWidth: 3, borderColor: colors.base },
  arrowSlot: { position: 'absolute', top: STAGE / 2 - 36 },
  arrowLeft: { left: -6 },
  arrowRight: { right: -6 },
  captionSpace: { minHeight: 44 },
  captionRow: { minHeight: 44, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 999, paddingHorizontal: 14, paddingVertical: 8 },
  veerChip: { backgroundColor: colors.warnSurface },
  nearChip: { backgroundColor: colors.warnSurface },
  urgentChip: { backgroundColor: colors.badSurface },
  chipDot: { width: 12, height: 12, borderRadius: 6 },
  chipText: { color: colors.text, fontSize: 18, fontWeight: '800' },
});
