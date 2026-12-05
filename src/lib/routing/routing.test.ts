// Run with:
//   node --experimental-strip-types --import ./src/lib/obstacle-map/test-resolve.mjs --test src/lib/routing/routing.test.ts
/// <reference types="node" />
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { FakeObstacleMap } from '../obstacle-map/fake';
import { HOME_TO_CLASS } from '../obstacle-map/placeholder-routes';
import { distanceM, routeLengthM } from '../obstacle-map/rules';
import type { LatLng } from '../obstacle-map/types';
import {
  ARM_RADIUS_M,
  avoidAreas,
  crossingAheadSpoken,
  nearestCrossing,
  crossingKind,
  crossingsFromEdges,
  decodePolyline,
  distinctRoutes,
  rankAndLabel,
  sameRoute,
  withCrossingKinds,
} from './plan';
import { planRoutes } from './planner';
import { parseOverpass, parseValhalla, parseValhallaEdges, valhallaAttributesRequest, valhallaRequest } from './services';
import type { CrossingNode, PlannedRoute, RawRoute, RouteEdge, RoutingDeps } from './types';

const T0 = Date.parse('2026-12-01T15:00:00Z');
const START = HOME_TO_CLASS.points[0];
const END = HOME_TO_CLASS.points[HOME_TO_CLASS.points.length - 1];

/** Shift a route sideways (east) by `metres`, keeping its ends. */
function detour(points: LatLng[], metres: number): LatLng[] {
  const dLng = metres / (111_320 * Math.cos((points[0].lat * Math.PI) / 180));
  return [points[0], ...points.slice(0, -1).map((p) => ({ lat: p.lat, lng: p.lng + dLng })), points[points.length - 1]];
}

/** The other way round the block: a short jog south, west along the start street, then
 * north. Far from the seeded obstacles (on the north leg and the west leg of Home to Class)
 * and ~70 m longer. */
const OTHER_WAY: LatLng[] = [
  START,
  { lat: START.lat - 0.0003, lng: START.lng },
  { lat: START.lat - 0.0003, lng: END.lng },
  END,
];

function raw(points: LatLng[]): RawRoute {
  return { points, distanceM: Math.round(routeLengthM(points)), durationS: Math.round(routeLengthM(points) / 1.3) };
}

describe('polyline', () => {
  test("decodes Google's published example (precision 5)", () => {
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@', 5);
    assert.deepEqual(pts, [
      { lat: 38.5, lng: -120.2 },
      { lat: 40.7, lng: -120.95 },
      { lat: 43.252, lng: -126.453 },
    ]);
  });
});

describe('crossings', () => {
  test('crossing kinds from OpenStreetMap tags', () => {
    assert.equal(crossingKind({ crossing: 'traffic_signals' }), 'traffic-signals');
    assert.equal(crossingKind({ crossing: 'marked' }), 'marked');
    assert.equal(crossingKind({ crossing: 'zebra' }), 'marked');
    assert.equal(crossingKind({ 'crossing:markings': 'zebra' }), 'marked');
    assert.equal(crossingKind({ crossing: 'unmarked' }), 'unmarked');
    assert.equal(crossingKind({ crossing: 'uncontrolled' }), 'marked');
    assert.equal(crossingKind({}), 'unknown');
  });

  // A route north 300 m: points every 10 m, so point i is 10*i m along.
  const north = (m: number) => ({ lat: START.lat + m / 111_320, lng: START.lng });
  const line = Array.from({ length: 31 }, (_, i) => north(10 * i));

  test('touching crosswalk edges join into one crossing; footway between splits them', () => {
    const edges: RouteEdge[] = [
      { use: 'footway', begin: 0, end: 5 },
      { use: 'pedestrian_crossing', begin: 5, end: 6 }, // kerb to island
      { use: 'pedestrian_crossing', begin: 6, end: 7 }, // island to kerb
      { use: 'footway', begin: 7, end: 20 },
      { use: 'pedestrian_crossing', begin: 20, end: 22 },
      { use: 'footway', begin: 22, end: 30 },
    ];
    const crossings = crossingsFromEdges(line, edges);
    assert.deepEqual(crossings.map((c) => [Math.round(c.alongM), Math.round(c.lengthM)]), [[50, 20], [200, 20]]);
    const b = crossings[0].bearingDeg;
    assert.ok(b < 0.5 || b > 359.5, `bearing ${b}`); // heading north
    assert.equal(crossings[0].kind, 'unknown');
  });

  test('traffic lights near a crossing fill in its kind; far nodes do not', () => {
    const [c] = crossingsFromEdges(line, [{ use: 'pedestrian_crossing', begin: 5, end: 7 }]);
    const near: CrossingNode = { id: 1, location: north(52), kind: 'traffic-signals' };
    const far: CrossingNode = { id: 2, location: north(150), kind: 'marked' };
    assert.equal(withCrossingKinds([c], [far])[0].kind, 'unknown');
    assert.equal(withCrossingKinds([c], [far, near])[0].kind, 'traffic-signals');
  });
});

