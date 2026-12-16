# AIR·CAD — Mk II

Holographic CAD + animation studio you drive with your **bare hands**. Webcam hand tracking runs
entirely in the browser (MediaPipe on the GPU), feeding a Three.js holotable with bloom, PBR materials,
real boolean modelling, air-sketching and a keyframe/motion-capture timeline.

```powershell
npm install
npm run dev        # → http://localhost:5173
```

Click **ENGAGE HAND TRACKING** (allow the camera) or **MOUSE MODE**. Frames never leave your machine.

## Gestures

The hand cursor is the pointer: a pinch acts on whatever it's on.

| Gesture | What it does |
|---|---|
| **Pinch & hold** a button / swatch / menu item | A ring fills, then it's pressed |
| **Middle pinch** (or pinch & hold empty space) | Menu; pick items the same way (each item owns its whole pie slice) |
| **Pinch & drag** | Orbit — from empty space, or off an object before its ring fills |
| **Quick pinch an object** | Select it and focus the camera on it |
| **Pinch & hold an object** | Grab: move, push/pull for depth, twist to rotate, **tilt fingers toward you to inspect**. Open your fingers to let go; re-pinch within ~1 s to pick it straight back up |
| **While holding: other hand pinch & move** | Scale / spin the held object |
| **While holding: other hand middle-pinch** | Object menu (material, clone, mirror, boolean, reset, key, turntable, shatter, delete) |
| **High-five (open palm to the camera)** | Cancel / back once + a small step out (deselecting flies back to the overview) |
| **Sideways fist** | Zoom in |
| **Both hands pinch empty space** | Pinch-zoom the view: stretch = zoom in, together = zoom out, move = pan, turn = orbit |

## Effects & rendering

- **Shatter** (object menu or Animate menu): at the current timeline time the object bursts into small cubes with baked physics (gravity, bounces, settling). It's part of the timeline, so it scrubs, loops and renders exactly.
- **Render** (dock button or root menu): Image HD / 4K (PNG) or Video 720p / 1080p60 (MP4, H.264, frame-exact over the whole timeline). With `npm run dev`, renders are written to `renders/`; in a built app they download.
- Dev only: `await aircad.handsim()` in the console drives the app with synthetic hands (no webcam) — see `src/dev/handsim.js`.

## Modelling

- **Primitives**: block, sphere, cylinder, cone, torus, knot, capsule, gem, pyramid, gear, spring, pipe
- **Air-sketch**: extrude a drawn outline, revolve a drawn silhouette (vases, bottles, nozzles), sweep a 3D tube
- **Booleans** (union / subtract / intersect) via `three-bvh-csg`
- Clone, mirror, linear array, polar array, drop-to-floor, snap (25 mm / 15°)
- Materials: 9 colours × Matte / Metal / Glass / Neon; views: Solid / Holo / Wire; **AR passthrough** puts the hologram over your camera feed
- Inspector with exact transforms and dimensions in mm; unlimited undo/redo

## Animation

Keyframes with eased Catmull-Rom interpolation, auto-key, live motion capture, turntable and hover presets.
Export **GLB with the animation baked in**, **STL in millimetres** for 3D printing, or save/open `.aircad.json`
scenes. The current scene autosaves to the browser.

## Mouse & keyboard

Drag orbit · wheel zoom · click select · right-click menu · `G`/`R`/`S` gizmo · `Shift+A` add · `E`/`V`/`T` sketch ·
`B` boolean · `X` delete · `Shift+D` clone · `Ctrl+Z`/`Ctrl+Shift+Z` · `Tab` view mode · `N` snap · `P` AR ·
`Space` play · `K` key · `C` capture · `F` focus · `?` guide

## Layout

```
src/
  engine.js          renderer, holotable stage, bloom/lens post FX, camera helpers
  document.js        objects, selection, snapshot undo/redo, compact scene format
  materials.js       PBR + fresnel rim + scan-reveal shader, holo shader, edges
  primitives.js      parametric shape library (gear, spring, pipe…)
  ops.js             booleans, mirror, arrays
  sketch.js          air-sketch → extrude / revolve / tube
  anim.js            keyframes, interpolation, motion capture, glTF clip baking
  io.js              GLB / STL export, save / open, autosave
  hands/tracker.js   MediaPipe HandLandmarker, One-Euro smoothing, pinch hysteresis, palm orientation
  hands/interaction.js  gesture state machine (grab, orbit, two-hand, menu, sketch, HUD presses)
  hands/overlay.js   holographic hand skeleton + cursors
  ui/                HUD, radial menu, timeline, icons
```

The original Flask/MediaPipe prototype still lives in `backend/` and `frontend/`; the new app doesn't use them.

## Voice + pointing co-pilot

Click **Voice** in the dock (or press `L`) and talk while you point. To type a command instead, press `/` or `Enter`.
"This" and "it" mean the object under your hand cursor; "here" and "there" mean the floor point under it.

- **Claude (free-form):** the dev server proxies `/__agent` to `claude-opus-5-5` using tool use. Each command is a `build`, `modify`, `remove`, `animate`, `explode`, `timeline` or `look_at` call, run in the page.
  The key stays on the server. To set it up, run `ant auth login`, or put `ANTHROPIC_API_KEY=...` in `.env.local` (git-ignored), then restart `npm run dev`.
- **Offline planner:** with no credentials, a rule-based planner handles common phrases, including bridges, houses, towers, cars, walls, crashes and explosions, colours, size changes and deletes. It goes through the same executor.
- **Speech** uses the browser's Web Speech API (Chrome/Edge), which sends audio to the browser vendor's speech service.
- **Dev demo:** run `aircad.bridgeDemo()` in the console. It renders `renders/aircad-voice-bridge-*.mp4`: a cube, then "build a bridge over there", then the car crash.
