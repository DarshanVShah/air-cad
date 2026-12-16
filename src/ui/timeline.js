/**
 * Bottom timeline: ruler, playhead, keyframe diamonds. Scrub with mouse or a pinch-drag.
 */
export class Timeline {
  constructor(root, anim, doc) {
    this.root = root;
    this.anim = anim;
    this.doc = doc;
    this.canvas = root.querySelector('.tl-track canvas');
    this.track = root.querySelector('.tl-track');
    this.ctx = this.canvas.getContext('2d');
    this.timeLabel = root.querySelector('[data-time]');

    const scrub = (clientX) => {
      const r = this.track.getBoundingClientRect();
      const u = Math.min(1, Math.max(0, (clientX - r.left - 10) / (r.width - 20)));
      this.anim.pause();
      this.anim.setTime(u * this.anim.duration);
    };
    let dragging = false;
    this.track.addEventListener('pointerdown', (e) => { dragging = true; this.track.setPointerCapture(e.pointerId); scrub(e.clientX); });
    this.track.addEventListener('pointermove', (e) => dragging && scrub(e.clientX));
    this.track.addEventListener('pointerup', () => { dragging = false; });
    this.track.addEventListener('handdrag', (e) => scrub(e.detail.x));

    ['time', 'keys', 'state'].forEach((ev) => anim.addEventListener(ev, () => this.draw()));
    doc.addEventListener('select', () => this.draw());
    doc.addEventListener('restore', () => this.draw());
    new ResizeObserver(() => this.resize()).observe(this.track);
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    const r = this.track.getBoundingClientRect();
    this.canvas.width = r.width * dpr;
    this.canvas.height = r.height * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.w = r.width;
    this.h = r.height;
    this.draw();
  }

  draw() {
    const { ctx, w, h, anim } = this;
    if (!w) return;
    ctx.clearRect(0, 0, w, h);
    const x0 = 10, x1 = w - 10;
    const X = (t) => x0 + (t / anim.duration) * (x1 - x0);

    // ruler
    ctx.font = '10px "JetBrains Mono", monospace';
    for (let t = 0; t <= anim.duration + 1e-6; t += 0.25) {
      const major = Math.abs(t - Math.round(t)) < 1e-6;
      ctx.strokeStyle = major ? 'rgba(70,217,255,0.45)' : 'rgba(70,217,255,0.15)';
      ctx.beginPath();
      ctx.moveTo(X(t) + 0.5, 0);
      ctx.lineTo(X(t) + 0.5, major ? 10 : 5);
      ctx.stroke();
      if (major) { ctx.fillStyle = 'rgba(160,220,255,0.55)'; ctx.fillText(`${t}s`, X(t) + 3, 10); }
    }

    // keys: others dim, selection bright
    const sel = this.doc.selected;
    const rows = this.doc.objects.filter((o) => o.userData.keys.length);
    const lane = (o) => (o === sel ? h * 0.58 : h * 0.84);
    for (const o of rows) {
      const y = lane(o);
      const dense = o.userData.keys.length > 40;
      if (dense) {
        const k = o.userData.keys;
        ctx.fillStyle = o === sel ? 'rgba(255,166,61,0.35)' : 'rgba(70,217,255,0.15)';
        ctx.fillRect(X(k[0].t), y - 3, X(k[k.length - 1].t) - X(k[0].t), 6);
        continue;
      }
      for (const k of o.userData.keys) {
        const s = o === sel ? 6 : 3.5;
        ctx.fillStyle = o === sel ? '#ffa63d' : 'rgba(70,217,255,0.5)';
        ctx.beginPath();
        ctx.moveTo(X(k.t), y - s); ctx.lineTo(X(k.t) + s, y); ctx.lineTo(X(k.t), y + s); ctx.lineTo(X(k.t) - s, y);
        ctx.closePath();
        ctx.fill();
      }
    }

    // capture range
    if (anim.capture) {
      ctx.fillStyle = 'rgba(255,61,110,0.25)';
      ctx.fillRect(X(anim.capture.start), 12, X(anim.time) - X(anim.capture.start), h - 12);
    }

    // playhead
    const px = X(anim.time);
    ctx.strokeStyle = anim.capture ? '#ff3d6e' : '#ffffff';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px, 0);
    ctx.lineTo(px, h);
    ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.moveTo(px - 5, 0); ctx.lineTo(px + 5, 0); ctx.lineTo(px, 6);
    ctx.fill();
    ctx.lineWidth = 1;

    this.timeLabel.textContent = `${anim.time.toFixed(2)}s / ${anim.duration.toFixed(1)}s`;
    this.root.classList.toggle('playing', anim.playing);
    this.root.classList.toggle('armed', anim.armed);
    this.root.classList.toggle('capturing', !!anim.capture);
    this.root.classList.toggle('autokey', anim.autoKey);
  }
}
