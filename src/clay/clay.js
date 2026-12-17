import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { MeshBVH } from 'three-mesh-bvh';

/**
 * Virtual clay: a dense mesh you shape with brushes, with simple physics so it feels like a material.
 *
 *  - Brushes change the clay's *rest shape*. The visible surface chases the rest shape on damped
 *    springs, so edits land with a little give and wobble, then settle.
 *  - Clay resists: edits ease in at a rate set by stiffness, fast swipes do less than slow ones,
 *    and a pull can only stretch so far before it stops following your hand (the strain readout).
 *  - Push displaces material: pressing in raises a small rim around the dent.
 *  - Symmetry mirrors every stroke across the clay's X axis, and a light relax pass after each
 *    stroke cleans up the surface, so shapes come out tidy.
 */

export const BRUSHES = {
  pull: { label: 'Pull', icon: 'pull', hint: 'pinch the clay and drag it out' },
  push: { label: 'Push', icon: 'push', hint: 'pinch and sweep to press dents in' },
  build: { label: 'Inflate', icon: 'build', hint: 'pinch and sweep to swell the clay out' },
  smooth: { label: 'Smooth', icon: 'smooth', hint: 'pinch and sweep to smooth bumps' },
  flatten: { label: 'Flatten', icon: 'flatten', hint: 'pinch and sweep to plane it flat' },
};

export const CLAY_COLOR = '#b87455';
const DETAIL = 48;                // icosphere subdivision: ~24k vertices, ~48k triangles

const SPRING_K = 240;             // how hard the surface is pulled back to its rest shape
const SPRING_DAMP = 0.3;          // damping ratio (< 1: a small wobble before it settles)
const SLEEP_EPS = 2e-5;
const MAX_STRETCH = 2.4;          // a pull follows your hand up to this many brush radii
const RELAX_PASSES = 2;           // smoothing passes over the touched area after a stroke
const RELAX_AMOUNT = 0.18;

const adjacency = new WeakMap();  // geometry → { start, list } (vertex neighbours, CSR)

export function createClayGeometry(radius = 0.85) {
  let g = new THREE.IcosahedronGeometry(radius, DETAIL);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g, 1e-5);
  g.computeVertexNormals();
  return g;
}

export const isClay = (o) => o?.userData?.kind === 'clay';

export class ClaySculptor extends EventTarget {
  constructor(app) {
    super();
    this.app = app;
    this.settings = { brush: 'pull', radius: 0.42, strength: 0.6, stiffness: 0.45, symmetry: true, settle: true };
    this.sim = null;     // { mesh, geo, rest, vel, awake, list }
    this.stroke = null;
    this.feedback = { pressure: 0, strain: 0, speed: 0, contact: false };
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // ------------------------------------------------------------------ picking

  /** Exact surface hit on a clay object under a screen point: { mesh, point, normal } (world), or null. */
  hitTest(x, y, only = null) {
    const targets = only ? [only] : this.app.doc.objects.filter(isClay);
    if (!targets.length) return null;
    const hit = this.app.engine.raycaster(x, y).intersectObjects(targets, false)[0];
    if (!hit) return null;
    const n = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    return { mesh: hit.object, point: hit.point.clone(), normal: n };
  }

  // ------------------------------------------------------------------ simulation state

  #ensureSim(mesh) {
    const geo = mesh.geometry;
    if (this.sim?.mesh === mesh && this.sim.geo === geo) return this.sim;
    const pos = geo.attributes.position.array;
    const n = pos.length / 3;
    this.sim = { mesh, geo, rest: Float32Array.from(pos), vel: new Float32Array(pos.length), awake: new Uint8Array(n), list: [] };
    return this.sim;
  }

