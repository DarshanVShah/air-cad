import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { Engine } from './engine.js';
import { Doc } from './document.js';
import { Animator } from './anim.js';
import { SketchTool, SKETCH_MODES } from './sketch.js';
import { PRIMITIVES, restHeight } from './primitives.js';
import { PALETTE, FINISHES } from './materials.js';
import { BOOLEAN_OPS, booleanOp, duplicate, mirror, linearArray, polarArray, dropToFloor } from './ops.js';
import { HandTracker } from './hands/tracker.js';
import { HandOverlay } from './hands/overlay.js';
import { HandInteraction } from './hands/interaction.js';
import { RadialMenu } from './ui/radial.js';
import { Timeline } from './ui/timeline.js';
import { HUD } from './ui/hud.js';
import * as io from './io.js';
import { Effects } from './fx.js';
import { Renderer, RENDER_PRESETS, saveRender } from './render.js';
import { Voice } from './voice.js';
import { ClaySculptor, createClayGeometry, isClay, BRUSHES, CLAY_COLOR } from './clay/clay.js';
import { BrushCursor, ClayAudio } from './clay/feedback.js';

const VIEW_MODES = ['solid', 'holo', 'wire'];
const MODES = ['sculpt', 'build', 'animate'];

class App {
  constructor() {
    this.engine = new Engine(document.getElementById('scene'));
    this.doc = new Doc(this.engine);
    this.anim = new Animator(this.doc);
    this.fx = new Effects(this);
    this.renderer = new Renderer(this);
    this.sketch = new SketchTool(this.engine, this.doc);
    this.radial = new RadialMenu(document.getElementById('radial'));
    this.settings = { snap: false, grabRotate: true, depthPush: true };
    this.pickMode = null; // { op, a } while choosing the second boolean operand
    this.mode = 'sculpt';
    this.clay = new ClaySculptor(this);
    this.brushCursor = new BrushCursor(this.engine.scene);
    this.audio = new ClayAudio();
    this.clay.addEventListener('contact', () => this.audio.thock());
    this.clay.addEventListener('release', () => this.audio.tick());
    this.actions = this.#buildActions();
    this.hud = new HUD(this);
    this.timeline = new Timeline(document.getElementById('timeline'), this.anim, this.doc);
    this.hud.setViewLabel(this.doc.viewMode);
    this.hud.setToggle('sound', true);

    this.tracker = new HandTracker();
    this.overlay = new HandOverlay(document.getElementById('hands'), this.tracker);
    this.interaction = new HandInteraction(this, this.tracker, this.overlay);
    this.voice = new Voice(this);

    this.#setupGizmo();
    this.#bindDom();
    this.#bindMouse();
    this.#bindKeys();

    let saveTimer;
    this.doc.addEventListener('commit', () => {
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => io.autosave(this.doc, this.anim), 800);
    });
    this.anim.addEventListener('captured', () => this.hud.toast('Motion captured — press ▶ to replay', 'good'));
    // record banner follows the capture state machine: armed → recording → done
    let recBanner = false;
    this.anim.addEventListener('state', () => {
      const text = this.anim.capture ? '● RECORDING · perform the motion, release to stop'
        : this.anim.armed ? '● CAPTURE ARMED · grab an object and perform the move' : null;
      if (text) { recBanner = true; this.hud.setBanner(text); }
      else if (recBanner) { recBanner = false; this.hud.setBanner(null); }
    });

