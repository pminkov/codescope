import test from 'node:test';
import assert from 'node:assert/strict';
import { routeGraphEdges } from '../public/graph-routing.js';

type Route = ReturnType<typeof routeGraphEdges>[number];

// Create a measured diagram card for routing fixtures.
const card = (id: string, x: number, y: number, width = 250, height = 160) => ({
  id, x, y, width, height,
});

// Create a connection between two fixture card identifiers.
const link = (from: string, to: string) => ({ from, to });

// Convert route points into adjacent segments for geometry assertions.
function segments(route: Route) {
  return route.points.slice(1).map(
    // Pair each point with its preceding route point.
    (point, index) => [route.points[index], point] as const,
  );
}

// Measure the total Manhattan length of a routed connection.
const routeLength = (route: Route) =>
  segments(route).reduce(
    // Accumulate the length of each orthogonal segment.
    (sum, [a, b]) => sum + Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]),
    0,
  );

// Measure the direct Manhattan distance between route endpoints.
const directDistance = (route: Route) => {
  const start = route.points[0];
  const end = route.points.at(-1);
  assert.ok(start && end, 'Expected a route with endpoints');
  return Math.abs(start[0] - end[0]) + Math.abs(start[1] - end[1]);
};

// Check route count, orthogonality, and clearance from every card.
function checkRoutes(...[nodes, edges, size]: Parameters<typeof routeGraphEdges>) {
  const routes = routeGraphEdges(nodes, edges, size);
  assert.equal(routes.length, edges.length);

  for (const route of routes) {
    assert.ok(route.path.startsWith('M '), `Missing connection ${route.index}`);
    assert.ok(!/NaN|Infinity/.test(route.path));

    for (const [a, b] of segments(route)) {
      assert.ok(a[0] === b[0] || a[1] === b[1]);

      for (const node of nodes) {
        const throughCard =
          a[1] === b[1]
            ? a[1] > node.y &&
              a[1] < node.y + node.height &&
              Math.max(a[0], b[0]) > node.x &&
              Math.min(a[0], b[0]) < node.x + node.width
            : a[0] > node.x &&
              a[0] < node.x + node.width &&
              Math.max(a[1], b[1]) > node.y &&
              Math.min(a[1], b[1]) < node.y + node.height;
        assert.equal(throughCard, false, `Connection ${route.index} crosses ${node.id}`);
      }
    }
  }

  return routes;
}

// Measure the collinear overlap between two routed connections.
function sharedLength(first: Route, second: Route) {
  let length = 0;

  for (const [a, b] of segments(first))
    for (const [c, d] of segments(second)) {
      if (a[1] === b[1] && c[1] === d[1] && a[1] === c[1])
        length += Math.max(
          0,
          Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) -
            Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])),
        );
      if (a[0] === b[0] && c[0] === d[0] && a[0] === c[0])
        length += Math.max(
          0,
          Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1])) -
            Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])),
        );
    }

  return length;
}

// Check whether perpendicular segments from two connections meet at any point.
function connectionsCross(first: Route, second: Route) {
  for (const [a, b] of segments(first)) {
    const axis = a[0] === b[0] ? 1 : 0;
    const across = 1 - axis;

    for (const [c, d] of segments(second)) {
      if (c[axis] !== d[axis]) continue;
      if (
        c[axis] >= Math.min(a[axis], b[axis]) && c[axis] <= Math.max(a[axis], b[axis]) &&
        a[across] >= Math.min(c[across], d[across]) && a[across] <= Math.max(c[across], d[across])
      ) return true;
    }
  }

  return false;
}

// Verify fan-out routes use separate anchors without shared trunks.
test('fan-out connections have separate ports and do not stack on shared trunks', () => {
  const nodes = [
    card('parent', 350, 32),
    card('a', 52, 288),
    card('b', 350, 288),
    card('c', 648, 288),
  ];
  const routes = checkRoutes(
    nodes,
    [link('parent', 'a'), link('parent', 'b'), link('parent', 'c')],
    { width: 950, height: 500 },
  );
  assert.equal(
    new Set(
      routes.map(
        // Read source anchors for the fan-out uniqueness assertion.
        (route) => route.points[0].join(','),
      ),
    ).size,
    3,
  );

  for (let a = 0; a < routes.length; a++)
    for (let b = a + 1; b < routes.length; b++) assert.equal(sharedLength(routes[a], routes[b]), 0);

  assert.ok(
    routes.some(
      // Confirm at least one route includes rounded SVG bends.
      (route) => route.path.includes(' Q '),
    ),
    'Bends should have rounded corners',
  );
});

