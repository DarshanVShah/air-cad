// Shared between the browser (which executes the tools) and the dev-server proxy (which talks to Claude).
// Plain data only — no imports — so vite.config.js can load it too.

const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const targets = {
  type: 'array',
  items: { type: 'string' },
  description: 'Object names, group names, or "this" (what the user is pointing at / has selected).',
};

export const TOOLS = [
  {
    name: 'build',
    description:
      'Create an assembly from primitive parts. Use this for anything bigger than one shape (bridge, house, car, table...). ' +
      'Every part gets the group name, so the whole assembly can later be moved, animated or shattered as one. ' +
      'Coordinates are metres, Y is up, the floor is y=0. A part\'s position is its CENTRE.',
    input_schema: {
      type: 'object',
      properties: {
        group: { type: 'string', description: 'Short name for the assembly, e.g. "Bridge", "Car".' },
        origin: { ...vec3, description: 'World offset added to every part. Omit to place it where the user is pointing (or a free spot).' },
        parts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              shape: { type: 'string', enum: ['box', 'cylinder', 'sphere', 'cone', 'torus', 'capsule', 'pyramid', 'gear', 'pipe'] },
              size: { ...vec3, description: 'Bounding size [x,y,z]. Cylinders/cones stand along Y: size [diameter, height, diameter].' },
              position: vec3,
              rotation_deg: { ...vec3, description: 'Euler XYZ in degrees. A wheel is a cylinder with rotation [90,0,0].' },
              color: { type: 'string', description: 'CSS hex, e.g. "#b3202a".' },
              finish: { type: 'string', enum: ['matte', 'metal', 'glass', 'neon'] },
            },
            required: ['shape', 'size', 'position'],
          },
        },
      },
      required: ['group', 'parts'],
    },
  },
  {
    name: 'modify',
    description: 'Move, rotate, resize or recolour existing objects or groups. move_by is relative; position is absolute (for a group it moves the group centre).',
    input_schema: {
      type: 'object',
      properties: {
        targets,
        position: vec3,
        move_by: vec3,
        rotate_deg: { ...vec3, description: 'Relative rotation in degrees (about each object / the group centre).' },
        scale_by: { type: 'number' },
        color: { type: 'string' },
        finish: { type: 'string', enum: ['matte', 'metal', 'glass', 'neon'] },
      },
      required: ['targets'],
    },
  },
  {
    name: 'remove',
    description: 'Delete objects or groups.',
    input_schema: { type: 'object', properties: { targets }, required: ['targets'] },
  },
  {
    name: 'animate',
    description:
      'Keyframe a path for objects or a whole group. Each key gives the time in seconds and the group\'s offset from where it is now ' +
      '(and optionally its pitch/yaw/roll in degrees about the group centre). Keys play in order on the timeline.',
    input_schema: {
      type: 'object',
      properties: {
        targets,
        keys: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              t: { type: 'number' },
              offset: vec3,
              rotation_deg: vec3,
              ease: { type: 'boolean', description: 'Ease the segment that starts at this key (default false = constant speed).' },
            },
            required: ['t', 'offset'],
          },
        },
      },
      required: ['targets', 'keys'],
    },
  },
  {
    name: 'explode',
    description: 'Shatter objects or a group into small cubes with physics at timeline time t (seconds). Use for crashes, explosions, demolition.',
    input_schema: {
      type: 'object',
      properties: { targets, t: { type: 'number' }, power: { type: 'number', description: '1 = gentle crumble, 3 = default, 6 = violent.' } },
      required: ['targets', 't'],
    },
  },
  {
    name: 'timeline',
    description: 'Set the animation length and/or start playback from the beginning.',
    input_schema: {
      type: 'object',
      properties: { duration: { type: 'number' }, play: { type: 'boolean' } },
    },
  },
  {
    name: 'look_at',
    description: 'Point the camera at objects/groups (or everything when targets is empty).',
    input_schema: { type: 'object', properties: { targets } },
  },
];

export const SYSTEM = `You are the voice co-pilot inside AirCAD, a hand-tracked 3D modelling and animation tool.
The user speaks a command while pointing with their hand. Turn it into tool calls that change the scene, then reply with ONE short sentence (it is shown as a caption) saying what you did.

Each user turn includes the spoken words plus a JSON context block:
- "pointing_at": the object under the user's hand cursor (or null) — this is what "this", "that" and "it" refer to first.
- "selected": the selected object (fallback for "this"/"it").
- "pointer_ground": the floor point [x,0,z] under the cursor — this is what "here"/"there" mean.
- "scene": every object (name, group, centre, size, colour). Units are metres, Y is up, floor is y=0.

Modelling guidance:
- Build recognisable but simple low-poly assemblies from boxes, cylinders, spheres, cones. Keep them to roughly 5–40 parts.
- Sit things on the floor (a part's y position is its centre, so a 1 m tall box on the floor has y=0.5).
- Do not intersect existing objects unless asked; leave a gap. Typical scale: a car is ~2 m long, a door ~2 m tall, a bridge 10–14 m long.
- Use the palette: steel #8fa3b8, red #b3202a, gold #d9a52b, cyan #46d9ff, ivory #e8eef5, graphite #3a4048, green #20c08a, violet #8a5cff, orange #ff7a1a.
- For motion stories ("drive the car into the wall and blow it up"), create what is missing, animate it with constant speed (ease false) and keep it on surfaces, add 'explode' at the moment of impact, set the timeline long enough and play.
- Never ask clarifying questions — make a sensible choice.`;