describe('route comparison', () => {
  test('a near-copy is the same route; a parallel street 60 m away is not', () => {
    const r = HOME_TO_CLASS.points;
    assert.ok(sameRoute(r, detour(r, 5)));
    assert.ok(!sameRoute(r, detour(r, 60)));
    assert.equal(distinctRoutes([raw(r), raw(detour(r, 5)), raw(detour(r, 60))]).length, 2);
  });

  test('avoid areas are ~24 m closed squares around each obstacle', () => {
    const [ring] = avoidAreas([{ location: START } as never]);
    assert.equal(ring.length, 5);
    assert.deepEqual(ring[0], ring[4]);
    assert.ok(Math.abs(distanceM(ring[0], ring[1]) - 24) < 0.5);
    assert.ok(Math.abs(distanceM(ring[1], ring[2]) - 24) < 0.5);
  });

  test('labels: recommended, no obstacles, shortest, goes around', () => {
    const base = { points: [], durationS: 0, crossings: [], labels: [] as string[], avoidsObstacles: false };
    const routes = rankAndLabel([
      { ...base, id: 'short', distanceM: 900, obstacles: [{}, {}] as never, scoreM: 1300 },
      { ...base, id: 'clean', distanceM: 1000, obstacles: [], scoreM: 1000, avoidsObstacles: true },
    ] as PlannedRoute[]);
    assert.deepEqual(routes.map((r) => r.id), ['clean', 'short']);
    assert.deepEqual(routes[0].labels, ['Recommended', 'No reported obstacles', 'Goes around reported obstacles']);
    assert.deepEqual(routes[1].labels, ['Shortest']);
  });
});

describe('services', () => {
  test('Valhalla request: pedestrian, lon/lat order, avoid polygons only when given', () => {
    const plain = valhallaRequest(START, END, { alternates: 2, avoid: [] });
    assert.equal(plain.costing, 'pedestrian');
    assert.deepEqual(plain.locations[0], { lat: START.lat, lon: START.lng });
    assert.equal(plain.alternates, 2);
    assert.ok(!('exclude_polygons' in plain));
    const around = valhallaRequest(START, END, { alternates: 0, avoid: avoidAreas([{ location: START } as never]) });
    assert.ok(!('alternates' in around));
    const first = (around as { exclude_polygons: number[][][] }).exclude_polygons[0][0];
    assert.ok(Math.abs(first[0] - START.lng) < 0.001 && Math.abs(first[1] - START.lat) < 0.001); // [lon, lat]
  });

  test('Valhalla response: main trip plus alternates, km to m, s', () => {
    const shape = '_p~iF~ps|U_ulLnnqC'; // precision-5 text decoded at 6: just checks plumbing
    const routes = parseValhalla({
      trip: { summary: { length: 0.99, time: 740 }, legs: [{ shape }] },
      alternates: [{ trip: { summary: { length: 1.2, time: 900 }, legs: [{ shape }] } }],
    });
    assert.deepEqual(routes.map((r) => [r.distanceM, r.durationS, r.points.length]), [[990, 740, 2], [1200, 900, 2]]);
  });

  test('Valhalla edge request and response: route shape in, crosswalk stretches out', () => {
    const req = valhallaAttributesRequest([START, END]);
    assert.deepEqual(req.shape[0], { lat: START.lat, lon: START.lng });
    assert.equal(req.shape_match, 'walk_or_snap');
    const edges = parseValhallaEdges({
      edges: [
        { use: 'footway', begin_shape_index: 0, end_shape_index: 4 },
        { use: 'pedestrian_crossing', begin_shape_index: 4, end_shape_index: 5 },
        { use: 'footway' }, // no indices: dropped
      ],
    });
    assert.deepEqual(edges, [
      { use: 'footway', begin: 0, end: 4 },
      { use: 'pedestrian_crossing', begin: 4, end: 5 },
    ]);
  });

  test('Overpass response: crossing nodes with kinds', () => {
    const nodes = parseOverpass({
      elements: [
        { id: 7, lat: 30.28, lon: -97.74, tags: { highway: 'crossing', crossing: 'traffic_signals' } },
        { id: 8, lat: 30.29, lon: -97.75 },
      ],
    });
    assert.deepEqual(nodes, [
      { id: 7, location: { lat: 30.28, lng: -97.74 }, kind: 'traffic-signals' },
      { id: 8, location: { lat: 30.29, lng: -97.75 }, kind: 'unknown' },
    ]);
  });
});