// Reproduce the staggered ProjectStore fan-out with two destinations on its left.
test('staggered fan-out connections take separate lanes without crossing or detours', () => {
  const nodes = [
    card('ask', 217, 32, 220, 108),
    card('store', 485, 32, 220, 108),
    card('assistant', 83, 236, 220, 108),
    card('queue', 351, 236, 220, 108),
    card('scanner', 619, 236, 220, 108),
  ];
  const edges = [link('store', 'assistant'), link('store', 'queue'), link('store', 'scanner')];

  for (const order of [edges, edges.toReversed(), [edges[1], edges[0], edges[2]]]) {
    const reverse = order.map(
      // Exercise the same stagger with incoming connections to ProjectStore.
      ({ from, to }) => link(to, from),
    );

    for (const connections of [order, reverse]) {
      const routes = checkRoutes(nodes, connections, { width: 923, height: 376 });
      for (let a = 0; a < routes.length; a++) {
        assert.equal(routeLength(routes[a]), directDistance(routes[a]));
        for (let b = a + 1; b < routes.length; b++) {
          assert.equal(sharedLength(routes[a], routes[b]), 0);
          assert.equal(connectionsCross(routes[a], routes[b]), false);
        }
      }
    }
  }
});

// Verify fan-in routes attach at distinct target ports.
test('fan-in connections use different target ports', () => {
  const nodes = [
    card('a', 52, 32),
    card('b', 350, 32),
    card('c', 648, 32),
    card('target', 350, 288),
  ];
  const routes = checkRoutes(
    nodes,
    [link('a', 'target'), link('b', 'target'), link('c', 'target')],
    { width: 950, height: 500 },
  );
  assert.equal(
    new Set(
      routes.map(
        // Read target anchors for the fan-in uniqueness assertion.
        (route) => {
          const target = route.points.at(-1);
          assert.ok(target, 'Expected a target port');
          return target.join(',');
        },
      ),
    ).size,
    3,
  );

  for (let a = 0; a < routes.length; a++)
    for (let b = a + 1; b < routes.length; b++) assert.equal(sharedLength(routes[a], routes[b]), 0);
});

// Reproduce CodeScopeApp and AskService converging on the same side of ProjectStore.
test('a skipped-row connection joins from its side of the centered connection', () => {
  const nodes = [
    card('app', 84, 32, 220, 84),
    card('ask', 84, 212, 220, 84),
    card('store', 84, 392, 220, 84),
  ];
  const chain = link('app', 'ask');
  const detour = link('app', 'store');
  const straight = link('ask', 'store');

  for (const edges of [[chain, detour, straight], [chain, straight, detour]]) {
    const reversed = edges.map(
      // Check the same approach ordering with upward arrows.
      ({ from, to }) => link(to, from),
    );
    for (const order of [edges, reversed]) {
      const routes = checkRoutes(nodes, order, { width: 440, height: 508 });
      const adjacent = routes[edges.indexOf(straight)];
      const bypass = routes[edges.indexOf(detour)];
      assert.equal(connectionsCross(adjacent, bypass), false);
      assert.equal(sharedLength(adjacent, bypass), 0);
      assert.equal(adjacent.points.length, 2);
    }
  }
});

