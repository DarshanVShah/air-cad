# AIR·CAD

**Sculpt virtual clay with your bare hands.**

AIR·CAD watches your hands through an ordinary webcam. Pinch the clay and pull it out, press dents in, smooth it down.
The clay behaves like a material: it resists, wobbles and settles, and every stroke can be mirrored so shapes come out clean.
When you need precision there's a Build mode with exact shapes, and an Animate mode for keyframes and effects.
Everything runs in your browser; camera frames never leave your computer.

![A cat head sculpted from a ball of clay: pulled ears, pressed eyes and an inflated snout](docs/images/clay-cat.jpg)

---

## Quick start

You need **Node.js 20.19+ or 22.12+**, **Chrome or Edge**, and a **webcam** (optional: there's a mouse mode too).

```powershell
npm install
npm run dev
```

Open http://localhost:5173 and click **ENGAGE HAND TRACKING** (allow the camera), or **MOUSE MODE** to use a mouse.
You start in **Sculpt** mode with a ball of clay.

## Your first five minutes

1. **Point** at the screen. A glowing cursor follows your index finger, and a ring appears where it touches the clay.
2. **Pinch the clay and pull.** It stretches out after your hand. Move your hand toward the screen to press harder.
3. **Middle-finger pinch** (thumb + middle finger) to open the brush menu. Pick **Push** and sweep across the clay to press a groove.
4. **Pinch empty space and drag** to turn the view. **Both hands pinch and stretch** to zoom.
5. **High-five the camera** (flat open palm) to cancel or go back one step.

Press `?` in the app at any time for the full guide.

## Sculpting

| Brush | What it does |
|---|---|
| **Pull** | Pinch and drag: the clay follows your hand like you grabbed it |
| **Push** | Pinch and sweep: presses dents in (the displaced clay rises around the edge) |
| **Inflate** | Pinch and sweep: swells the clay outward |
| **Smooth** | Pinch and sweep: evens out bumps |
| **Flatten** | Pinch and sweep: planes the surface flat |

**How the clay feels.** Your hands touch nothing, so the clay shows and sounds the contact instead:

- A **brush ring** sits on the surface. It tightens and turns amber when you're pressing, and red when the clay is straining.
- The clay **resists**. Stiffer clay follows your hand more slowly, fast swipes do less than slow ones,
  and a pull only stretches so far (a dashed tension line shows the pull straining).
- When you let go, the surface **wobbles and settles** on springs, and Auto-clean lightly smooths the stroke.
- A soft **squish sound** follows pressure and speed, with a thock on contact and a tick on release.
- **Symmetry** (on by default) mirrors every stroke across the clay's centre line.

Brush size and strength are sliders in the left panel (pinch-hold and drag them with your hand). While sculpting,
**pinch with your other hand and move sideways** to resize the brush on the fly.

## The screen

- **Top bar:** the three modes (Sculpt, Build, Animate), then undo/redo, voice, render, guide and the properties toggle.
- **Left panel:** tools for the current mode. Click the arrow to shrink it to an icon rail.
- **Right panel (hidden until you open it):** the selected object's position, size and material, the scene list, view options and file actions.
- **Bottom:** a one-line hint for the current mode. The timeline only appears in Animate mode.

## Build and Animate

The original precise tools are still here, one click away in **Build** mode:

- 12 shapes, air-sketching (extrude, revolve, tube), booleans, clone, mirror, arrays and snapping
- **Quick pinch** an object to select it. **Pinch and hold** it to grab it: move, twist, tilt toward you to inspect.
  While holding, pinch with the other hand to scale and spin it
- Materials: 9 colours in Matte, Metal, Glass, Neon or Clay; exact sizes in millimetres

**Animate** mode has keyframes, motion capture (grab an object and move it while recording), turntable and hover presets, and **Shatter**,
which bursts an object into small cubes that bounce and settle.

## Talk to it: voice + pointing

Click the microphone in the top bar (or press `L`) and speak while you point. To type instead, press `/` or `Enter`.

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

## Rendering and export

- **Render** (camera button in the top bar): HD/4K images (PNG), or 720p/1080p60 video (MP4) of the whole timeline.
  In dev mode, files are saved to `renders/`.
- **Export:** GLB (with animation) for Blender or game engines, STL in millimetres for 3D printing,
  or save/open `.aircad.json` scenes. The current scene autosaves in the browser.

## Mouse and keyboard

| Action | Control |
|---|---|
| Sculpt / orbit / zoom | Drag on the clay / drag empty space / scroll wheel |
| Brushes / brush size | `1`–`5` / `[` `]` (Shift inverts Push and Inflate) |
| Select (Build mode) | Click |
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
  clay/clay.js         sculptable clay: brushes, spring physics, symmetry, settle
  clay/feedback.js     brush ring, tension line and procedural clay sounds
  agent/               Claude tools, scene executor, offline planner
  hands/               hand tracking, gesture recognition, hand overlay
  ui/                  HUD, radial menu, timeline, icons
  dev/                 simulated hands and scripted demo renders
```

**For developers:** in the browser console, `await aircad.handsim()` drives the app with simulated hands (no webcam needed),
and `aircad.bridgeDemo()` renders the bridge-and-crash demo video to `renders/`.

The original Flask + MediaPipe prototype is still in `backend/` and `frontend/`; the new app doesn't use it.
