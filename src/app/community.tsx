import { router } from 'expo-router';
import { useState } from 'react';
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from 'react-native';

import { ActionButton, Body, BottomTabs, Heading, Screen } from '@/components/strider-ui';
import { colors, radii, spacing, type } from '@/constants/strider-theme';
import {
  distanceShort,
  distanceSpoken,
  kindIcon,
  obstacleDetail,
  obstacleSpoken,
  obstacleTitle,
} from '@/lib/obstacle-map/format';
import { getCurrentLocation, type LoadState, obstacleMap, useFocusedLoad } from '@/lib/obstacle-map/hooks';
import { distanceM } from '@/lib/obstacle-map/rules';
import { SAVED_ROUTES } from '@/lib/obstacle-map/placeholder-routes';
import type { MappedObstacle } from '@/lib/obstacle-map/types';

type AlertList = 'nearby' | 'routes';

type Alert = {
  id: string;
  icon: string;
  title: string;
  detail: string;
  accessibilityLabel: string;
};

/** "Near me" covers about half a mile. */
const NEAR_RADIUS_M = 800;
/** How far off a saved route an obstacle can be and still count as on it. */
const ROUTE_CORRIDOR_M = 20;

const listNames: Record<AlertList, string> = { nearby: 'Near me', routes: 'My routes' };

function toAlert(o: MappedObstacle, nowMs: number, extraShort: string[], extraSpoken: string[]): Alert {
  return {
    id: o.id,
    icon: kindIcon(o.kind),
    title: obstacleTitle(o),
    detail: obstacleDetail(o, nowMs, extraShort),
    accessibilityLabel: obstacleSpoken(o, nowMs, extraSpoken),
  };
}

async function loadNearby(): Promise<LoadState<Alert[]>> {
  const here = await getCurrentLocation();
  if (!here) return { kind: 'no-location' };
  const obstacles = await obstacleMap.obstaclesNear(here.location, NEAR_RADIUS_M);
  const nowMs = Date.now();
  return {
    kind: 'ready',
    data: obstacles.map((o) => {
      // Without a street name, say how far away it is instead.
      const away = o.place ? [] : [distanceM(here.location, o.location)];
      return toAlert(
        o,
        nowMs,
        away.map((m) => `${distanceShort(m)} away`),
        away.map((m) => `${distanceSpoken(m)} away`),
      );
    }),
  };
}

async function loadRoutes(): Promise<LoadState<Alert[]>> {
  const perRoute = await Promise.all(
    SAVED_ROUTES.map(async (route) => ({
      route,
      hits: await obstacleMap.obstaclesAlongRoute(route.points, ROUTE_CORRIDOR_M),
    })),
  );
  // An obstacle on two routes is listed once, with both route names.
  const byId = new Map<string, { obstacle: MappedObstacle; routes: string[] }>();
  for (const { route, hits } of perRoute) {
    for (const { obstacle } of hits) {
      const entry = byId.get(obstacle.id) ?? { obstacle, routes: [] };
      entry.routes.push(route.name);
      byId.set(obstacle.id, entry);
    }
  }
  const nowMs = Date.now();
  return {
    kind: 'ready',
    data: [...byId.values()].map(({ obstacle, routes }) => {
      const names = routes.join(' and ');
      return toAlert(obstacle, nowMs, [names], [names]);
    }),
  };
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function summaryFor(list: AlertList, state: LoadState<Alert[]>) {
  const where = list === 'nearby' ? 'near you' : 'on your routes';
  const caption =
    list === 'nearby' ? 'Found by Strider cameras near your location' : 'On routes you have walked';
  switch (state.kind) {
    case 'loading':
      return { heading: 'Checking for alerts', caption, announcement: 'Still checking for alerts.' };
    case 'no-location':
      return {
        heading: 'Location is off',
        caption: 'Allow location for Strider to see alerts near you.',
        announcement: 'Location is off. Allow location for Strider to see alerts near you.',
      };
    case 'error':
      return {
        heading: 'Alerts unavailable',
        caption: 'Could not reach the community map. Check your connection.',
        announcement: 'Alerts unavailable. Could not reach the community map.',
      };
    case 'ready': {
      const n = state.data.length;
      const heading = n === 0 ? `No alerts ${where}` : `${plural(n, 'alert')} ${where}`;
      const announcement =
        n === 0 ? `No alerts ${where}.` : `${plural(n, 'alert')}. ${state.data.map((a) => a.accessibilityLabel).join(' ')}`;
      return { heading, caption, announcement };
    }
  }
}

export default function CommunityScreen() {
  const [list, setList] = useState<AlertList>('nearby');
  const { state } = useFocusedLoad(() => (list === 'nearby' ? loadNearby() : loadRoutes()), [list]);
  const current = summaryFor(list, state);
  const alerts = state.kind === 'ready' ? state.data : [];

  const selectList = (next: AlertList) => {
    if (next === list) return;
    setList(next);
    AccessibilityInfo.announceForAccessibility(listNames[next]);
  };

  return (
    <Screen bottomInset={20}>
      <View style={styles.titleBlock}>
        <Heading style={styles.heading}>Route Alerts</Heading>
        <Body>Alerts from Strider cameras</Body>
      </View>

      <View accessibilityRole="tablist" accessibilityLabel="Alert list" style={styles.segmented}>
        <ListTab label="Near me" selected={list === 'nearby'} onPress={() => selectList('nearby')} />
        <ListTab label="My routes" selected={list === 'routes'} onPress={() => selectList('routes')} />
      </View>

      <View style={styles.summaryCard}>
        <Heading style={styles.summaryHeading}>{current.heading}</Heading>
        <Body style={styles.summaryCaption}>{current.caption}</Body>
        <ActionButton
          label="Read alerts aloud"
          accessibilityHint="Reads the alerts in this list."
          icon={<SpeakerIcon />}
          onPress={() => AccessibilityInfo.announceForAccessibility(current.announcement)}
          style={styles.readButton}
        />
      </View>

      {alerts.map((alert) => (
        <View
          key={`${list}-${alert.id}`}
          accessible
          accessibilityLabel={alert.accessibilityLabel}
          style={styles.alertRow}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.iconBox}>
            <Text style={styles.alertIcon}>{alert.icon}</Text>
          </View>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={styles.alertCopy}>
            <Text allowFontScaling style={styles.alertTitle}>
              {alert.title}
            </Text>
            <Text allowFontScaling style={styles.alertDetail}>
              {alert.detail}
            </Text>
          </View>
        </View>
      ))}

      {__DEV__ ? (
        <ActionButton
          label="Report an obstacle (dev)"
          tone="outline"
          accessibilityHint="Developer tool. Files a manual report at your current location."
          onPress={() => router.push('/report-obstacle' as never)}
        />
      ) : null}

      <View style={styles.flexSpacer} />
      <BottomTabs selected="community" />
    </Screen>
  );
}

