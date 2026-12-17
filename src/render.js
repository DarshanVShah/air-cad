import { Muxer, ArrayBufferTarget } from 'mp4-muxer';

export const RENDER_PRESETS = {
  stillHD: { label: 'Image HD', kind: 'image', width: 1920, height: 1080 },
  still4K: { label: 'Image 4K', kind: 'image', width: 3840, height: 2160 },
  video720: { label: 'Video 720p', kind: 'video', width: 1280, height: 720, fps: 30 },
  video1080: { label: 'Video 1080p', kind: 'video', width: 1920, height: 1080, fps: 60 },
};

/**
 * Offline renderer: takes over the engine, renders at a fixed resolution with clean "beauty" settings
 * (no webcam, no selection highlights, no gizmos), frame-exact for video.
 */
export class Renderer {
  constructor(app) {
    this.app = app;
    this.busy = false;
  }

  async run(presetKey, { onProgress = () => {} } = {}) {
    const preset = RENDER_PRESETS[presetKey];
    if (!preset || this.busy) return null;
    this.busy = true;
    const restore = this.#enter(preset);
    try {
      if (preset.kind === 'image') return await this.#still(preset);
      return await this.#video(preset, onProgress);
    } finally {
      restore();
      this.busy = false;
    }
  }

  /**
   * Scripted video: `step(t, dt)` drives the scene for each frame (commands, camera, timeline) and
   * `overlay(ctx, w, h, t)` draws 2D graphics on top (captions, cursors) — the DOM HUD isn't captured.
   */
  async script({ width = 1920, height = 1080, fps = 60, duration, name = 'aircad-script' }, { step, overlay, onProgress = () => {} }) {
    if (this.busy) return null;
    this.busy = true;
    const restore = this.#enter({ width, height });
    try {
      const { engine } = this.app;
      const comp = document.createElement('canvas');
      comp.width = width; comp.height = height;
      const ctx = comp.getContext('2d');
      const draw = async (t, dt) => {
        engine.time += dt;
        engine.stepTweens(dt);
        await step(t, dt); // after the tweens, so the script has the last word on the camera
        engine.stepUniforms();
        engine.composer.render();
        ctx.drawImage(engine.renderer.domElement, 0, 0, width, height);
        overlay?.(ctx, width, height, t);
      };
      const out = await this.#encode({ width, height, fps, total: Math.round(duration * fps), canvas: comp, draw, onProgress });
      return { blob: out, name: `${name}-${stamp()}-${height}p.mp4` };
    } finally {
      restore();
      this.busy = false;
    }
  }

  /** Put the engine in render mode; returns a function that puts everything back. */
  #enter({ width, height }) {
    const { engine, doc, gizmoHelper } = this.app;
    const { renderer, composer, camera, bgUniforms } = engine;
    const saved = {
      pr: renderer.getPixelRatio(), aspect: camera.aspect, mix: bgUniforms.uVideoMix.value,
      gizmo: gizmoHelper.visible, selected: doc.selected, hovered: doc.hovered, time: this.app.anim.time, playing: this.app.anim.playing,
      screenAspect: bgUniforms.uScreenAspect.value,
    };
    engine.suspended = true;
    this.app.anim.pause();
    gizmoHelper.visible = false;
    doc.setHovered?.(null);
    doc.select(null);
    bgUniforms.uVideoMix.value = 0;
    renderer.setPixelRatio(1);
    composer.setPixelRatio?.(1);
    renderer.setSize(width, height, false);
    composer.setSize(width, height);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    bgUniforms.uScreenAspect.value = width / height;
    return () => {
      renderer.setPixelRatio(saved.pr);
      composer.setPixelRatio?.(saved.pr);
      engine.resize();
      bgUniforms.uVideoMix.value = saved.mix;
      gizmoHelper.visible = saved.gizmo;
      doc.select(saved.selected);
      this.app.anim.setTime(saved.time);
      if (saved.playing) this.app.anim.play();
      engine.suspended = false;
    };
  }

  /** Draw one frame of the scene at timeline time t. */
  #frame(t, dt) {
    const { engine, anim, fx } = this.app;
    anim.setTime(t);
    anim.update(0);
    fx.update(anim.time);
    engine.time += dt;
    engine.stepUniforms();
    engine.controls.update();
    engine.composer.render();
  }

  async #still(preset) {
    this.#frame(this.app.anim.time, 0);
    const blob = await new Promise((r) => this.app.engine.renderer.domElement.toBlob(r, 'image/png'));
    return { blob, name: `aircad-${stamp()}-${preset.width}x${preset.height}.png` };
  }

  async #video({ width, height, fps }, onProgress) {
    const canvas = this.app.engine.renderer.domElement;
    const total = Math.round(this.app.anim.duration * fps);
    const blob = await this.#encode({ width, height, fps, total, canvas, draw: (t, dt) => this.#frame(t, dt), onProgress });
    return { blob, name: `aircad-${stamp()}-${height}p.mp4` };
  }

  /** Encode `total` frames (drawn by `draw(t, dt)` into `canvas`) to an MP4 blob with WebCodecs. */
  async #encode({ width, height, fps, total, canvas, draw, onProgress }) {
    if (!('VideoEncoder' in window)) throw new Error('This browser has no WebCodecs video encoder (use Chrome or Edge)');
    const codecs = [
      { codec: 'avc1.640033', mux: 'avc' }, // H.264 High
      { codec: 'avc1.4d0033', mux: 'avc' },
      { codec: 'vp09.00.40.08', mux: 'vp9' },
    ];
    let pick = null;
    for (const c of codecs) {
      const cfg = { codec: c.codec, width, height, bitrate: width * height * fps * 0.12, framerate: fps };
      if ((await VideoEncoder.isConfigSupported(cfg)).supported) { pick = { ...c, cfg }; break; }
    }
    if (!pick) throw new Error('No supported video codec');

    const muxer = new Muxer({ target: new ArrayBufferTarget(), video: { codec: pick.mux, width, height, frameRate: fps }, fastStart: 'in-memory' });
    let error = null;
    const encoder = new VideoEncoder({ output: (chunk, meta) => muxer.addVideoChunk(chunk, meta), error: (e) => { error = e; } });
    encoder.configure(pick.cfg);

    for (let f = 0; f < total; f++) {
      if (error) throw error;
      await draw(f / fps, 1 / fps);
      const frame = new VideoFrame(canvas, { timestamp: Math.round((f * 1e6) / fps), duration: Math.round(1e6 / fps) });
      encoder.encode(frame, { keyFrame: f % (fps * 2) === 0 });
      frame.close();
      if (encoder.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 0));
      if (f % 6 === 0) { onProgress(f / total); await new Promise((r) => setTimeout(r, 0)); }
    }
    await encoder.flush();
    encoder.close();
    muxer.finalize();
    onProgress(1);
    return new Blob([muxer.target.buffer], { type: 'video/mp4' });
  }
}

/** Save a render: into the project's renders/ folder when running the dev server, otherwise download. */
export async function saveRender({ blob, name }) {
  if (import.meta.env.DEV) {
    try {
      const res = await fetch(`/__render?name=${encodeURIComponent(name)}`, { method: 'POST', body: blob });
      if (res.ok) return { where: 'disk', path: (await res.json()).path };
    } catch { /* fall through to download */ }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  return { where: 'download', path: name };
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
