import * as THREE from 'three';

const UI_HOLD_MS = 320;          // pinch-and-hold on a button / menu item to press it
const OBJ_HOLD_MS = 450;         // pinch-and-hold on an object to pick it up
const FOCUS_MS = 450;            // camera flight to the picked object (object stays put meanwhile)
const ORBIT_START_PX = 30;       // pinch on empty space must drag this far to orbit
const OBJ_DRAG_PX = 75;          // pinch on an object and drag this far (before the ring fills) → orbit instead
const MENU_HOLD_MS = 650;        // pinch-and-hold still on empty space → menu opens there
const RING_DELAY_MS = 160;       // don't flash a ring for pinches that are about to become drags
const ASSIST_START_PX = 25;
const ORBIT_SPEED = 0.0065;
const TARGET_LOOKBACK_MS = 100;  // a pinch acts on what the cursor was on just before the fingers closed
const RELEASE_LOOKBACK_MS = 140; // on release, rewind motion made while the fingers were opening
const AFTER_MENU_COOLDOWN_MS = 300;
const POSE_HOLD_MS = 250;        // flat hand / sideways fist must be held this long
const ZOOM_RATE = 0.55;          // distance change per second for pose zoom
const DEPTH_GAIN = 1.6;
const DEPTH_DEADZONE = 0.07;
const GRAB_SMOOTH = 0.4;          // per-frame follow factor for a held object (kills jitter, ~50 ms lag)
const REGRAB_MS = 900;           // re-pinch this soon after a held object drops → you're holding it again
const STICKY_PAD = 26;           // a press survives the cursor wandering this far outside its button
const FIVE_AFTER_PINCH_MS = 700; // opening the hand after a pinch is not a high-five
const ROT_GAIN = 1.3;
const INSPECT_TILT = [0.2, 0.85];

const OVERLAY_STATE = {
  idle: 'idle', press: 'ui', drag: 'ui', hold: 'grab', assistArm: 'two', focusing: 'grab', grab: 'grab', assist: 'two',
  orbitArm: 'idle', orbit: 'orbit', sketch: 'sketch', blocked: 'idle', two: 'two', sculpt: 'sculpt', brushSize: 'two',
};

/**
 * Cursor-first hand input: the cursor is what you're pointing at, and a pinch acts on whatever
 * was under it. Each hand runs its own state machine, so hands work independently.
 *
 *  pinch-and-hold a button / menu item ... ring fills → pressed (moving off cancels)
 *  pinch-and-hold an object .............. ring fills → camera focuses → you're holding it
 *                                          (move, push/pull, twist, tilt fingers toward you = inspect)
 *  quick pinch on an object .............. select + focus
 *  pinch empty space and drag ............ orbit (never starts from an object or a button)
 *  while holding: other hand pinch ....... stretch = scale, turn = spin
 *  while holding: other hand mid-pinch ... object menu
 *  middle pinch .......................... menu (scene stays frozen until it closes)
 *  flat hand (palm up) ................... cancel: hold → menu → sketch → selection; nothing left → zoom out
 *  sideways fist ......................... zoom in
 */
export class HandInteraction {
  constructor(app, tracker, overlay) {
    this.app = app;
    this.tracker = tracker;
    this.overlay = overlay;
    this.s = tracker.hands.map(() => this.#fresh());
    this.hoverEls = [null, null];
    this.menuWasOpen = false;
    this.last = performance.now();
  }

  #fresh() {
    return { mode: 'idle', pinchPrev: false, midPrev: false, cooldownUntil: 0, hist: [], flatSince: 0, flatLatched: false, fistSince: 0, lastPinchT: 0, lastGrab: null };
  }

  get focus() { return this.s.find((s) => s.mode === 'grab')?.obj ?? null; }

