import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PRIMITIVES } from '../primitives.js';
import { FINISHES } from '../materials.js';

const D2R = Math.PI / 180;
const SHAPES = new Set(['box', 'cylinder', 'sphere', 'cone', 'torus', 'capsule', 'pyramid', 'gear', 'pipe']);
const HEX = /^#[0-9a-f]{6}$/i;
const REVEAL_STAGGER = 0.06; // s between parts "printing" in

const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
const v3 = (a) => new THREE.Vector3(...a);
const quatDeg = (deg) => new THREE.Quaternion().setFromEuler(new THREE.Euler(deg[0] * D2R, deg[1] * D2R, deg[2] * D2R));

/**
 * Executes the co-pilot's tool calls against the scene. Every call is validated here (the model's
 * input is untrusted), mutates the document, and returns a short text result for the model.
 */
export class SceneTools {
  constructor(app) {
    this.app = app;
  }

  /** Context the model needs to resolve "this" and "here". */
  context(pointer) {
    const { doc } = this.app;
    const desc = (o) => o && ({ name: o.userData.name, group: o.userData.group ?? undefined });
    const pointing = pointer ? this.app.pickNear(pointer.x, pointer.y, 30) : null;
    const ground = pointer ? this.app.engine.groundPoint(pointer.x, pointer.y) : null;
    return {
      pointing_at: desc(pointing),
      selected: desc(doc.selected),
      pointer_ground: ground ? ground.toArray().map((n) => +n.toFixed(2)) : null,
      timeline: { duration: this.app.anim.duration, time: +this.app.anim.time.toFixed(2) },
      scene: doc.objects.map((o) => {
        const b = new THREE.Box3().setFromObject(o);
        return {
          name: o.userData.name,
          group: o.userData.group ?? undefined,
          centre: b.getCenter(new THREE.Vector3()).toArray().map((n) => +n.toFixed(2)),
          size: b.getSize(new THREE.Vector3()).toArray().map((n) => +n.toFixed(2)),
          color: o.userData.look.color,
        };
      }),
    };
  }

  /** Run one tool call. Throws on invalid input (reported back to the model as an error result). */
  run(name, input, ctx = {}) {
    const fn = this.tools[name];
    if (!fn) throw new Error(`unknown tool ${name}`);
    if (!input || typeof input !== 'object') throw new Error('input must be an object');
    return fn.call(this, input, ctx);
  }

  get tools() {
    return { build: this.#build, modify: this.#modify, remove: this.#remove, animate: this.#animate, explode: this.#explode, timeline: this.#timeline, look_at: this.#lookAt };
  }

  // ------------------------------------------------------------------ target resolution

  resolve(targets, ctx) {
    if (!Array.isArray(targets)) throw new Error('targets must be an array of names');
    const { doc } = this.app;
    const out = new Set();
    for (const raw of targets) {
      const t = String(raw).trim().toLowerCase();
      if (['this', 'that', 'it', 'selected'].includes(t)) {
        const o = ctx.pointingAt ?? doc.selected;
        if (o) (o.userData.group ? this.#members(o.userData.group) : [o]).forEach((m) => out.add(m));
        continue;
      }
      const byGroup = doc.objects.filter((o) => o.userData.group?.toLowerCase() === t);
      const byName = doc.objects.filter((o) => o.userData.name.toLowerCase() === t);
      const loose = byGroup.length || byName.length ? [] : doc.objects.filter((o) => o.userData.name.toLowerCase().includes(t) || o.userData.group?.toLowerCase().includes(t));
      [...byGroup, ...byName, ...loose].forEach((o) => out.add(o));
    }
    if (!out.size) throw new Error(`nothing matches ${JSON.stringify(targets)}`);
    return [...out];
  }

  #members(group) { return this.app.doc.objects.filter((o) => o.userData.group === group); }

  #bounds(objs) {
    const b = new THREE.Box3();
    objs.forEach((o) => b.expandByObject(o));
    return b;
  }

  // ------------------------------------------------------------------ tools

  #build({ group, origin, parts }, ctx) {
    const { doc, engine } = this.app;
    if (typeof group !== 'string' || !group.trim()) throw new Error('group name required');
    if (!Array.isArray(parts) || !parts.length || parts.length > 80) throw new Error('parts must be 1–80 items');
    group = this.#uniqueGroup(group.trim().slice(0, 40));
    const base = isVec3(origin) ? v3(origin) : this.#placeFor(parts, ctx);
    const made = [];
    parts.forEach((p, i) => {
      if (!SHAPES.has(p.shape)) throw new Error(`part ${i}: unknown shape ${p.shape}`);
      if (!isVec3(p.size) || p.size.some((n) => n <= 0 || n > 60)) throw new Error(`part ${i}: size must be 3 positive numbers`);
      if (!isVec3(p.position)) throw new Error(`part ${i}: position must be [x,y,z]`);
    });
    parts.forEach((p, i) => {
      const { geometry, scale } = shapeGeometry(p.shape, p.size);
      const mesh = doc.add(geometry, {
        kind: p.shape,
        name: `${group} · ${(p.name || p.shape).slice(0, 30)}`,
        group,
        color: HEX.test(p.color ?? '') ? p.color : '#8fa3b8',
        finish: FINISHES[p.finish] ? p.finish : 'metal',
        position: v3(p.position).add(base),
        quaternion: isVec3(p.rotation_deg) ? quatDeg(p.rotation_deg) : undefined,
        scale,
        reveal: false,
      });
      // staggered holographic "print": hidden until its turn, then the scan line sweeps it in
      mesh.visible = false;
      engine.tween(0.001 + i * REVEAL_STAGGER, () => {}, () => { mesh.visible = true; doc.reveal(mesh, 0.55); });
      made.push(mesh);
    });
    doc.commit(`Build ${group}`);
    const b = this.#bounds(made);
    this.lastBuilt = made;
    return `built "${group}" from ${made.length} parts, bounds min ${fmt(b.min)} max ${fmt(b.max)}`;
  }

