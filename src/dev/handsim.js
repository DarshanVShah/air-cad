/**
 * DEV ONLY — synthetic hands for testing gestures without a webcam.
 * Replaces the camera + MediaPipe with generated landmarks, so the real tracker pipeline
 * (filters, pinch/fist/open-palm detection) and the interaction state machine both run.
 *
 *   const sim = aircad.handsim();          // take over the tracker
 *   await sim.frames(10, [{ pose: 'hover', x: 600, y: 300 }]);
 *   poses: 'five' (open palm to camera), 'hover' (relaxed), 'pinch', 'mid' (middle pinch), 'fist'
 *   extra per-hand options: tilt (radians, fingers toward camera), twist (radians about the view axis), noise (px jitter)
 */
const BASE = {
  0: [0, 0.08, 0], 1: [-0.03, 0.06, 0], 2: [-0.05, 0.04, 0], 3: [-0.065, 0.02, 0], 4: [-0.085, 0, 0],
  5: [-0.025, 0, 0], 6: [-0.03, -0.035, 0], 7: [-0.033, -0.057, 0], 8: [-0.036, -0.077, 0],
  9: [0, -0.005, 0], 10: [0, -0.045, 0], 11: [0, -0.07, 0], 12: [0, -0.09, 0],
  13: [0.02, 0, 0], 14: [0.022, -0.035, 0], 15: [0.024, -0.058, 0], 16: [0.026, -0.078, 0],
  17: [0.038, 0.01, 0], 18: [0.043, -0.017, 0], 19: [0.047, -0.034, 0], 20: [0.05, -0.05, 0],
};
const IMG_SCALE = 2.2; // metres → normalised image units

function pose(name) {
  const w = Object.values(structuredClone(BASE));
  const curl = (pairs) => { for (const [t, d] of pairs) { w[t][1] += d; w[t][2] -= d * 0.9; } };
  if (name === 'hover') { curl([[8, 0.03], [12, 0.045], [16, 0.05], [20, 0.045], [7, 0.015], [11, 0.02], [15, 0.025], [19, 0.02]]); w[4] = [-0.055, -0.02, -0.02]; }
  if (name === 'pinch') { w[8] = [-0.045, -0.03, -0.03]; w[7] = [-0.04, -0.05, -0.015]; w[4] = [-0.048, -0.026, -0.028]; curl([[12, 0.045], [16, 0.05], [20, 0.045]]); }
  if (name === 'mid') { w[12] = [-0.03, -0.03, -0.035]; w[11] = [-0.015, -0.05, -0.02]; w[4] = [-0.034, -0.026, -0.033]; w[8] = [-0.05, -0.06, -0.01]; curl([[16, 0.05], [20, 0.045]]); }
  if (name === 'fist') {
    for (const [t, m] of [[8, 5], [12, 9], [16, 13], [20, 17]]) { w[t] = [w[m][0], w[m][1] + 0.03, -0.02]; w[t - 1] = [w[m][0], w[m][1] - 0.005, -0.025]; w[t - 2] = [w[m][0], w[m][1] - 0.02, -0.015]; }
    w[4] = [-0.01, 0.02, -0.03];
  }
  return w;
}

function rotate(w, tilt = 0, twist = 0) {
  // tilt: rotate about the x axis around the wrist (fingers toward the camera = -z); twist: about z
  const [ox, oy, oz] = w[0];
  return w.map(([x, y, z]) => {
    let X = x - ox, Y = y - oy, Z = z - oz;
    const c = Math.cos(tilt), s = Math.sin(tilt);
    [Y, Z] = [Y * c - Z * s, Y * s + Z * c];
    const c2 = Math.cos(twist), s2 = Math.sin(twist);
    [X, Y] = [X * c2 - Y * s2, X * s2 + Y * c2];
    return [X + ox, Y + oy, Z + oz];
  });
}

export function installHandSim(app) {
  const tr = app.tracker;
  let current = { landmarks: [], worldLandmarks: [], handedness: [] };
  tr.video = { readyState: 4, currentTime: 0, videoWidth: 1280, videoHeight: 720 };
  tr.landmarker = { detectForVideo: () => current };
  tr.ready = true;

  const hoverMid = (() => { const w = pose('hover'); return [(w[4][0] + w[8][0]) / 2, (w[4][1] + w[8][1]) / 2]; })();
  const show = (hands) => {
    current = { landmarks: [], worldLandmarks: [], handedness: [] };
    for (const h of hands) {
      const n = h.noise ?? 0;
      const sx = h.x + (Math.random() - 0.5) * 2 * n, sy = h.y + (Math.random() - 0.5) * 2 * n;
      const r = tr.region;
      const mx = r.x0 + (sx / innerWidth) * (r.x1 - r.x0), my = r.y0 + (sy / innerHeight) * (r.y1 - r.y0);
      const wx = mx + IMG_SCALE * hoverMid[0], wy = my - IMG_SCALE * hoverMid[1]; // wrist so the hover cursor lands on (x, y)
      const w = rotate(pose(h.pose), h.tilt, h.twist);
      const k = h.size ?? 1; // apparent size in the image (push/pull)
      current.worldLandmarks.push(w.map(([x, y, z]) => ({ x, y, z })));
      current.landmarks.push(w.map(([x, y, z]) => ({ x: 1 - wx + x * IMG_SCALE * k, y: wy + y * IMG_SCALE * k, z })));
      current.handedness.push([{ categoryName: 'Right' }]);
    }
  };
  return {
    show,
    /** Advance n camera frames (~30 fps). hands: array, or (i) => array. */
    async frames(n, hands, onFrame) {
      for (let i = 0; i < n; i++) {
        show(typeof hands === 'function' ? hands(i) : hands);
        tr.video.currentTime += 1 / 30;
        const t = performance.now();
        tr.update(t);
        app.interaction.update(t);
        onFrame?.(i);
        await new Promise((r) => setTimeout(r, 33));
      }
    },
  };
}
