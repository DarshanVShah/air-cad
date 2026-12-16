import * as THREE from 'three';
import { evaluate } from './anim.js';

const BAKE_FPS = 60;
const SUBSTEPS = 4;
const GRAVITY = -9.8;
const MAX_SECONDS = 12;

/**
 * Timeline effects. Right now: SHATTER — at time `t` the object bursts into small cubes.
 * The debris physics is simulated once (deterministic, seeded) and baked, so playback can be
 * scrubbed, looped and rendered frame-exact.
 */
export class Effects {
  constructor(app) {
    this.app = app;
    this.live = new Map(); // object → { sig, mesh, frames, n, t0 }
    const dirty = () => { this.dirty = true; };
    app.doc.addEventListener('commit', dirty);
    app.doc.addEventListener('restore', dirty);
    app.anim.addEventListener('keys', dirty);
    this.dirty = true;
  }

  /** Called every frame (and per rendered frame) with the timeline time. */
  update(time) {
    const { doc } = this.app;
    if (this.dirty) this.#sync();
    for (const [obj, fx] of this.live) {
      if (!doc.objects.includes(obj)) continue;
      const on = time >= fx.t0;
      obj.visible = !on;
      fx.mesh.visible = on;
      if (on) this.#pose(fx, time - fx.t0);
    }
  }

  #sync() {
    this.dirty = false;
    const { doc } = this.app;
    for (const [obj, fx] of this.live) {
      const sig = signature(obj);
      if (!doc.objects.includes(obj) || !obj.userData.fx || fx.sig !== sig) {
        fx.mesh.removeFromParent();
        fx.mesh.geometry.dispose();
        fx.mesh.material.dispose();
        this.live.delete(obj);
        obj.visible = true;
      }
    }
    for (const obj of doc.objects) {
      if (obj.userData.fx?.type === 'shatter' && !this.live.has(obj)) this.live.set(obj, this.#build(obj));
    }
  }

  #build(obj) {
    const { anim, engine } = this.app;
    const cfg = { res: 6, power: 3.2, ...obj.userData.fx };
    const rand = mulberry32(cfg.seed ?? 7);

    // object pose at the moment of impact (and its velocity, so debris carries the motion)
    const proxy = new THREE.Object3D();
    const poseAt = (t) => {
      proxy.position.copy(obj.position); proxy.quaternion.copy(obj.quaternion); proxy.scale.copy(obj.scale);
      if (obj.userData.keys.length) evaluate(proxy, t, obj.userData.keys);
      proxy.updateMatrixWorld(true);
      return proxy.matrixWorld.clone();
    };
    const M = poseAt(cfg.t);
    const M2 = poseAt(cfg.t - 1 / 30);
    const centre = new THREE.Vector3().setFromMatrixPosition(M);
    // carried momentum; `inherit` < 0 makes debris rebound (e.g. a crash into a wall)
    const inherit = centre.clone().sub(new THREE.Vector3().setFromMatrixPosition(M2)).multiplyScalar(30 * (cfg.inherit ?? 1));
    // solid boxes the debris bounces off (deck, wall...): [[minX,minY,minZ],[maxX,maxY,maxZ]]
    const colliders = (cfg.colliders ?? []).map(([mn, mx]) => new THREE.Box3(new THREE.Vector3(...mn), new THREE.Vector3(...mx)));
    const qObj = new THREE.Quaternion().setFromRotationMatrix(M);
    const sObj = new THREE.Vector3().setFromMatrixScale(M);

