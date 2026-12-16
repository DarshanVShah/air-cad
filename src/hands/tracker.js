import * as THREE from 'three';
import { FilesetResolver, HandLandmarker } from '@mediapipe/tasks-vision';
import { OneEuro } from './filters.js';

const MODEL_URL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const WASM_BASE = new URL('mediapipe', document.baseURI).href.replace(/\/$/, '');

// Pinch thresholds as a fraction of hand size (wrist → middle knuckle), with hysteresis.
const PINCH_ON = 0.3, PINCH_OFF = 0.45;
const MID_ON = 0.34, MID_OFF = 0.5;
const PINCH_STICKY_OFF = 0.62; // while holding an object, opening a bit (e.g. tilting to inspect) must not drop it
const LOST_GRACE_MS = 320;

export const LM = { WRIST: 0, THUMB_TIP: 4, INDEX_MCP: 5, INDEX_PIP: 6, INDEX_TIP: 8, MIDDLE_MCP: 9, MIDDLE_PIP: 10, MIDDLE_TIP: 12, RING_PIP: 14, RING_TIP: 16, PINKY_MCP: 17, PINKY_PIP: 18, PINKY_TIP: 20 };

/** A stable tracked hand. Slots persist across frames so gestures don't jump between hands. */
class Hand {
  constructor(id) {
    this.id = id;
    this.present = false;
    this.lastSeen = 0;
    this.label = '';
    this.lm = Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 })); // smoothed, mirrored, 0..1
    this.world = Array.from({ length: 21 }, () => new THREE.Vector3()); // camera space, metres
    this.cursor = { x: 0, y: 0 }; // screen px (pinch point)
    this.palm = { x: 0, y: 0 }; // screen px (palm centre — barely moves when fingers open/close)
    this.pinch = { ratio: 1, down: false, strength: 0, frames: 0, firm: false };
    this.fist = { down: false, frames: 0 };
    this.flat = { down: false, frames: 0 }; // open hand lying flat (palm up/down): cancel / zoom out
    this.sideFist = { down: false, frames: 0 }; // fist with the palm facing sideways: zoom in
    this.normal = new THREE.Vector3();
    this.mid = { ratio: 1, down: false, strength: 0, frames: 0 };
    this.scale = 0.2;
    this.quat = new THREE.Quaternion();
    this.pose = 'other';
    this.lmF = Array.from({ length: 63 }, () => new OneEuro(1.6, 6));
    this.wF = Array.from({ length: 63 }, () => new OneEuro(2.0, 25));
    this.cxF = new OneEuro(1.1, 0.012);
    this.cyF = new OneEuro(1.1, 0.012);
    this.sF = new OneEuro(0.6, 2.5);
    this.pxF = new OneEuro(1.0, 0.01);
    this.pyF = new OneEuro(1.0, 0.01);
  }

  reset() {
    [...this.lmF, ...this.wF, this.cxF, this.cyF, this.sF, this.pxF, this.pyF].forEach((f) => f.reset());
    for (const g of [this.pinch, this.mid, this.fist, this.flat, this.sideFist]) { g.down = false; g.frames = 0; }
  }
}

export class HandTracker {
  constructor() {
    this.hands = [new Hand(0), new Hand(1)];
    this.ready = false;
    this.video = document.createElement('video');
    this.video.playsInline = true;
    this.video.muted = true;
    this.lastVideoTime = -1;
    this.latency = 0;
    this.rate = 0;
    this._frames = 0;
    this._rateT = performance.now();
    // Active region of the camera image that maps to the full screen (you don't need to reach the edges).
    this.region = { x0: 0.12, x1: 0.88, y0: 0.1, y1: 0.75 };
  }

