import * as THREE from 'three';

/**
 * Offline fallback for the voice co-pilot: a small rule-based planner that turns common phrases
 * into the SAME tool calls Claude would make (so both paths go through one executor).
 * Used when the dev server has no Claude credentials, or the request fails.
 */

const COLORS = {
  red: '#b3202a', gold: '#d9a52b', yellow: '#d9a52b', blue: '#46d9ff', cyan: '#46d9ff', white: '#e8eef5', ivory: '#e8eef5',
  black: '#3a4048', grey: '#8fa3b8', gray: '#8fa3b8', steel: '#8fa3b8', silver: '#8fa3b8', green: '#20c08a',
  purple: '#8a5cff', violet: '#8a5cff', orange: '#ff7a1a',
};
const SHAPE_WORDS = { cube: 'box', box: 'box', block: 'box', sphere: 'sphere', ball: 'sphere', cylinder: 'cylinder', cone: 'cone', torus: 'torus', ring: 'torus', donut: 'torus', pyramid: 'pyramid', gear: 'gear', pipe: 'pipe', capsule: 'capsule' };

const deg = (r) => (r * 180) / Math.PI;

/** A cylinder (rod/cable) between two points in the XY plane at depth z. */
function rod(name, a, b, d, color, finish = 'metal') {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  return { name, shape: 'cylinder', size: [d, len, d], position: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, a[2]], rotation_deg: [0, 0, deg(Math.atan2(-dx, dy))], color, finish };
}

export const BRIDGE = { span: 10, height: 1.6, deck: 0.3, width: 2.6, run: 4.6 };

export function bridgeParts() {
  const { span, height: H, deck: T, width: W, run } = BRIDGE;
  const half = span / 2;
  const top = H + T / 2;
  const P = [];
  P.push({ name: 'deck', shape: 'box', size: [span, T, W], position: [0, H, 0], color: '#3a4048', finish: 'matte' });
  // approach ramps from the floor up to the deck
  const rampLen = Math.hypot(run, top);
  const ang = deg(Math.atan2(top, run));
  P.push({ name: 'ramp west', shape: 'box', size: [rampLen, T, W], position: [-half - run / 2, top / 2 - T / 2, 0], rotation_deg: [0, 0, ang], color: '#3a4048', finish: 'matte' });
  P.push({ name: 'ramp east', shape: 'box', size: [rampLen, T, W], position: [half + run / 2, top / 2 - T / 2, 0], rotation_deg: [0, 0, -ang], color: '#3a4048', finish: 'matte' });
  for (const x of [-3.4, 0, 3.4]) P.push({ name: 'pier', shape: 'box', size: [0.7, H - T / 2, 2.0], position: [x, (H - T / 2) / 2, 0], color: '#8fa3b8', finish: 'metal' });
  // two portal towers + suspension cables
  const towerH = 3.4;
  for (const x of [-2.6, 2.6]) {
    for (const z of [-1.45, 1.45]) P.push({ name: 'tower', shape: 'box', size: [0.32, towerH, 0.32], position: [x, top + towerH / 2, z], color: '#b3202a', finish: 'metal' });
    P.push({ name: 'tower beam', shape: 'box', size: [0.3, 0.3, 3.2], position: [x, top + towerH - 0.2, 0], color: '#b3202a', finish: 'metal' });
  }
  for (const z of [-1.45, 1.45]) {
    const tl = [-2.6, top + towerH - 0.3, z], tr = [2.6, top + towerH - 0.3, z];
    P.push(rod('cable', [-half, top + 0.05, z], tl, 0.06, '#d9a52b'));
    P.push(rod('cable', tl, [0, top + 0.9, z], 0.06, '#d9a52b'));
    P.push(rod('cable', [0, top + 0.9, z], tr, 0.06, '#d9a52b'));
    P.push(rod('cable', tr, [half, top + 0.05, z], 0.06, '#d9a52b'));
  }
  // railings with posts
  for (const z of [-1.22, 1.22]) {
    P.push({ name: 'rail', shape: 'box', size: [span, 0.07, 0.07], position: [0, top + 0.6, z], color: '#e8eef5', finish: 'metal' });
    for (let x = -half + 0.25; x <= half - 0.24; x += 1.25) P.push({ name: 'post', shape: 'cylinder', size: [0.07, 0.6, 0.07], position: [x, top + 0.3, z], color: '#e8eef5', finish: 'metal' });
  }
  // deck lights
  for (const x of [-4.5, -1.5, 1.5, 4.5]) P.push({ name: 'light', shape: 'box', size: [0.5, 0.03, 0.08], position: [x, top + 0.02, 0], color: '#46d9ff', finish: 'neon' });
  return P;
}

