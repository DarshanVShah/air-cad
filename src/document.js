import * as THREE from 'three';
import { createLook, applyAppearance, setLookState } from './materials.js';
import { computeBoundsTree, disposeBoundsTree, acceleratedRaycast } from 'three-mesh-bvh';

// BVH-accelerated picking: hands hover-test every frame, and boolean results get dense.
THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;

let nextId = 1;
const counters = {};

/**
 * The CAD document: a flat list of meshes plus selection, view mode and undo history.
 * Geometries are treated as immutable, so snapshots can share them by reference and
 * undo/redo stays cheap even with heavy boolean results.
 */
export class Doc extends EventTarget {
  constructor(engine) {
    super();
    this.engine = engine;
    this.root = new THREE.Group();
    this.root.name = 'document';
    engine.scene.add(this.root);
    this.objects = [];
    this.selected = null;
    this.hovered = null;
    this.target = null; // highlighted pick candidate (boolean target)
    this.viewMode = 'solid';
    this.undoStack = [];
    this.redoStack = [];
    this.current = this.snapshot();

    engine.onFrame(() => {
      for (const o of this.objects) o.userData.look.shared.uTime.value = engine.time;
    });
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }

  // ---------------- objects ----------------

  add(geometry, { name, kind = 'mesh', color, finish, position, quaternion, scale, keys, fx, group, id, reveal = true } = {}) {
    if (!geometry.boundsTree) geometry.computeBoundsTree();
    const look = createLook(geometry, { color, finish, edges: kind !== 'clay' });
    const mesh = new THREE.Mesh(geometry, look.solid);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.add(look.edges);
    const label = kind === 'mesh' ? 'Mesh' : kind[0].toUpperCase() + kind.slice(1);
    counters[label] = (counters[label] ?? 0) + 1;
    mesh.userData = {
      id: id ?? nextId++,
      kind,
      name: name ?? `${label} ${String(counters[label]).padStart(2, '0')}`,
      look,
      keys: keys ?? [],
      group: group ?? null, // assembly name (voice builds), so parts move/animate together
      fx: fx ?? null, // timeline effect, e.g. { type: 'shatter', t, res, power, seed }
    };
    if (id && id >= nextId) nextId = id + 1;
    if (position) mesh.position.copy(position);
    if (quaternion) mesh.quaternion.copy(quaternion);
    if (scale) mesh.scale.copy(scale);
    this.root.add(mesh);
    this.objects.push(mesh);
    this.#applyView(mesh);
    if (reveal) this.reveal(mesh);
    this.emit('change');
    return mesh;
  }

  remove(mesh) {
    const i = this.objects.indexOf(mesh);
    if (i < 0) return;
    this.objects.splice(i, 1);
    this.root.remove(mesh);
    if (this.selected === mesh) this.selected = null;
    if (this.hovered === mesh) this.hovered = null;
    if (this.target === mesh) this.target = null;
    this.emit('change');
    this.emit('select', this.selected);
  }

  /** Holographic "print" effect: a scan line sweeps upward revealing the object. */
  reveal(mesh, duration = 0.9) {
    const u = mesh.userData.look.shared.uReveal;
    u.value = 0;
    this.engine.tween(duration, (t) => { u.value = t * 1.06; }, () => { u.value = 1.2; });
  }

  byId(id) { return this.objects.find((o) => o.userData.id === id); }

  // ---------------- selection / highlight ----------------

  select(mesh) {
    if (this.selected === mesh) return;
    this.selected = mesh ?? null;
    this.refreshStates();
    this.emit('select', this.selected);
  }

  setHovered(mesh) {
    if (this.hovered === mesh) return;
    this.hovered = mesh ?? null;
    this.refreshStates();
  }

  setTarget(mesh) {
    if (this.target === mesh) return;
    this.target = mesh ?? null;
    this.refreshStates();
  }

  refreshStates() {
    for (const o of this.objects) {
      const state = o === this.target ? 'target' : o === this.selected ? 'selected' : o === this.hovered ? 'hover' : 'idle';
      setLookState(o.userData.look, state, this.viewMode);
    }
  }

  setAppearance(mesh, { color, finish }) {
    const look = mesh.userData.look;
    applyAppearance(look, color ?? look.color, finish ?? look.finish);
    this.emit('change');
  }

  setViewMode(mode) {
    this.viewMode = mode;
    this.objects.forEach((o) => this.#applyView(o));
    this.refreshStates();
  }

  #applyView(mesh) {
    const { look } = mesh.userData;
    mesh.material = this.viewMode === 'holo' ? look.holo : look.solid;
    look.solid.wireframe = this.viewMode === 'wire';
    mesh.castShadow = this.viewMode === 'solid';
    setLookState(look, look.state, this.viewMode);
  }

  // ---------------- history ----------------

  snapshot() {
    return {
      selectedId: this.selected?.userData.id ?? null,
      objects: this.objects.map((o) => ({
        id: o.userData.id,
        name: o.userData.name,
        kind: o.userData.kind,
        geometry: o.geometry,
        color: o.userData.look.color,
        finish: o.userData.look.finish,
        position: o.position.clone(),
        quaternion: o.quaternion.clone(),
        scale: o.scale.clone(),
        keys: structuredClone(o.userData.keys),
        fx: structuredClone(o.userData.fx),
        group: o.userData.group,
      })),
    };
  }