function SpeakerIcon() {
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.speaker}>
      <View style={styles.speakerBody} />
      <View style={styles.speakerWave} />
    </View>
  );
}

function ListTab({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      style={({ pressed }) => [styles.segment, selected && styles.segmentSelected, pressed && styles.pressed]}>
      {selected ? (
        <Text accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.check}>
          ✓
        </Text>
      ) : null}
      <Text allowFontScaling style={[styles.segmentLabel, selected && styles.segmentLabelSelected]}>
        {label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  titleBlock: { gap: 4, marginTop: spacing.sm },
  heading: { fontSize: type.display, lineHeight: 42, fontWeight: '800' },
  segmented: {
    minHeight: 72,
    flexDirection: 'row',
    alignItems: 'center',
    padding: 6,
    borderWidth: 2,
    borderColor: colors.primary,
    borderRadius: radii.pill,
    backgroundColor: colors.base,
  },
  segment: {
    flex: 1,
    minHeight: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.pill,
  },
  segmentSelected: { backgroundColor: colors.primary },
  check: { color: colors.base, fontSize: 20, lineHeight: 24, fontWeight: '800' },
  segmentLabel: { color: colors.text, fontSize: type.body, lineHeight: 24, fontWeight: '600' },
  segmentLabelSelected: { color: colors.base, fontWeight: '800' },
  pressed: { opacity: 0.78 },
  summaryCard: {
    gap: spacing.sm,
    padding: 18,
    backgroundColor: colors.card,
    borderColor: colors.primary,
    borderWidth: 2,
    borderRadius: radii.md,
  },
  summaryHeading: { fontSize: type.title, lineHeight: 34, fontWeight: '800' },
  summaryCaption: { fontSize: type.caption, lineHeight: 22 },
  readButton: { borderRadius: radii.pill, marginTop: 2 },
  speaker: { width: 26, height: 22, flexDirection: 'row', alignItems: 'center' },
  speakerBody: {
    width: 8,
    height: 10,
    backgroundColor: colors.base,
    borderTopLeftRadius: 2,
    borderBottomLeftRadius: 2,
  },
  speakerWave: {
    width: 10,
    height: 10,
    marginLeft: -2,
    borderTopWidth: 6,
    borderBottomWidth: 6,
    borderLeftWidth: 8,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: colors.base,
  },
  alertRow: {
    minHeight: 88,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 14,
    paddingHorizontal: 14,
    backgroundColor: colors.card,
    borderColor: colors.primary,
    borderWidth: 2,
    borderRadius: radii.md,
  },
  iconBox: {
    width: 48,
    height: 48,
    borderRadius: radii.sm,
    backgroundColor: colors.logoInner,
    alignItems: 'center',
    justifyContent: 'center',
  },
  alertIcon: { color: colors.primary, fontSize: 28, lineHeight: 32, fontWeight: '700' },
  alertCopy: { flex: 1, gap: 2 },
  alertTitle: { color: colors.text, fontSize: 20, lineHeight: 25, fontWeight: '800' },
  alertDetail: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 22 },
  flexSpacer: { flexGrow: 1, minHeight: spacing.xs },
});