export function carParts() {
  return [
    { name: 'body', shape: 'box', size: [2.0, 0.42, 1.05], position: [0, 0.5, 0], color: '#ff7a1a', finish: 'metal' },
    { name: 'cabin', shape: 'box', size: [1.0, 0.38, 0.92], position: [-0.15, 0.9, 0], color: '#46d9ff', finish: 'glass' },
    { name: 'spoiler', shape: 'box', size: [0.12, 0.2, 1.0], position: [-0.95, 0.82, 0], color: '#3a4048', finish: 'matte' },
    ...[[0.62, 0.53], [0.62, -0.53], [-0.62, 0.53], [-0.62, -0.53]].map(([x, z]) => ({ name: 'wheel', shape: 'cylinder', size: [0.5, 0.22, 0.5], position: [x, 0.25, z], rotation_deg: [90, 0, 0], color: '#3a4048', finish: 'matte' })),
    { name: 'headlight', shape: 'box', size: [0.05, 0.1, 0.26], position: [1.0, 0.55, 0.32], color: '#e8eef5', finish: 'neon' },
    { name: 'headlight', shape: 'box', size: [0.05, 0.1, 0.26], position: [1.0, 0.55, -0.32], color: '#e8eef5', finish: 'neon' },
  ];
}

function houseParts() {
  return [
    { name: 'walls', shape: 'box', size: [4, 2.6, 3.2], position: [0, 1.3, 0], color: '#e8eef5', finish: 'matte' },
    { name: 'roof', shape: 'pyramid', size: [5, 1.6, 4.2], position: [0, 3.4, 0], color: '#b3202a', finish: 'matte' },
    { name: 'door', shape: 'box', size: [0.9, 1.8, 0.08], position: [0, 0.9, 1.62], color: '#3a4048', finish: 'matte' },
    { name: 'window', shape: 'box', size: [0.8, 0.7, 0.06], position: [-1.3, 1.6, 1.62], color: '#46d9ff', finish: 'glass' },
    { name: 'window', shape: 'box', size: [0.8, 0.7, 0.06], position: [1.3, 1.6, 1.62], color: '#46d9ff', finish: 'glass' },
    { name: 'chimney', shape: 'box', size: [0.45, 1.2, 0.45], position: [1.2, 3.8, -0.6], color: '#8fa3b8', finish: 'matte' },
  ];
}

function towerParts() {
  const P = [];
  for (let i = 0; i < 6; i++) P.push({ name: `floor ${i + 1}`, shape: 'box', size: [1.8 - i * 0.18, 0.9, 1.8 - i * 0.18], position: [0, 0.45 + i * 0.95, 0], color: i % 2 ? '#46d9ff' : '#8fa3b8', finish: i % 2 ? 'glass' : 'metal' });
  P.push({ name: 'spire', shape: 'cone', size: [0.5, 1.6, 0.5], position: [0, 6.5, 0], color: '#d9a52b', finish: 'metal' });
  return P;
}

/**
 * Plan an utterance. Returns { calls: [{name, input}], say } — `say` is the caption.
 * `app` is used to look at what already exists (e.g. drive the car across the bridge that is there).
 */