    // voxelise the solid: grid cells whose centre is inside the mesh (ray parity test)
    const g = obj.geometry;
    g.computeBoundingBox();
    const box = g.boundingBox;
    const size = box.getSize(new THREE.Vector3());
    const cell = Math.max(size.x, size.y, size.z) / cfg.res;
    const dims = size.clone().divideScalar(cell).ceil().max(new THREE.Vector3(1, 1, 1));
    const probe = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    const ray = new THREE.Raycaster();
    const dir = new THREE.Vector3(1, 0.0137, 0.0071).normalize();
    const locals = [];
    for (let i = 0; i < dims.x; i++) for (let j = 0; j < dims.y; j++) for (let k = 0; k < dims.z; k++) {
      const p = new THREE.Vector3(
        box.min.x + (i + 0.5) * (size.x / dims.x),
        box.min.y + (j + 0.5) * (size.y / dims.y),
        box.min.z + (k + 0.5) * (size.z / dims.z),
      );
      ray.set(p, dir);
      if (ray.intersectObject(probe, false).length % 2 === 1) locals.push(p);
    }
    probe.material.dispose();
    const n = locals.length;

    // piece size in world space (cells are cubes in local space; non-uniform scale is averaged)
    const cellVec = new THREE.Vector3(size.x / dims.x, size.y / dims.y, size.z / dims.z).multiply(sObj);
    const pieceGeo = new THREE.BoxGeometry(cellVec.x * 0.94, cellVec.y * 0.94, cellVec.z * 0.94);
    const half = Math.max(cellVec.x, cellVec.y, cellVec.z) * 0.47;

    // simulate
    const steps = Math.ceil(Math.min(MAX_SECONDS, anim.duration - cfg.t + 0.5) * BAKE_FPS);
    const frames = new Float32Array(Math.max(1, steps + 1) * n * 7);
    const P = [], V = [], Q = [], W = [];
    for (const lp of locals) {
      const wp = lp.clone().applyMatrix4(M);
      const out = wp.clone().sub(centre);
      const r = out.length() || 1e-3;
      out.divideScalar(r).add(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(0.6)).normalize();
      const v = inherit.clone().addScaledVector(out, cfg.power * (0.55 + rand() * 0.9)).add(new THREE.Vector3(0, cfg.power * 0.55 * rand(), 0));
      P.push(wp); V.push(v); Q.push(qObj.clone());
      W.push(new THREE.Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize().multiplyScalar(4 + rand() * 12));
    }
    const dt = 1 / (BAKE_FPS * SUBSTEPS);
    const dq = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), ax = new THREE.Vector3();
    const write = (f) => {
      for (let i = 0; i < n; i++) {
        const o = (f * n + i) * 7;
        frames[o] = P[i].x; frames[o + 1] = P[i].y; frames[o + 2] = P[i].z;
        frames[o + 3] = Q[i].x; frames[o + 4] = Q[i].y; frames[o + 5] = Q[i].z; frames[o + 6] = Q[i].w;
      }
    };
    write(0);
    for (let f = 1; f <= steps; f++) {
      for (let s = 0; s < SUBSTEPS; s++) {
        for (let i = 0; i < n; i++) {
          const p = P[i], v = V[i], w = W[i], q = Q[i];
          v.y += GRAVITY * dt;
          v.multiplyScalar(1 - 0.12 * dt); // air drag
          p.addScaledVector(v, dt);
          const wl = w.length();
          if (wl > 1e-4) { dq.setFromAxisAngle(ax.copy(w).divideScalar(wl), wl * dt); q.premultiply(dq).normalize(); }
          if (p.y < half) { // floor contact: bounce, friction, spin damping, settle flat
            p.y = half;
            if (v.y < 0) v.y = -v.y * 0.32;
            v.x *= 0.86; v.z *= 0.86;
            w.multiplyScalar(0.8);
            if (Math.abs(v.y) < 0.4) {
              v.y = 0;
              q.slerp(nearestFlat(q, up), 0.08);
            }
          }
          for (const c of colliders) collide(p, v, w, q, c, half, up);
        }
      }
      write(f);
    }

    // material: a plain copy of the object's look (no custom shader hooks), with an energy flash
    const src = obj.userData.look.solid;
    const mat = new THREE.MeshPhysicalMaterial();
    mat.copy(src);
    mat.onBeforeCompile = () => {};
    mat.side = THREE.FrontSide;
    mat.userData.baseEmissive = src.emissive.clone();
    mat.userData.baseIntensity = src.emissiveIntensity;
    mat.userData.flash = new THREE.Color(obj.userData.look.color).lerp(new THREE.Color('#ffb46b'), 0.5);

    const mesh = new THREE.InstancedMesh(pieceGeo, mat, n);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.visible = false;
    engine.scene.add(mesh);
    return { sig: signature(obj), mesh, frames, n, steps, t0: cfg.t };
  }

  #pose(fx, dt) {
    const f = Math.min(fx.steps, dt * BAKE_FPS);
    const f0 = Math.floor(f), f1 = Math.min(fx.steps, f0 + 1), u = f - f0;
    const p = new THREE.Vector3(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), m = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
    const a = fx.frames;
    for (let i = 0; i < fx.n; i++) {
      const o0 = (f0 * fx.n + i) * 7, o1 = (f1 * fx.n + i) * 7;
      p.set(a[o0] + (a[o1] - a[o0]) * u, a[o0 + 1] + (a[o1 + 1] - a[o0 + 1]) * u, a[o0 + 2] + (a[o1 + 2] - a[o0 + 2]) * u);
      q0.set(a[o0 + 3], a[o0 + 4], a[o0 + 5], a[o0 + 6]);
      q1.set(a[o1 + 3], a[o1 + 4], a[o1 + 5], a[o1 + 6]);
      q0.slerp(q1, u);
      fx.mesh.setMatrixAt(i, m.compose(p, q0, one));
    }
    fx.mesh.instanceMatrix.needsUpdate = true;
    // hot flash at the moment of the burst, cooling off over ~0.6 s
    const mat = fx.mesh.material;
    const heat = Math.exp(-dt * 5);
    mat.emissive.copy(mat.userData.baseEmissive).lerp(mat.userData.flash, heat);
    mat.emissiveIntensity = mat.userData.baseIntensity + heat * 2.2;
  }
}

