import { Share, StyleSheet, Text } from 'react-native';

import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, spacing, type } from '@/constants/strider-theme';
import { useVeer, type VeerPhase } from '@/hooks/use-veer';

const PHASE_TEXT: Record<VeerPhase, string> = {
  idle: 'Not running',
  settling: 'Put the phone in your pocket, face across the street and stand still…',
  locking: 'Walking without stopping: locking your direction…',
  holding: 'Direction locked. Walk across.',
  veering: 'Off course',
};

function signed(deg: number): string {
  const rounded = Math.round(deg);
  return `${rounded > 0 ? '+' : ''}${rounded}°`;
}

/**
 * Veer detection test screen. Runs the same detection the crossing session will use, shows
 * the numbers for checking a test walk, and shares the readings so they can be scored.
 */
export default function VeerTestScreen() {
  const veer = useVeer();
  const running = veer.phase !== 'idle';

  const shareLog = async () => {
    const { rows, gyro, accel } = veer.getLog();
    if (rows.length === 0) return;
    // gyro: [t s, x, y, z] rad/s; accel: [t s, x, y, z] g; both 25 Hz, t since Start.
    await Share.share({
      title: 'Strider veer test log',
      message: JSON.stringify({ kind: 'strider-veer-log', version: 2, rows, gyro, accel }),
    });
  };

  const status =
    veer.phase === 'veering' && veer.lastCue ? `Veering ${veer.lastCue.side}` : PHASE_TEXT[veer.phase];

  return (
    <Screen>
      <BackButton fallback="/home" />
      <Heading>Veer test</Heading>
      <Body style={styles.note}>
        Tells you when you drift off your direction while crossing. Phone in your trouser pocket. One buzz means
        your direction is locked. Veering left: one long buzz. Veering right: two short buzzes. Keep using your cane.
      </Body>

      {veer.available === false ? (
        <Card>
          <Body>This phone has no motion sensors that Strider can read.</Body>
        </Card>
      ) : null}
      {veer.error ? (
        <Card>
          <Body>{veer.error}</Body>
        </Card>
      ) : null}

      <ActionButton
        label={running ? 'Stop' : 'Start crossing'}
        accessibilityHint={
          running ? 'Stops veer detection' : 'Pocket the phone, face the crossing and stand still until it says Direction locked'
        }
        disabled={veer.available === false}
        onPress={running ? veer.stop : veer.start}
        tone={running ? 'stop' : 'primary'}
        style={styles.button}
      />

      <Text accessibilityRole="text" accessibilityLiveRegion="polite" allowFontScaling style={styles.status}>
        {status}
      </Text>

      <Card style={styles.numbers}>
        <Text allowFontScaling style={styles.number}>
          Off course: {veer.offset === null ? '—' : signed(veer.offset)}
        </Text>
        <Text allowFontScaling style={styles.caption}>
          Smoothed over two strides. A cue fires past 12° for 1 second. Plus is right.
        </Text>
        <Text allowFontScaling style={styles.number}>
          Turned since Start: {signed(veer.heading)}
        </Text>
        <Text allowFontScaling style={styles.caption}>
          Raw, includes the twist of each step. Turn check: turn right 90° and this should read about +90°.
        </Text>
      </Card>

      <Card>
        <Text allowFontScaling style={styles.listTitle}>
          Test walks (with a helper)
        </Text>
        <Body style={styles.note}>
          1. Turn check: stand, press Start, wait for the buzz, turn right 90°. Expect about +90°.{'\n'}
          2. Straight ×3: walk a straight hallway or sidewalk for 15 seconds. Expect no cue.{'\n'}
          3. Drift left ×2 and right ×2: slowly curve about 25°. Expect the matching cue within about 3 seconds.{'\n'}
          After each walk, press Stop, then Share log.
        </Body>
      </Card>

      <ActionButton
        label="Share log"
        accessibilityHint="Shares the last run's readings so they can be checked"
        disabled={running}
        onPress={shareLog}
        tone="outline"
        style={styles.button}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  note: { fontSize: type.caption, lineHeight: 22 },
  status: { color: colors.primary, fontSize: type.body, fontWeight: '800' },
  numbers: { gap: spacing.xs },
  number: { color: colors.text, fontSize: type.body, fontWeight: '700' },
  caption: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 20 },
  listTitle: { color: colors.text, fontSize: type.body, fontWeight: '800', marginBottom: spacing.xs },
  button: { minHeight: 56 },
});