export function plan(text, app, ctx) {
  const s = text.toLowerCase().replace(/[^\w\s#'-]/g, ' ');
  const has = (...w) => w.some((x) => new RegExp(`\\b${x}\\b`).test(s));
  const calls = [];
  const groups = new Set(app.doc.objects.map((o) => o.userData.group).filter(Boolean));
  const said = [];

  if (has('undo')) return { calls: [{ name: '__undo', input: {} }], say: 'Undone.' };

  const wantsBridge = has('bridge') && has('build', 'make', 'create', 'add', 'put', 'construct', 'give');
  if (wantsBridge) {
    calls.push({ name: 'build', input: { group: 'Bridge', parts: bridgeParts() } });
    said.push(`Building a suspension bridge — ${bridgeParts().length} parts`);
  }
  if (has('house', 'home', 'cabin')) { calls.push({ name: 'build', input: { group: 'House', parts: houseParts() } }); said.push('Building a house'); }
  if (has('tower', 'skyscraper')) { calls.push({ name: 'build', input: { group: 'Tower', parts: towerParts() } }); said.push('Building a tower'); }

  const wantsCar = has('car', 'vehicle', 'truck');
  const wantsDrive = wantsCar && has('drive', 'drives', 'driving', 'race', 'across', 'crash', 'crashes', 'ram');
  const wantsWall = has('wall');
  const wantsBoom = has('explode', 'explodes', 'blow', 'blows', 'boom', 'shatter', 'destroy', 'smash');
  const bridge = groups.has('Bridge') || wantsBridge;

  if (wantsCar && !groups.has('Car')) {
    calls.push({ name: 'build', input: { group: 'Car', origin: [0, 0, 0], parts: carParts() } });
    said.push('car');
  }
  if (wantsWall && !groups.has('Wall')) {
    calls.push({ name: 'build', input: { group: 'Wall', origin: [0, 0, 0], parts: [{ name: 'wall', shape: 'box', size: [0.5, 1.9, 3.0], position: [0, 0.95, 0], color: '#8fa3b8', finish: 'matte' }] } });
    said.push('wall');
  }

  if (wantsDrive || (wantsCar && (wantsWall || bridge))) {
    // a deferred step: positions depend on what exists after the builds above
    calls.push({ name: '__stunt', input: { onBridge: bridge, wall: wantsWall || groups.has('Wall'), boom: wantsBoom } });
    said.push(wantsBoom ? 'drives it into the wall — and boom' : 'drives it across');
  } else if (wantsBoom) {
    calls.push({ name: 'explode', input: { targets: ['this'], t: Math.max(0.6, app.anim.time + 0.6) } });
    calls.push({ name: 'timeline', input: { play: true } });
    said.push('Blowing it up');
  }

  if (!calls.length) {
    const color = Object.keys(COLORS).find((c) => has(c));
    if (color && has('make', 'paint', 'colour', 'color', 'turn')) return { calls: [{ name: 'modify', input: { targets: ['this'], color: COLORS[color] } }], say: `Painted it ${color}.` };
    if (has('delete', 'remove')) return { calls: [{ name: 'remove', input: { targets: ['this'] } }], say: 'Deleted.' };
    if (has('bigger', 'larger', 'grow')) return { calls: [{ name: 'modify', input: { targets: ['this'], scale_by: 1.5 } }], say: 'Bigger.' };
    if (has('smaller', 'shrink')) return { calls: [{ name: 'modify', input: { targets: ['this'], scale_by: 0.67 } }], say: 'Smaller.' };
    if (has('glass', 'metal', 'matte', 'neon')) {
      const finish = ['glass', 'metal', 'matte', 'neon'].find((f) => has(f));
      return { calls: [{ name: 'modify', input: { targets: ['this'], finish } }], say: `Now ${finish}.` };
    }
    if (has('move', 'put', 'place') && has('here', 'there') && ctx.ground) {
      return { calls: [{ name: 'modify', input: { targets: ['this'], position: [ctx.ground.x, null, ctx.ground.z] } }], say: 'Moved it there.' };
    }
    const shape = Object.keys(SHAPE_WORDS).find((w) => has(w, `${w}s`));
    if (shape && has('add', 'make', 'create', 'build', 'give', 'put')) {
      const kind = SHAPE_WORDS[shape];
      const c = Object.keys(COLORS).find((x) => has(x));
      return {
        calls: [{ name: 'build', input: { group: kind[0].toUpperCase() + kind.slice(1), parts: [{ name: kind, shape: kind, size: [1, 1, 1], position: [0, 0.5, 0], color: c ? COLORS[c] : '#8fa3b8', finish: 'metal' }] } }],
        say: `Added a ${c ? `${c} ` : ''}${shape}.`,
      };
    }
    if (has('look', 'show', 'frame', 'zoom')) return { calls: [{ name: 'look_at', input: { targets: [] } }], say: 'Framing the scene.' };
    if (has('play')) return { calls: [{ name: 'timeline', input: { play: true } }], say: 'Playing.' };
    return { calls: [], say: "Offline mode didn't catch that — connect Claude for free-form commands." };
  }
  calls.push({ name: 'look_at', input: { targets: [] } });
  const say = said[0].startsWith('Building') ? `${said[0]}.` : `Adding a ${said.filter((x) => x === 'car' || x === 'wall').join(' and a ')}, ${said.at(-1)}.`;
  return { calls, say: said.length > 1 && said[0].startsWith('Building') ? `${said[0]}, then ${said.slice(1).join(', ')}.` : say };
}

/**
 * Expand the "__stunt" step into concrete placement + animate + explode calls, now that the
 * car / wall / bridge exist. Coordinates come from the real objects, so it adapts to the scene.
 */
export function stuntCalls(app, { onBridge, wall, boom }) {
  const { doc } = app;
  const box = (g) => {
    const b = new THREE.Box3();
    doc.objects.filter((o) => o.userData.group === g).forEach((o) => b.expandByObject(o));
    return b;
  };
  const calls = [];
  const car = box('Car');
  const carC = car.getCenter(new THREE.Vector3());
  const carLen = car.max.x - car.min.x;
  const lift = carC.y - car.min.y; // centre height above the surface it drives on
  const speed = 4.6; // m/s
  const keys = [];
  let t = 0.4, x, y, z;
  // offsets are relative to where the car is now: the first key moves it to the start line
  const key = (pitch = 0) => keys.push({ t: +t.toFixed(3), offset: [x - carC.x, y + lift - carC.y, z - carC.z], rotation_deg: [0, 0, pitch] });
  const go = (nx, ny, pitch = 0) => { t += Math.hypot(nx - x, ny - y) / speed; x = nx; y = ny; key(pitch); };

  let wallX = null;
  if (onBridge) {
    const b = box('Bridge');
    const deck = doc.objects.find((o) => o.userData.group === 'Bridge' && o.userData.name.endsWith('deck'));
    const db = new THREE.Box3().setFromObject(deck);
    const top = db.max.y;
    const foot = b.min.x;
    const run = db.min.x - foot;
    const ang = deg(Math.atan2(top, run));
    x = foot - carLen / 2 - 2.2; y = 0; z = db.getCenter(new THREE.Vector3()).z;
    key();
    go(foot - 0.5, 0, 0);
    go(foot + run * 0.25, top * 0.25, ang);
    go(foot + run * 0.8, top * 0.8, ang);
    go(db.min.x + 0.6, top, 0);
    if (wall) {
      wallX = db.max.x - 1.2;
      calls.push({ name: 'modify', input: { targets: ['Wall'], position: [wallX, top + 0.95, z] } });
    }
    go(wall ? wallX - 0.25 - carLen / 2 + 0.04 : db.max.x - carLen, top, 0);
  } else {
    x = carC.x; y = 0; z = carC.z;
    key();
    if (wall) {
      wallX = x + 9;
      calls.push({ name: 'modify', input: { targets: ['Wall'], position: [wallX, 0.95, z] } });
    }
    go(wall ? wallX - 0.25 - carLen / 2 + 0.04 : x + 9, 0);
  }
  const impact = t;
  // a small crumple-and-lift after the hit so it reads as an impact, not a stop
  const last = keys.at(-1).offset;
  keys.push({ t: +(impact + 0.08).toFixed(3), offset: [last[0] + 0.1, last[1] + 0.06, last[2]], rotation_deg: [0, 0, 5] });
  calls.push({ name: 'animate', input: { targets: ['Car'], keys } });
  if (boom) calls.push({ name: 'explode', input: { targets: ['Car'], t: +(impact + 0.03).toFixed(3), power: 4.5 } });
  calls.push({ name: 'timeline', input: { duration: +(impact + 3.6).toFixed(2), play: true } });
  return { calls, impact };
}