  /** Record the current state as an undo step. Call after every completed user action. */
  commit(label = 'Edit') {
    this.undoStack.push(this.current);
    if (this.undoStack.length > 120) this.undoStack.shift();
    this.redoStack.length = 0;
    this.current = this.snapshot();
    this.current.label = label;
    this.emit('commit', label);
  }

  undo() {
    if (!this.undoStack.length) return null;
    const label = this.current.label;
    this.redoStack.push(this.current);
    this.current = this.undoStack.pop();
    this.restore(this.current);
    return label ?? 'Edit';
  }

  redo() {
    if (!this.redoStack.length) return null;
    this.undoStack.push(this.current);
    this.current = this.redoStack.pop();
    this.restore(this.current);
    return this.current.label ?? 'Edit';
  }

  restore(state) {
    const wanted = new Map(state.objects.map((s) => [s.id, s]));
    for (const o of [...this.objects]) {
      const s = wanted.get(o.userData.id);
      if (!s || s.geometry !== o.geometry) this.remove(o);
    }
    for (const s of state.objects) {
      let o = this.byId(s.id);
      if (!o) {
        o = this.add(s.geometry, { id: s.id, name: s.name, kind: s.kind, color: s.color, finish: s.finish, reveal: false });
      }
      o.userData.name = s.name;
      o.position.copy(s.position);
      o.quaternion.copy(s.quaternion);
      o.scale.copy(s.scale);
      o.userData.keys = structuredClone(s.keys);
      o.userData.fx = structuredClone(s.fx ?? null);
      o.userData.group = s.group ?? null;
      applyAppearance(o.userData.look, s.color, s.finish);
    }
    // keep draw order identical to the snapshot
    this.objects.sort((a, b) => state.objects.findIndex((s) => s.id === a.userData.id) - state.objects.findIndex((s) => s.id === b.userData.id));
    this.selected = null;
    this.select(state.selectedId != null ? this.byId(state.selectedId) : null);
    this.refreshStates();
    this.emit('change');
    this.emit('restore');
  }

  clear() {
    [...this.objects].forEach((o) => this.remove(o));
  }

  // ---------------- persistence ----------------

  serialize() {
    const geometries = {};
    const objects = this.objects.map((o) => {
      const g = o.geometry;
      if (!geometries[g.uuid]) geometries[g.uuid] = encodeGeometry(g);
      return {
        id: o.userData.id,
        name: o.userData.name,
        kind: o.userData.kind,
        geometry: g.uuid,
        color: o.userData.look.color,
        finish: o.userData.look.finish,
        position: o.position.toArray(),
        quaternion: o.quaternion.toArray(),
        scale: o.scale.toArray(),
        keys: o.userData.keys,
        fx: o.userData.fx,
        group: o.userData.group,
      };
    });
    return { format: 'aircad', version: 3, geometries, objects };
  }

  load(data) {
    if (data?.format !== 'aircad') throw new Error('Not an AirCAD scene file');
    const loader = new THREE.BufferGeometryLoader();
    const geos = {};
    for (const [uuid, json] of Object.entries(data.geometries)) geos[uuid] = json.b64 ? decodeGeometry(json) : loader.parse(json);
    this.clear();
    for (const o of data.objects) {
      this.add(geos[o.geometry], {
        id: o.id, name: o.name, kind: o.kind, color: o.color, finish: o.finish,
        position: new THREE.Vector3().fromArray(o.position),
        quaternion: new THREE.Quaternion().fromArray(o.quaternion),
        scale: new THREE.Vector3().fromArray(o.scale),
        keys: o.keys ?? [],
        fx: o.fx ?? null,
        group: o.group ?? null,
      });
    }
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.current = this.snapshot();
    this.emit('restore');
  }
}

// ---------------- compact binary geometry encoding (≈4× smaller than BufferGeometry.toJSON) ----------------

const ARRAYS = { Float32Array, Uint16Array, Uint32Array };

function toB64(typed) {
  const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function fromB64(str, Type) {
  const bin = atob(str);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Type(bytes.buffer);
}

function encodeGeometry(g) {
  const out = { b64: 1, attributes: {} };
  for (const name of ['position', 'normal', 'uv']) {
    const a = g.getAttribute(name);
    if (a) out.attributes[name] = { itemSize: a.itemSize, data: toB64(Float32Array.from(a.array)) };
  }
  if (g.index) out.index = { type: g.index.array.constructor.name, data: toB64(g.index.array) };
  return out;
}

function decodeGeometry(json) {
  const g = new THREE.BufferGeometry();
  for (const [name, a] of Object.entries(json.attributes)) g.setAttribute(name, new THREE.BufferAttribute(fromB64(a.data, Float32Array), a.itemSize));
  if (json.index) g.setIndex(new THREE.BufferAttribute(fromB64(json.index.data, ARRAYS[json.index.type] ?? Uint32Array), 1));
  return g;
}