    const unlock = () => this.audio.unlock();
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);

    this.#frames = 0;
    this.#fpsT = performance.now();
    this.engine.onFrame((dt, now) => this.#frame(dt, now));
    this.engine.start();
  }

  #frames; #fpsT; #liveT = 0;

  #frame(dt, now) {
    const { tracker } = this;
    if (tracker.ready) {
      tracker.update(now);
      this.interaction.update(now);
    }
    if (this.mouseSculpt && this.clay.stroke) this.clay.update(dt, this.mouseSculpt);
    this.clay.step(dt);
    this.#sculptFeedback();
    this.overlay.draw(this.engine.time);
    this.anim.update(dt);
    this.fx.update(this.anim.time);

    const handsIn = tracker.hands.some((h) => h.present);
    const gizmoOn = !handsIn && this.mode !== 'sculpt' && !!this.doc.selected && !this.sketch.active && !this.pickMode;
    if (this.gizmoHelper.visible !== gizmoOn) {
      this.gizmoHelper.visible = gizmoOn;
      this.gizmo.enabled = gizmoOn;
    }

    if (this.anim.held.size && now - this.#liveT > 100) { this.#liveT = now; this.hud.liveInspector(); }

    this.#frames++;
    if (now - this.#fpsT > 500) {
      const fps = Math.round((this.#frames * 1000) / (now - this.#fpsT));
      this.#frames = 0;
      this.#fpsT = now;
      this.hud.telemetry({ fps, hands: tracker.hands.filter((h) => h.present).length });
      this.#updateHint();
    }
  }

  // ================================================================ sculpting

  /** Brush ring, tension line, pressure gauge and sound: the "touch" you can't feel. */
  #sculptFeedback() {
    const { clay, brushCursor } = this;
    const st = clay.stroke;
    const f = clay.feedback;
    this.audio.contact(f);
    if (this.mode !== 'sculpt') { brushCursor.hide(); this.overlay.gauge = null; return; }
    let hit = null;
    if (st) {
      const p = st.brush === 'pull' ? clay.tension?.from : null;
      hit = p ? { mesh: st.mesh, point: p, normal: st.lastN.clone().transformDirection(st.mesh.matrixWorld) }
        : clay.hitTest(st.x, st.y, st.mesh);
    } else if (this.sculptHover) hit = clay.hitTest(this.sculptHover.x, this.sculptHover.y);
    if (hit) brushCursor.show(hit, { radius: clay.settings.radius, contact: !!st, pressure: f.pressure, strain: f.strain, symmetry: clay.settings.symmetry, time: this.engine.time });
    else brushCursor.hide();
    brushCursor.setTension(st?.brush === 'pull' ? clay.tension : null);
    this.overlay.gauge = st && this.tracker.hands.some((h) => h.present)
      ? { x: st.x, y: st.y, pressure: f.pressure, strain: f.strain, label: BRUSHES[st.brush].label.toUpperCase() } : null;
  }

  setClaySetting(key, value) {
    this.clay.settings[key] = value;
    this.hud.refreshSculpt();
  }

  /** The clay to work on: the selected one, else the first in the scene (adds one if there's none). */
  #ensureClay() {
    const sel = this.doc.selected;
    if (isClay(sel)) return sel;
    return this.doc.objects.find(isClay) ?? this.#addClay();
  }

  #addClay() {
    const geo = createClayGeometry();
    geo.computeBoundingSphere();
    const r = geo.boundingSphere.radius;
    let x = 0;
    if (this.doc.objects.length) {
      const box = new THREE.Box3();
      this.doc.objects.forEach((o) => box.expandByObject(o));
      if (box.min.x < r && box.max.x > -r) x = box.max.x + r + 0.6;
    }
    const mesh = this.doc.add(geo, { kind: 'clay', name: 'Clay', color: CLAY_COLOR, finish: 'clay', position: new THREE.Vector3(x, r, 0) });
    this.doc.commit('Add clay');
    return mesh;
  }

  setMode(mode) {
    if (!MODES.includes(mode)) return;
    const prev = this.mode;
    this.mode = mode;
    if (mode !== 'build') {
      if (this.sketch.active) this.#exitSketch();
      if (this.pickMode) this.#cancelPick();
    }
    if (this.clay.stroke) this.clay.endStroke();
    this.hud.setMode(mode);
    if (mode === 'sculpt') {
      const c = this.#ensureClay();
      this.doc.select(null);
      if (prev !== 'sculpt' || !this.booted) {
        const sphere = new THREE.Box3().setFromObject(c).getBoundingSphere(new THREE.Sphere());
        this.engine.flyTo(sphere.center, Math.max(3.2, sphere.radius * 4.2), 0.7);
      }
    }
    this.#updateHint();
  }

  #updateHint() {
    const hands = this.tracker.ready;
    let h = '';
    if (this.mode === 'sculpt') {
      const b = BRUSHES[this.clay.settings.brush];
      h = hands ? `<b>${b.label}</b> · ${b.hint} · middle-pinch for brushes · pinch empty space to turn`
        : `<b>${b.label}</b> · drag on the clay to sculpt (Shift inverts) · drag empty space to orbit · 1–5 brushes · [ ] size`;
    } else if (this.mode === 'build') {
      h = hands ? 'Pinch &amp; hold an object to grab it · middle-pinch for the menu' : 'Click to select · G / R / S to move, rotate, scale · right-click for the menu';
    }
    if (this.sketch.active || this.pickMode) h = '';
    this.hud.setHint(h);
  }

  // ================================================================ core verbs

  /**
   * Forgiving pick for hands: a direct hit, or else the object whose on-screen outline is
   * within `slack` px of the cursor — hands are far less precise than a mouse.
   */
  pickNear(x, y, slack = 55) {
    const hit = this.pick(x, y);
    if (hit) return hit;
    const { camera } = this.engine;
    const focal = window.innerHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)));
    let best = null, bestD = slack;
    for (const o of this.doc.objects) {
      o.geometry.computeBoundingSphere();
      const c = o.geometry.boundingSphere.center.clone().applyMatrix4(o.matrixWorld);
      const depth = this.engine.viewDepth(c);
      if (depth <= 0.1) continue;
      const r = (o.geometry.boundingSphere.radius * Math.max(o.scale.x, o.scale.y, o.scale.z) * focal) / depth;
      const sp = this.engine.worldToScreen(c);
      const d = Math.hypot(sp.x - x, sp.y - y) - r * 0.8;
      if (d < bestD) { bestD = d; best = o; }
    }
    return best;
  }

  /** Radial menu for the object currently held in the hand. */
  openObjectMenu(x, y) {
    const a = this.actions;
    const o = this.doc.selected;
    if (!o) return this.openMenu(x, y);
    this.openMenu(x, y, {
      title: o.userData.name.slice(0, 10).toUpperCase(),
      items: [
        { label: 'Material', icon: 'palette', submenu: () => this.#materialMenu() },
        { label: 'Clone', icon: 'copy', action: a.duplicate },
        { label: 'Mirror', icon: 'mirror', action: a.mirror },
        { label: 'Boolean', icon: 'boolean', submenu: () => this.#booleanMenu() },
        { label: 'Reset', icon: 'frame', action: a.resetTransform },
        { label: 'Key', icon: 'key', action: a.key },
        { label: 'Turntable', icon: 'turntable', action: a.turntable },
        { label: 'Shatter', icon: 'sparkle', action: a.shatter },
        { label: 'Delete', icon: 'trash', action: a.delete },
      ],
    });
  }

  /** Fly the camera so the object is centred and comfortably framed. */
  focusOn(obj, duration = 0.7) {
    // remember the overview so "cancel" (flat hand / Esc) can return to it
    if (!this.preFocusView) this.preFocusView = { pos: this.engine.camera.position.clone(), target: this.engine.controls.target.clone() };
    const sphere = new THREE.Box3().setFromObject(obj).getBoundingSphere(new THREE.Sphere());
    const want = Math.max(3, sphere.radius * 4);
    // only move in if we're far away; never yank the camera out
    this.engine.flyTo(sphere.center, Math.min(this.engine.distance, Math.max(want, Math.min(this.engine.distance, 9))), duration);
  }

  /** Back out of the most specific thing in progress. Returns false if there was nothing to cancel. */
  cancel() {
    if (this.radial.open) { this.radial.back(); return true; }
    if (document.querySelector('#help.on')) { this.hud.toggleHelp(false); return true; }
    if (this.sketch.active) { this.#exitSketch(); return true; }
    if (this.pickMode) { this.#cancelPick('Boolean cancelled'); return true; }
    if (this.doc.selected || this.preFocusView) {
      this.doc.select(null);
      if (this.preFocusView) { this.engine.flyToView(this.preFocusView.pos, this.preFocusView.target, 0.6); this.preFocusView = null; }
      return true;
    }
    return false;
  }

  pick(x, y) {
    const hit = this.engine.raycaster(x, y).intersectObjects(this.doc.objects, false)[0];
    return hit?.object ?? null;
  }

  tap(x, y) {
    const o = this.pick(x, y);
    if (this.pickMode) {
      if (o && o !== this.pickMode.a) this.#runBoolean(this.pickMode.a, o, this.pickMode.op);
      else if (!o) this.#cancelPick('Boolean cancelled');
      return;
    }
    this.doc.select(o);
  }

  afterTransform(obj, label) {
    if (this.anim.autoKey) this.anim.setKey(obj);
    this.doc.commit(label);
    this.hud.refreshInspector();
  }

  openMenu(x, y, menu) {
    this.menuPoint = { x, y };
    this.radial.show(x, y, menu ?? this.#rootMenu());
  }

  finishSketch() {
    if (!this.sketch.drawing) return;
    try {
      const mesh = this.sketch.finish();
      const mode = this.sketch.mode;
      this.#exitSketch();
      this.doc.select(mesh);
      this.doc.commit(`Sketch ${mode}`);
      this.hud.toast(`${SKETCH_MODES[mode].label} built — pinch it to grab`, 'good');
    } catch (e) {
      this.hud.toast(e.message, 'warn');
    }
  }

  #exitSketch() {
    this.sketch.deactivate();
    this.hud.setActiveTool(null);
    this.hud.setBanner(null);
    this.engine.controls.enabled = true;
  }

  #spawnPoint() {
    const p = this.menuPoint && this.engine.groundPoint(this.menuPoint.x, this.menuPoint.y);
    this.menuPoint = null;
    if (p) return p;
    const t = this.engine.controls.target;
    return new THREE.Vector3(t.x, 0, t.z);
  }

  #requireSel() {
    if (!this.doc.selected) { this.hud.toast('Select an object first', 'warn'); return null; }
    return this.doc.selected;
  }

  #runBoolean(a, b, op) {
    this.#cancelPick();
    this.hud.setBanner('Computing boolean…');
    // let the banner paint before the (synchronous) CSG work
    requestAnimationFrame(() => requestAnimationFrame(() => {
      try {
        const r = booleanOp(this.doc, a, b, op);
        this.doc.select(r);
        this.doc.commit(`Boolean ${op}`);
        this.hud.toast(`${BOOLEAN_OPS[op].label} complete`, 'good');
      } catch (e) {
        console.error(e);
        this.hud.toast(e.message || 'Boolean failed', 'warn');
      }
      this.hud.setBanner(null);
    }));
  }

  #cancelPick(msg) {
    this.pickMode = null;
    this.doc.setTarget(null);
    this.hud.setBanner(null);
    if (msg) this.hud.toast(msg);
  }

  // ================================================================ actions

  #buildActions() {
    const A = {
      addPrimitive: (kind) => {
        if (this.mode === 'sculpt') this.setMode('build');
        const geo = PRIMITIVES[kind].build();
        const p = this.#spawnPoint();
        p.y = restHeight(geo);
        if (this.settings.snap) { p.x = Math.round(p.x * 4) / 4; p.z = Math.round(p.z * 4) / 4; }
        const mesh = this.doc.add(geo, { kind, position: p });
        this.doc.select(mesh);
        this.doc.commit(`Add ${PRIMITIVES[kind].label}`);
      },
      menuCreate: () => this.openMenu(window.innerWidth / 2, window.innerHeight / 2, this.#createMenu()),
      menuBoolean: () => this.#requireSel() && this.openMenu(window.innerWidth / 2, window.innerHeight / 2, this.#booleanMenu()),

      sketch: (mode) => {
        if (this.sketch.mode === mode) return this.#exitSketch();
        if (this.mode !== 'build') this.setMode('build');
        this.#cancelPick();
        this.doc.select(null);
        this.sketch.activate(mode);
        this.hud.setActiveTool(`sketch${mode[0].toUpperCase()}${mode.slice(1)}`);
        this.hud.setBanner(`${SKETCH_MODES[mode].label.toUpperCase()} · ${SKETCH_MODES[mode].hint}`);
      },
      sketchExtrude: () => A.sketch('extrude'),
      sketchRevolve: () => A.sketch('revolve'),
      sketchTube: () => A.sketch('tube'),

      boolean: (op) => {
        const a = this.#requireSel();
        if (!a) return;
        if (this.doc.objects.length < 2) return this.hud.toast('Booleans need a second object', 'warn');
        if (this.sketch.active) this.#exitSketch();
        this.pickMode = { op, a };
        this.hud.setBanner(`${BOOLEAN_OPS[op].label.toUpperCase()} · pick the second object (tap empty space to cancel)`);
      },

      duplicate: () => {
        const s = this.#requireSel(); if (!s) return;
        this.doc.select(duplicate(this.doc, s));
        this.doc.commit('Duplicate');
      },
      delete: () => {
        const s = this.#requireSel(); if (!s) return;
        this.doc.remove(s);
        this.doc.commit('Delete');
      },
      mirror: () => {
        const s = this.#requireSel(); if (!s) return;
        this.doc.select(mirror(this.doc, s));
        this.doc.commit('Mirror');
        this.hud.toast('Mirrored across the X axis');
      },
      arrayLinear: () => {
        const s = this.#requireSel(); if (!s) return;
        linearArray(this.doc, s, 5);
        this.doc.commit('Linear array');
      },
      arrayPolar: () => {
        const s = this.#requireSel(); if (!s) return;
        if (Math.hypot(s.position.x, s.position.z) < 0.3) s.position.x += 1.5; // needs a radius to make sense
        polarArray(this.doc, s, 8);
        this.doc.commit('Polar array');
      },
      floor: () => { const s = this.#requireSel(); if (s) { dropToFloor(s); this.afterTransform(s, 'Drop to floor'); } },
      frame: () => {
        const s = this.doc.selected;
        if (!s) return this.engine.flyTo(new THREE.Vector3(0, 0.9, 0), 12);
        this.focusOn(s);
      },
      menu: () => {
        const r = document.querySelector('[data-action="menu"]')?.getBoundingClientRect();
        const x = r ? r.right + 200 : innerWidth / 2, y = r ? r.top + r.height / 2 : innerHeight / 2;
        if (this.doc.selected) this.openObjectMenu(x, y); else this.openMenu(x, y);
      },
      deselect: () => this.doc.select(null),
      resetTransform: () => {
        const s = this.#requireSel(); if (!s) return;
        s.quaternion.identity(); s.scale.set(1, 1, 1);
        dropToFloor(s);
        this.afterTransform(s, 'Reset transform');
      },

      setColor: (hex) => { const s = this.#requireSel(); if (s) { this.doc.setAppearance(s, { color: hex }); this.doc.commit('Color'); } },
      setFinish: (f) => { const s = this.#requireSel(); if (s) { this.doc.setAppearance(s, { finish: f }); this.doc.commit('Finish'); } },

      undo: () => { const l = this.doc.undo(); this.anim.dirty = true; this.hud.toast(l ? `Undo · ${l}` : 'Nothing to undo'); this.hud.refreshUndo(); },
      redo: () => { const l = this.doc.redo(); this.anim.dirty = true; this.hud.toast(l ? `Redo · ${l}` : 'Nothing to redo'); this.hud.refreshUndo(); },

      setView: (mode) => { this.doc.setViewMode(mode); this.hud.setViewLabel(mode); },
      cycleView: () => A.setView(VIEW_MODES[(VIEW_MODES.indexOf(this.doc.viewMode) + 1) % VIEW_MODES.length]),
      toggleSnap: () => {
        this.settings.snap = !this.settings.snap;
        this.gizmo.setTranslationSnap(this.settings.snap ? 0.25 : null);
        this.gizmo.setRotationSnap(this.settings.snap ? Math.PI / 12 : null);
        this.hud.setToggle('snap', this.settings.snap);
        this.hud.toast(`Snap ${this.settings.snap ? 'on · 25 mm / 15°' : 'off'}`);
      },
      togglePassthrough: () => {
        if (!this.tracker.ready) return this.hud.toast('AR passthrough needs the camera — engage hand tracking', 'warn');
        this.engine.passthrough = !this.engine.passthrough;
        this.hud.setToggle('passthrough', this.engine.passthrough);
      },
      toggleGrabRotate: () => { this.settings.grabRotate = !this.settings.grabRotate; this.hud.toast(`Wrist rotation ${this.settings.grabRotate ? 'on' : 'off'}`); },
      toggleDepthPush: () => { this.settings.depthPush = !this.settings.depthPush; this.hud.toast(`Push/pull depth ${this.settings.depthPush ? 'on' : 'off'}`); },
      resetView: () => {
        this.engine.flyTo(new THREE.Vector3(0, 0.9, 0), 12);
      },

      play: () => this.anim.toggle(),
      toStart: () => { this.anim.pause(); this.anim.setTime(0); },
      record: () => {
        this.anim.armed = !this.anim.armed;
        this.anim.emit('state');
        this.hud.setToggle('record', this.anim.armed);
      },
      key: () => {
        const s = this.#requireSel(); if (!s) return;
        this.anim.setKey(s);
        this.doc.commit('Keyframe');
        this.hud.toast(`◆ Key @ ${this.anim.time.toFixed(2)}s`, 'good');
      },
      deleteKey: () => {
        const s = this.#requireSel(); if (!s) return;
        if (this.anim.removeKeyAt(s)) { this.doc.commit('Delete key'); this.hud.toast('Key removed'); }
        else this.hud.toast('No key at the playhead', 'warn');
      },
      toggleAutoKey: () => { this.anim.autoKey = !this.anim.autoKey; this.anim.emit('state'); this.hud.setToggle('autokey', this.anim.autoKey); this.hud.toast(`Auto-key ${this.anim.autoKey ? 'on' : 'off'}`); },
      turntable: () => { const s = this.#requireSel(); if (s) { this.anim.turntable(s); this.doc.commit('Turntable'); this.anim.play(); } },
      float: () => { const s = this.#requireSel(); if (s) { this.anim.float(s); this.doc.commit('Hover animation'); this.anim.play(); } },
      clearAnim: () => { const s = this.#requireSel(); if (s) { this.anim.clearKeys(s); s.userData.fx = null; this.doc.commit('Clear animation'); } },
      shatter: () => {
        const s = this.#requireSel(); if (!s) return;
        const d = this.anim.duration;
        const t = this.anim.time > 0.2 && this.anim.time < d - 0.5 ? this.anim.time : Math.min(d * 0.5, d - 1);
        s.userData.fx = { type: 'shatter', t: +t.toFixed(3), res: 6, power: 3.2, seed: (Math.random() * 1e9) | 0 };
        this.doc.commit('Shatter');
        this.hud.toast(`${s.userData.name} shatters at ${t.toFixed(1)}s`, 'good');
        this.anim.setTime(Math.max(0, t - 1.2));
        this.anim.play();
      },
      unshatter: () => { const s = this.#requireSel(); if (s?.userData.fx) { s.userData.fx = null; this.doc.commit('Remove shatter'); } },
      modeSculpt: () => this.setMode('sculpt'),
      modeBuild: () => this.setMode('build'),
      modeAnimate: () => this.setMode('animate'),
      setBrush: (k) => {
        if (!BRUSHES[k]) return;
        this.clay.settings.brush = k;
        this.hud.refreshSculpt();
        this.#updateHint();
        if (this.mode !== 'sculpt') this.setMode('sculpt');
      },
      toggleSymmetry: () => { this.setClaySetting('symmetry', !this.clay.settings.symmetry); this.hud.toast(`Symmetry ${this.clay.settings.symmetry ? 'on · strokes mirror across X' : 'off'}`); },
      toggleSettle: () => { this.setClaySetting('settle', !this.clay.settings.settle); this.hud.toast(`Auto-clean ${this.clay.settings.settle ? 'on' : 'off'}`); },
      relaxClay: () => { if (this.clay.relaxAll(this.#ensureClay())) this.hud.toast('Clay relaxed', 'good'); },
      addClay: () => {
        const m = this.#addClay();
        this.engine.flyTo(m.position.clone(), 4, 0.6);
        if (this.mode !== 'sculpt') this.setMode('sculpt');
      },
      toggleLeft: () => {
        const el = document.getElementById('left');
        el.classList.toggle('collapsed');
        document.body.classList.toggle('left-collapsed', el.classList.contains('collapsed'));
      },
      toggleRight: () => {
        const el = document.getElementById('right');
        el.classList.toggle('collapsed');
        this.hud.setToggle('right', !el.classList.contains('collapsed'));
      },
      viewSolid: () => A.setView('solid'),
      viewHolo: () => A.setView('holo'),
      viewWire: () => A.setView('wire'),
      toggleCamPreview: () => {
        const el = document.getElementById('campreview');
        if (!this.tracker.ready) return this.hud.toast('The camera preview needs hand tracking', 'warn');
        el.classList.toggle('on');
        this.hud.setToggle('campreview', el.classList.contains('on'));
      },
      toggleSound: () => { this.audio.setEnabled(!this.audio.enabled); this.hud.setToggle('sound', this.audio.enabled); },
      voice: () => this.voice.toggleListening(),
      voiceType: () => this.voice.type(),
      menuRender: () => this.openMenu(window.innerWidth / 2, window.innerHeight / 2, this.#renderMenu()),
      render: async (preset) => {
        if (this.renderer.busy) return;
        const p = RENDER_PRESETS[preset];
        this.engine.lensPass.uniforms.uScan.value = 0;
        this.hud.setBanner(`◉ RENDERING ${p.label.toUpperCase()}…`);
        try {
          const out = await this.renderer.run(preset, { onProgress: (u) => this.hud.setBanner(`◉ RENDERING ${p.label.toUpperCase()} · ${Math.round(u * 100)}%`) });
          const saved = await saveRender(out);
          this.lastRender = saved;
          this.hud.toast(saved.where === 'disk' ? `Render saved → ${saved.path}` : `Render downloaded · ${saved.path}`, 'good');
        } catch (e) {
          console.error(e);
          this.hud.toast(`Render failed: ${e.message}`, 'bad');
        } finally {
          this.engine.lensPass.uniforms.uScan.value = 1;
          this.hud.setBanner(null);
        }
      },
      durUp: () => { this.anim.duration = Math.min(60, this.anim.duration + 1); this.anim.setTime(this.anim.time); },
      durDown: () => { this.anim.duration = Math.max(1, this.anim.duration - 1); this.anim.setTime(this.anim.time); },

      help: () => this.hud.toggleHelp(),
      save: () => { io.saveScene(this.doc, this.anim); this.hud.toast('Scene saved', 'good'); },
      open: async () => {
        try {
          const data = await io.openSceneFile();
          this.doc.load(data);
          this.anim.duration = data.animation?.duration ?? this.anim.duration;
          this.anim.setTime(0);
          this.hud.toast('Scene loaded', 'good');
        } catch (e) { this.hud.toast(`Could not open: ${e.message}`, 'warn'); }
      },
      exportGLB: async () => {
        this.hud.toast('Exporting GLB…');
        const animated = await io.exportGLB(this.doc, this.anim);
        this.hud.toast(`GLB exported${animated ? ' with animation' : ''}`, 'good');
      },
      exportSTL: () => { io.exportSTL(this.doc, !!this.doc.selected); this.hud.toast(`STL exported (${this.doc.selected ? 'selection' : 'whole scene'}, mm)`, 'good'); },
      newScene: () => { this.doc.clear(); this.anim.pause(); this.anim.setTime(0); this.doc.commit('New scene'); if (this.mode === 'sculpt') this.setMode('sculpt'); },
      demo: () => { this.doc.clear(); this.#demoScene(); this.doc.commit('Demo scene'); },
    };
    return A;
  }

  // ================================================================ menus

  #sculptMenu() {
    const a = this.actions;
    const st = this.clay.settings;
    return {
      title: 'SCULPT',
      items: [
        ...Object.entries(BRUSHES).map(([k, b]) => ({ label: b.label, icon: b.icon, active: st.brush === k, action: () => a.setBrush(k) })),
        { label: 'Symmetry', icon: 'mirror', active: st.symmetry, action: a.toggleSymmetry },
        { label: 'Relax', icon: 'sparkle', action: a.relaxClay },
        { label: 'Undo', icon: 'undo', action: a.undo, disabled: !this.doc.undoStack.length },
        { label: 'Build', icon: 'box', action: a.modeBuild },
        { label: 'Animate', icon: 'animate', action: a.modeAnimate },
      ],
    };
  }

  #rootMenu() {
    if (this.mode === 'sculpt') return this.#sculptMenu();
    const sel = this.doc.selected;
    return {
      title: sel ? sel.userData.name.slice(0, 10).toUpperCase() : 'AIR·CAD',
      items: [
        { label: 'Sculpt', icon: 'clay', action: this.actions.modeSculpt },
        { label: 'Create', icon: 'plus', submenu: () => this.#createMenu() },
        { label: 'Sketch', icon: 'pencil', submenu: () => this.#sketchMenu() },
        sel && { label: 'Edit', icon: 'edit', submenu: () => this.#editMenu() },
        sel && { label: 'Boolean', icon: 'boolean', submenu: () => this.#booleanMenu() },
        sel && { label: 'Material', icon: 'palette', submenu: () => this.#materialMenu() },
        { label: 'Animate', icon: 'animate', submenu: () => this.#animMenu() },
        { label: 'View', icon: 'view', submenu: () => this.#viewMenu() },
        { label: 'File', icon: 'save', submenu: () => this.#fileMenu() },
        { label: 'Render', icon: 'camera', submenu: () => this.#renderMenu() },
        { label: 'Undo', icon: 'undo', action: this.actions.undo, disabled: !this.doc.undoStack.length },
        !sel && { label: 'Guide', icon: 'help', action: this.actions.help },
      ],
    };
  }

  #renderMenu() {
    return { title: 'RENDER', items: Object.entries(RENDER_PRESETS).map(([k, p]) => ({ label: p.label, icon: p.kind === 'video' ? 'play' : 'camera', action: () => this.actions.render(k) })) };
  }

  #createMenu() {
    return { title: 'CREATE', items: [...Object.entries(PRIMITIVES).map(([k, p]) => ({ label: p.label, icon: k, action: () => this.actions.addPrimitive(k) })), { label: 'Clay', icon: 'clay', action: this.actions.addClay }] };
  }

  #sketchMenu() {
    return { title: 'SKETCH', items: Object.entries(SKETCH_MODES).map(([k, m]) => ({ label: m.label, icon: k, active: this.sketch.mode === k, action: () => this.actions.sketch(k) })) };
  }

  #editMenu() {
    const a = this.actions;
    return {
      title: 'EDIT',
      items: [
        { label: 'Clone', icon: 'copy', action: a.duplicate },
        { label: 'Mirror', icon: 'mirror', action: a.mirror },
        { label: 'Array ×5', icon: 'array', action: a.arrayLinear },
        { label: 'Polar ×8', icon: 'polar', action: a.arrayPolar },
        { label: 'Drop', icon: 'floor', action: a.floor },
        { label: 'Focus', icon: 'frame', action: a.frame },
        { label: 'Deselect', icon: 'clear', action: a.deselect },
        { label: 'Delete', icon: 'trash', action: a.delete },
      ],
    };
  }

  #booleanMenu() {
    return { title: 'BOOLEAN', items: Object.entries(BOOLEAN_OPS).map(([k, b]) => ({ label: b.label, icon: k, action: () => this.actions.boolean(k) })) };
  }

  #materialMenu() {
    const look = this.doc.selected?.userData.look;
    return {
      title: 'MATERIAL',
      items: [
        ...Object.entries(FINISHES).map(([k, f]) => ({ label: f.label, icon: k === 'neon' ? 'sparkle' : k === 'glass' ? 'sphere' : k === 'metal' ? 'gem' : 'box', active: look?.finish === k, action: () => this.actions.setFinish(k) })),
        { label: 'Colour', icon: 'palette', submenu: () => ({ title: 'COLOUR', items: PALETTE.map((p) => ({ label: p.name, icon: 'palette', active: look?.color === p.hex, action: () => this.actions.setColor(p.hex) })) }) },
      ],
    };
  }

  #animMenu() {
    const a = this.actions;
    const sel = !!this.doc.selected;
    return {
      title: 'ANIMATE',
      items: [
        { label: this.anim.playing ? 'Pause' : 'Play', icon: this.anim.playing ? 'pause' : 'play', action: a.play },
        { label: 'Capture', icon: 'record', active: this.anim.armed, action: a.record },
        { label: 'Key', icon: 'key', action: a.key, disabled: !sel },
        { label: 'Unkey', icon: 'clear', action: a.deleteKey, disabled: !sel },
        { label: 'Turntable', icon: 'turntable', action: a.turntable, disabled: !sel },
        { label: 'Hover', icon: 'float', action: a.float, disabled: !sel },
        { label: 'Shatter', icon: 'sparkle', action: a.shatter, disabled: !sel },
        { label: 'Auto-key', icon: 'magnet', active: this.anim.autoKey, action: a.toggleAutoKey },
        { label: 'Clear', icon: 'trash', action: a.clearAnim, disabled: !sel },
      ],
    };
  }

  #viewMenu() {
    const a = this.actions;
    return {
      title: 'VIEW',
      items: [
        ...VIEW_MODES.map((m) => ({ label: m, icon: m, active: this.doc.viewMode === m, action: () => a.setView(m) })),
        { label: 'AR', icon: 'camera', active: this.engine.passthrough, action: a.togglePassthrough },
        { label: 'Snap', icon: 'magnet', active: this.settings.snap, action: a.toggleSnap },
        { label: 'Twist', icon: 'turntable', active: this.settings.grabRotate, action: a.toggleGrabRotate },
        { label: 'Depth', icon: 'hand', active: this.settings.depthPush, action: a.toggleDepthPush },
        { label: 'Reset', icon: 'frame', action: a.resetView },
      ],
    };
  }

  #fileMenu() {
    const a = this.actions;
    return {
      title: 'FILE',
      items: [
        { label: 'Save', icon: 'save', action: a.save },
        { label: 'Open', icon: 'open', action: a.open },
        { label: 'GLB', icon: 'export', action: a.exportGLB },
        { label: 'STL', icon: 'export', action: a.exportSTL },
        { label: 'Demo', icon: 'sparkle', action: a.demo },
        { label: 'New', icon: 'new', action: a.newScene },
      ],
    };
  }

  // ================================================================ input

  #setupGizmo() {
    const { engine } = this;
    this.gizmo = new TransformControls(engine.camera, engine.renderer.domElement);
    this.gizmo.setSize(0.85);
    this.gizmoHelper = this.gizmo.getHelper();
    this.gizmoHelper.visible = false;
    this.gizmo.enabled = false;
    engine.scene.add(this.gizmoHelper);
    this.gizmo.addEventListener('dragging-changed', (e) => {
      engine.controls.enabled = !e.value;
      const o = this.gizmo.object;
      if (!o) return;
      if (e.value) {
        this.gizmoUsed = true;
        this.anim.held.add(o);
      } else {
        this.anim.held.delete(o);
        this.afterTransform(o, `Gizmo ${this.gizmo.mode}`);
      }
    });
    this.gizmo.addEventListener('objectChange', () => this.hud.liveInspector());
    this.doc.addEventListener('select', (e) => (e.detail ? this.gizmo.attach(e.detail) : this.gizmo.detach()));
  }

  #bindDom() {
    document.addEventListener('click', (e) => {
      const el = e.target.closest('[data-action]');
      if (el && this.actions[el.dataset.action]) this.actions[el.dataset.action](el.dataset.arg);
    });
  }

  #bindMouse() {
    const canvas = this.engine.renderer.domElement;
    let down = null;
    // sculpt strokes: capture phase, so the orbit controls never see a drag that started on the clay
    let sculpting = false;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.mode !== 'sculpt' || this.radial.open) return;
      const hit = this.clay.hitTest(e.clientX, e.clientY);
      if (!hit) return;
      sculpting = true;
      this.engine.controls.enabled = false;
      canvas.setPointerCapture(e.pointerId);
      this.mouseSculpt = { x: e.clientX, y: e.clientY, invert: e.shiftKey };
      this.clay.beginStroke(hit, this.mouseSculpt);
      e.stopImmediatePropagation();
    }, { capture: true });
    canvas.addEventListener('pointermove', (e) => {
      this.sculptHover = this.tracker.hands.some((h) => h.present) ? this.sculptHover : { x: e.clientX, y: e.clientY };
      if (sculpting) { this.mouseSculpt.x = e.clientX; this.mouseSculpt.y = e.clientY; }
    }, { capture: true });
    canvas.addEventListener('pointerup', (e) => {
      if (!sculpting) return;
      sculpting = false;
      this.mouseSculpt = null;
      this.clay.endStroke();
      this.engine.controls.enabled = true;
      e.stopImmediatePropagation();
    }, { capture: true });
    canvas.addEventListener('pointerleave', () => { if (!this.tracker.hands.some((h) => h.present)) this.sculptHover = null; });
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (this.radial.open) this.radial.close();
      if (this.sketch.active) {
        this.engine.controls.enabled = false;
        canvas.setPointerCapture(e.pointerId);
        this.sketch.begin(e.clientX, e.clientY);
        return;
      }
      this.gizmoUsed = false;
      down = { x: e.clientX, y: e.clientY };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (this.sketch.drawing && e.buttons & 1) return this.sketch.add(e.clientX, e.clientY);
      if (this.tracker.hands.some((h) => h.present) || e.buttons) return;
      const o = this.pick(e.clientX, e.clientY);
      if (this.pickMode) this.doc.setTarget(o !== this.pickMode.a ? o : null);
      else this.doc.setHovered(o);
    });
    canvas.addEventListener('pointerup', (e) => {
      if (this.sketch.drawing) { this.finishSketch(); this.engine.controls.enabled = true; return; }
      if (down && !this.gizmoUsed && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 5) this.tap(e.clientX, e.clientY);
      down = null;
    });
    let rdown = null;
    canvas.addEventListener('pointerdown', (e) => { if (e.button === 2) rdown = { x: e.clientX, y: e.clientY }; });
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (rdown && Math.hypot(e.clientX - rdown.x, e.clientY - rdown.y) > 6) return;
      this.openMenu(e.clientX, e.clientY);
    });
    window.addEventListener('pointermove', (e) => { this.mouse = { x: e.clientX, y: e.clientY }; });
  }

  #bindKeys() {
    window.addEventListener('keydown', (e) => {
      if (e.target.closest?.('input, textarea')) return;
      const a = this.actions;
      const k = e.key.toLowerCase();
      const ctrl = e.ctrlKey || e.metaKey;
      const m = this.mouse ?? { x: innerWidth / 2, y: innerHeight / 2 };
      if (ctrl && k === 'z') { e.preventDefault(); return e.shiftKey ? a.redo() : a.undo(); }
      if (ctrl && k === 'y') { e.preventDefault(); return a.redo(); }
      if (ctrl && k === 's') { e.preventDefault(); return a.save(); }
      if (ctrl && k === 'o') { e.preventDefault(); return a.open(); }
      if (ctrl) return;
      if (this.mode === 'sculpt') {
        const keys = Object.keys(BRUSHES);
        if (/^[1-5]$/.test(e.key)) return a.setBrush(keys[+e.key - 1]);
        if (e.key === '[') return this.setClaySetting('radius', Math.max(0.08, this.clay.settings.radius / 1.15));
        if (e.key === ']') return this.setClaySetting('radius', Math.min(0.9, this.clay.settings.radius * 1.15));
      }
      if (e.shiftKey && k === 'a') return this.openMenu(m.x, m.y, this.#createMenu());
      if (e.shiftKey && k === 'd') return a.duplicate();
      switch (e.key) {
        case 'Escape':
          if (this.radial.open) return this.radial.close();
          if (document.querySelector('#help.on')) return this.hud.toggleHelp(false);
          if (this.sketch.active) return this.#exitSketch();
          if (this.pickMode) return this.#cancelPick('Boolean cancelled');
          if (this.anim.armed) return a.record();
          return a.deselect();
        case 'Delete': case 'Backspace': return a.delete();
        case 'Tab': e.preventDefault(); return a.cycleView();
        case ' ': e.preventDefault(); return a.play();
        case 'Home': return a.toStart();
        case '?': return a.help();
        case '/': case 'Enter': e.preventDefault(); return a.voiceType();
      }
      switch (k) {
        case 'g': return this.gizmo.setMode('translate');
        case 'r': return this.gizmo.setMode('rotate');
        case 's': return this.gizmo.setMode('scale');
        case 'x': return a.delete();
        case 'f': return a.frame();
        case 'n': return a.toggleSnap();
        case 'p': return a.togglePassthrough();
        case 'k': return a.key();
        case 'c': return a.record();
        case 'e': return a.sketchExtrude();
        case 'v': return a.sketchRevolve();
        case 't': return a.sketchTube();
        case 'b': return this.doc.selected && this.openMenu(m.x, m.y, this.#booleanMenu());
        case 'm': return this.openMenu(m.x, m.y);
        case 'l': return a.voice();
      }
    });
  }

  // ================================================================ boot & demo

  #demoScene() {
    const { doc } = this;
    const add = (kind, pos, color, finish, opts = {}) => {
      const g = PRIMITIVES[kind].build();
      const p = new THREE.Vector3(...pos);
      if (opts.rest) p.y += restHeight(g);
      return doc.add(g, { kind, position: p, color, finish, ...opts });
    };
    void add;
    // a ball of clay to sculpt
    this.#addClay();
  }

  async boot() {
    const boot = document.getElementById('boot');
    const log = document.getElementById('bootlog');
    const engage = document.getElementById('engage');
    const mouse = document.getElementById('mouse');
    const line = (t) => { log.insertAdjacentHTML('beforeend', `<div>› ${t}</div>`); while (log.children.length > 3) log.firstChild.remove(); };

    const saved = io.loadAutosave();
    if (saved?.objects?.length) {
      try { this.doc.load(saved); this.anim.duration = saved.animation?.duration ?? 6; line('Restored your last session'); } catch { this.#demoScene(); }
    } else this.#demoScene();
    this.doc.current = this.doc.snapshot();
    this.doc.undoStack.length = 0;
    this.setMode('sculpt');
    this.booted = true;
    if (this.hasAnim()) this.anim.play();

    line('Holographic renderer online');
    const enter = () => {
      boot.classList.add('gone');
      document.body.classList.add('live');
    };
    mouse.onclick = () => { enter(); this.hud.toast('Mouse mode · drag on the clay to sculpt · right-click for brushes'); };
    engage.onclick = async () => {
      engage.disabled = mouse.disabled = true;
      try {
        await this.tracker.init(line);
        this.engine.setVideo(this.tracker.video);
        const prev = document.getElementById('campreview');
        prev.appendChild(this.tracker.video);
        prev.classList.add('on');
        enter();
        this.hud.setGesture(null);
        this.hud.toast('Hands online · pinch the clay and pull', 'good');
        setTimeout(() => this.hud.toast('Middle-pinch for brushes · ? for the guide'), 1800);
      } catch (e) {
        console.error(e);
        line(`<span style="color:#ff3d6e">Camera/tracking failed: ${e.message || e.name}</span>`);
        engage.disabled = mouse.disabled = false;
      }
    };
  }

  hasAnim() { return this.anim.hasKeys(); }
}

const app = new App();
app.boot();
window.aircad = app; // handy for debugging from the console
if (import.meta.env.DEV) app.handsim = async () => (await import('./dev/handsim.js')).installHandSim(app);
if (import.meta.env.DEV) app.bridgeDemo = async (opts) => (await import('./dev/bridgeDemo.js')).renderBridgeDemo(app, opts);