  update(now) {
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const hands = this.tracker.hands;
    hands.forEach((h, i) => {
      const s = this.s[i];
      const p = h.present && h.pinch.down;
      const m = h.present && h.mid.down;
      s.pinchStart = p && !s.pinchPrev;
      s.pinchEnd = !p && s.pinchPrev;
      s.midStart = m && !s.midPrev;
      s.pinchPrev = p;
      s.midPrev = m;
      if (p || m) s.lastPinchT = now;
    });

    // menu just closed → nothing moves until each hand has let go
    const menuOpen = this.app.radial.open;
    if (this.menuWasOpen && !menuOpen) {
      this.s.forEach((s, i) => {
        if (s.mode === 'grab') this.#rebaseGrab(hands[i], s);
        else { this.#clearHold(i); s.mode = 'blocked'; s.cooldownUntil = now + AFTER_MENU_COOLDOWN_MS; }
      });
    }
    this.menuWasOpen = menuOpen;

    hands.forEach((h, i) => this.#track(h, this.s[i], now));
    if (this.two) {
      if (hands.every((h) => h.present && h.pinch.down)) this.#updateTwo(hands, now);
      else this.#endTwo(hands, now);
    } else {
      hands.forEach((h, i) => this.#updateHand(h, i, now, dt));
      // both hands pinching empty space → pinch-zoom the view (stretch = zoom, move = pan, turn = orbit)
      const empty = (s) => s.mode === 'orbitArm' || s.mode === 'orbit';
      if (hands.every((h) => h.present && h.pinch.down) && this.s.every(empty) && !this.app.radial.open) this.#beginTwo(hands);
    }

    this.#updateHover(hands);
    hands.forEach((h, i) => { this.overlay.states[i] = OVERLAY_STATE[this.s[i].mode] ?? 'idle'; });
    this.app.hud.setGesture(this.#statusText(hands));
  }

  // ------------------------------------------------------------------ what's under the cursor

  /** Nearest hand-target element at or around a point (hands are imprecise: small magnet). */
  #uiAt(x, y) {
    // radial menu: hit-test by each item's final ring position (not mid-animation boxes)
    const r = this.app.radial;
    if (r.open) {
      const n = r.items.length;
      const d = Math.hypot(x - r.cx, y - r.cy);
      if (d < 48) return r.root.querySelector('[data-hub]');
      if (n && d < r.R + 110) {
        // whole pie slice counts, from the hub out to well past the ring
        let a = Math.atan2(y - r.cy, x - r.cx) + Math.PI / 2;
        if (a < 0) a += Math.PI * 2;
        const i = Math.round(a / ((Math.PI * 2) / n)) % n;
        const el = r.root.querySelector(`.radial-item[data-i="${i}"]`);
        if (el && !el.classList.contains('disabled')) return el;
      }
      return null;
    }
    const at =(px, py) => document.elementFromPoint(px, py)?.closest('.ht') ?? null;
    const hit = at(x, y);
    if (hit) return hit;
    for (const r of [14, 26]) {
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2;
        const e = at(x + Math.cos(a) * r, y + Math.sin(a) * r);
        if (e) return e;
      }
    }
    return null;
  }

  /** Record what the cursor is on each frame, so a pinch can use what it was on before the fingers closed. */
  #track(h, s, now) {
    if (!h.present) { s.hist.length = 0; return; }
    const prev = s.hist[s.hist.length - 1]?.el;
    let el = this.#uiAt(h.cursor.x, h.cursor.y);
    // hysteresis: keep the current button while the cursor is still near it (small targets, shaky hands)
    if (prev && el !== prev && prev.isConnected && !prev.classList.contains('radial-item') && this.#near(prev, h.cursor.x, h.cursor.y, 12)) el = prev;
    const obj = el || this.app.radial.open ? null : this.app.pickNear(h.cursor.x, h.cursor.y, 22);
    s.hist.push({ t: now, el, obj, x: h.cursor.x, y: h.cursor.y });
    if (s.hist.length > 40) s.hist.shift();
  }

  #targetAt(s, now) {
    const past = [...s.hist].reverse().find((e) => e.t <= now - TARGET_LOOKBACK_MS);
    return past ?? s.hist[s.hist.length - 1] ?? { el: null, obj: null };
  }

  // ------------------------------------------------------------------ per hand

  #updateHand(h, i, now, dt) {
    const { app } = this;
    const s = this.s[i];
    const other = this.s[1 - i];
    const otherHand = this.tracker.hands[1 - i];
    if (!h.present) {
      if (s.mode !== 'idle') this.#cancel(h, i, now);
      return;
    }
    const c = h.cursor;

    this.#poses(h, i, now, dt);

    // middle pinch → menu (object menu if the other hand is holding something)
    if (s.midStart && ['idle', 'blocked'].includes(s.mode) && !h.pinch.down && now > s.cooldownUntil && !app.radial.open) {
      this.#clearHold(i);
      if (other.mode === 'grab') app.openObjectMenu(c.x, c.y); else app.openMenu(c.x, c.y);
      s.mode = 'blocked';
      return;
    }

    switch (s.mode) {
      case 'idle': {
        if (!s.pinchStart || now < s.cooldownUntil) return;
        const tgt = this.#targetAt(s, now);
        if (tgt.el) {
          if (tgt.el.hasAttribute('data-hand-drag')) {
            s.mode = 'drag'; s.el = tgt.el;
            s.el.dispatchEvent(new CustomEvent('handdrag', { detail: { x: c.x, y: c.y } }));
          } else {
            s.mode = 'press'; s.el = tgt.el; s.t0 = now;
            s.el.classList.add('hand-press');
          }
          return;
        }
        if (app.radial.open) { s.mode = 'blocked'; return; } // menu open: only its items respond
        if (app.mode === 'sculpt') {
          // other hand pinches while one sculpts: resize the brush
          if (other.mode === 'sculpt') { s.mode = 'brushSize'; s.start = { ...c }; s.r0 = app.clay.settings.radius; return; }
          // pinch on the clay: start a stroke (uses where the cursor was just before the fingers closed)
          const at = tgt.x != null ? tgt : c;
          const hit = app.clay.hitTest(at.x, at.y) ?? app.clay.hitTest(c.x, c.y);
          if (hit) {
            s.mode = 'sculpt'; // normal (non-sticky) pinch: letting go should end the stroke right away
            app.clay.beginStroke(hit, { x: at.x, y: at.y, scale: h.scale });
            return;
          }
        }
        // the held object slipped a moment ago: pinching again picks it straight back up
        const lg = s.lastGrab;
        if (lg && now - lg.t < REGRAB_MS && app.doc.objects.includes(lg.obj)
          && (tgt.obj === lg.obj || Math.hypot(c.x - lg.x, c.y - lg.y) < 140)) {
          s.lastGrab = null; s.obj = lg.obj; h.pinch.sticky = true;
          this.#beginGrab(h, s, now);
          return;
        }
        if (other.mode === 'grab') { s.mode = 'assistArm'; s.t0 = now; s.start = { ...c }; return; }
        if (app.sketch.active) {
          s.mode = 'sketch'; s.scale0 = h.scale;
          app.sketch.begin(c.x, c.y, 0);
          return;
        }
        if (app.pickMode) { app.tap(tgt.x, tgt.y); s.mode = 'blocked'; return; }
        s.start = { ...h.palm }; s.t0 = now;
        if (tgt.obj) { s.mode = 'hold'; s.obj = tgt.obj; return; }
        s.mode = 'orbitArm';
        return;
      }

      case 'press': {
        // must stay on the same element for the whole hold
        const onIt = s.el.classList.contains('radial-item') || s.el.hasAttribute('data-hub')
          ? this.#uiAt(c.x, c.y) === s.el : this.#near(s.el, c.x, c.y, STICKY_PAD);
        if (s.pinchEnd || !onIt || !s.el.isConnected) { this.#clearHold(i); s.el.classList.remove('hand-press'); s.mode = s.pinchEnd ? 'idle' : 'blocked'; return; }
        const p = (now - s.t0) / UI_HOLD_MS;
        const r = this.#centre(s.el);
        this.overlay.hold[i] = { x: r.x, y: r.y, p: Math.min(1, p), r: r.r, label: '' };
        if (p >= 1) {
          this.#clearHold(i);
          this.overlay.pop(r.x, r.y);
          s.el.classList.remove('hand-press');
          const el = s.el;
          s.mode = 'blocked';
          el.click();
        }
        return;
      }

      case 'drag':
        if (h.pinch.firm) s.el.dispatchEvent(new CustomEvent('handdrag', { detail: { x: c.x, y: c.y } }));
        if (s.pinchEnd) s.mode = 'idle';
        return;

      case 'hold': {
        if (!app.doc.objects.includes(s.obj)) { this.#clearHold(i); s.mode = 'blocked'; return; }
        const p = (now - s.t0) / OBJ_HOLD_MS;
        if (s.pinchEnd) {
          // quick pinch: select + focus, no grab
          this.#clearHold(i);
          app.doc.select(s.obj);
          app.focusOn(s.obj, FOCUS_MS / 1000);
          s.mode = 'idle';
          return;
        }
        if (Math.hypot(h.palm.x - s.start.x, h.palm.y - s.start.y) > OBJ_DRAG_PX) {
          this.#clearHold(i);
          s.mode = 'orbit'; s.last = { ...h.palm }; s.camHist = [];
          return;
        }
        if (now - s.t0 > RING_DELAY_MS) this.overlay.hold[i] = { x: c.x, y: c.y, p: Math.min(1, p), r: 34, label: 'HOLD TO GRAB' };
        if (p >= 1) {
          this.#clearHold(i);
          this.overlay.pop(c.x, c.y);
          app.doc.select(s.obj);
          app.focusOn(s.obj, FOCUS_MS / 1000);
          s.mode = 'focusing';
          s.t0 = now;
          h.pinch.sticky = true;
        }
        return;
      }

      case 'focusing': // camera is flying to the object; it stays put until the flight ends
        if (s.pinchEnd) { h.pinch.sticky = false; s.mode = 'idle'; return; }
        if (now - s.t0 > FOCUS_MS + 40) this.#beginGrab(h, s, now);
        return;

      case 'grab':
        if (!app.doc.objects.includes(s.obj)) { app.anim.held.delete(s.obj); h.pinch.sticky = false; s.mode = 'blocked'; return; }
        if (s.pinchEnd) { this.#endGrab(h, s, now); return; }
        if (app.radial.open) return; // frozen while a menu is up
        if (h.pinch.firm) this.#updateGrab(h, s, now); else s.frozen = true;
        return;

      case 'assist':
        if (s.pinchEnd || other.mode !== 'grab') { this.#endAssist(s, otherHand, other, now); return; }
        if (h.pinch.firm && !app.radial.open) this.#updateAssist(h, s, otherHand, other);
        return;

      case 'sculpt':
        if (s.pinchEnd || !app.clay.stroke) { if (app.clay.stroke) app.clay.endStroke(); h.pinch.sticky = false; s.mode = 'idle'; return; }
        if (h.pinch.firm) app.clay.update(dt, { x: c.x, y: c.y, scale: h.scale });
        return;

      case 'brushSize': {
        if (s.pinchEnd || other.mode !== 'sculpt') { this.overlay.twoHand = null; s.mode = s.pinchEnd ? 'idle' : 'blocked'; return; }
        const r = THREE.MathUtils.clamp(s.r0 * Math.exp((c.x - s.start.x) / 260), 0.08, 0.9);
        if (Math.abs(r - app.clay.settings.radius) > 0.002) app.setClaySetting('radius', r);
        this.overlay.twoHand = { a: otherHand.cursor, b: c, label: `BRUSH ${Math.round(r * 100)} mm` };
        return;
      }

      case 'sketch': {
        const depth = THREE.MathUtils.clamp(Math.log(h.scale / s.scale0) * 4, -3, 3);
        if (h.pinch.firm) app.sketch.add(c.x, c.y, depth);
        if (s.pinchEnd) { app.finishSketch(); s.mode = 'idle'; }
        return;
      }

      case 'orbitArm': {
        if (s.pinchEnd) { this.#clearHold(i); s.mode = 'idle'; return; }
        if (Math.hypot(h.palm.x - s.start.x, h.palm.y - s.start.y) > ORBIT_START_PX) {
          this.#clearHold(i);
          s.mode = 'orbit'; s.last = { ...h.palm }; s.camHist = [];
          return;
        }
        const p = (now - s.t0) / MENU_HOLD_MS;
        if (now - s.t0 > RING_DELAY_MS) this.overlay.hold[i] = { x: c.x, y: c.y, p: Math.min(1, p), r: 30, label: 'MENU' };
        if (p >= 1) {
          this.#clearHold(i);
          this.overlay.pop(c.x, c.y);
          app.openMenu(c.x, c.y);
          s.mode = 'blocked';
        }
        return;
      }

      case 'assistArm': {
        if (s.pinchEnd || other.mode !== 'grab') { this.#clearHold(i); s.mode = 'idle'; return; }
        if (Math.hypot(c.x - s.start.x, c.y - s.start.y) > ASSIST_START_PX) { this.#clearHold(i); this.#beginAssist(h, s, otherHand, other); return; }
        const p = (now - s.t0) / MENU_HOLD_MS;
        if (now - s.t0 > RING_DELAY_MS) this.overlay.hold[i] = { x: c.x, y: c.y, p: Math.min(1, p), r: 30, label: 'OBJECT MENU' };
        if (p >= 1) {
          this.#clearHold(i);
          this.overlay.pop(c.x, c.y);
          app.openObjectMenu(c.x, c.y);
          s.mode = 'blocked';
        }
        return;
      }

      case 'orbit':
        if (s.pinchEnd) { this.#endOrbit(s, now); return; }
        if (!h.pinch.firm) return;
        app.engine.orbit(-(h.palm.x - s.last.x) * ORBIT_SPEED, -(h.palm.y - s.last.y) * ORBIT_SPEED);
        s.last = { ...h.palm };
        s.camHist.push({ t: now, pos: app.engine.camera.position.clone() });
        if (s.camHist.length > 30) s.camHist.shift();
        return;

      case 'blocked':
        if (!h.pinch.down && !h.mid.down && now > s.cooldownUntil) s.mode = 'idle';
        return;
    }
  }

  /** Flat hand = cancel / zoom out, sideways fist = zoom in. Only when the hand isn't busy. */
  #poses(h, i, now, dt) {
    const { app } = this;
    const s = this.s[i];
    const { engine } = app;

    // high-five: one cancel + a small step back, once per high-five (it's also a resting pose)
    if (h.flat.down && now - s.lastPinchT > FIVE_AFTER_PINCH_MS && ['idle', 'blocked'].includes(s.mode)) {
      if (!s.flatSince) s.flatSince = now;
      if (now - s.flatSince >= POSE_HOLD_MS && !s.flatLatched) {
        s.flatLatched = true;
        const busy = this.s.findIndex((o) => ['hold', 'press', 'focusing', 'orbitArm', 'assistArm'].includes(o.mode));
        if (busy >= 0) { this.#cancel(this.tracker.hands[busy], busy, now); app.hud.toast('Cancelled'); }
        else if (!app.cancel()) {
          const d0 = engine.distance, d1 = Math.min(60, d0 * 1.12);
          engine.tween(0.35, (t) => engine.setDistance(d0 + (d1 - d0) * (1 - Math.pow(1 - t, 3))));
        }
        this.overlay.pop(h.palm.x, h.palm.y);
      }
    } else if (!h.flat.down) { s.flatSince = 0; s.flatLatched = false; }

    if (h.sideFist.down && ['idle', 'blocked'].includes(s.mode) && !app.radial.open) {
      if (!s.fistSince) s.fistSince = now;
      if (now - s.fistSince >= POSE_HOLD_MS) engine.setDistance(engine.distance * (1 - ZOOM_RATE * dt));
    } else s.fistSince = 0;
  }

  #clearHold(i) { this.overlay.hold[i] = null; }

  #near(el, x, y, pad) {
    const b = el.getBoundingClientRect();
    return x > b.left - pad && x < b.right + pad && y > b.top - pad && y < b.bottom + pad;
  }

  /** Where to draw the press ring for an element (radial items: their resting spot on the ring). */
  #centre(el) {
    const r = this.app.radial;
    if (r.open && el.classList.contains('radial-item')) {
      const a = -Math.PI / 2 + (+el.dataset.i / r.items.length) * Math.PI * 2;
      return { x: r.cx + Math.cos(a) * r.R, y: r.cy + Math.sin(a) * r.R, r: 40 };
    }
    if (el.hasAttribute('data-hub')) return { x: r.cx, y: r.cy, r: 48 };
    const b = el.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2, r: Math.max(b.width, b.height) / 2 + 8 };
  }

  #cancel(h, i, now) {
    const s = this.s[i];
    this.#clearHold(i);
    if (s.mode === 'grab') this.#endGrab(h, s, now);
    else if (s.mode === 'sketch') this.app.finishSketch();
    else if (s.mode === 'press') s.el.classList.remove('hand-press');
    else if (s.mode === 'orbit') this.#endOrbit(s, now);
    else if (s.mode === 'assist') this.#endAssist(s, this.tracker.hands[1 - i], this.s[1 - i], now);
    else if (s.mode === 'sculpt') this.app.clay.endStroke();
    else if (s.mode === 'brushSize') this.overlay.twoHand = null;
    h.pinch.sticky = false;
    s.mode = h.present && h.pinch.down ? 'blocked' : 'idle';
  }

  #endOrbit(s, now) {
    const { engine } = this.app;
    const back = [...s.camHist].reverse().find((e) => e.t <= now - RELEASE_LOOKBACK_MS);
    if (back) { engine.camera.position.copy(back.pos); engine.camera.lookAt(engine.controls.target); }
    s.mode = 'idle';
  }

  // ------------------------------------------------------------------ grab (6-DoF + inspect)

  #beginGrab(h, s, now) {
    const { app } = this;
    const obj = s.obj;
    s.mode = 'grab';
    s.history = [];
    s.inspect = 0;
    obj.geometry.computeBoundingSphere();
    s.radius = obj.geometry.boundingSphere.radius;
    this.#rebaseGrab(h, s);
    app.anim.held.add(obj);
    if (app.anim.armed) app.anim.beginCapture(obj);
  }

  /** (Re)start tracking from the current hand + object pose, so nothing jumps. */
  #rebaseGrab(h, s) {
    const { engine } = this.app;
    const obj = s.obj;
    s.q0h = h.quat.clone();
    s.qh = h.quat.clone();
    s.q0o = obj.quaternion.clone();
    s.s0 = obj.scale.clone();
    s.extraScale = 1;
    s.spin = new THREE.Quaternion();
    s.frozen = false;
    if (!s.inspect || s.inspect < 0.05) {
      s.depth0 = Math.max(0.5, engine.viewDepth(obj.position));
      s.offset = obj.position.clone().sub(engine.screenToWorld(h.cursor.x, h.cursor.y, s.depth0));
      s.scale0 = h.scale;
      s.tilt0 = tiltToward(h);
    }
  }

  #updateGrab(h, s, now) {
    const { engine, settings } = this.app;
    const obj = s.obj;
    const c = h.cursor;
    if (s.frozen) this.#rebaseGrab(h, s); // fingers re-tightened: continue from here, no jump

    let depth = s.depth0;
    if (settings.depthPush) {
      let k = Math.log(h.scale / s.scale0);
      k = Math.abs(k) < DEPTH_DEADZONE ? 0 : k - Math.sign(k) * DEPTH_DEADZONE;
      depth = THREE.MathUtils.clamp(s.depth0 * Math.exp(-k * DEPTH_GAIN), 0.6, 80);
    }
    const target = THREE.MathUtils.smoothstep(tiltToward(h) - s.tilt0, INSPECT_TILT[0], INSPECT_TILT[1]);
    s.inspect += (target - s.inspect) * 0.25;
    const inspectDepth = Math.max(1.4, s.radius * Math.max(obj.scale.x, obj.scale.y, obj.scale.z) * 3.2);
    if (inspectDepth < depth) depth = THREE.MathUtils.lerp(depth, inspectDepth, s.inspect);

    const p = engine.screenToWorld(c.x, c.y, depth).addScaledVector(s.offset, (depth / s.depth0) * (1 - s.inspect));
    if (settings.snap && s.inspect < 0.05) p.set(snap(p.x, 0.25), snap(p.y, 0.25), snap(p.z, 0.25));
    obj.position.lerp(p, settings.snap ? 1 : GRAB_SMOOTH);

    let rot = s.q0o.clone();
    if (settings.grabRotate) {
      s.qh.slerp(h.quat, 0.35);
      const dCam = s.qh.clone().multiply(s.q0h.clone().invert());
      const axis = new THREE.Vector3(dCam.x, dCam.y, dCam.z);
      const len = axis.length();
      if (len > 1e-6) {
        let angle = 2 * Math.atan2(len, dCam.w);
        if (angle > Math.PI) angle -= Math.PI * 2;
        dCam.setFromAxisAngle(axis.normalize(), angle * ROT_GAIN);
      }
      const camQ = engine.camera.quaternion;
      rot = camQ.clone().multiply(dCam).multiply(camQ.clone().invert()).multiply(s.q0o);
    }
    obj.quaternion.copy(s.spin.clone().multiply(rot));
    if (settings.snap) snapRotation(obj.quaternion);
    obj.scale.copy(s.s0).multiplyScalar(s.extraScale);

    s.history.push({ t: now, p: obj.position.clone(), q: obj.quaternion.clone(), s: obj.scale.clone() });
    if (s.history.length > 30) s.history.shift();
  }

