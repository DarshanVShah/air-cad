import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

/**
 * Parametric primitive catalogue. Every builder returns a BufferGeometry centred on its
 * own origin with position/normal/uv attributes (so it can feed the CSG engine).
 */
export const PRIMITIVES = {
  box: { label: 'Block', build: () => new RoundedBoxGeometry(1, 1, 1, 4, 0.05) },
  sphere: { label: 'Sphere', build: () => new THREE.SphereGeometry(0.6, 64, 40) },
  cylinder: { label: 'Cylinder', build: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 64, 1) },
  cone: { label: 'Cone', build: () => new THREE.ConeGeometry(0.55, 1.1, 64, 1) },
  torus: { label: 'Torus', build: () => new THREE.TorusGeometry(0.5, 0.17, 32, 96) },
  knot: { label: 'Knot', build: () => new THREE.TorusKnotGeometry(0.42, 0.13, 256, 28) },
  capsule: { label: 'Capsule', build: () => new THREE.CapsuleGeometry(0.32, 0.7, 12, 32) },
  gem: { label: 'Gem', build: () => flat(new THREE.IcosahedronGeometry(0.6, 0)) },
  pyramid: { label: 'Pyramid', build: () => flat(new THREE.ConeGeometry(0.65, 1, 4, 1).rotateY(Math.PI / 4)) },
  gear: { label: 'Gear', build: () => gearGeometry({}) },
  spring: { label: 'Spring', build: () => springGeometry({}) },
  pipe: { label: 'Pipe', build: () => pipeGeometry({}) },
};

function flat(g) {
  const n = g.toNonIndexed();
  n.computeVertexNormals();
  return n;
}

export function gearGeometry({ teeth = 18, radius = 0.7, depth = 0.22, toothDepth = 0.12, bore = 0.18 }) {
  const shape = new THREE.Shape();
  const root = radius - toothDepth;
  const step = (Math.PI * 2) / teeth;
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    // trapezoidal tooth: root → flank → tip → flank → root
    const pts = [
      [root, a],
      [root, a + step * 0.12],
      [radius, a + step * 0.28],
      [radius, a + step * 0.52],
      [root, a + step * 0.68],
    ];
    pts.forEach(([r, t], j) => {
      const x = Math.cos(t) * r, y = Math.sin(t) * r;
      if (i === 0 && j === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    });
  }
  shape.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, bore, 0, Math.PI * 2, true);
  shape.holes.push(hole);
  // lightening holes for a machined look
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const h = new THREE.Path();
    h.absarc(Math.cos(a) * root * 0.6, Math.sin(a) * root * 0.6, root * 0.14, 0, Math.PI * 2, true);
    shape.holes.push(h);
  }
  const g = new THREE.ExtrudeGeometry(shape, {
    depth, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 2, curveSegments: 24,
  });
  g.translate(0, 0, -depth / 2);
  g.rotateX(-Math.PI / 2);
  return g;
}

export function springGeometry({ turns = 6, radius = 0.38, height = 1.1, wire = 0.06 }) {
  class Helix extends THREE.Curve {
    getPoint(t, out = new THREE.Vector3()) {
      const a = t * turns * Math.PI * 2;
      return out.set(Math.cos(a) * radius, t * height - height / 2, Math.sin(a) * radius);
    }
  }
  return new THREE.TubeGeometry(new Helix(), turns * 48, wire, 16, false);
}

export function pipeGeometry({ outer = 0.45, inner = 0.33, height = 1 }) {
  const h = height / 2, b = 0.02;
  const profile = [
    [inner, -h + b], [inner + b, -h], [outer - b, -h], [outer, -h + b],
    [outer, h - b], [outer - b, h], [inner + b, h], [inner, h - b], [inner, -h + b],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  return new THREE.LatheGeometry(profile, 96);
}

/** Height of the geometry below its origin, so new objects can sit on the ground. */
export function restHeight(geometry) {
  geometry.computeBoundingBox();
  return -geometry.boundingBox.min.y;
}
