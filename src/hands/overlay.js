const CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
const TIPS = [4, 8, 12, 16, 20];

const COLORS = {
  idle: [70, 217, 255],
  grab: [255, 166, 61],
  orbit: [190, 235, 255],
  menu: [178, 140, 255],
  sketch: [255, 166, 61],
  ui: [120, 255, 200],
  two: [255, 166, 61],
  sculpt: [255, 196, 140],
};

/**
 * Draws the holographic hands and cursors on a 2D canvas above the 3D view.
 * The skeleton is mapped through the same region as the cursor, so the reticle
 * always sits exactly at the pinch point of the drawn hand.
 */
export class HandOverlay {
  constructor(canvas, tracker) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.tracker = tracker;
    this.states = ['idle', 'idle'];
    this.twoHand = null; // { a:{x,y}, b:{x,y}, label }
    this.hold = [null, null]; // per hand: { x, y, p } hold-to-grab progress
    this.pops = []; // confirm bursts
    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = window.innerWidth * dpr;
    this.canvas.height = window.innerHeight * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  draw(time) {
    const { ctx } = this;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    for (const h of this.tracker.hands) {
      if (!h.present) continue;
      const state = this.states[h.id];
      const [r, g, b] = COLORS[state] ?? COLORS.idle;
      const pts = h.lm.map((p) => this.tracker.toScreen(p.x, p.y));
      const rgba = (a) => `rgba(${r},${g},${b},${a})`;

      // glow pass + core pass (cheaper than shadowBlur)
      ctx.lineCap = 'round';
      for (const [w, a] of [[9, 0.08], [4, 0.18], [1.5, 0.9]]) {
        ctx.strokeStyle = rgba(a);
        ctx.lineWidth = w;
        ctx.beginPath();
        for (const [i, j] of CONNECTIONS) { ctx.moveTo(pts[i].x, pts[i].y); ctx.lineTo(pts[j].x, pts[j].y); }
        ctx.stroke();
      }
      // palm hex fill
      ctx.fillStyle = rgba(0.06);
      ctx.beginPath();
      [0, 1, 5, 9, 13, 17].forEach((i, k) => (k ? ctx.lineTo(pts[i].x, pts[i].y) : ctx.moveTo(pts[i].x, pts[i].y)));
      ctx.closePath();
      ctx.fill();

      for (let i = 0; i < 21; i++) {
        const tip = TIPS.includes(i);
        ctx.fillStyle = tip ? 'rgba(255,255,255,0.95)' : rgba(0.85);
        ctx.beginPath();
        ctx.arc(pts[i].x, pts[i].y, tip ? 3.2 : 2, 0, Math.PI * 2);
        ctx.fill();
        if (tip) {
          ctx.strokeStyle = rgba(0.5);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(pts[i].x, pts[i].y, 7, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // middle-finger pinch hint line
      if (h.mid.strength > 0.3 && !h.pinch.down) {
        ctx.strokeStyle = `rgba(178,140,255,${h.mid.strength * 0.8})`;
        ctx.lineWidth = 2;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(pts[4].x, pts[4].y);
        ctx.lineTo(pts[12].x, pts[12].y);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      this.#reticle(h, rgba, time, state);

      // wrist tag
      ctx.font = '600 10px "JetBrains Mono", monospace';
      ctx.fillStyle = rgba(0.8);
      ctx.fillText(`${h.label || 'H'}${h.id + 1} · ${state.toUpperCase()}`, pts[0].x - 26, pts[0].y + 22);

      // fist orbit: a ring on the palm, the point that actually drives the camera
      if (state === 'orbit' || h.fist.down) {
        ctx.strokeStyle = rgba(0.9);
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(h.palm.x, h.palm.y, 26, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.arc(h.palm.x, h.palm.y, 36, time, time + Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }

    // hold-to-grab rings and confirm bursts
    for (const hd of this.hold) {
      if (!hd) continue;
      const R = hd.r ?? 34;
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(255,166,61,0.18)';
      ctx.beginPath(); ctx.arc(hd.x, hd.y, R, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = '#ffa63d';
      ctx.beginPath(); ctx.arc(hd.x, hd.y, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * hd.p); ctx.stroke();
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(255,210,154,0.9)';
      ctx.textAlign = 'center';
      if (hd.label) ctx.fillText(hd.label, hd.x, hd.y + R + 16);
      ctx.textAlign = 'left';
    }
    const t = performance.now();
    this.pops = this.pops.filter((p) => t - p.t0 < 450);
    for (const p of this.pops) {
      const u = (t - p.t0) / 450;
      ctx.strokeStyle = `rgba(255,166,61,${1 - u})`;
      ctx.lineWidth = 3 * (1 - u) + 1;
      ctx.beginPath(); ctx.arc(p.x, p.y, 34 + u * 40, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = `rgba(255,220,170,${0.35 * (1 - u)})`;
      ctx.beginPath(); ctx.arc(p.x, p.y, 34 * (1 - u * 0.5), 0, Math.PI * 2); ctx.fill();
    }

    // sculpt pressure gauge: an arc around the cursor that fills with pressure and reddens with strain
    if (this.gauge) {
      const { x, y, pressure, strain, label } = this.gauge;
      const R = 34, a0 = Math.PI * 0.75, span = Math.PI * 1.5;
      const u = Math.min(1, pressure / 2);
      ctx.lineCap = 'round';
      ctx.lineWidth = 5;
      ctx.strokeStyle = 'rgba(255,196,140,0.18)';
      ctx.beginPath(); ctx.arc(x, y, R, a0, a0 + span); ctx.stroke();
      const g = Math.round(196 - strain * 140), b = Math.round(140 - strain * 30);
      ctx.strokeStyle = `rgb(255,${g},${b})`;
      ctx.beginPath(); ctx.arc(x, y, R, a0, a0 + span * u); ctx.stroke();
      if (strain > 0.3) { // resisting: a pulsing outer ring
        ctx.lineWidth = 2;
        ctx.strokeStyle = `rgba(255,61,110,${(strain - 0.3) * (0.6 + 0.4 * Math.sin(time * 18))})`;
        ctx.beginPath(); ctx.arc(x, y, R + 9, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.fillStyle = 'rgba(255,220,180,0.95)';
      ctx.textAlign = 'center';
      ctx.fillText(label, x, y + R + 18);
      ctx.textAlign = 'left';
    }

    // radial-menu steering ray: centre → where your palm is pointing the selection
    if (this.menuRay) {
      const { x0, y0, x, y } = this.menuRay;
      ctx.strokeStyle = 'rgba(178,140,255,0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillStyle = '#e4d6ff';
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fill();
    }

    if (this.twoHand) {
      const { a, b, label } = this.twoHand;
      ctx.strokeStyle = 'rgba(255,166,61,0.85)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([8, 6]);
      ctx.lineDashOffset = -time * 40;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.setLineDash([]);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
      ctx.font = '600 13px "JetBrains Mono", monospace';
      const w = ctx.measureText(label).width + 16;
      ctx.fillStyle = 'rgba(8,16,24,0.8)';
      ctx.fillRect(mx - w / 2, my - 24, w, 20);
      ctx.strokeStyle = 'rgba(255,166,61,0.8)';
      ctx.strokeRect(mx - w / 2, my - 24, w, 20);
      ctx.fillStyle = '#ffd29a';
      ctx.textAlign = 'center';
      ctx.fillText(label, mx, my - 10);
      ctx.textAlign = 'left';
    }
  }

  pop(x, y) { this.pops.push({ x, y, t0: performance.now() }); }

  #reticle(h, rgba, time, state) {
    const { ctx } = this;
    const { x, y } = h.cursor;
    const down = h.pinch.down;
    const R = down ? 13 : 20;
    // rotating outer dashes
    ctx.strokeStyle = rgba(0.75);
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 4; i++) {
      const a = time * 1.5 + (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(x, y, R, a, a + 0.9);
      ctx.stroke();
    }
    // pinch progress arc
    ctx.strokeStyle = down ? 'rgba(255,255,255,0.95)' : rgba(0.95);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, R - 6, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (down ? 1 : h.pinch.strength));
    ctx.stroke();
    // core
    ctx.fillStyle = down ? 'rgba(255,255,255,1)' : rgba(0.9);
    ctx.beginPath();
    ctx.arc(x, y, down ? 4.5 : 2.5, 0, Math.PI * 2);
    ctx.fill();
    if (state === 'grab' || state === 'two') {
      ctx.strokeStyle = rgba(0.5);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 30, y); ctx.lineTo(x - 18, y);
      ctx.moveTo(x + 18, y); ctx.lineTo(x + 30, y);
      ctx.moveTo(x, y - 30); ctx.lineTo(x, y - 18);
      ctx.moveTo(x, y + 18); ctx.lineTo(x, y + 30);
      ctx.stroke();
    }
  }
}
