import * as THREE from 'three';
import { icon } from './icons.js';
import { PALETTE, FINISHES } from '../materials.js';

const UNIT_MM = 100; // 1 scene unit = 100 mm

export class HUD {
  constructor(app) {
    this.app = app;
    this.$ = (sel) => document.querySelector(sel);
    this.inspector = this.$('#inspector');
    this.gesture = this.$('#gesture');
    this.toasts = this.$('#toasts');
    this.banner = this.$('#banner');

    // inject icons into any element that asks for one
    document.querySelectorAll('[data-icon]').forEach((el) => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, el.classList.contains('tl-btn') ? 22 : 20)));

    this.#buildMaterialControls();
    this.#bindInspectorInputs();

    const { doc } = app;
    doc.addEventListener('select', () => this.refreshInspector());
    doc.addEventListener('change', () => { this.refreshOutliner(); this.refreshInspector(); });
    doc.addEventListener('restore', () => this.refreshInspector());
    doc.addEventListener('commit', () => this.refreshUndo());
    app.anim.addEventListener('keys', () => this.refreshOutliner());
    this.refreshOutliner();
    this.refreshInspector();
  }

  // ---------- status ----------

  setGesture(text) {
    if (text === this._gesture) return;
    this._gesture = text;
    this.gesture.querySelector('[data-text]').textContent = text ?? (this.app.tracker?.ready ? 'TRACKING · READY' : 'STANDBY');
    this.gesture.classList.toggle('on', !!text);
  }

  telemetry({ fps, track, hands, count }) {
    this.$('[data-fps]').textContent = fps;
    this.$('[data-track]').textContent = track;
    this.$('[data-hands]').textContent = hands;
    this.$('[data-count]').textContent = count;
  }

  toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    this.toasts.prepend(el);
    while (this.toasts.children.length > 4) this.toasts.lastChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 2600);
  }

  setBanner(text) {
    this.banner.textContent = text ?? '';
    this.banner.classList.toggle('on', !!text);
  }

  setToggle(name, on) {
    document.querySelectorAll(`[data-toggle="${name}"]`).forEach((el) => el.classList.toggle('on', on));
  }

  setActiveTool(action) {
    document.querySelectorAll('.dock .tool').forEach((el) => el.classList.toggle('active', el.dataset.action === action));
  }

  setViewLabel(mode) {
    const el = this.$('[data-view]');
    el.innerHTML = icon(mode === 'holo' ? 'holo' : mode === 'wire' ? 'wire' : 'solid', 20) + mode[0].toUpperCase() + mode.slice(1);
  }

  toggleHelp(force) {
    this.$('#help').classList.toggle('on', force);
  }

  refreshUndo() {
    const { doc } = this.app;
    this.$('[data-undo]').textContent = doc.undoStack.length ? `UNDO: ${doc.current.label ?? ''}`.toUpperCase() : '';
  }

  // ---------- inspector ----------

  #buildMaterialControls() {
    const sw = this.$('[data-swatches]');
    sw.innerHTML = PALETTE.map((p) => `<button class="swatch ht" title="${p.name}" data-color="${p.hex}" style="background:${p.hex}; color:${p.hex}"></button>`).join('');
    sw.addEventListener('click', (e) => {
      const b = e.target.closest('[data-color]');
      if (b) this.app.actions.setColor(b.dataset.color);
    });
    const fin = this.$('[data-finishes]');
    fin.innerHTML = Object.entries(FINISHES).map(([k, f]) => `<button class="chip ht" data-finish="${k}">${f.label}</button>`).join('');
    fin.addEventListener('click', (e) => {
      const b = e.target.closest('[data-finish]');
      if (b) this.app.actions.setFinish(b.dataset.finish);
    });
  }

  #bindInspectorInputs() {
    const name = this.$('[data-field="name"]');
    name.addEventListener('change', () => {
      const o = this.app.doc.selected;
      if (!o) return;
      o.userData.name = name.value.trim() || o.userData.name;
      this.app.doc.commit('Rename');
      this.refreshOutliner();
    });
    this.inspector.querySelectorAll('[data-v]').forEach((input) => {
      input.addEventListener('change', () => {
        const o = this.app.doc.selected;
        const v = parseFloat(input.value);
        if (!o || !Number.isFinite(v)) return this.refreshInspector();
        const [prop, axis] = input.dataset.v.split('.');
        if (prop === 'rotation') {
          const e = new THREE.Euler().setFromQuaternion(o.quaternion);
          e[axis] = THREE.MathUtils.degToRad(v);
          o.quaternion.setFromEuler(e);
        } else if (prop === 'position') o.position[axis] = v / UNIT_MM;
        else o.scale[axis] = Math.max(0.001, v);
        this.app.afterTransform(o, 'Edit transform');
      });
      input.addEventListener('keydown', (e) => e.stopPropagation());
    });
    name.addEventListener('keydown', (e) => e.stopPropagation());

    this.$('[data-outliner]').addEventListener('click', (e) => {
      const li = e.target.closest('[data-id]');
      if (li) this.app.doc.select(this.app.doc.byId(+li.dataset.id));
    });
  }

  refreshInspector() {
    const o = this.app.doc.selected;
    this.inspector.classList.toggle('has-sel', !!o);
    this.$('[data-kind]').textContent = o ? o.userData.kind.toUpperCase() : '—';
    this.refreshOutlinerSelection();
    if (!o) return;
    const active = document.activeElement;
    const name = this.$('[data-field="name"]');
    if (active !== name) name.value = o.userData.name;

    o.geometry.computeBoundingBox();
    const size = o.geometry.boundingBox.getSize(new THREE.Vector3()).multiply(o.scale).multiplyScalar(UNIT_MM);
    this.$('[data-dims]').textContent = `W ${size.x.toFixed(0)} × D ${size.z.toFixed(0)} × H ${size.y.toFixed(0)} mm`;

    const e = new THREE.Euler().setFromQuaternion(o.quaternion);
    this.inspector.querySelectorAll('[data-v]').forEach((input) => {
      if (input === active) return;
      const [prop, axis] = input.dataset.v.split('.');
      input.value = prop === 'rotation' ? THREE.MathUtils.radToDeg(e[axis]).toFixed(1)
        : prop === 'position' ? (o.position[axis] * UNIT_MM).toFixed(0)
        : o.scale[axis].toFixed(2);
    });
    const look = o.userData.look;
    this.inspector.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('on', b.dataset.color.toLowerCase() === look.color.toLowerCase()));
    this.inspector.querySelectorAll('[data-finish]').forEach((b) => b.classList.toggle('on', b.dataset.finish === look.finish));
  }

  /** Cheap per-frame refresh while something is being manipulated. */
  liveInspector() {
    if (this.app.doc.selected) this.refreshInspector();
  }

  refreshOutliner() {
    const ul = this.$('[data-outliner]');
    const { objects } = this.app.doc;
    ul.innerHTML = objects.length
      ? objects.map((o) => `<li class="ht" data-id="${o.userData.id}"><span>${escapeHtml(o.userData.name)}</span>${o.userData.keys.length ? '<small class="anim">◆ ANIM</small>' : `<small>${o.userData.kind}</small>`}</li>`).join('')
      : '<li class="empty">Empty workspace — add a shape or sketch one in the air.</li>';
    this.refreshOutlinerSelection();
  }

  refreshOutlinerSelection() {
    const id = this.app.doc.selected?.userData.id;
    this.$('[data-outliner]').querySelectorAll('[data-id]').forEach((li) => li.classList.toggle('on', +li.dataset.id === id));
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
