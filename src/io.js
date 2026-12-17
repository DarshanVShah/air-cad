import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/** Clean export copies: plain meshes with standard materials, no editor helpers. */
function exportScene(doc) {
  const group = new THREE.Group();
  group.name = 'AirCAD';
  const names = new Map();
  doc.objects.forEach((o, i) => {
    const src = o.userData.look.solid;
    const mat = new THREE.MeshPhysicalMaterial({
      color: src.color, metalness: src.metalness, roughness: src.roughness,
      emissive: src.emissive, emissiveIntensity: src.emissiveIntensity,
      transmission: src.transmission, thickness: src.thickness, side: THREE.DoubleSide,
    });
    const m = new THREE.Mesh(o.geometry, mat);
    m.name = `${o.userData.name.replace(/[^\w-]+/g, '_')}_${i}`;
    m.position.copy(o.position);
    m.quaternion.copy(o.quaternion);
    m.scale.copy(o.scale);
    names.set(o, m.name);
    group.add(m);
  });
  group.updateMatrixWorld(true);
  return { group, names };
}

export async function exportGLB(doc, anim) {
  const { group, names } = exportScene(doc);
  const clip = anim.toClip((o) => names.get(o));
  const result = await new GLTFExporter().parseAsync(group, { binary: true, animations: clip ? [clip] : [] });
  download(new Blob([result], { type: 'model/gltf-binary' }), 'aircad-model.glb');
  return !!clip;
}

export function exportSTL(doc, selectedOnly) {
  const { group } = exportScene(doc);
  if (selectedOnly && doc.selected) {
    const keep = doc.objects.indexOf(doc.selected);
    group.children.filter((_, i) => i !== keep).forEach((c) => group.remove(c));
  }
  // 1 unit = 100 mm → STL in millimetres for slicers
  group.scale.setScalar(100);
  group.updateMatrixWorld(true);
  const data = new STLExporter().parse(group, { binary: true });
  download(new Blob([data], { type: 'model/stl' }), 'aircad-model.stl');
}

export function saveScene(doc, anim) {
  const data = { ...doc.serialize(), animation: { duration: anim.duration } };
  download(new Blob([JSON.stringify(data)], { type: 'application/json' }), 'aircad-scene.aircad.json');
}

export function openSceneFile() {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      try { resolve(JSON.parse(await input.files[0].text())); } catch (e) { reject(e); }
    };
    input.click();
  });
}

const AUTOSAVE_KEY = 'aircad.autosave.v3'; // v3: fresh single-block start

export function autosave(doc, anim) {
  try {
    localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ...doc.serialize(), animation: { duration: anim.duration } }));
  } catch {
    /* quota exceeded on huge scenes — autosave is best effort */
  }
}

export function loadAutosave() {
  try { return JSON.parse(localStorage.getItem(AUTOSAVE_KEY)); } catch { return null; }
}