// Reproduce ScanWorker's bypass around ProjectIndexer and CodeScanner.
test('skipped-row routes leave separate approaches around CodeScanner and its cache', () => {
  const nodes = [
    card('store', 428.5, 32, 220, 84),
    card('queue', 160.5, 212, 220, 84),
    card('selection', 428.5, 212, 220, 84),
    card('project-scanner', 696.5, 212, 220, 84),
    card('worker', 428.5, 392, 220, 84),
    card('indexer', 428.5, 572, 220, 84),
    card('code-scanner', 294.5, 752, 220, 84),
    card('directory', 562.5, 752, 220, 84),
    card('cache', 428.5, 932, 220, 84),
  ];
  const bypass = link('worker', 'cache');
  const scannerEntry = link('indexer', 'code-scanner');
  const scannerExit = link('code-scanner', 'cache');
  const directToCache = link('indexer', 'cache');
  const connections = [
    link('store', 'selection'), link('store', 'project-scanner'), link('store', 'queue'),
    link('project-scanner', 'worker'), bypass, link('worker', 'indexer'),
    link('indexer', 'directory'), scannerEntry, directToCache, scannerExit,
    link('store', 'directory'),
  ];
  const [first, ...rest] = connections;

  for (const edges of [connections, connections.toReversed(), [...rest, first]]) {
    const routes = checkRoutes(nodes, edges, { width: 1077, height: 1048 });
    const longRoute = routes[edges.indexOf(bypass)];
    for (const approach of [scannerEntry, scannerExit, directToCache])
      assert.equal(connectionsCross(longRoute, routes[edges.indexOf(approach)]), false);

    for (let a = 0; a < routes.length; a++)
      for (let b = a + 1; b < routes.length; b++) {
        assert.equal(sharedLength(routes[a], routes[b]), 0);
      }
  }
});

// Exercise the open center aisle and staggered branches of the etcd architecture.
test('etcd peer and core connect straight through the gap between intervening cards', () => {
  const nodes = [
    card('clients', 82, 32, 220, 108),
    card('peer', 350, 32, 220, 108),
    card('metrics', 618, 32, 220, 108),
    card('api', 216, 236, 220, 108),
    card('members', 484, 236, 220, 108),
    card('core', 350, 440, 220, 108),
    card('storage', 350, 644, 220, 108),
  ];
  const edges = [
    link('clients', 'api'),
    link('api', 'core'),
    link('metrics', 'core'),
    link('peer', 'core'),
    link('peer', 'members'),
    link('core', 'storage'),
  ];

  const reversed = edges.map(
    // Exercise the same clearance and port spacing when arrows point upward.
    ({ from, to }) => link(to, from),
  );

  for (const connections of [edges, reversed]) {
    const routes = checkRoutes(nodes, connections, { width: 920, height: 784 });
    assert.equal(routes[3].points.length, 2, 'Peer and core have a clear line of sight');
    assert.equal(routes[3].points[0][0], routes[3].points[1][0]);
    assert.equal(sharedLength(routes[3], routes[4]), 0);

    for (const route of routes) assert.equal(routeLength(route), directDistance(route));
  }
});

// Exercise the staggered obstacles produced when the top row of the etcd graph wraps.
test('connections can turn between staggered cards without doubling back', () => {
  const nodes = [
    card('peer', 421.5, 32, 220, 108),
    card('metrics', 287.5, 220, 220, 108),
    card('members', 421.5, 424, 220, 108),
    card('core', 287.5, 628, 220, 108),
  ];
  const edges = [link('metrics', 'core'), link('peer', 'core'), link('peer', 'members')];
  const [metrics, peer, members] = checkRoutes(nodes, edges, { width: 795, height: 768 });

  assert.equal(peer.points.length, 4);
  assert.equal(routeLength(peer), directDistance(peer));
  assert.equal(sharedLength(peer, metrics), 0);
  assert.equal(sharedLength(peer, members), 0);
});

// Verify storage branches stay clear of deeper diagram layers.
test('storage diagram keeps its three branches clear of connections to deeper layers', () => {
  const nodes = [
    card('store', 350, 32, 320),
    card('registry', 52, 288, 250, 260),
    card('index', 350, 288, 250, 260),
    card('source', 648, 288, 250, 260),
    card('workspace', 350, 644, 320, 180),
    card('understanding', 350, 920, 320, 180),
  ];
  const edges = [
    link('store', 'registry'),
    link('store', 'index'),
    link('store', 'understanding'),
    link('store', 'workspace'),
    link('store', 'source'),
    link('source', 'workspace'),
    link('workspace', 'understanding'),
  ];
  const routes = checkRoutes(nodes, edges, { width: 950, height: 1152 });

  for (const index of [0, 1, 4]) assert.equal(routes[index].points[0][1], 195);

  assert.equal(routes[2].points[0][0], 347);
  assert.equal(routes[3].points[0][0], 673);

  for (const [a, b] of [
    [0, 1],
    [0, 4],
    [1, 4],
  ])
    assert.equal(sharedLength(routes[a], routes[b]), 0);
});

