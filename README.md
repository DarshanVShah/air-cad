# AIR·CAD

**Build and animate 3D models with your bare hands, like a holographic workbench.**

AIR·CAD watches your hands through an ordinary webcam and turns pinches, grabs and swipes into 3D modelling.
You can also talk to it while pointing: say *"build a bridge over there"* and it builds one where your hand is pointing.
Everything runs in your browser; camera frames never leave your computer.

![Saying "build a bridge over there" builds a 42-part suspension bridge where the user is pointing](docs/images/voice-bridge.jpg)

---

## Quick start

You need **Node.js 20.19+ or 22.12+**, **Chrome or Edge**, and a **webcam** (optional: there's a mouse mode too).

```powershell
npm install
npm run dev
```

Open http://localhost:5173 and click **ENGAGE HAND TRACKING** (allow the camera), or **MOUSE MODE** to use a mouse.

## Your first five minutes

1. **Point** at the screen. A glowing cursor follows your index finger.
2. **Pinch and drag** on empty space to spin the view around.
3. **Pinch and hold** the cube until the ring fills: you're now holding it. Move your hand to move it, twist to rotate it,
   tilt your fingers toward you to inspect it. Open your hand to let go.
4. **Middle-finger pinch** (thumb + middle finger) to open the menu, then pinch and hold an item to choose it.
   Add shapes, change materials, cut one shape out of another.
5. **High-five the camera** (flat open palm) to cancel or go back one step.

Press `?` in the app at any time for the full guide.

## Gestures

The cursor is always the pointer: a pinch acts on whatever it's on.

| Gesture | What it does |
|---|---|
| **Pinch and hold** a button, swatch or menu item | A ring fills, then it's pressed |
| **Middle pinch** | Opens the menu |
| **Pinch and drag** empty space | Orbit the camera |
| **Quick pinch** an object | Select it and focus the camera on it |
| **Pinch and hold** an object | Grab it: move, push/pull for depth, twist to rotate, tilt toward you to inspect |
| **While holding: other hand pinches and moves** | Scale or spin the held object |
| **While holding: other hand middle-pinches** | Object menu (material, clone, mirror, boolean, keyframe, shatter, delete…) |
| **Both hands pinch** empty space | Zoom like a phone: stretch apart = in, together = out |
| **Sideways fist** | Zoom in |
| **High-five** (open palm facing the camera) | Cancel / back one step |

## Talk to it: voice + pointing

Click **Voice** in the dock (or press `L`) and speak while you point. To type instead, press `/` or `Enter`.

- **"this"** or **"it"** = the object under your cursor. **"here"** or **"there"** = the spot on the floor under your cursor.
- Try: *"build a house here"*, *"make this red"*, *"make it bigger"*, *"drive a car across it and crash it into a wall"*.

![A voice-built car drives over the bridge, hits a wall and explodes into debris](docs/images/car-crash.jpg)

How commands are understood:

- **With Claude (any wording):** the dev server sends your command and a description of the scene to Claude, which replies
  with build/modify/animate steps that run in the page. Your API key stays on the server and is never sent to the browser.
  To set it up, run `ant auth login` or put `ANTHROPIC_API_KEY=...` in a `.env.local` file (it's git-ignored), then restart `npm run dev`.
- **Without Claude (offline):** a built-in planner understands common phrases: bridges, houses, towers, cars, walls,
  crashes, explosions, colours, sizes and deletes.
- Speech recognition uses the browser's Web Speech API, which sends audio to the browser vendor's speech service.

## Modelling

- **12 shapes:** block, sphere, cylinder, cone, torus, knot, capsule, gem, pyramid, gear, spring, pipe
- **Air-sketch:** draw an outline in the air, then extrude it, spin it into a vase or bottle, or sweep it into a tube
- **Booleans:** join, subtract or intersect shapes
- **Tools:** clone, mirror, linear and circular arrays, drop to floor, snapping (25 mm / 15°)
- **Materials:** 9 colours in Matte, Metal, Glass or Neon. Views: Solid, Holo, Wire, and AR (model over your camera feed)
- **Exact numbers:** the inspector shows positions and sizes in millimetres. Unlimited undo/redo.

## Animation and effects

- **Keyframes** with smooth easing, auto-key, turntable and hover presets, and **motion capture** (record your hand moving an object).
- **Shatter:** an object bursts into small cubes that fall, bounce and settle. It sits on the timeline, so you can scrub and replay it.

![A cube shattered into dozens of small glowing cubes scattered across the grid](docs/images/shatter.jpg)

## Rendering and export

- **Render** (dock button or menu): HD/4K images (PNG), or 720p/1080p60 video (MP4) of the whole timeline.
  In dev mode, files are saved to `renders/`.
- **Export:** GLB (with animation) for Blender or game engines, STL in millimetres for 3D printing,
  or save/open `.aircad.json` scenes. The current scene autosaves in the browser.

## Mouse and keyboard

| Action | Control |
|---|---|
| Orbit / zoom / select | Drag / scroll wheel / click |
| Menu | Right-click |
| Move / rotate / scale | `G` / `R` / `S` |
| Add shape | `Shift+A` |
| Sketch: extrude / revolve / tube | `E` / `V` / `T` |
| Boolean / delete / clone | `B` / `X` / `Shift+D` |
| Undo / redo | `Ctrl+Z` / `Ctrl+Shift+Z` |
| View mode / snap / AR | `Tab` / `N` / `P` |
| Play / keyframe / capture / focus | `Space` / `K` / `C` / `F` |
| Voice / type a command | `L` / `/` or `Enter` |
| Help | `?` |

## How it's built

Vite + [Three.js](https://threejs.org) for 3D, [MediaPipe](https://ai.google.dev/edge/mediapipe) for hand tracking (runs on your GPU in the browser),
[three-bvh-csg](https://github.com/gkjohnson/three-bvh-csg) for booleans, and WebCodecs for video rendering.

```
src/
  main.js              app wiring, actions, keyboard shortcuts
  engine.js            renderer, stage, glow/post effects, camera moves
  document.js          scene objects, selection, undo/redo, save format
  primitives.js        shape library (gear, spring, pipe…)
  materials.js         materials and holographic shaders
  ops.js               booleans, mirror, arrays
  sketch.js            air-sketch → extrude / revolve / tube
  anim.js              keyframes, motion capture, animation export
  fx.js                shatter effect with simple physics
  render.js            image and video rendering
  io.js                GLB / STL export, save / open, autosave
  voice.js             voice + typed command panel
  agent/               Claude tools, scene executor, offline planner
  hands/               hand tracking, gesture recognition, hand overlay
  ui/                  HUD, radial menu, timeline, icons
  dev/                 simulated hands and scripted demo renders
```

**For developers:** in the browser console, `await aircad.handsim()` drives the app with simulated hands (no webcam needed),
and `aircad.bridgeDemo()` renders the bridge-and-crash demo video to `renders/`.

The original Flask + MediaPipe prototype is still in `backend/` and `frontend/`; the new app doesn't use it.
