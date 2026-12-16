import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export const HOLO_CYAN = new THREE.Color(0x46d9ff);
export const HOLO_AMBER = new THREE.Color(0xffa63d);

/**
 * Owns the renderer, camera, holographic stage and post-processing chain.
 * Everything visual that is not a user-created object lives here.
 */
export class Engine {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.95;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(42, 1, 0.05, 400);
    this.camera.position.set(6.5, 4.8, 8.5);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0.9, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minDistance = 1.2;
    this.controls.maxDistance = 60;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: null };
    this.controls.update();

    this.time = 0;
    this.tweens = [];
    this.frameCallbacks = [];

    this.#buildEnvironment();
    this.#buildBackground();
    this.#buildStage();
    this.#buildParticles();
    this.#buildComposer();

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  #buildEnvironment() {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.55;

    this.scene.add(new THREE.HemisphereLight(0x9fdcff, 0x0a1018, 0.5));

    const key = new THREE.DirectionalLight(0xffffff, 2.2);
    key.position.set(6, 12, 5);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.left = key.shadow.camera.bottom = -10;
    key.shadow.camera.right = key.shadow.camera.top = 10;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 40;
    key.shadow.bias = -0.0004;
    key.shadow.normalBias = 0.02;
    this.scene.add(key);

    const rim = new THREE.DirectionalLight(0x46d9ff, 1.4);
    rim.position.set(-8, 4, -6);
    this.scene.add(rim);

    const warm = new THREE.PointLight(0xffa63d, 12, 18, 2);
    warm.position.set(4, 2.5, 6);
    this.scene.add(warm);
  }

  /** Full-screen quad drawn first: deep-space gradient, optionally mixed with the webcam ("passthrough"). */
  #buildBackground() {
    this.bgUniforms = {
      uTime: { value: 0 },
      uVideo: { value: null },
      uVideoMix: { value: 0 },
      uVideoAspect: { value: 16 / 9 },
      uScreenAspect: { value: 1 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.bgUniforms,
      depthTest: false,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() { vUv = uv; gl_Position = vec4(position.xy, 0.9999, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uVideoMix, uVideoAspect, uScreenAspect;
        uniform sampler2D uVideo;
        varying vec2 vUv;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          vec2 p = vUv - 0.5;
          p.x *= uScreenAspect;
          float r = length(p);
          vec3 col = mix(vec3(0.030, 0.075, 0.115), vec3(0.004, 0.010, 0.020), smoothstep(0.0, 1.05, r));
          col += vec3(0.02, 0.06, 0.09) * exp(-6.0 * length(vUv - vec2(0.5, 0.42)));
          if (uVideoMix > 0.001) {
            // cover-fit + mirror so it behaves like a mirror
            vec2 uv = vUv - 0.5;
            float s = uScreenAspect / uVideoAspect;
            if (s > 1.0) uv.y /= s; else uv.x *= s;
            uv += 0.5;
            uv.x = 1.0 - uv.x;
            vec3 v = texture2D(uVideo, uv).rgb;
            float l = dot(v, vec3(0.299, 0.587, 0.114));
            vec3 holo = mix(vec3(0.02, 0.10, 0.16), vec3(0.45, 0.85, 1.0), l) * (0.75 + 0.25 * sin(vUv.y * 900.0));
            col = mix(col, mix(holo, v * 0.8, 0.35), uVideoMix);
          }
          col += (hash(vUv * 1000.0 + uTime) - 0.5) / 255.0; // dither, kills banding
          gl_FragColor = vec4(pow(max(col, 0.0), vec3(2.2)), 1.0); // authored in sRGB → linear pipeline
        }`,
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    quad.frustumCulled = false;
    quad.renderOrder = -1000;
    this.scene.add(quad);
  }

  /** Holotable: infinite fading grid, projector pad with rings + radar sweep, shadow catcher. */
  #buildStage() {
    this.stageUniforms = { uTime: { value: 0 }, uColor: { value: HOLO_CYAN.clone() } };

    const grid = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.ShaderMaterial({
        uniforms: this.stageUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          varying vec3 vWorld;
          void main() { vec4 w = modelMatrix * vec4(position, 1.0); vWorld = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor;
          varying vec3 vWorld;
          float gridLine(vec2 p, float size, float width) {
            vec2 g = abs(fract(p / size - 0.5) - 0.5) / fwidth(p / size);
            return 1.0 - min(min(g.x, g.y) / width, 1.0);
          }
          void main() {
            vec2 p = vWorld.xz;
            float d = length(p);
            float fade = exp(-d * 0.075);
            float minor = gridLine(p, 0.25, 1.0) * 0.07;
            float major = gridLine(p, 1.0, 1.2) * 0.2;
            float a = max(minor, major) * fade;
            vec3 col = uColor;
            // axis lines
            float ax = 1.0 - min(abs(p.y) / fwidth(p.y) / 1.5, 1.0);
            float az = 1.0 - min(abs(p.x) / fwidth(p.x) / 1.5, 1.0);
            col = mix(col, vec3(1.0, 0.35, 0.3), ax * 0.9);
            col = mix(col, vec3(0.35, 0.6, 1.0), az * 0.9);
            a = max(a, max(ax, az) * 0.55 * exp(-d * 0.04));
            gl_FragColor = vec4(col * 0.6, a);
          }`,
      }),
    );
    grid.rotation.x = -Math.PI / 2;
    grid.renderOrder = -10;
    this.scene.add(grid);

    const pad = new THREE.Mesh(
      new THREE.CircleGeometry(5.2, 128),
      new THREE.ShaderMaterial({
        uniforms: this.stageUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          varying vec2 vP;
          void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          uniform float uTime; uniform vec3 uColor;
          varying vec2 vP;
          float ring(float r, float c, float w) { return smoothstep(w, 0.0, abs(r - c)); }
          void main() {
            float r = length(vP);
            float ang = atan(vP.y, vP.x);
            float a = 0.0;
            a += ring(r, 5.0, 0.025) * 1.4;
            a += ring(r, 4.82, 0.012) * 0.7;
            float ticks = step(0.92, fract(ang * 60.0 / 6.2831853)) * step(4.86, r) * step(r, 4.98);
            a += ticks * 0.8;
            float dash = step(0.5, fract(ang * 12.0 / 6.2831853 + uTime * 0.03));
            a += ring(r, 4.55, 0.02) * dash * 0.9;
            a += ring(r, 2.0, 0.01) * 0.35;
            float sweep = mod(ang - uTime * 0.6, 6.2831853);
            a += exp(-sweep * 3.0) * smoothstep(5.0, 0.4, r) * 0.18;
            a += smoothstep(5.0, 0.0, r) * 0.05;
            a *= smoothstep(5.2, 5.05, r);
            gl_FragColor = vec4(uColor * a, a);
          }`,
      }),
    );
    pad.rotation.x = -Math.PI / 2;
    pad.position.y = 0.003;
    pad.renderOrder = -9;
    this.scene.add(pad);

    const shadowCatcher = new THREE.Mesh(new THREE.PlaneGeometry(40, 40), new THREE.ShadowMaterial({ opacity: 0.45 }));
    shadowCatcher.rotation.x = -Math.PI / 2;
    shadowCatcher.position.y = 0.001;
    shadowCatcher.receiveShadow = true;
    this.scene.add(shadowCatcher);
  }

  #buildParticles() {
    const N = 700;
    const pos = new Float32Array(N * 3);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const r = Math.sqrt(Math.random()) * 6;
      const a = Math.random() * Math.PI * 2;
      pos.set([Math.cos(a) * r, Math.random() * 6, Math.sin(a) * r], i * 3);
      seed[i] = Math.random();
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('seed', new THREE.BufferAttribute(seed, 1));
    const pts = new THREE.Points(
      geo,
      new THREE.ShaderMaterial({
        uniforms: this.stageUniforms,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        vertexShader: /* glsl */ `
          uniform float uTime; attribute float seed; varying float vA;
          void main() {
            vec3 p = position;
            p.y = mod(p.y + uTime * (0.08 + seed * 0.15), 6.0);
            p.x += sin(uTime * 0.3 + seed * 20.0) * 0.15;
            vA = sin(p.y / 6.0 * 3.14159) * (0.35 + 0.65 * fract(seed * 7.13));
            vec4 mv = modelViewMatrix * vec4(p, 1.0);
            gl_PointSize = (1.5 + seed * 2.5) * (12.0 / -mv.z);
            gl_Position = projectionMatrix * mv;
          }`,
        fragmentShader: /* glsl */ `
          uniform vec3 uColor; varying float vA;
          void main() { float d = length(gl_PointCoord - 0.5); float a = smoothstep(0.5, 0.0, d) * vA * 0.55; gl_FragColor = vec4(uColor * a, a); }`,
      }),
    );
    pts.frustumCulled = false;
    this.scene.add(pts);
  }

  #buildComposer() {
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.38, 0.25, 1.0);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
    this.lensPass = new ShaderPass({
      uniforms: { tDiffuse: { value: null }, uTime: { value: 0 }, uScan: { value: 1 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tDiffuse; uniform float uTime; uniform float uScan; varying vec2 vUv;
        void main() {
          vec2 c = vUv - 0.5;
          float d = dot(c, c);
          vec2 off = c * d * 0.012;
          vec3 col;
          col.r = texture2D(tDiffuse, vUv + off).r;
          col.g = texture2D(tDiffuse, vUv).g;
          col.b = texture2D(tDiffuse, vUv - off).b;
          col *= 1.0 - d * 0.9;                                  // vignette
          col *= 1.0 - uScan * (0.015 - 0.015 * sin(vUv.y * 1400.0 + uTime * 6.0)); // faint scanlines (off in renders)
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.composer.addPass(this.lensPass);
  }

  setVideo(video) {
    const tex = new THREE.VideoTexture(video);
    tex.colorSpace = THREE.SRGBColorSpace;
    this.bgUniforms.uVideo.value = tex;
    this.bgUniforms.uVideoAspect.value = video.videoWidth / video.videoHeight || 16 / 9;
  }

  set passthrough(v) {
    this._passthrough = v;
    const from = this.bgUniforms.uVideoMix.value;
    const to = v ? 0.85 : 0;
    this.tween(0.6, (t) => { this.bgUniforms.uVideoMix.value = from + (to - from) * t; });
  }
  get passthrough() { return !!this._passthrough; }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.bgUniforms.uScreenAspect.value = w / h;
  }

  /** Simple tween list for UI-free animations (spawn reveals, camera flights...). */
  tween(duration, update, done) {
    this.tweens.push({ t: 0, duration, update, done });
  }

  /** Advance every tween by dt seconds (the live loop and offline/scripted renders both use this). */
  stepTweens(dt) {
    for (const tw of [...this.tweens]) {
      tw.t = Math.min(1, tw.t + dt / tw.duration);
      tw.update(tw.t);
      if (tw.t >= 1) { this.tweens.splice(this.tweens.indexOf(tw), 1); tw.done?.(); }
    }
  }

  onFrame(fn) { this.frameCallbacks.push(fn); }

  stepUniforms() {
    this.stageUniforms.uTime.value = this.time;
    this.bgUniforms.uTime.value = this.time;
    this.lensPass.uniforms.uTime.value = this.time;
  }

  start() {
    let last = performance.now();
    const loop = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      if (this.suspended) { requestAnimationFrame(loop); return; } // offline render owns the GPU
      this.time += dt;
      this.stepUniforms();

      this.stepTweens(dt);
      for (const fn of this.frameCallbacks) fn(dt, now);
      this.controls.update();
      this.composer.render();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // ---------- camera helpers used by hand gestures ----------

  /** World point on the ray through screen (x,y) at a given view-space depth. */
  screenToWorld(x, y, depth, out = new THREE.Vector3()) {
    const ndc = new THREE.Vector3((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1, 0.5);
    ndc.unproject(this.camera);
    const dir = ndc.sub(this.camera.position).normalize();
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    return out.copy(this.camera.position).addScaledVector(dir, depth / dir.dot(fwd));
  }

  viewDepth(point) {
    const fwd = this.camera.getWorldDirection(new THREE.Vector3());
    return point.clone().sub(this.camera.position).dot(fwd);
  }

  worldToScreen(p) {
    const v = p.clone().project(this.camera);
    return { x: (v.x + 1) / 2 * window.innerWidth, y: (1 - v.y) / 2 * window.innerHeight, behind: v.z > 1 };
  }

  raycaster(x, y) {
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1), this.camera);
    return rc;
  }

  /** Intersection with the ground plane (y=0) under a screen point, or null. */
  groundPoint(x, y) {
    const hit = new THREE.Vector3();
    const ok = this.raycaster(x, y).ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hit);
    return ok && hit.length() < 30 ? hit : null;
  }

  orbit(dAzimuth, dPolar) {
    const { camera, controls } = this;
    const off = camera.position.clone().sub(controls.target);
    const s = new THREE.Spherical().setFromVector3(off);
    s.theta += dAzimuth;
    s.phi = THREE.MathUtils.clamp(s.phi + dPolar, 0.05, Math.PI - 0.05);
    off.setFromSpherical(s);
    camera.position.copy(controls.target).add(off);
    camera.lookAt(controls.target);
  }

  setDistance(d) {
    const { camera, controls } = this;
    d = THREE.MathUtils.clamp(d, controls.minDistance, controls.maxDistance);
    const off = camera.position.clone().sub(controls.target).setLength(d);
    camera.position.copy(controls.target).add(off);
  }

  get distance() { return this.camera.position.distanceTo(this.controls.target); }

  /** Pan camera + target by a screen-space delta (pixels). */
  pan(dx, dy) {
    const { camera, controls } = this;
    const dist = this.distance;
    const h = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * dist;
    const k = h / window.innerHeight;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
    const move = right.multiplyScalar(-dx * k).add(up.multiplyScalar(dy * k));
    camera.position.add(move);
    controls.target.add(move);
  }

  /** Smoothly fly the camera to an exact saved view. */
  flyToView(position, target, duration = 0.7) {
    const { camera, controls } = this;
    const p0 = camera.position.clone(), t0 = controls.target.clone();
    this.tween(duration, (t) => {
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      controls.target.lerpVectors(t0, target, e);
      camera.position.lerpVectors(p0, position, e);
      camera.lookAt(controls.target);
    });
  }

  /** Smoothly fly the orbit target (and keep the camera offset) to a point. */
  flyTo(target, distance, duration = 0.7) {
    const { camera, controls } = this;
    const t0 = controls.target.clone();
    const off0 = camera.position.clone().sub(t0);
    const d0 = off0.length();
    const d1 = distance ?? d0;
    this.tween(duration, (t) => {
      const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      controls.target.lerpVectors(t0, target, e);
      camera.position.copy(controls.target).add(off0.clone().setLength(d0 + (d1 - d0) * e));
    });
  }
}