// Verify long, return, and self connections avoid intervening cards.
test(
  'long connections avoid intervening cards, including return paths and self connections',
  () => {
    const nodes = [card('top', 180, 32), card('middle', 180, 288), card('bottom', 180, 544)];
    const edges = [link('top', 'bottom'), link('bottom', 'top'), link('middle', 'middle')];
    const routes = checkRoutes(nodes, edges, { width: 610, height: 760 });
    assert.notEqual(routes[0].path, routes[1].path);
    assert.ok(
      routeLength(routes[0]) <= directDistance(routes[0]) + 96,
      'Use a nearby corridor instead of the canvas perimeter',
    );
    assert.notDeepEqual(routes[2].points[0], routes[2].points.at(-1));
  },
);

// Verify routing respects changed card sizes after layout changes.
test('wrapped and expanded cards remain obstacles after layout changes', () => {
  const nodes = [
    card('a', 52, 32, 280, 220),
    card('b', 380, 32, 280, 220),
    card('c', 52, 332, 280, 400),
    card('d', 380, 332, 280, 400),
    card('e', 216, 828, 280, 160),
  ];
  checkRoutes(
    nodes,
    [link('a', 'b'), link('b', 'c'), link('a', 'e'), link('e', 'a'), link('c', 'd')],
    { width: 712, height: 1040 },
  );
});

// Verify skipped-row routes remain valid in a narrow single-column layout.
test('narrow single-column diagrams route skipped rows around the cards', () => {
  const nodes = [
    card('a', 32, 24, 236),
    card('b', 32, 264, 236),
    card('c', 32, 504, 236),
    card('d', 32, 744, 236),
  ];
  checkRoutes(nodes, [link('a', 'b'), link('a', 'c'), link('a', 'd'), link('d', 'b')], {
    width: 300,
    height: 928,
  });
});

// Verify compact overview links stay near their direct distance.
test('compact overview links stay short instead of looping through mandatory outside lanes', () => {
  const nodes = [
    ...[
      'browser',
      'persistence',
      'target',
      'validation',
      'codex',
      'model_service',
      'optional_data',
      'font_samples',
    ].map(
      // Arrange overview fixture cards in a compact grid.
      (id, index) => card(id, 52 + (index % 4) * 255, 32 + Math.floor(index / 4) * 224, 207, 144),
    ),
    card('server', 428, 496, 220, 144),
    card('store', 160, 736, 220, 144),
    card('indexer', 428, 736, 220, 144),
    card('runner', 696, 736, 220, 144),
  ];
  const PAIRS = [
    ['browser', 'server'],
    ['server', 'store'],
    ['server', 'indexer'],
    ['server', 'runner'],
    ['store', 'indexer'],
    ['indexer', 'target'],
    ['store', 'persistence'],
    ['store', 'runner'],
    ['runner', 'indexer'],
    ['runner', 'persistence'],
    ['runner', 'codex'],
    ['codex', 'runner'],
    ['runner', 'store'],
    ['runner', 'validation'],
    ['indexer', 'validation'],
    ['codex', 'model_service'],
    ['store', 'optional_data'],
  ];
  const edges = PAIRS.map(
    // Create connections for the overview fixture's endpoint pairs.
    ([from, to]) => link(from, to),
  );
  const routes = checkRoutes(nodes, edges, { width: 1076, height: 912 });

  for (const pair of [
    ['store', 'optional_data'],
    ['browser', 'server'],
    ['indexer', 'validation'],
  ]) {
    const route =
      routes[
        PAIRS.findIndex(
          // Find the route corresponding to the asserted endpoint pair.
          ([from, to]) => from === pair[0] && to === pair[1],
        )
      ];
    assert.ok(
      routeLength(route) <= directDistance(route) * 1.25,
      `${pair.join(' → ')} takes an unnecessary detour`,
    );
    assert.ok(route.points.length - 2 <= 5, `${pair.join(' → ')} has too many bends`);
    assert.equal(
      new Set(
        route.points.map(
          // Read route coordinates to detect repeated points.
          (point) => point.join(','),
        ),
      ).size,
      route.points.length,
      'Do not revisit points',
    );
  }
});
