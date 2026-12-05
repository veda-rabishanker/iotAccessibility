// Developer screen: file a manual obstacle report at your current location, and answer
// "Is it still there?" for obstacles right here. Lets the whole loop (report on phone A,
// see it on phone B) be tested without the collar camera.

import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { ActionButton, BackButton, Body, Card, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import { kindName, obstacleTitle, statusPhrase } from '@/lib/obstacle-map/format';
import { getCurrentLocation, obstacleMap, streetNameAt } from '@/lib/obstacle-map/hooks';
import { getDeviceId, usingFakeObstacleMap } from '@/lib/obstacle-map/index';
import {
  type MappedObstacle,
  OBSTACLE_KINDS,
  type ObstacleKind,
  RejectedSightingError,
} from '@/lib/obstacle-map/types';

const DEFAULT_LABEL: Record<ObstacleKind, string> = {
  overhead: 'Low branch',
  pole: 'Pole',
  barrier: 'Cones',
  construction: 'Sidewalk closed',
  'blocked-sidewalk': 'Scooter on sidewalk',
  surface: 'Broken curb',
  other: 'Obstacle',
};

/** Obstacles this close count as "here" for the still-there buttons. */
const HERE_RADIUS_M = 40;

const REJECT_TEXT: Record<RejectedSightingError['reason'], string> = {
  accuracy: 'GPS is not precise enough here (needs 30 m or better). Try again outside.',
  confidence: 'Report confidence too low.',
  time: 'Phone clock looks wrong.',
  invalid: 'Report was not valid.',
};

function say(message: string) {
  AccessibilityInfo.announceForAccessibility(message);
}

export default function ReportObstacleScreen() {
  const [kind, setKind] = useState<ObstacleKind>('overhead');
  const [label, setLabel] = useState(DEFAULT_LABEL.overhead);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string>();
  const [here, setHere] = useState<MappedObstacle[]>([]);

  const finish = (text: string) => {
    setMessage(text);
    say(text);
  };

  const refreshHere = async () => {
    const fix = await getCurrentLocation();
    if (fix) setHere(await obstacleMap.obstaclesNear(fix.location, HERE_RADIUS_M));
  };

  const report = async () => {
    setBusy(true);
    try {
      const fix = await getCurrentLocation();
      if (!fix) return finish('Location is off. Allow location to report an obstacle.');
      const [deviceId, place] = await Promise.all([getDeviceId(), streetNameAt(fix.location)]);
      const { merged } = await obstacleMap.reportSighting({
        kind,
        label: label.trim() || DEFAULT_LABEL[kind],
        location: fix.location,
        accuracyM: fix.accuracyM,
        confidence: 1,
        seenAt: new Date().toISOString(),
        deviceId,
        source: 'manual',
        ...(place ? { place } : {}),
      });
      finish(merged ? 'Reported. Added to an obstacle already on the map.' : 'Reported. New obstacle on the map.');
      await refreshHere();
    } catch (e) {
      finish(e instanceof RejectedSightingError ? REJECT_TEXT[e.reason] : `Report failed: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const answer = async (o: MappedObstacle, stillThere: boolean) => {
    try {
      await obstacleMap.confirm(o.id, stillThere, await getDeviceId());
      finish(stillThere ? `Thanks. ${o.label} marked still there.` : `Thanks. ${o.label} marked gone.`);
      await refreshHere();
    } catch (e) {
      finish(`Could not send: ${(e as Error).message}`);
    }
  };

  return (
    <Screen>
      <BackButton fallback="/community" />
      <View style={styles.titleBlock}>
        <Heading>Report an obstacle</Heading>
        <Body>
          Developer tool. Files a manual report at your current location
          {usingFakeObstacleMap ? ' (fake map: only this phone sees it).' : '.'}
        </Body>
      </View>

      <View accessibilityRole="radiogroup" accessibilityLabel="Obstacle kind" style={styles.kinds}>
        {OBSTACLE_KINDS.map((k) => {
          const selected = k === kind;
          return (
            <Pressable
              key={k}
              accessibilityRole="radio"
              accessibilityLabel={kindName(k)}
              accessibilityState={{ selected }}
              onPress={() => {
                setKind(k);
                setLabel(DEFAULT_LABEL[k]);
              }}
              style={({ pressed }) => [styles.kind, selected && styles.kindSelected, pressed && styles.pressed]}>
              <Text allowFontScaling style={[styles.kindText, selected && styles.kindTextSelected]}>
                {kindName(k)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View style={styles.field}>
        <Text allowFontScaling style={styles.fieldLabel} nativeID="obstacle-label">
          What is it?
        </Text>
        <TextInput
          accessibilityLabel="What is it?"
          accessibilityLabelledBy="obstacle-label"
          value={label}
          onChangeText={setLabel}
          maxLength={80}
          placeholder={DEFAULT_LABEL[kind]}
          placeholderTextColor={colors.textSecondary}
          style={styles.input}
        />
      </View>

      <ActionButton label={busy ? 'Reporting…' : 'Report here'} disabled={busy} onPress={report} />

      {message ? (
        <Card accessible accessibilityLabel={message}>
          <Body>{message}</Body>
        </Card>
      ) : null}

      <ActionButton
        label="Show obstacles right here"
        tone="outline"
        accessibilityHint={`Lists obstacles within ${HERE_RADIUS_M} metres so you can say if they are still there.`}
        onPress={refreshHere}
      />

      {here.map((o) => (
        <Card key={o.id} style={styles.hereCard}>
          <Text allowFontScaling style={styles.hereTitle}>
            {obstacleTitle(o)}
          </Text>
          <Body style={styles.hereDetail}>
            {`${statusPhrase(o)} · ${o.sightings} sightings · ${o.reporters} reporters`}
          </Body>
          <View style={styles.hereButtons}>
            <ActionButton label="Still there" onPress={() => answer(o, true)} style={styles.hereButton} />
            <ActionButton label="Gone" tone="outline" onPress={() => answer(o, false)} style={styles.hereButton} />
          </View>
        </Card>
      ))}
    </Screen>
  );
}

const styles = StyleSheet.create({
  titleBlock: { gap: 4 },
  kinds: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  kind: {
    minHeight: 48,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderRadius: radii.pill,
    borderWidth: 2,
    borderColor: colors.primary,
  },
  kindSelected: { backgroundColor: colors.primary },
  kindText: { color: colors.text, fontSize: type.caption, fontWeight: '700' },
  kindTextSelected: { color: colors.base },
  pressed: { opacity: 0.78 },
  field: { gap: spacing.xs },
  fieldLabel: { color: colors.text, fontSize: type.body, fontWeight: '700' },
  input: {
    letterSpacing: 0,
    minHeight: 56,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: type.body,
    backgroundColor: colors.card,
    borderColor: colors.divider,
    borderWidth: 2,
    borderRadius: radii.md,
  },
  hereCard: { gap: spacing.xs },
  hereTitle: { color: colors.text, fontSize: 20, fontWeight: '800' },
  hereDetail: { fontSize: type.caption },
  hereButtons: { flexDirection: 'row', gap: spacing.sm },
  hereButton: { flex: 1, minHeight: 56 },
});