  async init(onStatus = () => {}) {
    onStatus('Requesting camera…');
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 }, facingMode: 'user' },
      audio: false,
    });
    this.video.srcObject = stream;
    await this.video.play();

    onStatus('Loading vision runtime…');
    const fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    onStatus('Loading hand model…');
    const opts = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.6,
      minHandPresenceConfidence: 0.6,
      minTrackingConfidence: 0.5,
    });
    try {
      this.landmarker = await HandLandmarker.createFromOptions(fileset, opts('GPU'));
      this.delegate = 'GPU';
    } catch (e) {
      console.warn('GPU delegate unavailable, falling back to CPU', e);
      this.landmarker = await HandLandmarker.createFromOptions(fileset, opts('CPU'));
      this.delegate = 'CPU';
    }
    this.ready = true;
    onStatus(`Tracking online (${this.delegate})`);
  }

  stop() {
    this.ready = false;
    this.video.srcObject?.getTracks().forEach((t) => t.stop());
    this.hands.forEach((h) => { h.present = false; h.reset(); });
  }

  toScreen(nx, ny) {
    const r = this.region;
    return {
      x: ((nx - r.x0) / (r.x1 - r.x0)) * window.innerWidth,
      y: ((ny - r.y0) / (r.y1 - r.y0)) * window.innerHeight,
    };
  }

  update(now) {
    if (!this.ready || this.video.readyState < 2) return;
    // expire hands that disappeared
    for (const h of this.hands) if (h.present && now - h.lastSeen > LOST_GRACE_MS) { h.present = false; h.reset(); }
    if (this.video.currentTime === this.lastVideoTime) return;
    this.lastVideoTime = this.video.currentTime;

    const t0 = performance.now();
    const res = this.landmarker.detectForVideo(this.video, now);
    this.latency = this.latency * 0.9 + (performance.now() - t0) * 0.1;
    this._frames++;
    if (now - this._rateT > 1000) { this.rate = this._frames; this._frames = 0; this._rateT = now; }

    const dets = res.landmarks.map((lm, i) => ({
      lm, world: res.worldLandmarks[i], label: res.handedness?.[i]?.[0]?.categoryName ?? '',
      wx: 1 - lm[0].x, wy: lm[0].y,
    }));
    this.#assign(dets, now);
  }

  #assign(dets, now) {
    const pairs = [];
    dets.forEach((d, di) => this.hands.forEach((h, hi) => {
      if (h.present) pairs.push({ di, hi, dist: Math.hypot(h.lm[0].x - d.wx, h.lm[0].y - d.wy) });
    }));
    pairs.sort((a, b) => a.dist - b.dist);
    const usedD = new Set(), usedH = new Set();
    for (const p of pairs) {
      if (usedD.has(p.di) || usedH.has(p.hi) || p.dist > 0.3) continue;
      usedD.add(p.di); usedH.add(p.hi);
      this.#process(this.hands[p.hi], dets[p.di], now);
    }
    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      const free = this.hands.find((h, hi) => !usedH.has(hi) && !h.present);
      if (!free) return;
      usedH.add(free.id);
      free.reset();
      this.#process(free, d, now);
    });
  }

  #process(h, det, now) {
    const t = now / 1000;
    h.present = true;
    h.lastSeen = now;
    h.label = det.label === 'Left' ? 'L' : det.label === 'Right' ? 'R' : '';
    const raw = det.lm;
    for (let i = 0; i < 21; i++) {
      h.lm[i].x = h.lmF[i * 3].filter(1 - raw[i].x, t);
      h.lm[i].y = h.lmF[i * 3 + 1].filter(raw[i].y, t);
      h.lm[i].z = h.lmF[i * 3 + 2].filter(raw[i].z, t);
      const w = det.world[i];
      h.world[i].set(h.wF[i * 3].filter(-w.x, t), h.wF[i * 3 + 1].filter(-w.y, t), h.wF[i * 3 + 2].filter(-w.z, t));
    }

    // cursor at the thumb–index pinch point, from raw landmarks with its own filter (less lag)
    const px = 1 - (raw[LM.THUMB_TIP].x + raw[LM.INDEX_TIP].x) / 2;
    const py = (raw[LM.THUMB_TIP].y + raw[LM.INDEX_TIP].y) / 2;
    const s = this.toScreen(px, py);
    h.cursor.x = h.cxF.filter(s.x, t);
    h.cursor.y = h.cyF.filter(s.y, t);
    const PALM = [0, 5, 9, 13, 17];
    const pc = this.toScreen(PALM.reduce((a, i) => a + 1 - raw[i].x, 0) / 5, PALM.reduce((a, i) => a + raw[i].y, 0) / 5);
    h.palm.x = h.pxF.filter(pc.x, t);
    h.palm.y = h.pyF.filter(pc.y, t);

    // apparent hand size in the image → used for push/pull depth
    const aspect = (this.video.videoWidth / this.video.videoHeight) || 16 / 9;
    const d2 = (a, b) => Math.hypot((raw[a].x - raw[b].x) * aspect, raw[a].y - raw[b].y);
    // apparent size = image length / true length, for bones in different directions. Turning the hand
    // only ever foreshortens a bone, so the least-foreshortened one (the max) is rotation-proof.
    const wd = det.world;
    const wl = (a, b) => Math.hypot(wd[a].x - wd[b].x, wd[a].y - wd[b].y, wd[a].z - wd[b].z) || 1e-3;
    const sc = Math.max(...[[0, 5], [0, 9], [0, 17], [5, 17], [0, 13]].map(([a, b]) => d2(a, b) / wl(a, b)));
    h.scale = h.sF.filter(sc, t);

    const W = h.world;
    const size = W[0].distanceTo(W[9]) || 0.08;
    const rIdx = W[4].distanceTo(W[8]) / size;
    const rMid = W[4].distanceTo(W[12]) / size;
    const sticky = !!h.pinch.sticky;
    // all four fingertips folded back to about knuckle distance from the wrist = fist, never a pinch
    const curled = [[8, 5], [12, 9], [16, 13], [20, 17]].every(([tip, mcp]) => W[tip].distanceTo(W[0]) < W[mcp].distanceTo(W[0]) * 1.15);
    // index pinch: only if the index is the finger touching the thumb
    // release once the fingers open a clear margin past their tightest point (a relaxed hand often
    // never gets back past a fixed threshold, which used to leave the pinch stuck "on")
    const m = h.pinch.min ?? PINCH_ON;
    // holding an object: only a clear, sustained opening (~0.2 s) lets go — fast moves blur the fingers
    const off = sticky ? THREE.MathUtils.clamp(m + 0.36, 0.5, 0.75) : THREE.MathUtils.clamp(m + 0.2, 0.34, PINCH_OFF);
    updatePinch(h.pinch, rIdx, PINCH_ON, off, sticky ? 5 : 2, h.pinch.down || (rIdx <= rMid && !curled));
    h.pinch.min = h.pinch.down ? Math.min(h.pinch.min ?? rIdx, rIdx) : undefined;
    // middle pinch: the middle finger is the one on the thumb (index may be close too) — never while index-pinching
    const mOff = THREE.MathUtils.clamp((h.mid.min ?? MID_ON) + 0.2, 0.38, MID_OFF);
    updatePinch(h.mid, rMid, MID_ON, mOff, 3, h.mid.down || (!h.pinch.down && !curled && rMid < rIdx - 0.04));
    h.mid.min = h.mid.down ? Math.min(h.mid.min ?? rMid, rMid) : undefined;
    // "firm" = clearly pinched. Between firm and release the fingers are opening: callers freeze motion.
    if (h.fist.down && !sticky) { h.pinch.down = false; h.pinch.frames = 0; }
    h.pinch.firm = h.pinch.down && rIdx < (sticky ? off - 0.06 : PINCH_ON + 0.05);

    if (curled !== h.fist.down) {
      h.fist.frames++;
      if (h.fist.frames >= (curled ? 3 : 2)) { h.fist.down = curled; h.fist.frames = 0; }
    } else h.fist.frames = 0;

    // palm orientation
    const y = W[9].clone().sub(W[0]).normalize();
    const x = W[5].clone().sub(W[17]);
    x.addScaledVector(y, -x.dot(y)).normalize();
    const z = new THREE.Vector3().crossVectors(x, y);
    h.quat.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));

    // coarse pose
    const ext = (tip, pip) => W[tip].distanceTo(W[0]) > W[pip].distanceTo(W[0]) * 1.2;
    const f = [ext(8, 6), ext(12, 10), ext(16, 14), ext(20, 18)];
    const n = f.filter(Boolean).length;
    h.pose = n === 4 ? 'open' : n === 0 ? 'fist' : f[0] && n === 1 ? 'point' : 'other';

    // palm-plane normal (sign depends on handedness, so only its direction axis is used)
    h.normal.crossVectors(W[5].clone().sub(W[0]), W[17].clone().sub(W[0])).normalize();
    // open palm ("stop" / palm up): all fingers straight, thumb out, fingers spread. Any orientation.
    const straight = [[8, 6], [12, 10], [16, 14], [20, 18]].every(([tip, pip]) => W[tip].distanceTo(W[0]) > W[pip].distanceTo(W[0]) * 1.08);
    const thumbOut = W[4].distanceTo(W[5]) > size * 0.55 && rIdx > 0.7;
    const spread = W[8].distanceTo(W[20]) > W[5].distanceTo(W[17]) * 1.3;
    const facing = Math.abs(h.normal.z) > 0.6; // high-five toward the camera
    h.openPalm = { straight, thumbOut, spread, facing };
    debounce(h.flat, straight && thumbOut && (facing || spread), 4);
    debounce(h.sideFist, h.fist.down && Math.abs(h.normal.x) > 0.6, 6);
  }
}

function updatePinch(p, ratio, on, off, frames = 2, allowed = true) {
  p.ratio = ratio;
  p.strength = allowed ? THREE.MathUtils.clamp((off + 0.2 - ratio) / (off + 0.2 - on), 0, 1) : 0;
  const want = p.down ? ratio < off : allowed && ratio < on;
  if (want !== p.down) {
    p.frames++;
    if (p.frames >= frames) { p.down = want; p.frames = 0; }
  } else p.frames = 0;
}

function debounce(g, want, frames) {
  if (want !== g.down) {
    g.frames++;
    if (g.frames >= frames) { g.down = want; g.frames = 0; }
  } else g.frames = 0;
}
