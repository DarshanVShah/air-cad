import * as THREE from 'three';
import { Brush, Evaluator, ADDITION, SUBTRACTION, INTERSECTION } from 'three-bvh-csg';

const evaluator = new Evaluator();
evaluator.useGroups = false;
evaluator.attributes = ['position', 'normal'];

export const BOOLEAN_OPS = {
  union: { label: 'Union', op: ADDITION, symbol: '∪' },
  subtract: { label: 'Subtract', op: SUBTRACTION, symbol: '−' },
  intersect: { label: 'Intersect', op: INTERSECTION, symbol: '∩' },
};

function toBrush(mesh) {
  // CSG needs matching attribute sets; strip everything but position/normal.
  const src = mesh.geometry;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', src.getAttribute('position').clone());
  g.setAttribute('normal', src.getAttribute('normal').clone());
  if (src.index) g.setIndex(src.index.clone());
  const b = new Brush(g);
  b.position.copy(mesh.position);
  b.quaternion.copy(mesh.quaternion);
  b.scale.copy(mesh.scale);
  b.updateMatrixWorld(true);
  return b;
}

/** Boolean A ⊕ B. The result keeps A's transform, name style and material. */
export function booleanOp(doc, a, b, type) {
  const { op, symbol } = BOOLEAN_OPS[type];
  const result = evaluator.evaluate(toBrush(a), toBrush(b), op);
  const geo = result.geometry;
  if (!geo.getAttribute('position') || geo.getAttribute('position').count === 0) {
    throw new Error('The shapes do not overlap — nothing left to build');
  }
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  const mesh = doc.add(geo, {
    kind: 'mesh',
    name: `${a.userData.name} ${symbol} ${b.userData.name}`,
    color: a.userData.look.color,
    finish: a.userData.look.finish,
    position: a.position,
    quaternion: a.quaternion,
    scale: a.scale,
  });
  doc.remove(a);
  doc.remove(b);
  return mesh;
}

export function duplicate(doc, src, offset = new THREE.Vector3(0.4, 0, 0.4)) {
  return doc.add(src.geometry, {
    kind: src.userData.kind,
    name: `${src.userData.name} copy`,
    color: src.userData.look.color,
    finish: src.userData.look.finish,
    position: src.position.clone().add(offset),
    quaternion: src.quaternion,
    scale: src.scale,
  });
}

/** Mirror across the world YZ plane (X → −X). Geometry is baked so normals stay correct. */
export function mirror(doc, src) {
  const g = src.geometry.clone();
  g.applyMatrix4(new THREE.Matrix4().makeScale(-1, 1, 1));
  flipWinding(g);
  const m = new THREE.Matrix4().compose(src.position, src.quaternion, src.scale);
  const reflect = new THREE.Matrix4().makeScale(-1, 1, 1);
  // world' = R * M * R  → the mesh transform for the mirrored (pre-reflected) geometry
  const world = reflect.clone().multiply(m).multiply(reflect);
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3();
  world.decompose(p, q, s);
  return doc.add(g, {
    kind: src.userData.kind,
    name: `${src.userData.name} mirror`,
    color: src.userData.look.color,
    finish: src.userData.look.finish,
    position: p, quaternion: q, scale: s,
  });
}

function flipWinding(g) {
  if (g.index) {
    const idx = g.index.array;
    for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
    g.index.needsUpdate = true;
  } else {
    for (const name of Object.keys(g.attributes)) {
      const a = g.attributes[name];
      for (let i = 0; i < a.count; i += 3) {
        for (let k = 0; k < a.itemSize; k++) {
          const t = a.getComponent(i + 1, k);
          a.setComponent(i + 1, k, a.getComponent(i + 2, k));
          a.setComponent(i + 2, k, t);
        }
      }
      a.needsUpdate = true;
    }
  }
}

export function linearArray(doc, src, count = 5) {
  src.geometry.computeBoundingBox();
  const size = src.geometry.boundingBox.getSize(new THREE.Vector3()).multiply(src.scale);
  const step = new THREE.Vector3(size.x * 1.25 + 0.05, 0, 0);
  const out = [];
  for (let i = 1; i < count; i++) out.push(duplicate(doc, src, step.clone().multiplyScalar(i)));
  return out;
}

/** Polar array around the world Y axis passing through the orbit pivot. */
export function polarArray(doc, src, count = 8, pivot = new THREE.Vector3()) {
  const out = [];
  for (let i = 1; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const rot = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), a);
    const p = src.position.clone().sub(pivot).applyQuaternion(rot).add(pivot);
    const m = duplicate(doc, src, new THREE.Vector3());
    m.position.copy(p);
    m.quaternion.premultiply(rot);
    m.userData.name = `${src.userData.name} ×${i + 1}`;
    out.push(m);
  }
  return out;
}

/** Sit the object on the ground plane. */
export function dropToFloor(mesh) {
  mesh.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(mesh, true);
  mesh.position.y -= box.min.y;
}

