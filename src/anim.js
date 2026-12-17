import * as THREE from 'three';

const _q = new THREE.Quaternion();
const SAMPLE_RATE = 24; // performance capture samples / second

/**
 * Keyframe animation for document objects.
 * key = { t, p:[x,y,z], q:[x,y,z,w], s:[x,y,z], e:boolean (ease the segment that starts here) }
 */
export class Animator extends EventTarget {
  constructor(doc) {
    super();
    this.doc = doc;
    this.duration = 6;
    this.time = 0;
    this.playing = false;
    this.loop = true;
    this.autoKey = false;
    this.armed = false; // record armed: next grab gets captured
    this.capture = null; // { mesh, start, samples, lastSample }
    this.held = new Set(); // objects currently driven by the user — never overwritten by playback
    this.dirty = true;
  }

  emit(type) { this.dispatchEvent(new Event(type)); }

  setTime(t) {
    this.time = THREE.MathUtils.clamp(t, 0, this.duration);
    this.dirty = true;
    this.emit('time');
  }

  play() { if (this.time >= this.duration - 1e-3) this.time = 0; this.playing = true; this.emit('state'); }
  pause() { this.playing = false; this.emit('state'); }
  toggle() { this.playing ? this.pause() : this.play(); }

  hasKeys() { return this.doc.objects.some((o) => o.userData.keys.length); }

  update(dt) {
    if (this.playing) {
      this.time += dt;
      if (this.time > this.duration) {
        if (this.capture) { this.time = this.duration; this.endCapture(); this.pause(); }
        else if (this.loop) this.time %= this.duration;
        else { this.time = this.duration; this.pause(); }
      }
      this.dirty = true;
      this.emit('time');
    }
    if (this.capture && this.playing) this.#sample();
    if (!this.dirty) return;
    this.dirty = false;
    for (const o of this.doc.objects) {
      if (o.userData.keys.length && !this.held.has(o)) evaluate(o, this.time);
    }
  }

  // ---------- keyframes ----------

  static keyFrom(mesh, t, ease = true) {
    return { t, p: mesh.position.toArray(), q: mesh.quaternion.toArray(), s: mesh.scale.toArray(), e: ease };
  }

  setKey(mesh, t = this.time, ease = true) {
    const keys = mesh.userData.keys;
    const k = Animator.keyFrom(mesh, t, ease);
    const i = keys.findIndex((x) => Math.abs(x.t - t) < 1 / 60);
    if (i >= 0) keys[i] = k; else keys.push(k);
    keys.sort((a, b) => a.t - b.t);
    this.emit('keys');
  }

  removeKeyAt(mesh, t = this.time) {
    const keys = mesh.userData.keys;
    const i = keys.findIndex((x) => Math.abs(x.t - t) < 0.08);
    if (i >= 0) { keys.splice(i, 1); this.emit('keys'); return true; }
    return false;
  }

  clearKeys(mesh) { mesh.userData.keys = []; this.emit('keys'); }

