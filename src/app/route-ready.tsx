import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import * as Speech from 'expo-speech';
import { AccessibilityInfo, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ActionButton, BackButton } from '@/components/strider-ui';
import { colors, primaryGradient, radii, spacing, type } from '@/constants/strider-theme';
import { distanceShort, distanceSpoken, obstacleSpoken, shortPlace, statusPhrase } from '@/lib/obstacle-map/format';
import type { RouteObstacle } from '@/lib/obstacle-map/types';
import { setActiveRoute } from '@/lib/routing/active-route';
import { type PlanState, useRoutePlan } from '@/lib/routing/hooks';
import { layoutRoutes } from '@/lib/routing/route-drawing';
import type { PlannedRoute } from '@/lib/routing/types';

const STREET = '#0F2A2E';

type RouteItem = { n: number; title: string; detail: string; spoken: string };

function toItems(hits: RouteObstacle[], nowMs: number): RouteItem[] {
  return hits.map(({ obstacle, alongM }, i) => {
    const after = `after ${distanceShort(alongM)}`;
    return {
      n: i + 1,
      title: obstacle.label,
      detail: [obstacle.place ? shortPlace(obstacle.place) : undefined, after, statusPhrase(obstacle)]
        .filter(Boolean)
        .join(' · '),
      spoken: obstacleSpoken(obstacle, nowMs, [`after ${distanceSpoken(alongM)}`]),
    };
  });
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

function obstacleHeading(state: PlanState, items: RouteItem[]) {
  if (state.kind === 'loading') return 'Checking for alerts';
  if (state.kind !== 'ready') return 'Alerts unavailable';
  return items.length === 0 ? 'No alerts on this route' : `${plural(items.length, 'alert')} on this route`;
}

function minutes(route: PlannedRoute) {
  return Math.max(1, Math.round(route.durationS / 60));
}

/** "12 min · 0.6 mi · 9 crossings" for the screen. */
function summaryLine(route: PlannedRoute) {
  return `${minutes(route)} min · ${distanceShort(route.distanceM)} · ${plural(route.crossings.length, 'crossing')}`;
}

/** "12 minutes, 0.6 miles, 9 crossings, 5 with traffic lights" for speech. */
function summarySpoken(route: PlannedRoute) {
  const lights = route.crossings.filter((c) => c.kind === 'traffic-signals').length;
  return (
    `${plural(minutes(route), 'minute')}, ${distanceSpoken(route.distanceM)}, ${plural(route.crossings.length, 'crossing')}` +
    (lights ? `, ${lights} with traffic lights` : '')
  );
}

/** What to show while there is no route yet. */
function waitingLine(state: PlanState) {
  if (state.kind === 'loading') return `${state.step}…`;
  if (state.kind === 'no-location') return 'Turn on location to plan from where you are.';
  if (state.kind === 'not-found' || state.kind === 'error') return state.message;
  return '';
}

function firstParam(value: string | string[] | undefined, fallback: string) {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw ? raw : fallback;
}

export default function RouteReadyScreen() {
  const params = useLocalSearchParams<{ mode?: string | string[]; destination?: string | string[]; lat?: string | string[]; lng?: string | string[] }>();
  const mode = firstParam(params.mode, 'general');
  const destination = firstParam(params.destination, 'Home to Class');

  // Walking routes scored by the community map's obstacles, best first (src/lib/routing).
  // A place picked from the search results comes with its position.
  const lat = Number(firstParam(params.lat, ''));
  const lng = Number(firstParam(params.lng, ''));
  const picked = params.lat && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;
  const state = useRoutePlan(destination, picked);
  const routes = state.kind === 'ready' ? state.plan.routes : [];
  const [chosenId, setChosenId] = useState<string | null>(null);
  const route = routes.find((r) => r.id === chosenId) ?? routes[0] ?? null;
  // "12 min ago" is relative to when the plan was made, so it stays steady between renders.
  const obstacles = route && state.kind === 'ready' ? toItems(route.obstacles, state.plannedAtMs) : [];
  const heading = obstacleHeading(state, obstacles);
  const summary = route ? summaryLine(route) : waitingLine(state);

  const announcement = route
    ? `${destination}. ${summarySpoken(route)}. ${route.labels.join(', ')}. ${heading}. ` +
      obstacles.map((o) => o.spoken).join(' ')
    : `${destination}. ${summary}`;

  const startSession = () => {
    if (route) setActiveRoute(destination, route);
    router.push({ pathname: '/session', params: { mode, destination } } as never);
  };

  return (
    <View style={styles.root}>
      <RouteMap routes={routes} chosen={route} />

      <SafeAreaView edges={['top']} pointerEvents="box-none" style={styles.backBar}>
        <BackButton fallback="/navigate" />
        <View accessible accessibilityLabel="Preview, not live" style={styles.mapTag}>
          <Text allowFontScaling style={styles.mapTagText}>
            Preview, not live
          </Text>
        </View>
      </SafeAreaView>

      <SafeAreaView edges={['bottom']} style={styles.sheet}>
        {/* Everything above the button scrolls; Start session stays pinned below it. */}
        <ScrollView style={styles.sheetScroll} contentContainerStyle={styles.sheetContent}>
          <View style={styles.titleRow}>
            <View style={styles.titleBlock}>
              <Text accessibilityRole="header" allowFontScaling style={styles.heading}>
                {destination}
              </Text>
              <Text allowFontScaling style={styles.summary}>
                {summary}
              </Text>
              <Text allowFontScaling style={styles.alertCount}>
                {heading}
              </Text>
            </View>
          </View>

          {routes.length > 1 ? (
            <View accessibilityRole="radiogroup" accessibilityLabel="Route choices" style={styles.choices}>
              {routes.map((r, i) => {
                const selected = r.id === route?.id;
                const obstacleText = r.obstacles.length ? plural(r.obstacles.length, 'alert') : 'no alerts';
                return (
                  <Pressable
                    key={r.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: selected }}
                    accessibilityLabel={`Route ${i + 1}. ${summarySpoken(r)}, ${obstacleText}. ${r.labels.join(', ')}.`}
                    onPress={() => {
                      setChosenId(r.id);
                      AccessibilityInfo.announceForAccessibility(`Route ${i + 1} selected`);
                    }}
                    style={({ pressed }) => [styles.choice, selected && styles.choiceSelected, pressed && styles.pressed]}>
                    <View style={[styles.choiceSwatch, { backgroundColor: ROUTE_COLORS[i % ROUTE_COLORS.length] }]} />
                    <View style={styles.choiceCopy}>
                      <Text allowFontScaling style={[styles.choiceTitle, selected && styles.choiceTitleSelected]}>
                        {`Route ${i + 1} · ${minutes(r)} min · ${obstacleText}`}
                      </Text>
                      <Text allowFontScaling style={[styles.choiceDetail, selected && styles.choiceTitleSelected]}>
                        {r.labels.join(' · ')}
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : null}

          <View style={styles.list}>
            {obstacles.map((item) => (
              <View key={item.n} accessible accessibilityLabel={`Alert ${item.n}. ${item.spoken}`} style={styles.alertRow}>
                <View style={styles.cardBadge}>
                  <Text allowFontScaling style={styles.cardBadgeText}>
                    {item.n}
                  </Text>
                </View>
                <View style={styles.obstacleCopy}>
                  <Text allowFontScaling style={styles.obstacleTitle}>
                    {item.title}
                  </Text>
                  <Text allowFontScaling style={styles.obstacleDetail}>
                    {item.detail}
                  </Text>
                </View>
              </View>
            ))}
          </View>
        </ScrollView>

        <View style={styles.footer}>
          <ActionButton
            label="Read route"
            tone="outline"
            accessibilityHint="Reads the route summary and alerts aloud."
            onPress={() => Speech.speak(announcement, { rate: 1.0 })}
          />
          <ActionButton
            label="Start session"
            icon={
              <Text accessibilityElementsHidden allowFontScaling style={styles.playIcon}>
                ▶
              </Text>
            }
            onPress={startSession}
          />
        </View>
      </SafeAreaView>
    </View>
  );
}

/** The sheet covers the bottom of the map (top 36% vs map 42%), and the Back button its top. */
const VISIBLE = 36 / 42;
const MAP_TOP = 96;

/** Route colours on the map, in the order the routes are listed (best first). */
const ROUTE_COLORS = [colors.primary, colors.cyan, '#B4A0FF'];

/** The planned routes drawn to scale (north up): the chosen one bright with its numbered
 * alerts, the others dimmed. Decorative: the list below says everything in words. */
function RouteMap({ routes, chosen }: { routes: PlannedRoute[]; chosen: PlannedRoute | null }) {
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const layout = size && routes.length ? layoutRoutes(routes.map((r) => r.points), size.w, size.h, 28) : null;
  const ordered = chosen ? [...routes.filter((r) => r !== chosen), chosen] : routes;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height * VISIBLE - MAP_TOP })}
      style={styles.map}>
      {[12, 30, 48, 66, 84].map((left) => (
        <View key={`v-${left}`} style={[styles.streetV, { left: `${left}%` }]} />
      ))}
      {[16, 40, 64].map((top) => (
        <View key={`h-${top}`} style={[styles.streetH, { top: `${top}%` }]} />
      ))}
      <View style={styles.drawing}>
      {layout
        ? ordered.map((r) => {
            const color = ROUTE_COLORS[routes.indexOf(r) % ROUTE_COLORS.length];
            const isChosen = r === chosen;
            return layout.segments(r.points).map((seg, i) => (
              <View
                key={`${r.id}-${i}`}
                style={[
                  styles.segment,
                  {
                    left: seg.left,
                    top: seg.top - (isChosen ? 4 : 2.5),
                    width: seg.length + (isChosen ? 6 : 4),
                    height: isChosen ? 8 : 5,
                    backgroundColor: color,
                    opacity: isChosen ? 1 : 0.45,
                    transform: [{ rotate: `${seg.angleDeg}deg` }],
                  },
                ]}
              />
            ));
          })
        : null}
      {layout && chosen ? (
        <>
          <MapDot at={layout.project(chosen.points[0])} style={styles.startDot} />
          <MapDot at={layout.project(chosen.points[chosen.points.length - 1])} style={styles.endDot} />
          {chosen.obstacles.map((o, i) => {
            const p = layout.project(o.obstacle.location);
            return (
              <View key={o.obstacle.id} style={[styles.mapBadge, { left: p.x - 18, top: p.y - 18 }]}>
                <Text style={styles.mapBadgeText}>{i + 1}</Text>
              </View>
            );
          })}
        </>
      ) : null}
      </View>
    </View>
  );
}

function MapDot({ at, style }: { at: { x: number; y: number }; style: object }) {
  return <View style={[style, { left: at.x - 12, top: at.y - 12 }]} />;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.base },
  map: { position: 'absolute', top: 0, left: 0, right: 0, height: '42%', backgroundColor: '#081A1E', overflow: 'hidden' },
  streetV: { position: 'absolute', top: 0, bottom: 0, width: 10, backgroundColor: STREET },
  streetH: { position: 'absolute', left: 0, right: 0, height: 10, backgroundColor: STREET },
  drawing: { position: 'absolute', left: 0, right: 0, top: MAP_TOP, bottom: 0 },
  segment: { position: 'absolute', borderRadius: 4 },
  startDot: { position: 'absolute', width: 24, height: 24, borderRadius: 12, borderWidth: 5, borderColor: colors.primary, backgroundColor: colors.text },
  endDot: { position: 'absolute', width: 24, height: 24, borderRadius: 12, backgroundColor: colors.stop, borderWidth: 3, borderColor: colors.base },
  mapBadge: {
    position: 'absolute',
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.pause,
    borderWidth: 3,
    borderColor: colors.base,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapBadgeText: { color: colors.pauseInk, fontSize: 17, fontWeight: '800' },
  backBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 4,
    paddingHorizontal: spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },
  mapTag: { marginTop: spacing.sm, backgroundColor: colors.base, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 7 },
  mapTagText: { color: colors.text, fontSize: 14, fontWeight: '800' },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    top: '36%',
    backgroundColor: '#0A1C20',
    borderTopLeftRadius: radii.lg,
    borderTopRightRadius: radii.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    zIndex: 2,
    boxShadow: '0 -10px 30px rgba(0,0,0,0.35)',
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.md },
  titleBlock: { flex: 1, gap: 4 },
  heading: { color: colors.text, fontSize: type.title, lineHeight: 34, fontWeight: '800' },
  summary: { color: colors.textSecondary, fontSize: type.body, lineHeight: 24 },
  alertCount: { color: colors.text, fontSize: type.body, lineHeight: 24, fontWeight: '800' },
  choices: { gap: spacing.xs, marginBottom: spacing.md },
  choice: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    borderRadius: radii.md,
    backgroundColor: colors.card,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  choiceSelected: { backgroundColor: colors.primary, backgroundImage: primaryGradient },
  choiceSwatch: { width: 14, height: 40, borderRadius: 7, borderWidth: 2, borderColor: colors.base },
  choiceCopy: { flex: 1 },
  choiceTitle: { color: colors.text, fontSize: type.body, fontWeight: '800' },
  choiceTitleSelected: { color: colors.ink },
  choiceDetail: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 20 },
  pressed: { opacity: 0.75 },
  sheetScroll: { flex: 1 },
  sheetContent: { paddingBottom: spacing.md },
  list: { gap: spacing.xs },
  alertRow: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    backgroundColor: colors.card,
    borderRadius: 20,
    paddingVertical: spacing.xs,
    paddingLeft: spacing.sm,
    paddingRight: spacing.md,
  },
  cardBadge: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: colors.pause,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  cardBadgeText: { color: colors.pauseInk, fontSize: 19, fontWeight: '800' },
  obstacleCopy: { flex: 1 },
  obstacleTitle: { color: colors.text, fontSize: 19, lineHeight: 24, fontWeight: '800' },
  obstacleDetail: { color: colors.textSecondary, fontSize: type.caption, lineHeight: 22 },
  footer: { gap: spacing.sm, paddingTop: spacing.sm, paddingBottom: spacing.sm },
  playIcon: { color: colors.ink, fontSize: 22, fontWeight: '800' },
});
