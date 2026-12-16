import { SceneTools } from './agent/executor.js';
import { plan, stuntCalls } from './agent/planner.js';

const MAX_TURNS = 10;

/**
 * Voice + pointing commands. Speech (Web Speech API) or typed text becomes a command; the hand
 * cursor at the moment you finish speaking says what "this" and "here" mean. Commands go to Claude
 * through the dev-server proxy (/__agent) when it has credentials, otherwise to an offline planner.
 */
export class Voice {
  constructor(app) {
    this.app = app;
    this.tools = new SceneTools(app);
    this.el = document.getElementById('voice');
    this.saidEl = this.el.querySelector('.voice-said');
    this.replyEl = this.el.querySelector('.voice-reply');
    this.input = this.el.querySelector('.voice-input');
    this.listening = false;
    this.busy = false;
    this.claude = null; // null = unknown, true/false after the status probe
    this.caption = { said: '', reply: '', phase: 'idle', t: 0 }; // also drawn into renders
    this.history = []; // finished commands, for the console

    this.el.querySelector('.voice-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = this.input.value.trim();
      this.input.value = '';
      this.input.blur();
      this.el.classList.remove('typing');
      if (text) this.command(text);
    });
    this.input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { this.input.blur(); this.el.classList.remove('typing'); } });
    this.#probe();
  }

  async #probe() {
    try {
      const r = await fetch('/__agent');
      this.claude = r.ok && (await r.json()).available;
    } catch { this.claude = false; }
  }

  // ------------------------------------------------------------------ input

  /** Open the typed command bar (works without a microphone). */
  type() {
    this.el.classList.add('show', 'typing');
    this.input.focus();
  }

  toggleListening() {
    if (this.listening) return this.stop();
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) { this.app.hud.toast('This browser has no speech recognition — type instead (/)', 'warn'); return this.type(); }
    const rec = new SR();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        const text = r[0].transcript.trim();
        if (r.isFinal) { if (text) this.command(text); } else this.#show({ said: text, phase: 'hearing' });
      }
    };
    rec.onerror = (e) => { if (e.error !== 'no-speech') this.app.hud.toast(`Mic: ${e.error}`, 'warn'); };
    rec.onend = () => { if (this.listening) { try { rec.start(); } catch { /* restarting too fast */ } } };
    try { rec.start(); } catch (e) { return this.app.hud.toast(`Mic: ${e.message}`, 'bad'); }
    this.rec = rec;
    this.listening = true;
    this.app.hud.setToggle('voice', true);
    this.#show({ said: '', reply: 'Listening — point and speak', phase: 'listening' });
  }

  stop() {
    this.listening = false;
    this.rec?.stop();
    this.rec = null;
    this.app.hud.setToggle('voice', false);
    this.#show({ said: '', reply: '', phase: 'idle' });
  }

  /** Simulate a spoken command (dev / demos): shows the words arriving, then runs it. */
  async say(text, { wordMs = 140 } = {}) {
    const words = text.split(/\s+/);
    for (let i = 1; i <= words.length; i++) {
      this.#show({ said: words.slice(0, i).join(' '), reply: '', phase: 'hearing' });
      await new Promise((r) => setTimeout(r, wordMs));
    }
    return this.command(text);
  }

  // ------------------------------------------------------------------ command

  /** Where the user is pointing right now: a hand cursor if a hand is up, else the mouse. */
  pointer() {
    const hand = this.app.tracker.hands.find((h) => h.present);
    if (hand) return { x: hand.cursor.x, y: hand.cursor.y };
    return this.app.mouse ?? null;
  }

  async command(text, pointer = this.pointer()) {
    if (this.busy) return this.app.hud.toast('Still working on the last command…', 'warn');
    this.busy = true;
    const ctx = {
      pointingAt: pointer ? this.app.pickNear(pointer.x, pointer.y, 30) : null,
      ground: pointer ? this.app.engine.groundPoint(pointer.x, pointer.y) : null,
    };
    this.#show({ said: text, reply: '', phase: 'thinking' });
    let reply;
    try {
      if (this.claude === null) await this.#probe();
      reply = this.claude ? await this.#runClaude(text, pointer, ctx).catch((e) => {
        if (e.code !== 'no_credentials') throw e;
        this.claude = false;
        return this.#runOffline(text, ctx);
      }) : this.#runOffline(text, ctx);
      this.#show({ said: text, reply, phase: 'done' });
    } catch (e) {
      console.error(e);
      reply = `Couldn't do that: ${e.message}`;
      this.#show({ said: text, reply, phase: 'error' });
    } finally {
      this.busy = false;
    }
    this.history.push({ text, reply, via: this.claude ? 'claude' : 'offline' });
    clearTimeout(this.hideT);
    if (!this.scripted) this.hideT = setTimeout(() => { if (!this.listening && !this.busy) this.#show({ phase: 'idle' }); }, 6000);
    return reply;
  }

  /** Offline planner path — same executor, deterministic. */
  #runOffline(text, ctx) {
    const { calls, say } = plan(text, this.app, ctx);
    for (const c of calls) this.#exec(c, ctx);
    return say;
  }

  #exec({ name, input }, ctx) {
    if (name === '__undo') { this.app.actions.undo(); return 'undone'; }
    if (name === '__stunt') { for (const c of stuntCalls(this.app, input).calls) this.#exec(c, ctx); return 'stunt'; }
    this.#show({ phase: 'working', reply: TOOL_VERBS[name]?.(input) ?? name });
    return this.tools.run(name, input, ctx);
  }

  /** Claude path: a manual tool-use loop; the proxy holds the key and the tool definitions. */
  async #runClaude(text, pointer, ctx) {
    const context = this.tools.context(pointer);
    const messages = [{ role: 'user', content: `${text}\n\n<context>\n${JSON.stringify(context)}\n</context>` }];
    let finalText = '';
    for (let turn = 0; turn < MAX_TURNS; turn++) {
      const res = await fetch('/__agent', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { const err = new Error(data.error || `agent ${res.status}`); err.code = data.error; throw err; }
      if (data.stop_reason === 'refusal') return "Claude declined that one.";
      messages.push({ role: 'assistant', content: data.content }); // unchanged, thinking blocks included
      const text = data.content.filter((b) => b.type === 'text').map((b) => b.text).join(' ').trim();
      if (text) finalText = text;
      const uses = data.content.filter((b) => b.type === 'tool_use');
      if (data.stop_reason === 'max_tokens') return finalText || 'That was too big to finish.';
      if (data.stop_reason !== 'tool_use' || !uses.length) break;
      const results = uses.map((u) => {
        try {
          return { type: 'tool_result', tool_use_id: u.id, content: String(this.#exec({ name: u.name, input: u.input }, ctx)) };
        } catch (e) {
          return { type: 'tool_result', tool_use_id: u.id, content: `error: ${e.message}`, is_error: true };
        }
      });
      messages.push({ role: 'user', content: results }); // all results of a turn in one message
    }
    return finalText || 'Done.';
  }

  // ------------------------------------------------------------------ display

  #show(patch) {
    Object.assign(this.caption, patch, { t: performance.now() });
    const { said, reply, phase } = this.caption;
    this.el.className = `voice ${phase}${phase !== 'idle' ? ' show' : ''}${this.el.classList.contains('typing') ? ' typing show' : ''}`;
    this.saidEl.textContent = said ? `“${said}”` : '';
    this.replyEl.textContent = reply ?? '';
  }

  /**
   * Draw the caption into a 2D canvas (used when rendering videos, where the DOM HUD is not captured).
   * `time` animates the mic pulse.
   */
  drawCaption(ctx, w, h, time = 0) {
    const { said, reply, phase } = this.caption;
    if (phase === 'idle' || (!said && !reply)) return;
    const k = h / 1080;
    ctx.save();
    ctx.font = `600 ${Math.round(40 * k)}px Rajdhani, "Segoe UI", sans-serif`;
    const saidText = said ? `“${said}”` : '';
    ctx.font = `600 ${Math.round(40 * k)}px Rajdhani, "Segoe UI", sans-serif`;
    const w1 = ctx.measureText(saidText).width;
    ctx.font = `500 ${Math.round(28 * k)}px "JetBrains Mono", ui-monospace, monospace`;
    const w2 = ctx.measureText(reply || '').width;
    const boxW = Math.max(w1 + 110 * k, w2 + 60 * k, 420 * k);
    const boxH = (reply ? 132 : 84) * k;
    const x = (w - boxW) / 2, y = h - boxH - 70 * k;
    ctx.fillStyle = 'rgba(4, 14, 22, 0.78)';
    ctx.strokeStyle = 'rgba(70, 217, 255, 0.55)';
    ctx.lineWidth = 2 * k;
    roundRect(ctx, x, y, boxW, boxH, 10 * k);
    ctx.fill(); ctx.stroke();
    // mic with pulse rings while hearing/thinking
    const mx = x + 44 * k, my = y + 42 * k;
    const live = phase === 'hearing' || phase === 'thinking' || phase === 'working';
    if (live) {
      for (let i = 0; i < 2; i++) {
        const u = (time * 1.4 + i * 0.5) % 1;
        ctx.strokeStyle = `rgba(70, 217, 255, ${0.6 * (1 - u)})`;
        ctx.beginPath(); ctx.arc(mx, my, (16 + u * 22) * k, 0, Math.PI * 2); ctx.stroke();
      }
    }
    ctx.fillStyle = phase === 'error' ? '#ff3d6e' : '#46d9ff';
    ctx.beginPath(); ctx.arc(mx, my, 15 * k, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#02060b';
    roundRect(ctx, mx - 4 * k, my - 9 * k, 8 * k, 13 * k, 4 * k); ctx.fill();
    ctx.fillRect(mx - 1 * k, my + 5 * k, 2 * k, 5 * k);
    ctx.textBaseline = 'middle';
    ctx.font = `600 ${Math.round(40 * k)}px Rajdhani, "Segoe UI", sans-serif`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(saidText, x + 80 * k, my + 2 * k);
    if (reply) {
      ctx.font = `500 ${Math.round(28 * k)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = phase === 'error' ? '#ff9ab3' : '#ffc27a';
      ctx.fillText(`› ${reply}`, x + 30 * k, y + 100 * k);
    }
    ctx.restore();
  }
}

const TOOL_VERBS = {
  build: (i) => `building ${i.group} · ${i.parts?.length ?? 0} parts`,
  modify: () => 'adjusting',
  remove: () => 'removing',
  animate: (i) => `animating ${(i.targets ?? []).join(', ')}`,
  explode: (i) => `rigging explosion at ${i.t}s`,
  timeline: () => 'timeline',
  look_at: () => 'framing',
};

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