  /**
   * The document keeps every geometry immutable (undo shares them by reference). Before a stroke,
   * swap in a private copy to sculpt on, and freeze the old one at its settled shape.
   */
  #detach(mesh) {
    const sim = this.#ensureSim(mesh);
    const old = sim.geo;
    const geo = old.clone();
    if (old.boundsTree) geo.boundsTree = MeshBVH.deserialize(MeshBVH.serialize(old.boundsTree, { cloneBuffers: true }), geo, { setIndex: false });
    else geo.computeBoundsTree();
    if (adjacency.has(old)) adjacency.set(geo, adjacency.get(old));
    // the snapshot keeps the old geometry: freeze it exactly at the rest shape
    old.attributes.position.array.set(sim.rest);
    old.attributes.position.needsUpdate = true;
    old.computeVertexNormals();
    old.boundsTree?.refit();
    old.computeBoundingSphere();
    mesh.geometry = geo;
    sim.geo = geo;
    return sim;
  }

  #adj(geo) {
    let a = adjacency.get(geo);
    if (a) return a;
    const n = geo.attributes.position.count;
    const idx = geo.index.array;
    const sets = Array.from({ length: n }, () => new Set());
    for (let i = 0; i < idx.length; i += 3) {
      const a0 = idx[i], b = idx[i + 1], c = idx[i + 2];
      sets[a0].add(b); sets[a0].add(c); sets[b].add(a0); sets[b].add(c); sets[c].add(a0); sets[c].add(b);
    }
    const start = new Uint32Array(n + 1);
    for (let v = 0; v < n; v++) start[v + 1] = start[v] + sets[v].size;
    const list = new Uint32Array(start[n]);
    for (let v = 0; v < n; v++) { let k = start[v]; for (const u of sets[v]) list[k++] = u; }
    a = { start, list };
    adjacency.set(geo, a);
    return a;
  }

  #wake(v) {
    const s = this.sim;
    if (!s.awake[v]) { s.awake[v] = 1; s.list.push(v); }
  }

  // ------------------------------------------------------------------ strokes

  /**
   * Start a stroke at a surface hit.
   * input: { x, y } screen point, plus optional { scale } (hand size, for push/pull depth) and { invert }.
   */
  beginStroke(hit, input) {
    const { mesh } = hit;
    const sim = this.#detach(mesh);
    const brush = input.brush ?? this.settings.brush;
    const local = mesh.worldToLocal(hit.point.clone());
    const nLocal = hit.normal.clone().transformDirection(mesh.matrixWorld.clone().invert()).normalize();
    const scale = (mesh.scale.x + mesh.scale.y + mesh.scale.z) / 3;
    const r = this.settings.radius / scale;
    const st = {
      mesh, brush, r, scale, x0: input.x, y0: input.y, x: input.x, y: input.y, t: performance.now(),
      hand0: input.scale ?? null, invert: !!input.invert, touched: new Set(), depthUsed: 0, lastHit: local, lastN: nLocal,
      sym: this.settings.symmetry && Math.abs(local.x) > r * 0.35,
    };
    if (brush === 'pull') {
      const { engine } = this.app;
      st.depth0 = engine.viewDepth(hit.point);
      st.anchor = hit.point.clone();
      st.offset = hit.point.clone().sub(engine.screenToWorld(input.x, input.y, st.depth0));
      st.applied = new THREE.Vector3();
      st.verts = [];
      const rest = sim.rest;
      const mir = new THREE.Vector3(-local.x, local.y, local.z);
      const onAxis = this.settings.symmetry && !st.sym && Math.abs(local.x) <= r * 0.35;
      st.onAxis = onAxis;
      for (let v = 0, n = rest.length / 3; v < n; v++) {
        const px = rest[v * 3], py = rest[v * 3 + 1], pz = rest[v * 3 + 2];
        const w1 = soft(Math.hypot(px - local.x, py - local.y, pz - local.z) / r);
        const w2 = st.sym ? soft(Math.hypot(px - mir.x, py - mir.y, pz - mir.z) / r) : 0;
        if (w1 > 0 || w2 > 0) st.verts.push({ v, w1, w2, x: px, y: py, z: pz });
      }
      st.verts.forEach((e) => st.touched.add(e.v));
    }
    this.stroke = st;
    this.feedback.contact = true;
    this.emit('contact', { brush, point: hit.point.clone() });
    this.update(0, input);
    return st;
  }

  /** Feed the latest pointer each frame while the stroke is active. */
  update(dt, input) {
    const st = this.stroke;
    if (!st) return;
    const now = performance.now();
    const ddt = Math.max(1e-3, (now - st.t) / 1000);
    const speed = Math.hypot(input.x - st.x, input.y - st.y) / ddt; // px/s
    st.t = now; st.x = input.x; st.y = input.y;
    this.feedback.speed += (speed - this.feedback.speed) * 0.3;
    // pushing your hand toward the screen presses harder (hand looks bigger), pulling back eases off
    const push = st.hand0 && input.scale ? Math.log(input.scale / st.hand0) : 0;
    const pressure = THREE.MathUtils.clamp((input.pressure ?? 1) * (1 + push * 3), 0.15, 2);
    this.feedback.pressure += (pressure - this.feedback.pressure) * 0.35;
    if (st.brush === 'pull') this.#pull(st, input, dt, push);
    else this.#strokeBrush(st, input, dt, pressure, speed);
  }

  #pull(st, input, dt, push) {
    const { engine } = this.app;
    const sim = this.sim;
    const depth = THREE.MathUtils.clamp(st.depth0 * Math.exp(-push * 1.6), 0.3, 80);
    const target = engine.screenToWorld(input.x, input.y, depth).addScaledVector(st.offset, depth / st.depth0);
    // to the clay's local frame
    const inv = st.mesh.matrixWorld.clone().invert();
    const want = target.clone().applyMatrix4(inv).sub(st.anchor.clone().applyMatrix4(inv));
    if (st.onAxis) want.x = 0; // a pull on the mirror line stays on it
    // stretch limit: beyond MAX_STRETCH radii the clay stops following (soft, so it never snaps)
    const max = st.r * MAX_STRETCH;
    const len = want.length();
    const soft = len > 1e-6 ? (max * Math.tanh(len / max)) / len : 1;
    const capped = want.clone().multiplyScalar(soft);
    // viscosity: stiffer clay takes longer to follow your hand
    const mobility = THREE.MathUtils.lerp(16, 3.5, this.settings.stiffness);
    st.applied.lerp(capped, dt > 0 ? 1 - Math.exp(-dt * mobility) : 0);
    this.feedback.strain = THREE.MathUtils.clamp(want.distanceTo(st.applied) / (st.r * 1.5), 0, 1);
    const d = st.applied;
    const rest = sim.rest;
    for (const e of st.verts) {
      const i = e.v * 3;
      rest[i] = e.x + d.x * (e.w1 - e.w2);
      rest[i + 1] = e.y + d.y * (e.w1 + e.w2);
      rest[i + 2] = e.z + d.z * (e.w1 + e.w2);
      this.#wake(e.v);
    }
    const from = st.lastHit.clone().add(d).applyMatrix4(st.mesh.matrixWorld);
    this.tension = { from, to: target, strain: this.feedback.strain };
  }

  #strokeBrush(st, input, dt, pressure, speed) {
    const hit = this.hitTest(input.x, input.y, st.mesh);
    if (!hit) { this.feedback.strain = 0; return; }
    const local = st.mesh.worldToLocal(hit.point.clone());
    const n = hit.normal.clone().transformDirection(st.mesh.matrixWorld.clone().invert()).normalize();
    // average the normal along the stroke so a sweep doesn't chatter on small bumps
    st.lastN.lerp(n, 0.3).normalize();
    st.lastHit = local;
    if (dt <= 0) return;
    // clay resists: stiffness and fast swipes both reduce how much each moment of contact does
    const resist = (1 - this.settings.stiffness * 0.75) / (1 + speed / 1400);
    let amt = this.settings.strength * pressure * resist * dt;
    // each stroke can only press so deep (or build so high) before the clay stops giving
    if (st.brush === 'push' || st.brush === 'build') {
      const cap = st.r * 0.9;
      const room = Math.max(0, 1 - st.depthUsed / cap);
      amt *= room;
      st.depthUsed += amt * st.r * 2.2;
      this.feedback.strain = 1 - room;
    } else this.feedback.strain = 0;
    this.#applyAt(st, local, st.lastN, amt);
    if (st.sym) this.#applyAt(st, new THREE.Vector3(-local.x, local.y, local.z), new THREE.Vector3(-st.lastN.x, st.lastN.y, st.lastN.z), amt);
  }

  #applyAt(st, p, n, amt) {
    const { rest } = this.sim;
    const r = st.r, r2 = (r * 1.45) ** 2;
    const sign = (st.brush === 'push') !== st.invert ? -1 : 1;
    const adj = st.brush === 'smooth' ? this.#adj(this.sim.geo) : null;
    const k = THREE.MathUtils.clamp(amt * 10, 0, 1);
    for (let v = 0, cnt = rest.length / 3; v < cnt; v++) {
      const i = v * 3;
      const dx = rest[i] - p.x, dy = rest[i + 1] - p.y, dz = rest[i + 2] - p.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > r2) continue;
      const u = Math.sqrt(d2) / r;
      switch (st.brush) {
        case 'push': case 'build': {
          // a dent pushes material aside: the ring just outside the brush rises a little
          const w = falloff(u) - (sign < 0 ? 0.22 * rim(u) : 0);
          if (!w) continue;
          const h = sign * w * amt * r * 2.2;
          rest[i] += n.x * h; rest[i + 1] += n.y * h; rest[i + 2] += n.z * h;
          break;
        }
        case 'smooth': {
          const w = falloff(u) * k;
          if (!w) continue;
          let ax = 0, ay = 0, az = 0;
          const s0 = adj.start[v], s1 = adj.start[v + 1];
          for (let j = s0; j < s1; j++) { const q = adj.list[j] * 3; ax += rest[q]; ay += rest[q + 1]; az += rest[q + 2]; }
          const c = s1 - s0 || 1;
          rest[i] += (ax / c - rest[i]) * w; rest[i + 1] += (ay / c - rest[i + 1]) * w; rest[i + 2] += (az / c - rest[i + 2]) * w;
          break;
        }
        case 'flatten': {
          const w = falloff(u) * k;
          if (!w) continue;
          const off = dx * n.x + dy * n.y + dz * n.z;
          rest[i] -= n.x * off * w; rest[i + 1] -= n.y * off * w; rest[i + 2] -= n.z * off * w;
          break;
        }
      }
      st.touched.add(v);
      this.#wake(v);
    }
  }

  endStroke() {
    const st = this.stroke;
    if (!st) return;
    this.stroke = null;
    this.tension = null;
    this.feedback.contact = false;
    this.feedback.strain = 0;
    if (this.settings.settle && st.touched.size) this.#relax([...st.touched], RELAX_PASSES, RELAX_AMOUNT);
    this.emit('release', { brush: st.brush, mesh: st.mesh });
    const g = st.mesh.geometry;
    g.computeBoundingBox();
    g.computeBoundingSphere();
    this.app.doc.commit(`Sculpt ${BRUSHES[st.brush].label}`);
  }

  /** Light Laplacian smoothing of the rest shape over some vertices: the "settle and clean up" pass. */
  #relax(verts, passes, amount) {
    const { rest } = this.sim;
    const adj = this.#adj(this.sim.geo);
    // grow the set by one ring so the edge of the stroke blends in too
    const set = new Set(verts);
    for (const v of verts) for (let j = adj.start[v]; j < adj.start[v + 1]; j++) set.add(adj.list[j]);
    const list = [...set];
    const tmp = new Float32Array(list.length * 3);
    for (let p = 0; p < passes; p++) {
      list.forEach((v, k) => {
        let ax = 0, ay = 0, az = 0;
        const s0 = adj.start[v], s1 = adj.start[v + 1];
        for (let j = s0; j < s1; j++) { const q = adj.list[j] * 3; ax += rest[q]; ay += rest[q + 1]; az += rest[q + 2]; }
        const c = s1 - s0 || 1, i = v * 3;
        tmp[k * 3] = rest[i] + (ax / c - rest[i]) * amount;
        tmp[k * 3 + 1] = rest[i + 1] + (ay / c - rest[i + 1]) * amount;
        tmp[k * 3 + 2] = rest[i + 2] + (az / c - rest[i + 2]) * amount;
      });
      list.forEach((v, k) => { rest[v * 3] = tmp[k * 3]; rest[v * 3 + 1] = tmp[k * 3 + 1]; rest[v * 3 + 2] = tmp[k * 3 + 2]; this.#wake(v); });
    }
  }

  /** Smooth the whole selected clay a little (a menu action). */
  relaxAll(mesh) {
    if (!isClay(mesh)) return false;
    this.#detach(mesh);
    const n = this.sim.rest.length / 3;
    this.#relax(Array.from({ length: n }, (_, i) => i), 3, 0.35);
    this.app.doc.commit('Relax clay');
    return true;
  }

  // ------------------------------------------------------------------ physics

  /** Step the surface springs. Call every frame. */
  step(dt) {
    const s = this.sim;
    if (!s || !s.list.length) return;
    if (!this.app.doc.objects.includes(s.mesh) || s.mesh.geometry !== s.geo) { this.sim = null; return; }
    const pos = s.geo.attributes.position.array;
    const { rest, vel, awake } = s;
    const K = SPRING_K * THREE.MathUtils.lerp(1.4, 0.7, this.settings.stiffness);
    const C = 2 * Math.sqrt(K) * SPRING_DAMP;
    const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / steps;
    const next = [];
    for (const v of s.list) {
      const i = v * 3;
      for (let st = 0; st < steps; st++) {
        for (let a = 0; a < 3; a++) {
          const acc = K * (rest[i + a] - pos[i + a]) - C * vel[i + a];
          vel[i + a] += acc * h;
          pos[i + a] += vel[i + a] * h;
        }
      }
      const e = Math.abs(rest[i] - pos[i]) + Math.abs(rest[i + 1] - pos[i + 1]) + Math.abs(rest[i + 2] - pos[i + 2]);
      const sp = Math.abs(vel[i]) + Math.abs(vel[i + 1]) + Math.abs(vel[i + 2]);
      if (e < SLEEP_EPS && sp < SLEEP_EPS * 20 && !this.stroke) {
        pos[i] = rest[i]; pos[i + 1] = rest[i + 1]; pos[i + 2] = rest[i + 2];
        vel[i] = vel[i + 1] = vel[i + 2] = 0;
        awake[v] = 0;
      } else next.push(v);
    }
    s.list = next;
    s.geo.attributes.position.needsUpdate = true;
    s.geo.computeVertexNormals();
    s.geo.boundsTree?.refit();
    s.geo.boundingSphere = null;
    if (!next.length) { s.geo.computeBoundingSphere(); this.emit('settled'); }
  }

  get busy() { return !!this.stroke || !!this.sim?.list.length; }
}

/** Smooth brush falloff: 1 at the centre, 0 at the radius. */
function falloff(u) {
  if (u >= 1) return 0;
  const t = 1 - u * u;
  return t * t * t;
}

/** Wider, gentler falloff for pulls, so dragged clay stretches into a smooth lobe instead of folding. */
function soft(u) {
  if (u >= 1) return 0;
  const t = 1 - u * u;
  return t * t * (0.6 + 0.4 * t);
}

/** Bump just outside the brush edge (for the displaced-material rim). */
function rim(u) {
  if (u < 0.85 || u > 1.45) return 0;
  const t = (u - 1.15) / 0.3;
  return Math.max(0, 1 - t * t);
}
