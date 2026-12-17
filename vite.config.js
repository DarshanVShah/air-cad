import { defineConfig, loadEnv } from 'vite';
import Anthropic from '@anthropic-ai/sdk';
import { TOOLS, SYSTEM } from './src/agent/schema.js';
import fs from 'node:fs';
import path from 'node:path';

// MediaPipe needs its WASM runtime served as plain static files (no transforms).
// In dev we stream them straight out of node_modules; in a build we copy them to dist/mediapipe.
const WASM_DIR = path.resolve('node_modules/@mediapipe/tasks-vision/wasm');

function mediapipeWasm() {
  return {
    name: 'mediapipe-wasm',
    configureServer(server) {
      server.middlewares.use('/mediapipe', (req, res, next) => {
        const file = path.join(WASM_DIR, decodeURIComponent(req.url.split('?')[0]));
        if (!file.startsWith(WASM_DIR) || !fs.existsSync(file)) return next();
        res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
        fs.createReadStream(file).pipe(res);
      });
    },
    writeBundle(options) {
      const out = path.join(options.dir || 'dist', 'mediapipe');
      fs.mkdirSync(out, { recursive: true });
      for (const f of fs.readdirSync(WASM_DIR)) fs.copyFileSync(path.join(WASM_DIR, f), path.join(out, f));
    },
  };
}

// Dev only: renders made in the app are written to ./renders instead of going through the browser's downloads.
const RENDER_DIR = path.resolve('renders');
function renderSink() {
  return {
    name: 'aircad-render-sink',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__render', (req, res) => {
        const name = new URL(req.url, 'http://x').searchParams.get('name') ?? '';
        if (req.method !== 'POST' || !/^[\w.-]{1,120}\.(png|mp4)$/.test(name)) { res.statusCode = 400; return res.end('bad request'); }
        fs.mkdirSync(RENDER_DIR, { recursive: true });
        const file = path.join(RENDER_DIR, name);
        const out = fs.createWriteStream(file);
        req.pipe(out);
        out.on('finish', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ path: `renders/${name}` })); });
        out.on('error', () => { res.statusCode = 500; res.end('write failed'); });
      });
    },
  };
}

// Dev only: the voice co-pilot's link to Claude. The browser runs the tool loop and executes the scene
// tools; this proxy adds the system prompt + tool definitions and holds the credentials, so no key ever
// reaches the page. Credentials: ANTHROPIC_API_KEY in the environment or .env.local, or `ant auth login`.
function claudeAgent(env) {
  let client = null;
  const hasCreds = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN || process.env.ANTHROPIC_PROFILE
    || fs.existsSync(path.join(process.env.USERPROFILE || process.env.HOME || '', '.config', 'anthropic')));
  const json = (res, code, body) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)); };
  return {
    name: 'aircad-claude-agent',
    apply: 'serve',
    configureServer(server) {
      if (env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_API_KEY) process.env.ANTHROPIC_API_KEY = env.ANTHROPIC_API_KEY;
      server.middlewares.use('/__agent', async (req, res) => {
        if (req.method === 'GET') return json(res, 200, { available: hasCreds(), model: MODEL });
        if (req.method !== 'POST') return json(res, 405, { error: 'method' });
        let body = '';
        for await (const chunk of req) { body += chunk; if (body.length > 2e6) return json(res, 413, { error: 'too large' }); }
        let messages;
        try { ({ messages } = JSON.parse(body)); } catch { return json(res, 400, { error: 'bad json' }); }
        if (!Array.isArray(messages) || !messages.length) return json(res, 400, { error: 'no messages' });
        if (!hasCreds()) return json(res, 503, { error: 'no_credentials' });
        try {
          client ??= new Anthropic();
          const msg = await client.beta.messages.create({
            model: MODEL,
            max_tokens: 16000,
            thinking: { type: 'adaptive' },
            output_config: { effort: 'medium' },
            betas: ['server-side-fallback-2026-07-01'],
            fallbacks: 'default',
            system: SYSTEM,
            tools: TOOLS,
            messages,
          });
          json(res, 200, { content: msg.content, stop_reason: msg.stop_reason, stop_details: msg.stop_details ?? null, model: msg.model });
        } catch (e) {
          if (e instanceof Anthropic.AuthenticationError) return json(res, 503, { error: 'no_credentials' });
          if (e instanceof Anthropic.RateLimitError) return json(res, 429, { error: 'rate_limited' });
          if (e instanceof Anthropic.APIError) return json(res, 502, { error: e.message });
          json(res, 503, { error: String(e?.message ?? e) });
        }
      });
    },
  };
}
const MODEL = 'claude-opus-5-5';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [mediapipeWasm(), renderSink(), claudeAgent(loadEnv(mode, process.cwd(), 'ANTHROPIC_'))],
  server: { port: 5173, open: false },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
}));
