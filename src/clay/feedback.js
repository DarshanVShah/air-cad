import * as THREE from 'three';

/**
 * Feedback for sculpting with bare hands. There's nothing to touch, so the clay has to *show* and
 * *sound* like it's being touched:
 *  - a brush ring that sits on the surface, sized to the brush, and tightens and turns amber on contact
 *  - a mirrored ghost ring when symmetry is on
 *  - a tension line from your hand to the clay when a pull is straining against its stretch limit
 *  - a soft "squish" sound whose loudness follows pressure and speed, and whose pitch rises with strain,
 *    plus a thock on contact and a tick when the clay settles
 */
export class BrushCursor {
  constructor(scene) {
    this.group = new THREE.Group();
    this.group.renderOrder = 10;
    scene.add(this.group);
    this.ring = makeRing(0x46d9ff);
    this.ghost = makeRing(0x46d9ff, 0.35);
    this.group.add(this.ring, this.ghost);
    const lg = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.line = new THREE.Line(lg, new THREE.LineDashedMaterial({ color: 0xffa63d, dashSize: 0.06, gapSize: 0.04, transparent: true, depthTest: false, toneMapped: false }));
    this.line.frustumCulled = false;
    this.group.add(this.line);
    this.hide();
    this.pulse = 0;
  }

  hide() { this.ring.visible = this.ghost.visible = this.line.visible = false; }

  /**
   * hit: { mesh, point, normal } in world space. state: { radius, contact, pressure, strain, symmetry, time }
   */
  show(hit, st) {
    const { ring, ghost } = this;
    const k = st.contact ? 0.86 - Math.min(0.25, (st.pressure - 1) * 0.15) : 1;
    place(ring, hit.point, hit.normal, st.radius * k);
    const hot = new THREE.Color(st.contact ? 0xffa63d : 0x46d9ff);
    if (st.strain > 0.05) hot.lerp(new THREE.Color(0xff3d6e), Math.min(1, st.strain));
    ring.material.color.copy(hot);
    ring.material.opacity = st.contact ? 1 : 0.75 + Math.sin(st.time * 5) * 0.15;
    ring.children[0].material.color.copy(hot);
    ring.visible = true;
    ghost.visible = false;
    if (st.symmetry) {
      const p = hit.mesh.worldToLocal(hit.point.clone());
      if (Math.abs(p.x) > st.radius * 0.35 / hit.mesh.scale.x) {
        const inv = hit.mesh.matrixWorld.clone().invert();
        const nl = hit.normal.clone().transformDirection(inv);
        const mp = new THREE.Vector3(-p.x, p.y, p.z).applyMatrix4(hit.mesh.matrixWorld);
        const mn = new THREE.Vector3(-nl.x, nl.y, nl.z).transformDirection(hit.mesh.matrixWorld);
        place(ghost, mp, mn, st.radius * k);
        ghost.material.color.copy(hot);
        ghost.visible = true;
      }
    }
  }

  setTension(t) {
    if (!t || t.strain < 0.04) { this.line.visible = false; return; }
    const a = this.line.geometry.attributes.position;
    a.setXYZ(0, t.from.x, t.from.y, t.from.z);
    a.setXYZ(1, t.to.x, t.to.y, t.to.z);
    a.needsUpdate = true;
    this.line.computeLineDistances();
    this.line.material.color.set(0xffa63d).lerp(new THREE.Color(0xff3d6e), t.strain);
    this.line.material.opacity = 0.4 + t.strain * 0.6;
    this.line.visible = true;
  }
}

function makeRing(color, opacity = 1) {
  const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, depthTest: false, side: THREE.DoubleSide, toneMapped: false });
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.93, 1, 64), mat);
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.06, 16), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }));
  ring.add(dot);
  ring.raycast = () => {};
  dot.raycast = () => {};
  ring.renderOrder = dot.renderOrder = 10;
  return ring;
}

function place(m, p, n, r) {
  m.position.copy(p).addScaledVector(n, 0.004);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
  m.scale.setScalar(Math.max(0.01, r));
}

/** Procedural clay sounds with Web Audio (no files). Starts on the first user gesture. */
export class ClayAudio {
  constructor() {
    this.enabled = true;
    this.ctx = null;
  }

  #init() {
    if (this.ctx || !this.enabled) return !!this.ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    const ctx = (this.ctx = new AC());
    this.master = ctx.createGain();
    this.master.gain.value = 0.55;
    this.master.connect(ctx.destination);
    // continuous squish: brown noise → band-pass → gain (silent until there's contact)
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
    this.noiseBuf = buf;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    this.band = ctx.createBiquadFilter();
    this.band.type = 'bandpass';
    this.band.frequency.value = 300;
    this.band.Q.value = 1.4;
    this.squish = ctx.createGain();
    this.squish.gain.value = 0;
    src.connect(this.band).connect(this.squish).connect(this.master);
    src.start();
    return true;
  }

  /** Call from any click/keypress so the browser lets audio start. */
  unlock() {
    if (this.#init() && this.ctx.state === 'suspended') this.ctx.resume();
  }

  setEnabled(on) {
    this.enabled = on;
    if (this.ctx) this.master.gain.setTargetAtTime(on ? 0.55 : 0, this.ctx.currentTime, 0.05);
  }

  /** Per frame while sculpting. pressure ~0..2, speed px/s, strain 0..1. */
  contact({ contact, pressure, speed, strain }) {
    if (!this.ctx || !this.enabled) return;
    const t = this.ctx.currentTime;
    const move = Math.min(1, speed / 900);
    const level = contact ? Math.min(0.9, 0.05 + 0.25 * pressure * (0.25 + move) + strain * 0.25) : 0;
    this.squish.gain.setTargetAtTime(level, t, 0.04);
    this.band.frequency.setTargetAtTime(220 + move * 320 + strain * 900, t, 0.05);
    this.band.Q.setTargetAtTime(1.2 + strain * 5, t, 0.08);
  }

  /** Soft thock when the brush first touches the clay. */
  thock(intensity = 1) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.12);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.35 * intensity, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.2);
    const n = ctx.createBufferSource();
    n.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = 900;
    const ng = ctx.createGain();
    ng.gain.setValueAtTime(0.25 * intensity, t);
    ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
    n.connect(f).connect(ng).connect(this.master);
    n.start(t, Math.random()); n.stop(t + 0.08);
  }

  /** Quiet tick when a stroke lets go and the clay settles. */
  tick(pitch = 1) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'triangle';
    o.frequency.setValueAtTime(660 * pitch, t);
    o.frequency.exponentialRampToValueAtTime(990 * pitch, t + 0.05);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.18);
    o.connect(g).connect(this.master);
    o.start(t); o.stop(t + 0.2);
  }
}