  #uniqueGroup(name) {
    const taken = new Set(this.app.doc.objects.map((o) => o.userData.group));
    if (!taken.has(name)) return name;
    let i = 2;
    while (taken.has(`${name} ${i}`)) i++;
    return `${name} ${i}`;
  }

  /** Where to put a new assembly: under the user's pointer, else beside everything that exists. */
  #placeFor(parts, ctx) {
    if (ctx.ground) return ctx.ground.clone().setY(0);
    const objs = this.app.doc.objects;
    if (!objs.length) return new THREE.Vector3();
    const scene = this.#bounds(objs);
    let minX = Infinity, maxX = -Infinity;
    for (const p of parts) { minX = Math.min(minX, p.position[0] - p.size[0] / 2); maxX = Math.max(maxX, p.position[0] + p.size[0] / 2); }
    return new THREE.Vector3(scene.max.x + 1.5 - minX, 0, 0);
  }

  #modify({ targets, position, move_by, rotate_deg, scale_by, color, finish }, ctx) {
    const objs = this.resolve(targets, ctx);
    const { doc } = this.app;
    const pivot = this.#bounds(objs).getCenter(new THREE.Vector3());
    const delta = new THREE.Vector3();
    if (Array.isArray(position) && position.length === 3 && position.some(Number.isFinite)) {
      // absolute move of the centre; a null component keeps that axis
      delta.set(...position.map((n, i) => (Number.isFinite(n) ? n - pivot.getComponent(i) : 0)));
    }
    if (isVec3(move_by)) delta.add(v3(move_by));
    const R = isVec3(rotate_deg) ? quatDeg(rotate_deg) : null;
    const k = Number.isFinite(scale_by) && scale_by > 0.05 && scale_by < 20 ? scale_by : null;
    for (const o of objs) {
      if (R) { o.position.sub(pivot).applyQuaternion(R).add(pivot); o.quaternion.premultiply(R); }
      if (k) { o.position.sub(pivot).multiplyScalar(k).add(pivot); o.scale.multiplyScalar(k); }
      o.position.add(delta);
      if (HEX.test(color ?? '') || FINISHES[finish]) doc.setAppearance(o, { color: HEX.test(color ?? '') ? color : undefined, finish: FINISHES[finish] ? finish : undefined });
    }
    doc.commit('Voice edit');
    return `modified ${objs.length} object(s)`;
  }

  #remove({ targets }, ctx) {
    const objs = this.resolve(targets, ctx);
    objs.forEach((o) => this.app.doc.remove(o));
    this.app.doc.commit('Voice delete');
    return `removed ${objs.length} object(s)`;
  }

  #animate({ targets, keys }, ctx) {
    const objs = this.resolve(targets, ctx);
    if (!Array.isArray(keys) || keys.length < 2 || keys.length > 60) throw new Error('keys must have 2–60 entries');
    for (const k of keys) {
      if (!Number.isFinite(k.t) || k.t < 0 || k.t > 120) throw new Error('every key needs t in seconds');
      if (!isVec3(k.offset)) throw new Error('every key needs offset [x,y,z]');
    }
    const sorted = [...keys].sort((a, b) => a.t - b.t);
    const { anim } = this.app;
    const pivot = this.#bounds(objs).getCenter(new THREE.Vector3());
    for (const o of objs) {
      const p0 = o.position.clone(), q0 = o.quaternion.clone();
      o.userData.keys = sorted.map((k) => {
        const R = isVec3(k.rotation_deg) ? quatDeg(k.rotation_deg) : new THREE.Quaternion();
        const p = p0.clone().sub(pivot).applyQuaternion(R).add(pivot).add(v3(k.offset));
        return { t: k.t, p: p.toArray(), q: R.clone().multiply(q0).toArray(), s: o.scale.toArray(), e: !!k.ease };
      });
    }
    anim.duration = Math.max(anim.duration, sorted.at(-1).t + 0.5);
    anim.emit('keys');
    this.app.doc.commit('Voice animate');
    return `animated ${objs.length} object(s) from t=${sorted[0].t}s to t=${sorted.at(-1).t}s`;
  }

  #explode({ targets, t, power }, ctx) {
    const objs = this.resolve(targets, ctx);
    if (!Number.isFinite(t) || t < 0 || t > 120) throw new Error('t must be a time in seconds');
    const pw = Number.isFinite(power) ? Math.min(8, Math.max(0.5, power)) : 3.2;
    let seed = 1337;
    // where is it at the moment of impact? (evaluate its animation) → nearby objects become solid for the debris
    const { anim } = this.app;
    const saved = anim.time;
    anim.setTime(t); anim.update(0);
    const hit = this.#bounds(objs).expandByScalar(2.5);
    const mine = new Set(objs);
    const colliders = this.app.doc.objects
      .filter((o) => !mine.has(o) && !o.userData.fx)
      .map((o) => new THREE.Box3().setFromObject(o))
      .filter((b) => b.intersectsBox(hit) && b.max.y > 0.05)
      .sort((a, b) => a.distanceToPoint(hit.getCenter(new THREE.Vector3())) - b.distanceToPoint(hit.getCenter(new THREE.Vector3())))
      .slice(0, 16)
      .map((b) => [b.min.toArray().map((n) => +n.toFixed(3)), b.max.toArray().map((n) => +n.toFixed(3))]);
    // moving into something solid at the moment it blows → debris rebounds instead of flying through it
    const blocked = colliders.length && objs.some((o) => {
      const k = o.userData.keys;
      return k.length >= 2 && Math.abs(t - k.at(-1).t) < 0.3;
    });
    anim.setTime(saved); anim.update(0);
    for (const o of objs) {
      o.geometry.computeBoundingBox();
      const size = o.geometry.boundingBox.getSize(new THREE.Vector3()).multiply(o.scale);
      const res = Math.round(THREE.MathUtils.clamp(Math.max(size.x, size.y, size.z) / 0.14, 3, 14));
      o.userData.fx = { type: 'shatter', t: +t.toFixed(3), res, power: pw, seed: seed++, colliders, inherit: blocked ? -0.3 : 1 };
    }
    anim.duration = Math.max(anim.duration, t + 3);
    this.app.doc.commit('Voice explode');
    return `${objs.length} object(s) shatter at t=${t}s`;
  }

  #timeline({ duration, play }) {
    const { anim } = this.app;
    if (Number.isFinite(duration) && duration > 0.5 && duration <= 120) anim.duration = duration;
    anim.emit('keys');
    if (play) { anim.setTime(0); anim.play(); }
    return `timeline ${anim.duration.toFixed(1)}s${play ? ', playing' : ''}`;
  }

  #lookAt({ targets } = {}, ctx) {
    const objs = targets?.length ? this.resolve(targets, ctx) : this.app.doc.objects;
    if (!objs.length) return 'nothing to look at';
    this.frame(objs);
    return `camera framed ${objs.length} object(s)`;
  }

  /** Fly the camera so the objects fill the view, keeping the current viewing direction. */
  frame(objs, duration = 1.1) {
    const { engine } = this.app;
    const sphere = this.#bounds(objs).getBoundingSphere(new THREE.Sphere());
    const fov = engine.camera.fov * D2R;
    const dist = Math.max(3, (sphere.radius / Math.sin(fov / 2)) * 0.95);
    const dir = engine.camera.position.clone().sub(engine.controls.target).normalize();
    engine.flyToView(sphere.center.clone().addScaledVector(dir, dist), sphere.center.clone(), duration);
  }
}

/** Geometry for a part of a given bounding size. Boxes are rebuilt exactly (crisp bevels); others are scaled. */
function shapeGeometry(shape, size) {
  if (shape === 'box') {
    const r = Math.min(0.04, Math.min(...size) * 0.2);
    return { geometry: new RoundedBoxGeometry(size[0], size[1], size[2], 2, r), scale: undefined };
  }
  const g = PRIMITIVES[shape].build();
  g.computeBoundingBox();
  const s = g.boundingBox.getSize(new THREE.Vector3());
  return { geometry: g, scale: new THREE.Vector3(size[0] / s.x, size[1] / s.y, size[2] / s.z) };
}

const fmt = (v) => `[${v.toArray().map((n) => n.toFixed(1)).join(', ')}]`;