  #endGrab(h, s, now) {
    const { app } = this;
    const obj = s.obj;
    const back = [...s.history].reverse().find((e) => e.t <= now - RELEASE_LOOKBACK_MS);
    if (back) { obj.position.copy(back.p); obj.quaternion.copy(back.q); obj.scale.copy(back.s); }
    h.pinch.sticky = false;
    s.mode = 'idle';
    s.lastGrab = { obj, t: now, x: h.cursor.x, y: h.cursor.y };
    this.s.forEach((o) => { if (o.mode === 'assist') o.mode = 'blocked'; });
    this.overlay.twoHand = null;
    if (app.anim.capture?.mesh === obj) app.anim.endCapture();
    app.anim.held.delete(obj);
    app.afterTransform(obj, s.inspect > 0.3 ? 'Inspect' : 'Move');
  }

  // ------------------------------------------------------------------ assist: other hand edits the held object

  #beginAssist(h, s, gh, g) {
    s.mode = 'assist';
    s.d0 = Math.max(30, dist(h.cursor, gh.cursor));
    s.ang0 = angle(gh.cursor, h.cursor);
    this.#rebaseGrab(gh, g);
  }

  #updateAssist(h, s, gh, g) {
    const { app } = this;
    const k = THREE.MathUtils.clamp(dist(h.cursor, gh.cursor) / s.d0, 0.05, 40);
    let dAng = angle(gh.cursor, h.cursor) - s.ang0;
    dAng = Math.atan2(Math.sin(dAng), Math.cos(dAng));
    const spin = app.settings.snap ? snap(-dAng, Math.PI / 12) : -dAng;
    g.extraScale = app.settings.snap ? snap(k, 0.05) : k;
    const viewAxis = new THREE.Vector3(0, 0, 1).applyQuaternion(app.engine.camera.quaternion);
    g.spin.setFromAxisAngle(viewAxis, spin);
    this.overlay.twoHand = { a: gh.cursor, b: h.cursor, label: `SCALE ${Math.round(g.extraScale * 100)}%  ·  SPIN ${Math.round(THREE.MathUtils.radToDeg(spin))}°` };
  }

  #endAssist(s, gh, gs, now) {
    this.overlay.twoHand = null;
    if (gs.mode === 'grab') {
      const back = [...gs.history].reverse().find((e) => e.t <= now - RELEASE_LOOKBACK_MS);
      if (back) { gs.obj.quaternion.copy(back.q); gs.obj.scale.copy(back.s); }
      this.#rebaseGrab(gh, gs);
    }
    s.mode = 'idle';
  }

  // ------------------------------------------------------------------ two hands on empty space: view

  #beginTwo(hands) {
    const { engine } = this.app;
    const [A, B] = hands;
    this.overlay.hold = [null, null];
    this.two = {
      d0: Math.max(30, dist(A.cursor, B.cursor)), camDist0: engine.distance,
      lastAng: angle(A.cursor, B.cursor), lastMid: midpoint(A.cursor, B.cursor), hist: [],
    };
    this.s.forEach((s) => { s.mode = 'two'; });
  }

  #updateTwo(hands, now) {
    const { engine } = this.app;
    const [A, B] = hands;
    const t = this.two;
    if (!A.pinch.firm || !B.pinch.firm) return; // fingers opening: freeze
    const ratio = Math.max(30, dist(A.cursor, B.cursor)) / t.d0;
    engine.setDistance(THREE.MathUtils.clamp(t.camDist0 / ratio, 0.8, 80));
    const mid = midpoint(A.cursor, B.cursor);
    engine.pan(mid.x - t.lastMid.x, mid.y - t.lastMid.y);
    let da = angle(A.cursor, B.cursor) - t.lastAng;
    da = Math.atan2(Math.sin(da), Math.cos(da));
    engine.orbit(da, 0);
    t.lastAng += da;
    t.lastMid = mid;
    t.hist.push({ t: now, cam: engine.camera.position.clone(), target: engine.controls.target.clone() });
    if (t.hist.length > 30) t.hist.shift();
    this.overlay.twoHand = { a: A.cursor, b: B.cursor, label: `ZOOM ${ratio.toFixed(2)}×` };
  }

  #endTwo(hands, now) {
    const { engine } = this.app;
    const t = this.two;
    this.two = null;
    this.overlay.twoHand = null;
    void t, engine, now; // no rewind: motion already freezes while the fingers open (not firm)
    hands.forEach((h, i) => { this.s[i].mode = h.present && h.pinch.down ? 'blocked' : 'idle'; this.#clearHold(i); });
  }

  // ------------------------------------------------------------------ hover feedback

  #updateHover(hands) {
    const { app } = this;
    let sceneHover = null;
    hands.forEach((h, i) => {
      const s = this.s[i];
      const last = s.hist[s.hist.length - 1];
      let el = null;
      if (h.present && last) {
        if (s.mode === 'press') el = s.el;
        else if (['idle', 'blocked'].includes(s.mode)) {
          el = last.el;
          if (!el && !sceneHover && !this.focus) sceneHover = last.obj;
        }
      }
      if (['hold', 'focusing', 'grab'].includes(s.mode)) sceneHover = s.obj;
      if (this.hoverEls[i] !== el) {
        const prev = this.hoverEls[i];
        this.hoverEls[i] = el;
        if (prev && !this.hoverEls.includes(prev)) prev.classList.remove('hand-hover');
        el?.classList.add('hand-hover');
      }
    });
    if (hands.some((h) => h.present)) {
      const free = hands.findIndex((h, i) => h.present && ['idle', 'blocked'].includes(this.s[i].mode) && !this.hoverEls[i]);
      app.sculptHover = free >= 0 && !app.radial.open ? { ...hands[free].cursor } : null;
      if (app.pickMode) app.doc.setTarget(sceneHover !== app.doc.selected ? sceneHover : null);
      else app.doc.setHovered(sceneHover);
    }
  }

  #statusText(hands) {
    const { app } = this;
    if (hands.some((h, i) => h.sideFist.down && this.s[i].fistSince)) return 'ZOOM IN · sideways fist';
    if (this.two) return 'TWO-HAND · stretch = zoom · move = pan · turn = orbit';
    if (app.radial.open) return 'MENU · point + pinch-hold to choose · high-five = back';
    if (this.s.some((s) => s.mode === 'brushSize')) return 'BRUSH SIZE · move sideways';
    if (this.s.some((s) => s.mode === 'sculpt') && app.clay.stroke) {
      const f = app.clay.feedback;
      return `SCULPTING · ${app.clay.stroke.brush.toUpperCase()} · pressure ${Math.round(f.pressure * 50)}%${f.strain > 0.5 ? ' · clay resisting' : ''}`;
    }
    const g = this.s.find((s) => s.mode === 'grab');
    if (g) {
      if (this.s.some((s) => s.mode === 'assist')) return `${g.obj.userData.name} · SCALE / SPIN`;
      if (g.inspect > 0.3) return `INSPECT · ${g.obj.userData.name}`;
      return `HOLDING ${g.obj.userData.name}${app.anim.capture ? ' · ● REC' : ' · other hand: pinch = scale/spin · mid-pinch = menu'}`;
    }
    for (const s of this.s) {
      if (s.mode === 'hold') return `HOLD TO GRAB · drag to orbit · ${s.obj.userData.name}`;
      if (s.mode === 'orbitArm') return 'HOLD FOR MENU · drag to orbit';
      if (s.mode === 'assistArm') return 'HOLD FOR OBJECT MENU · move to scale/spin';
      if (s.mode === 'focusing') return `LOCKING ON · ${s.obj.userData.name}`;
      if (s.mode === 'press') return 'HOLD TO PRESS';
      if (s.mode === 'orbit') return 'ORBIT';
      if (s.mode === 'sketch') return 'SKETCHING';
    }
    return null;
  }
}

/** How far the fingers point toward the camera (radians): wrist → middle knuckle vs. the screen plane. */
function tiltToward(h) {
  const y = h.world[9].clone().sub(h.world[0]).normalize();
  return Math.asin(THREE.MathUtils.clamp(y.z, -1, 1));
}

function snap(v, step) { return Math.round(v / step) * step; }
function snapRotation(q) {
  const e = new THREE.Euler().setFromQuaternion(q);
  const st = Math.PI / 12;
  e.set(snap(e.x, st), snap(e.y, st), snap(e.z, st));
  q.setFromEuler(e);
}
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
function angle(a, b) { return Math.atan2(b.y - a.y, b.x - a.x); }
function midpoint(a, b) { return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; }
