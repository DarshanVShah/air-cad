import * as THREE from 'three';

export const PALETTE = [
  { name: 'Steel', hex: '#8fa3b8' },
  { name: 'Hot Rod', hex: '#b3202a' },
  { name: 'Gold', hex: '#d9a52b' },
  { name: 'Arc', hex: '#46d9ff' },
  { name: 'Ivory', hex: '#e8eef5' },
  { name: 'Graphite', hex: '#3a4048' },
  { name: 'Emerald', hex: '#20c08a' },
  { name: 'Violet', hex: '#8a5cff' },
  { name: 'Ember', hex: '#ff7a1a' },
];

export const FINISHES = {
  matte: { label: 'Matte', metalness: 0.0, roughness: 0.65 },
  metal: { label: 'Metal', metalness: 1.0, roughness: 0.22 },
  glass: { label: 'Glass', metalness: 0.0, roughness: 0.04 },
  neon: { label: 'Neon', metalness: 0.0, roughness: 0.4 },
  clay: { label: 'Clay', metalness: 0.0, roughness: 0.86 },
};

const RIM_IDLE = new THREE.Color(0x46d9ff);
const RIM_HOVER = new THREE.Color(0x9beaff);
const RIM_SELECT = new THREE.Color(0xffa63d);

/**
 * Builds the look of a CAD object: a physically based "solid" material with an injected
 * fresnel rim + scan-line reveal, a "holo" shader for hologram view, and glowing edges.
 */
export function createLook(geometry, { color = '#8fa3b8', finish = 'metal', edges: withEdges = true } = {}) {
  geometry.computeBoundingBox();
  const bb = geometry.boundingBox;
  const shared = {
    uRimColor: { value: RIM_IDLE.clone() },
    uRim: { value: 0.35 },
    uReveal: { value: 1.2 },
    uMinY: { value: bb.min.y },
    uMaxY: { value: Math.max(bb.max.y, bb.min.y + 1e-4) },
    uTime: { value: 0 },
  };

  const solid = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide, clearcoat: 0.3, clearcoatRoughness: 0.25 });
  solid.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uMinY, uMaxY;\nvarying float vRevealH;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRevealH = (position.y - uMinY) / (uMaxY - uMinY);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;\nuniform float uRim, uReveal;\nvarying float vRevealH;')
      .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (vRevealH > uReveal) discard;')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        float rimF = pow(1.0 - saturate(abs(dot(normal, normalize(vViewPosition)))), 3.0);
        totalEmissiveRadiance += uRimColor * rimF * uRim;
        float band = smoothstep(0.05, 0.0, uReveal - vRevealH) * step(uReveal, 1.0);
        totalEmissiveRadiance += vec3(0.4, 0.9, 1.0) * band * 6.0;`,
      );
  };
  solid.customProgramCacheKey = () => 'aircad-solid';

  const holo = new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: new THREE.Color(color) } },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      uniform float uMinY, uMaxY;
      varying vec3 vN; varying vec3 vV; varying vec3 vW; varying float vRevealH;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        vV = cameraPosition - w.xyz;
        vRevealH = (position.y - uMinY) / (uMaxY - uMinY);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor, uRimColor; uniform float uTime, uReveal, uRim;
      varying vec3 vN; varying vec3 vV; varying vec3 vW; varying float vRevealH;
      void main() {
        if (vRevealH > uReveal) discard;
        float f = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 2.2);
        float scan = smoothstep(0.85, 1.0, sin(vW.y * 40.0 - uTime * 4.0) * 0.5 + 0.5);
        float sweep = smoothstep(0.03, 0.0, abs(fract(vW.y * 0.25 - uTime * 0.2) - 0.5));
        vec3 base = mix(vec3(0.27, 0.85, 1.0), uColor, 0.35);
        vec3 col = base * (0.06 + f * 1.4 + scan * 0.12 + sweep * 0.6) + uRimColor * f * uRim * 0.8;
        float band = smoothstep(0.05, 0.0, uReveal - vRevealH) * step(uReveal, 1.0);
        col += vec3(0.6, 0.95, 1.0) * band * 3.0;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });

  const edgesMat = new THREE.LineBasicMaterial({ color: 0x46d9ff, transparent: true, opacity: 0.5, toneMapped: false, depthWrite: false });
  // dense sculpted meshes skip edges: they'd be slow to build and only add noise
  const edges = new THREE.LineSegments(withEdges ? new THREE.EdgesGeometry(geometry, 40) : new THREE.BufferGeometry(), edgesMat);
  edges.raycast = () => {};

  const look = { solid, holo, edges, edgesMat, shared, color, finish, state: 'idle' };
  applyAppearance(look, color, finish);
  return look;
}

export function applyAppearance(look, color, finish) {
  look.color = color;
  look.finish = finish;
  const m = look.solid;
  const f = FINISHES[finish] ?? FINISHES.metal;
  // neon: dark body, light comes from emission so it stays saturated instead of blowing out to white
  m.color.set(color);
  if (finish === 'neon') m.color.multiplyScalar(0.08);
  m.metalness = f.metalness;
  m.roughness = f.roughness;
  m.clearcoat = finish === 'clay' ? 0.08 : 0.3;
  m.sheen = finish === 'clay' ? 0.6 : 0;
  m.sheenRoughness = 0.6;
  m.sheenColor.set(finish === 'clay' ? '#ffd9c2' : '#000000');
  m.transmission = finish === 'glass' ? 1 : 0;
  m.thickness = finish === 'glass' ? 0.6 : 0;
  m.ior = 1.5;
  m.emissive.set(finish === 'neon' ? color : '#000000');
  m.emissiveIntensity = finish === 'neon' ? 1.3 : 0;
  m.needsUpdate = true;
  look.holo.uniforms.uColor.value.set(color);
}

/** Visual interaction state: idle | hover | selected | target (boolean pick candidate). */
export function setLookState(look, state, viewMode) {
  look.state = state;
  const { shared, edgesMat } = look;
  const holo = viewMode === 'holo';
  const wire = viewMode === 'wire';
  switch (state) {
    case 'selected':
      shared.uRimColor.value.copy(RIM_SELECT);
      shared.uRim.value = 0.9;
      edgesMat.color.copy(RIM_SELECT).multiplyScalar(1.5);
      edgesMat.opacity = 1;
      break;
    case 'hover':
      shared.uRimColor.value.copy(RIM_HOVER);
      shared.uRim.value = 0.7;
      edgesMat.color.copy(RIM_HOVER).multiplyScalar(1.3);
      edgesMat.opacity = 0.95;
      break;
    case 'target':
      shared.uRimColor.value.set(0xff3d6e);
      shared.uRim.value = 1.8;
      edgesMat.color.set(0xff3d6e).multiplyScalar(2);
      edgesMat.opacity = 1;
      break;
    default:
      shared.uRimColor.value.copy(RIM_IDLE);
      shared.uRim.value = holo ? 0.8 : 0.3;
      edgesMat.color.copy(RIM_IDLE).multiplyScalar(holo || wire ? 1.6 : 1.0);
      edgesMat.opacity = holo || wire ? 0.85 : 0.35;
  }
}