  turntable(mesh, turns = 1) {
    const keys = [];
    const base = mesh.quaternion.clone();
    const steps = 8 * turns;
    for (let i = 0; i <= steps; i++) {
      const t = (i / steps) * this.duration;
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), (i / steps) * Math.PI * 2 * turns).multiply(base);
      keys.push({ t, p: mesh.position.toArray(), q: q.toArray(), s: mesh.scale.toArray(), e: false });
    }
    mesh.userData.keys = keys;
    this.emit('keys');
  }

  /** Hover-bob + spin "presentation" animation. */
  float(mesh) {
    const keys = [];
    const p0 = mesh.position.clone();
    const base = mesh.quaternion.clone();
    const n = 12;
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const t = u * this.duration;
      const p = p0.clone().add(new THREE.Vector3(0, 0.25 + Math.sin(u * Math.PI * 2) * 0.2, 0));
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), u * Math.PI * 2).multiply(base);
      keys.push({ t, p: p.toArray(), q: q.toArray(), s: mesh.scale.toArray(), e: false });
    }
    mesh.userData.keys = keys;
    this.emit('keys');
  }

  // ---------- performance capture ----------

  beginCapture(mesh) {
    this.armed = false;
    this.capture = { mesh, start: this.time, samples: [], lastSample: -1 };
    this.held.add(mesh);
    this.play();
    this.emit('state');
  }

  #sample() {
    const c = this.capture;
    if (c.lastSample >= 0 && this.time - c.lastSample < 1 / SAMPLE_RATE) return;
    c.lastSample = this.time;
    c.samples.push(Animator.keyFrom(c.mesh, this.time, false));
  }

  endCapture() {
    const c = this.capture;
    if (!c) return;
    this.capture = null;
    if (c.samples.length) {
      const end = c.samples[c.samples.length - 1].t;
      const keys = c.mesh.userData.keys.filter((k) => k.t < c.start - 1e-3 || k.t > end + 1e-3);
      c.mesh.userData.keys = [...keys, ...c.samples].sort((a, b) => a.t - b.t);
    }
    this.pause();
    this.emit('keys');
    this.emit('captured');
  }

  // ---------- export ----------

  /** Bake every animated object to a glTF AnimationClip (30 fps). */
  toClip(nameOf) {
    const tracks = [];
    const fps = 30;
    for (const o of this.doc.objects) {
      if (!o.userData.keys.length) continue;
      const times = [], P = [], Q = [], S = [];
      const proxy = new THREE.Object3D();
      for (let f = 0; f <= Math.round(this.duration * fps); f++) {
        const t = f / fps;
        evaluate(proxy, t, o.userData.keys);
        times.push(t);
        P.push(...proxy.position.toArray());
        Q.push(...proxy.quaternion.toArray());
        S.push(...proxy.scale.toArray());
      }
      const n = nameOf(o);
      tracks.push(new THREE.VectorKeyframeTrack(`${n}.position`, times, P));
      tracks.push(new THREE.QuaternionKeyframeTrack(`${n}.quaternion`, times, Q));
      tracks.push(new THREE.VectorKeyframeTrack(`${n}.scale`, times, S));
    }
    return tracks.length ? new THREE.AnimationClip('AirCAD', this.duration, tracks) : null;
  }
}

function ease(u) { return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2; }

function catmull(p0, p1, p2, p3, u, i) {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (2 * p1[i] + (-p0[i] + p2[i]) * u + (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * u2 + (-p0[i] + 3 * p1[i] - 3 * p2[i] + p3[i]) * u3);
}

export function evaluate(obj, t, keys = obj.userData.keys) {
  if (!keys.length) return;
  if (t <= keys[0].t || keys.length === 1) return applyKey(obj, keys[0]);
  const last = keys[keys.length - 1];
  if (t >= last.t) return applyKey(obj, last);
  let i = 0;
  while (i < keys.length - 2 && keys[i + 1].t <= t) i++;
  const k0 = keys[Math.max(0, i - 1)], k1 = keys[i], k2 = keys[i + 1], k3 = keys[Math.min(keys.length - 1, i + 2)];
  let u = (t - k1.t) / Math.max(1e-6, k2.t - k1.t);
  if (k1.e) u = ease(u);
  obj.position.set(catmull(k0.p, k1.p, k2.p, k3.p, u, 0), catmull(k0.p, k1.p, k2.p, k3.p, u, 1), catmull(k0.p, k1.p, k2.p, k3.p, u, 2));
  obj.quaternion.fromArray(k1.q).slerp(_q.fromArray(k2.q), u);
  obj.scale.set(
    k1.s[0] + (k2.s[0] - k1.s[0]) * u,
    k1.s[1] + (k2.s[1] - k1.s[1]) * u,
    k1.s[2] + (k2.s[2] - k1.s[2]) * u,
  );
}

function applyKey(obj, k) {
  obj.position.fromArray(k.p);
  obj.quaternion.fromArray(k.q);
  obj.scale.fromArray(k.s);
}