describe('planner', () => {
  const map = new FakeObstacleMap({ now: () => T0 }); // seeded: 3 obstacles along Home to Class

  function deps(
    routes: RawRoute[][],
    edges: RouteEdge[] | Error = [],
    nodes?: CrossingNode[] | Error,
  ): RoutingDeps & { calls: { alternates: number; avoid: LatLng[][] }[] } {
    const calls: { alternates: number; avoid: LatLng[][] }[] = [];
    let n = 0;
    const d: RoutingDeps & { calls: typeof calls } = {
      calls,
      fetchRoutes: async (_from, _to, options) => {
        calls.push(options);
        return routes[n++] ?? [];
      },
      fetchRouteEdges: async () => {
        if (edges instanceof Error) throw edges;
        return edges;
      },
      obstaclesAlongRoute: (route, corridorM) => map.obstaclesAlongRoute(route, corridorM),
    };
    if (nodes) {
      d.fetchCrossingNodes = async () => {
        if (nodes instanceof Error) throw nodes;
        return nodes;
      };
    }
    return d;
  }

  test('a longer route with no obstacles beats a shorter one past three', async () => {
    const d = deps([[raw(HOME_TO_CLASS.points), raw(OTHER_WAY)]]);
    const plan = await planRoutes(START, END, d);
    assert.equal(plan.routes.length, 2);
    const [best, other] = plan.routes;
    assert.equal(best.obstacles.length, 0);
    assert.ok(best.labels.includes('Recommended') && best.labels.includes('No reported obstacles'));
    assert.equal(other.obstacles.length, 3);
    assert.ok(other.labels.includes('Shortest'));
    assert.equal(d.calls.length, 1); // a clean route existed: no detour request
  });

  test('when every route has obstacles, it asks the router to go around them', async () => {
    const around = raw(OTHER_WAY);
    const d = deps([[raw(HOME_TO_CLASS.points)], [around]]);
    const plan = await planRoutes(START, END, d);
    assert.equal(d.calls.length, 2);
    assert.equal(d.calls[1].avoid.length, 3); // one square per obstacle on the best route
    assert.equal(plan.routes[0].avoidsObstacles, true);
    assert.equal(plan.routes[0].obstacles.length, 0);
  });

  test('crossings come from the route edges; traffic lights are added when available', async () => {
    const edges: RouteEdge[] = [{ use: 'pedestrian_crossing', begin: 0, end: 1 }];
    const lights: CrossingNode[] = [{ id: 9, location: START, kind: 'traffic-signals' }];
    const plan = await planRoutes(START, END, deps([[raw(HOME_TO_CLASS.points)], []], edges, lights));
    assert.equal(plan.routes[0].crossings.length, 1);
    assert.equal(plan.routes[0].crossings[0].kind, 'traffic-signals');
  });

  test('busy OpenStreetMap servers: crossings stay, kind unknown; router failure: routes stay', async () => {
    const edges: RouteEdge[] = [{ use: 'pedestrian_crossing', begin: 0, end: 1 }];
    const busy = await planRoutes(START, END, deps([[raw(HOME_TO_CLASS.points)], []], edges, new Error('Overpass busy')));
    assert.equal(busy.routes[0].crossings[0].kind, 'unknown');
    assert.equal(busy.crossingsError, undefined);
    const failed = await planRoutes(START, END, deps([[raw(HOME_TO_CLASS.points)], []], new Error('router down')));
    assert.equal(failed.routes.length, 1);
    assert.equal(failed.routes[0].crossings.length, 0);
    assert.equal(failed.crossingsError, 'router down');
  });

  test('no walking route found gives an empty plan', async () => {
    const plan = await planRoutes(START, END, deps([[]]));
    assert.deepEqual(plan.routes, []);
  });
});

describe('arming', () => {
  const north = (m: number) => ({ lat: START.lat + m / 111_320, lng: START.lng });
  const line = Array.from({ length: 31 }, (_, i) => north(10 * i));
  const crossings = crossingsFromEdges(line, [
    { use: 'pedestrian_crossing', begin: 5, end: 7 },
    { use: 'pedestrian_crossing', begin: 20, end: 22 },
  ]);

  test('nearest crossing by either kerb', () => {
    const near = nearestCrossing(north(45), crossings);
    assert.ok(near && Math.round(near.distanceM) === 5 && Math.round(near.crossing.alongM) === 50);
    const far = nearestCrossing(north(130), crossings);
    assert.ok(far && far.distanceM > ARM_RADIUS_M);
    assert.equal(nearestCrossing(north(0), []), null);
  });

  test('spoken crossing ahead', () => {
    assert.equal(crossingAheadSpoken({ ...crossings[0], kind: 'traffic-signals' }), 'Crossing ahead, with traffic lights.');
    assert.equal(crossingAheadSpoken(crossings[0]), 'Crossing ahead.');
  });
});
