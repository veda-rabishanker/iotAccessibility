import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, spacing, type } from '@/constants/strider-theme';
import { useStriderDevices } from '@/hooks/use-strider-devices';
import { playOnWrist } from '@/hooks/use-wrist';
import { WRIST_PATTERNS, type WristPattern } from '@/lib/wrist-cues';

/**
 * The wrist vibration unit: find it on the hotspot and feel each pattern, so a walker can
 * learn them before a session. During a session the app finds it by itself.
 */
export default function WristbandScreen() {
  const { state, devices, search } = useStriderDevices();
  const wrist = devices.find((d) => d.role === 'haptic') ?? null;
  const [playing, setPlaying] = useState<WristPattern | null>(null);
  const [failed, setFailed] = useState(false);

  const feel = async (pattern: WristPattern) => {
    if (!wrist) return;
    setPlaying(pattern);
    const ok = await playOnWrist(wrist.host, pattern);
    setFailed(!ok);
    setTimeout(() => setPlaying((p) => (p === pattern ? null : p)), 1500);
  };

  return (
    <Screen>
      <BackButton fallback="/camera" />
      <Heading>Wristband</Heading>
      <Body>
        The wristband vibrates the same warnings Strider speaks. Wear it on the hotspot with the camera. Tap a pattern
        to feel it.
      </Body>

      <Card accessible accessibilityLabel={wrist ? `Wristband found at ${wrist.host}.` : state === 'searching' ? 'Looking for the wristband.' : 'Wristband not found.'}>
        <View style={styles.statusRow}>
          {state === 'searching' ? <ActivityIndicator color={colors.primary} /> : <View style={[styles.dot, !wrist && styles.dotBad]} />}
          <Text allowFontScaling style={styles.statusText}>
            {wrist ? `Wristband found (${wrist.host})` : state === 'searching' ? 'Looking for the wristband…' : 'Wristband not found'}
          </Text>
        </View>
        {!wrist && state === 'done' ? (
          <Body style={styles.help}>
            Turn it on and join this phone&apos;s hotspot (same as the camera). New wristbands make their own Wi-Fi,
            Strider-WRIST, with a setup page.
          </Body>
        ) : null}
        {failed ? <Body style={styles.help}>The wristband did not answer. Search again.</Body> : null}
      </Card>

      <View style={styles.list}>
        {WRIST_PATTERNS.map((p) => (
          <Pressable
            key={p.name}
            accessibilityRole="button"
            accessibilityLabel={`${p.title}. ${p.feel}.`}
            accessibilityHint={wrist ? 'Plays this pattern on the wristband.' : 'Find the wristband first.'}
            accessibilityState={{ disabled: !wrist }}
            disabled={!wrist}
            onPress={() => void feel(p.name)}
            style={({ pressed }) => [styles.row, playing === p.name && styles.rowPlaying, pressed && styles.pressed, !wrist && styles.disabled]}>
            <View style={styles.rowCopy}>
              <Text allowFontScaling style={styles.rowTitle}>
                {p.title}
              </Text>
              <Text allowFontScaling style={styles.rowFeel}>
                {p.feel}
              </Text>
            </View>
            <Text accessibilityElementsHidden style={styles.play}>
              {playing === p.name ? '•••' : '▶'}
            </Text>
          </Pressable>
        ))}
      </View>

      <ActionButton label="Search again" onPress={() => void search()} tone="outline" />
    </Screen>
  );
}

const styles = StyleSheet.create({
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  dot: { width: 14, height: 14, borderRadius: 7, backgroundColor: colors.primary },
  dotBad: { backgroundColor: colors.stop },
  statusText: { color: colors.text, fontSize: type.body, fontWeight: '800', flex: 1 },
  help: { marginTop: spacing.xs, fontSize: type.caption },
  list: { gap: spacing.xs },
  row: {
    minHeight: 68,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderRadius: 22,
    backgroundColor: colors.card,
  },
  rowPlaying: { backgroundColor: colors.raised },
  rowCopy: { flex: 1 },
  rowTitle: { color: colors.text, fontSize: 19, fontWeight: '800' },
  rowFeel: { color: colors.textSecondary, fontSize: type.caption },
  play: { color: colors.primary, fontSize: 20, fontWeight: '800' },
  pressed: { opacity: 0.78 },
  disabled: { opacity: 0.5 },
});
