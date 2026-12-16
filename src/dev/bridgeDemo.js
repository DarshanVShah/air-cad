import * as THREE from 'three';
import { PRIMITIVES, restHeight } from '../primitives.js';
import { saveRender } from '../render.js';

/**
 * DEV demo, rendered frame-exact: the scene starts with a cube, a (simulated) voice says
 * "Build a bridge over there" while pointing, then "drive a car across it, crash it into a wall and
 * blow it up". The commands go through the real voice pipeline (aircad.voice.command).
 */
export async function renderBridgeDemo(app, { fps = 60, width = 1920, height = 1080 } = {}) {
  const { doc, anim, engine, voice } = app;
  const V = (x, y, z) => new THREE.Vector3(x, y, z);

  // ---- fresh scene: one cube
  anim.pause();
  doc.clear();
  anim.duration = 6;
  anim.setTime(0);
  const g = PRIMITIVES.box.build();
  doc.add(g, { kind: 'box', position: V(0, restHeight(g), 0), color: '#8fa3b8', finish: 'metal', reveal: false });
  doc.commit('Demo start');
  voice.scripted = true;
  voice.claude = false; // deterministic: offline planner (no network in a frame-exact render)

  const HERE = V(0, 0, -4.2); // where the hand points for "over there"
  const SAY1 = 'Build a bridge over there';
  const SAY2 = 'Now drive a car across it, crash it into a wall and blow it up';
  const T = { say1: 1.3, run1: 3.3, say2: 7.2, run2: 9.6, end: 0 };
  let animStart = null, impact = null, impactPos = null;
  const ran = new Set();
  let pointer = null;

  const camPos = new THREE.Vector3(), camTgt = new THREE.Vector3();
  const smooth = (a, b, t) => { const u = THREE.MathUtils.clamp((t - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
  const carCentre = () => {
    const b = new THREE.Box3();
    doc.objects.filter((o) => o.userData.group === 'Car').forEach((o) => b.expandByObject(o));
    return b.isEmpty() ? null : b.getCenter(new THREE.Vector3());
  };
  const words = (text, t0, t1, t) => {
    const w = text.split(' ');
    return w.slice(0, Math.max(1, Math.ceil(w.length * THREE.MathUtils.clamp((t - t0) / (t1 - t0), 0, 1)))).join(' ');
  };

  const setCamera = (t) => {
    // A: slow orbit on the cube
    const a = 0.55 + t * 0.06;
    const A = { p: V(Math.sin(a) * 5.2, 2.6, Math.cos(a) * 5.2), t: V(0, 0.55, 0) };
    // W: wide shot of the whole build site
    const W = { p: V(3.5, 9.5, 17.5), t: V(0, 1.2, -4.2) };
    // F: chase cam on the car
    const c = carCentre() ?? W.t;
    const follow = impactPos && t > impact ? impactPos : c;
    const F = { p: follow.clone().add(V(-3.2, 3.4, 8.8)), t: follow.clone().add(V(0.8, 0.2, 0)) };
    // O: orbit around the wreck
    const o = impactPos ?? c;
    const ang = 0.35 + (t - (impact ?? t)) * 0.12;
    const O = { p: o.clone().add(V(Math.sin(ang) * -12 - 1, 6, Math.cos(ang) * 12)), t: o.clone().add(V(-1.5, -0.8, 0)) };

    let p = A.p.clone(), tg = A.t.clone();
    const mix = (to, k) => { p.lerp(to.p, k); tg.lerp(to.t, k); };
    mix(W, smooth(T.run1 - 0.4, T.run1 + 2.6, t));
    if (animStart != null) mix(F, smooth(animStart + 0.2, animStart + 1.6, t));
    if (impact != null) mix(O, smooth(impact + 0.4, impact + 2.6, t));
    // impact shake
    if (impact != null && t > impact) {
      const k = Math.exp(-(t - impact) * 6) * 0.25;
      p.add(V(Math.sin(t * 91) * k, Math.sin(t * 77 + 1) * k, Math.sin(t * 63 + 2) * k));
    }
    camPos.copy(p); camTgt.copy(tg);
    engine.controls.target.copy(camTgt);
    engine.camera.position.copy(camPos);
    engine.camera.lookAt(camTgt);
    engine.camera.updateMatrixWorld();
  };

  const step = async (t) => {
    setCamera(t);
    // pointer = projected "here" while the first sentence is spoken
    const s = engine.worldToScreen(HERE);
    pointer = t > T.say1 - 0.6 && t < T.run1 + 1.2 ? s : null;

    if (t >= T.say1 && t < T.run1) voice.caption = { said: words(SAY1, T.say1, T.run1 - 0.5, t), reply: t > T.run1 - 0.4 ? 'thinking…' : '', phase: 'hearing' };
    if (t >= T.run1 && !ran.has(1)) {
      ran.add(1);
      await voice.command(SAY1, { x: s.x, y: s.y });
      voice.caption.phase = 'done';
    }
    if (t >= T.say2 && t < T.run2) voice.caption = { said: words(SAY2, T.say2, T.run2 - 0.5, t), reply: t > T.run2 - 0.4 ? 'thinking…' : '', phase: 'hearing' };
    if (t >= T.run2 && !ran.has(2)) {
      ran.add(2);
      await voice.command(SAY2, null);
      voice.caption.phase = 'done';
      animStart = t;
      const car = doc.objects.find((o) => o.userData.group === 'Car' && o.userData.fx);
      impact = animStart + car.userData.fx.t;
      anim.pause();
    }
    if (animStart != null) {
      anim.setTime(t - animStart);
      anim.update(0);
      if (impact != null && !impactPos && t >= impact) impactPos = carCentre();
    }
    app.fx.update(anim.time);
    if (t > T.run2 + 4 && voice.caption.phase === 'done') voice.caption.phase = 'idle';
    if (t > T.run1 + 2.6 && t < T.say2 && voice.caption.phase === 'done') voice.caption.phase = 'idle';
  };

  const overlay = (ctx, w, h, t) => {
    const k = h / 1080;
    // pointing cursor: holographic ring on the floor spot + "HERE" tag
    if (pointer) {
      const x = (pointer.x / innerWidth) * w, y = (pointer.y / innerHeight) * h;
      const pulse = (t * 1.6) % 1;
      ctx.save();
      ctx.strokeStyle = 'rgba(70,217,255,0.95)'; ctx.lineWidth = 3 * k;
      ctx.beginPath(); ctx.arc(x, y, 16 * k, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `rgba(70,217,255,${0.7 * (1 - pulse)})`;
      ctx.beginPath(); ctx.arc(x, y, (18 + pulse * 40) * k, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = '#46d9ff';
      ctx.beginPath(); ctx.arc(x, y, 4 * k, 0, Math.PI * 2); ctx.fill();
      ctx.font = `700 ${Math.round(22 * k)}px "JetBrains Mono", monospace`;
      ctx.fillText('☝ POINTING · HERE', x + 30 * k, y - 22 * k);
      ctx.restore();
    }
    // corner tag
    ctx.save();
    ctx.font = `700 ${Math.round(26 * k)}px Rajdhani, "Segoe UI", sans-serif`;
    ctx.fillStyle = 'rgba(70,217,255,0.9)';
    ctx.fillText('AIR·CAD  ·  VOICE + POINTING', 48 * k, 64 * k);
    ctx.font = `500 ${Math.round(17 * k)}px "JetBrains Mono", monospace`;
    ctx.fillStyle = 'rgba(127,166,186,0.9)';
    ctx.fillText('simulated voice input · offline planner', 48 * k, 92 * k);
    ctx.restore();
    voice.drawCaption(ctx, w, h, t);
  };

  // pre-compute the length: 2nd command at T.run2 + its timeline
  const duration = T.run2 + 7.6;
  app.hud.setBanner('◉ RENDERING DEMO…');
  try {
    const out = await app.renderer.script({ width, height, fps, duration, name: 'aircad-voice-bridge' }, {
      step, overlay, onProgress: (u) => app.hud.setBanner(`◉ RENDERING DEMO · ${Math.round(u * 100)}%`),
    });
    const saved = await saveRender(out);
    return { ...saved, impact, animStart, duration, size: out.blob.size };
  } finally {
    voice.scripted = false;
    app.hud.setBanner(null);
  }
}