/** The orientation closest to q that has a face lying flat (some local axis pointing straight up/down). */
function nearestFlat(q, up) {
  const axes = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  let best = null, bestDot = -1;
  for (const a of axes) {
    const w = a.applyQuaternion(q);
    const d = Math.abs(w.dot(up));
    if (d > bestDot) { bestDot = d; best = w.multiplyScalar(Math.sign(w.dot(up)) || 1); }
  }
  return new THREE.Quaternion().setFromUnitVectors(best, up).multiply(q);
}

/** Push a piece out of a solid box along the shallowest axis and bounce it (resting on top behaves like the floor). */
function collide(p, v, w, q, box, half, up) {
  const lo = [box.min.x - half, box.min.y - half, box.min.z - half];
  const hi = [box.max.x + half, box.max.y + half, box.max.z + half];
  const P = [p.x, p.y, p.z];
  if (P[0] <= lo[0] || P[0] >= hi[0] || P[1] <= lo[1] || P[1] >= hi[1] || P[2] <= lo[2] || P[2] >= hi[2]) return;
  let axis = 0, side = 0, best = Infinity;
  for (let k = 0; k < 3; k++) {
    const dLo = P[k] - lo[k], dHi = hi[k] - P[k];
    if (dLo < best) { best = dLo; axis = k; side = -1; }
    if (dHi < best) { best = dHi; axis = k; side = 1; }
  }
  const key = 'xyz'[axis];
  p[key] = side < 0 ? lo[axis] : hi[axis];
  if (v[key] * side < 0) v[key] = -v[key] * 0.32;
  if (axis === 1 && side > 0) { // landed on top: friction + settle like on the floor
    v.x *= 0.86; v.z *= 0.86;
    w.multiplyScalar(0.8);
    if (Math.abs(v.y) < 0.4) { v.y = 0; q.slerp(nearestFlat(q, up), 0.08); }
  } else {
    w.multiplyScalar(0.9);
  }
}

function signature(obj) {
  const u = obj.userData;
  return JSON.stringify([u.fx, u.keys.length, u.keys[0]?.t, u.keys.at(-1)?.t, obj.geometry.uuid, u.look.color, u.look.finish,
    obj.position.toArray().map((v) => v.toFixed(3)), obj.scale.toArray().map((v) => v.toFixed(3))]);
}

function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
