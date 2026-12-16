import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const SKETCH_MODES = {
  extrude: { label: 'Extrude', hint: 'Draw a closed outline — it becomes a solid slab' },
  revolve: { label: 'Revolve', hint: 'Draw half a silhouette beside the axis — it spins into a solid' },
  tube: { label: 'Tube', hint: 'Draw a 3D path — push/pull your hand to add depth' },
};

const MAX_POINTS = 4000;

/**
 * Air-sketching on a holographic drawing plane that faces the camera.
 * Strokes are smoothed and turned into real solids on release.
 */
export class SketchTool {
  constructor(engine, doc) {
    this.engine = engine;
    this.doc = doc;
    this.mode = null;
    this.points = []; // world-space points
    this.group = new THREE.Group();
    this.group.visible = false;
    engine.scene.add(this.group);

    this.planeUniforms = { uTime: engine.stageUniforms.uTime, uAxis: { value: 0 } };
    this.plane = new THREE.Mesh(
      new THREE.PlaneGeometry(7, 5),
      new THREE.ShaderMaterial({
        uniforms: this.planeUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
        fragmentShader: /* glsl */ `
          uniform float uTime, uAxis; varying vec2 vUv;
          void main() {
            vec2 p = vUv * vec2(7.0, 5.0);
            vec2 g = abs(fract(p * 4.0) - 0.5);
            float grid = smoothstep(0.46, 0.5, max(g.x, g.y)) * 0.12;
            vec2 G = abs(fract(p) - 0.5);
            grid = max(grid, smoothstep(0.47, 0.5, max(G.x, G.y)) * 0.3);
            vec2 e = min(vUv, 1.0 - vUv);
            float border = smoothstep(0.008, 0.0, min(e.x, e.y)) * 1.2;
            float corner = step(min(e.x, e.y), 0.012) * step(max(e.x * 7.0, e.y * 5.0), 0.5);
            float axis = uAxis * smoothstep(0.006, 0.0, abs(vUv.x - 0.5)) * (0.6 + 0.4 * step(0.5, fract(vUv.y * 30.0 - uTime)));
            float a = grid + border * 0.5 + corner + axis * 1.5 + 0.03;
            vec3 col = mix(vec3(0.27, 0.85, 1.0), vec3(1.0, 0.65, 0.24), axis);
            gl_FragColor = vec4(col * a, a);
          }`,
      }),
    );
    this.group.add(this.plane);

    const mkLine = (color, opacity) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 3), 3));
      g.setDrawRange(0, 0);
      const l = new THREE.Line(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity, toneMapped: false, depthTest: false }));
      l.frustumCulled = false;
      l.renderOrder = 50;
      return l;
    };
    this.stroke = mkLine(new THREE.Color(1.0, 0.62, 0.2).multiplyScalar(2.5), 1);
    this.ghost = mkLine(new THREE.Color(0.3, 0.85, 1.0).multiplyScalar(1.5), 0.45);
    engine.scene.add(this.stroke, this.ghost);

    this.basis = { o: new THREE.Vector3(), u: new THREE.Vector3(), v: new THREE.Vector3(), n: new THREE.Vector3() };
  }

  get active() { return !!this.mode; }
  get drawing() { return this.points.length > 0; }

  activate(mode) {
    this.mode = mode;
    const cam = this.engine.camera;
    const fwd = cam.getWorldDirection(new THREE.Vector3());
    fwd.y = 0;
    if (fwd.lengthSq() < 1e-4) fwd.set(0, 0, -1);
    fwd.normalize();
    const { o, u, v, n } = this.basis;
    v.set(0, 1, 0);
    n.copy(fwd).negate();
    u.crossVectors(v, n).normalize();
    o.copy(this.engine.controls.target);
    o.y = Math.max(o.y, 1.6);
    this.plane.position.copy(o);
    this.plane.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, n));
    this.planeUniforms.uAxis.value = mode === 'revolve' ? 1 : 0;
    this.group.visible = true;
    this.group.scale.setScalar(0.001);
    this.engine.tween(0.35, (t) => this.group.scale.setScalar(Math.max(0.001, 1 - Math.pow(1 - t, 3))));
  }

  deactivate() {
    this.mode = null;
    this.points = [];
    this.#syncLines();
    this.group.visible = false;
  }

  /** Project a screen point onto the drawing plane, optionally pushed along its normal. */
  project(x, y, depthOffset = 0) {
    const { o, n } = this.basis;
    const hit = new THREE.Vector3();
    if (!this.engine.raycaster(x, y).ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(n, o), hit)) return null;
    return hit.addScaledVector(n, depthOffset);
  }

  begin(x, y, depthOffset = 0) {
    this.points = [];
    this.add(x, y, depthOffset);
  }

  add(x, y, depthOffset = 0) {
    const p = this.project(x, y, this.mode === 'tube' ? depthOffset : 0);
    if (!p) return;
    const last = this.points[this.points.length - 1];
    if (last && last.distanceTo(p) < 0.015) return;
    if (this.points.length >= MAX_POINTS) return;
    this.points.push(p);
    this.#syncLines();
  }

  cancel() { this.points = []; this.#syncLines(); }

  #syncLines() {
    const write = (line, pts) => {
      const arr = line.geometry.attributes.position.array;
      pts.forEach((p, i) => p.toArray(arr, i * 3));
      line.geometry.attributes.position.needsUpdate = true;
      line.geometry.setDrawRange(0, pts.length);
    };
    write(this.stroke, this.points);
    if (this.mode === 'revolve') {
      const { o, u } = this.basis;
      write(this.ghost, this.points.map((p) => {
        const d = p.clone().sub(o).dot(u);
        return p.clone().addScaledVector(u, -2 * d);
      }));
    } else write(this.ghost, []);
  }

  local(p) {
    const { o, u, v, n } = this.basis;
    const d = p.clone().sub(o);
    return new THREE.Vector3(d.dot(u), d.dot(v), d.dot(n));
  }

  /** Finish the stroke and build a solid. Returns the new mesh or throws with a helpful message. */
  finish() {
    const pts = this.points;
    this.points = [];
    this.#syncLines();
    if (pts.length < 4) throw new Error('Stroke too short — draw a bigger shape');
    const builder = { extrude: () => this.#extrude(pts), revolve: () => this.#revolve(pts), tube: () => this.#tube(pts) }[this.mode];
    const { geometry, position, quaternion } = builder();
    return this.doc.add(geometry, { kind: this.mode === 'extrude' ? 'extrusion' : this.mode === 'revolve' ? 'revolve' : 'tube', position, quaternion });
  }

  #extrude(pts) {
    const loc = simplify(pts.map((p) => this.local(p)), 0.012);
    if (loc.length < 3) throw new Error('Outline needs more shape');
    const curve = new THREE.CatmullRomCurve3(loc, true, 'centripetal');
    const n = THREE.MathUtils.clamp(Math.round(curve.getLength() / 0.025), 24, 480);
    const smooth = curve.getSpacedPoints(n).slice(0, -1).map((p) => new THREE.Vector2(p.x, p.y));
    if (Math.abs(THREE.ShapeUtils.area(smooth)) < 0.02) throw new Error('Outline is too thin — draw a closed loop');
    const depth = 0.35;
    const geometry = new THREE.ExtrudeGeometry(new THREE.Shape(smooth), {
      depth, bevelEnabled: true, bevelThickness: 0.04, bevelSize: 0.03, bevelSegments: 4, curveSegments: 1,
    });
    return this.#placeInPlane(geometry);
  }

  #revolve(pts) {
    let loc = simplify(pts.map((p) => this.local(p)), 0.01);
    if (loc.length < 2) throw new Error('Profile needs more shape');
    if (loc[0].y > loc[loc.length - 1].y) loc.reverse(); // bottom → top keeps normals outward
    const curve = new THREE.CatmullRomCurve3(loc, false, 'centripetal');
    const n = THREE.MathUtils.clamp(Math.round(curve.getLength() / 0.035), 16, 160);
    const prof = curve.getSpacedPoints(n).map((p) => new THREE.Vector2(Math.max(0.002, Math.abs(p.x)), p.y));
    // close the ends onto the axis when they're drawn near it, so the solid is capped
    if (prof[0].x < 0.15) prof[0].x = 0;
    if (prof[prof.length - 1].x < 0.15) prof[prof.length - 1].x = 0;
    if (Math.abs(prof[prof.length - 1].y - prof[0].y) < 0.05) throw new Error('Profile needs height — draw top to bottom');
    const geometry = new THREE.LatheGeometry(prof, 96);
    geometry.computeBoundingBox();
    const cy = (geometry.boundingBox.min.y + geometry.boundingBox.max.y) / 2;
    geometry.translate(0, -cy, 0);
    const position = this.basis.o.clone();
    position.y += cy;
    return { geometry, position, quaternion: new THREE.Quaternion() };
  }

  #tube(pts) {
    const dec = [pts[0]];
    for (const p of pts) if (p.distanceTo(dec[dec.length - 1]) > 0.04) dec.push(p);
    if (dec.length < 2) throw new Error('Path too short');
    const curve = new THREE.CatmullRomCurve3(dec, false, 'centripetal');
    const r = 0.07;
    const tube = new THREE.TubeGeometry(curve, THREE.MathUtils.clamp(Math.round(curve.getLength() / 0.025), 16, 1200), r, 16, false);
    const cap = (p) => new THREE.SphereGeometry(r, 16, 12).translate(p.x, p.y, p.z);
    const geometry = mergeGeometries([tube, cap(curve.getPoint(0)), cap(curve.getPoint(1))]);
    geometry.computeBoundingBox();
    const c = geometry.boundingBox.getCenter(new THREE.Vector3());
    geometry.translate(-c.x, -c.y, -c.z);
    return { geometry, position: c, quaternion: new THREE.Quaternion() };
  }

  #placeInPlane(geometry) {
    geometry.computeBoundingBox();
    const c = geometry.boundingBox.getCenter(new THREE.Vector3());
    geometry.translate(-c.x, -c.y, -c.z);
    const { o, u, v, n } = this.basis;
    const quaternion = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(u, v, n));
    const position = o.clone().addScaledVector(u, c.x).addScaledVector(v, c.y).addScaledVector(n, c.z);
    return { geometry, position, quaternion };
  }
}

/** Ramer–Douglas–Peucker polyline simplification (uses x/y). */
export function simplify(pts, eps) {
  if (pts.length < 3) return pts;
  const keep = new Uint8Array(pts.length);
  keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = 0, idx = -1;
    const ax = pts[a].x, ay = pts[a].y, dx = pts[b].x - ax, dy = pts[b].y - ay;
    const len = Math.hypot(dx, dy);
    for (let i = a + 1; i < b; i++) {
      // closed loops have coincident endpoints: fall back to distance from the endpoint
      const d = len < 1e-6 ? Math.hypot(pts[i].x - ax, pts[i].y - ay) : Math.abs(dy * (pts[i].x - ax) - dx * (pts[i].y - ay)) / len;
      if (d > max) { max = d; idx = i; }
    }
    if (max > eps && idx > 0) { keep[idx] = 1; stack.push([a, idx], [idx, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
