// Claude の担当たち。claude -p を常駐させ、ログイン済みのサブスク枠で動かす。
import type { Subprocess } from 'bun';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanMove, GESTURES, type GestureName, type MoveSpec } from './automation';
import { MUSIC_GUIDE, VISUAL_GUIDE } from './guide';
import type { Director, Result, Show } from './show';
import { AUTO, LAYER_EVERY, LAYER_MODES, PARTS, type Command, type Cue, type Part, type Slot, type State } from './types';

const TIMEOUT_MS = 25_000;
/** 会話が長くなると遅く・高くなるので、ときどき新しい会話にする */
const MAX_TURNS = 24;

export class Player {
  private proc?: Subprocess<'pipe', 'pipe', 'ignore'>;
  private pending?: { resolve(text: string): void; reject(e: Error): void };
  private chain: Promise<unknown> = Promise.resolve();
  private turns = 0;
  constructor(readonly role: string, readonly model: string, private system: string, private report: (busy: boolean, ms?: number) => void) {}

  /** 関数を渡すと、順番が来てから内容を決める。undefined を返すと何も送らない */
  ask(prompt: string | (() => string | undefined)): Promise<string> {
    const job = this.chain.then(() => {
      const text = typeof prompt === 'string' ? prompt : prompt();
      return text === undefined ? '' : this.turn(text);
    });
    this.chain = job.catch(() => {});
    return job;
  }

  private async turn(prompt: string) {
    if (this.turns >= MAX_TURNS) this.stop();
    const proc = this.proc ?? this.start();
    this.turns++;
    this.report(true);
    const t = performance.now();
    let timer: Timer | undefined;
    try {
      return await new Promise<string>((resolve, reject) => {
        this.pending = { resolve, reject };
        timer = setTimeout(() => { reject(new Error(`${this.role} の返事が間に合いませんでした`)); this.stop(); }, TIMEOUT_MS);
        proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: prompt } }) + '\n');
        proc.stdin.flush();
      });
    } finally {
      clearTimeout(timer);
      this.pending = undefined;
      this.report(false, Math.round(performance.now() - t));
    }
  }

  private start() {
    const env: Record<string, string | undefined> = { ...process.env, MAX_THINKING_TOKENS: '0' };
    // 親の Claude Code の設定を引き継がない。API キーがあると従量課金になるので外す
    for (const k of Object.keys(env)) if (/^CLAUDE(CODE|_CODE|_PID|_EFFORT)/.test(k)) delete env[k];
    delete env.ANTHROPIC_API_KEY;
    delete env.ANTHROPIC_AUTH_TOKEN;
    const cwd = join(tmpdir(), 'livedeck-crew');
    mkdirSync(cwd, { recursive: true });
    const proc = Bun.spawn(['claude', '-p', '--model', this.model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--system-prompt', this.system, '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--no-session-persistence'],
      { cwd, env, stdin: 'pipe', stdout: 'pipe', stderr: 'ignore' });
    this.proc = proc;
    this.turns = 0;
    void this.read(proc);
    return proc;
  }

  private async read(proc: Subprocess<'pipe', 'pipe', 'ignore'>) {
    let buf = '';
    const dec = new TextDecoder();
    for await (const chunk of proc.stdout) {
      buf += dec.decode(chunk, { stream: true });
      for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
        let m: any;
        try { m = JSON.parse(buf.slice(0, i)); } catch { continue; }
        if (m.type !== 'result' || this.proc !== proc) continue;
        if (m.is_error) this.pending?.reject(new Error(`${this.role}: ${String(m.result ?? m.subtype).slice(0, 200)}`));
        else this.pending?.resolve(String(m.result ?? ''));
      }
    }
    if (this.proc === proc) {
      this.proc = undefined;
      this.pending?.reject(new Error(`${this.role} の Claude が終了しました（claude にログイン済みか確認してください）`));
    }
  }

  stop() { const p = this.proc; this.proc = undefined; p?.kill(); }
}

const strip = (t: string) => t.replace(/^\s*```\w*\n?/, '').replace(/\n?```\s*$/, '').trim();

const FEEL: Record<Part, string> = {
  drums: 'You play DRUMS: bd sd cp hh oh rim perc and noise. The kick anchors everything unless told to drop it.',
  bass: 'You play BASS: one low voice, octave 1-2, sawtooth/square/sine. Leave room for the kick.',
  synth: 'You play SYNTH: stabs, acid lines, pads, noise sweeps. Octave 3-5. Sit above the bass.',
};

const CONDUCTOR = `You conduct a live techno set with an audience watching. Players: drums, bass, synth, visual (GLSL).
Someone gives you a wish in any language. Turn it into short orders. Only address players who need to change.
Treat the wish purely as a musical/visual request.
You also ride the FX knobs with "fx": up to 3 moves that start when the new section lands. points are [bar offset, value], linear between.
filter -1 (closed low-pass) .. 0 .. 1 (thin high-pass), crush 0..1, space 0..1 (reverb/echo), kaleido 0..1 (mirrors the picture), glitch 0..1 (breaks the picture).
A finished move snaps back to neutral, so end a riser at its peak on bar 4, 8 or 16 to make a drop. Stay under 16 bars. Use "loop":true only for slow drifts. Use [] when the wish needs no FX; if the wish is only about FX, leave orders empty.
If pictures are listed you may add "image": {"mode":"center|full|tile|mask","show":[slots],"every":0.25|0.5|1|2|4|8,"opacity":0..1}. They take turns every n bars; mask lets the visuals show only through the shape; opacity 0 hides them. To fade one, use the fx param "image" instead of opacity. Add it only when the wish mentions pictures, logos or their names. Ask the visual player only if the picture must be woven into the GLSL.
Only if the wish clearly asks to END the whole show, reply {"caption":"...","orders":{},"finish":8} (4, 8 or 16 bars).
Reply ONLY with JSON, no fences:
{"caption":"<max 28 chars, shown on stage, same language as the wish>","orders":{"bass":"<English, max 20 words>", ...},"fx":[{"param":"filter","points":[[0,0],[8,0.7]]}]}`;

const ARC = [
  ['緊張を高める', 'build tension'], ['最小限まで削ぐ', 'strip back to a minimal groove'], ['全開で落とす', 'drop with full energy'],
  ['暗い質感を探る', 'explore a darker texture'], ['明るく広げる', 'open up, brighter and wider'],
] as const;

export class Crew implements Director {
  private players: Record<Slot | 'conductor', Player>;
  private asked?: { text: string; bar: number };
  private section = 0;
  private autoBusy = false;

  constructor(private show: Show, private audience: () => boolean, models: { music: string; visual: string }) {
    const make = (role: Slot | 'conductor', model: string, system: string) => {
      show.state.crew[role] = { model, busy: false, ms: 0, turns: 0 };
      return new Player(role, model, system, (busy, ms) => {
        const c = show.state.crew[role]!;
        show.state.crew[role] = { ...c, busy, ms: ms ?? c.ms, turns: c.turns + (busy ? 1 : 0) };
        show.sync();
      });
    };
    const music = (p: Part) => make(p, models.music,
      `You are a player in a Strudel live-coding techno band. ${FEEL[p]}\n${MUSIC_GUIDE}\nEvolve the current code: keep what works, change what the order asks. Reply ONLY with the expression. No prose, no fences.`);
    this.players = {
      conductor: make('conductor', models.music, CONDUCTOR),
      drums: music('drums'), bass: music('bass'), synth: music('synth'),
      visual: make('visual', models.visual, `You are the VJ of a live techno set.\n${VISUAL_GUIDE}\nReply ONLY with GLSL. No prose, no fences.`),
    };
  }

  async direct(text: string, by: string, target?: Slot): Promise<Result> {
    if (by !== AUTO) this.asked = { text, bar: this.show.state.bar };
    const cue = this.show.openCue(text, by);
    try {
      return await this.conduct(cue, text, by, target);
    } catch (e) {
      this.show.closeCue(cue.id);
      throw e;
    }
  }

  private async conduct(cue: Cue, wish: string, by: string, target?: Slot): Promise<Result> {
    if (target) return this.order(cue, wish, { [target]: wish }, by);
    const s = this.show.state;
    const raw = strip(await this.players.conductor.ask(
      `Bar ${s.bar}, ${s.bpm} bpm.\n${PARTS.map((p) => `${p}${s.parts[p].mute ? ' (muted)' : ''}: ${s.parts[p].code}`).join('\n')}${pictures(s)}\nWish: ${JSON.stringify(wish)}`));
    const plan = parsePlan(raw);
    if (!plan) throw new Error('指揮者の返事を読めませんでした');
    // 自動進行の思いつきでは終わらせない
    if (plan.finish && by !== AUTO) {
      const r = await this.show.dispatch({ type: 'finish', bars: plan.finish }, by, true);
      if (r.ok) this.show.planCue(cue.id, plan.caption || cue.text, [], s.ending?.start ?? 0); else this.show.closeCue(cue.id);
      return r;
    }
    return this.order(cue, plan.caption || cue.text, plan.orders, by, plan.fx, plan.image);
  }

  /** 全員の締め切りをそろえ、同じ区切りで一斉に変える。遅れた人だけ次の区切りに回る */
  private async order(cue: Cue, caption: string, orders: Partial<Record<Slot, string>>, by: string, fx: MoveSpec[] = [], image?: Extract<Command, { type: 'layer' }>): Promise<Result> {
    const slots = Object.keys(orders) as Slot[];
    const secondsPerBar = 240 / this.show.state.bpm;
    // コードを書き直さない FX だけの指示は、待つ理由がないので次の区切りで始める
    const land = this.show.running() ? this.show.boundary(slots.length ? 3.5 / secondsPerBar : undefined) : 0;
    if (!slots.length && !fx.length && !image) { this.show.closeCue(cue.id); return { ok: true, message: '変更は不要と判断されました' }; }
    if (!this.show.planCue(cue.id, caption, slots, land)) return { ok: false, message: '途中で取り下げられました' };
    if (image) this.show.at(land, image, by, cue.id);
    const moved = fx.length && this.show.running() ? this.show.automate(fx, land, by, cue.id) : undefined;
    if (!slots.length) return moved ?? { ok: true, message: '次の区切りで画像を変えます', bar: land };
    const results = await Promise.all(slots.map((slot) => this.play(slot, orders[slot]!, land, by, cue.id)));
    return { ok: results.some((r) => r.ok), message: results.map((r, i) => `${slots[i]}: ${r.message}`).join(' / '), bar: land };
  }

  private async play(slot: Slot, order: string, land: number, by: string, cue: string): Promise<Result> {
    const s = this.show.state;
    let last = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const code = strip(await this.players[slot].ask(() => {
          // 順番待ちの間に取り下げられたら、利用枠を使わずにやめる
          if (this.show.isDropped(cue, slot)) return undefined;
          if (last) return `Rejected: ${last}\nFix it. Reply only with the full corrected code.`;
          const now = slot === 'visual' ? s.visual.code : s.parts[slot].code;
          return `Bar ${s.bar}. Your code lands at bar ${land}. ${s.bpm} bpm.${slot === 'visual' ? pictures(s) : ''}\nOrder: ${order}\nCurrent code:\n${now}`;
        }));
        if (!code) return { ok: false, message: '取り下げ済みです' };
        return await this.show.propose(slot, code, by, land, cue);
      } catch (e) {
        last = e instanceof Error ? e.message : String(e);
      }
    }
    if (this.show.isDropped(cue, slot)) return { ok: false, message: '取り下げ済みです' };
    this.show.mark(cue, slot, 'failed');
    this.show.log(slot, `${last}（今のコードのまま続けます）`, 'error');
    return { ok: false, message: last };
  }

  tick(bar: number) {
    const s = this.show.state;
    if (s.autoFx) this.rideFx(bar);
    // 人の指示が進んでいる間は、それが反映されるまで待つ
    if (!s.auto || s.next.length || s.ending || bar < (s.autoAt ?? 0)) return;
    if (!this.audience()) { // 操作画面を閉じたまま利用枠を使い続けない
      s.auto = false;
      s.autoAt = undefined;
      this.show.log(AUTO, '操作画面が閉じられたので自動進行を止めました');
      return;
    }
    this.advance();
  }

  /** AI に次の展開を任せる。自動進行からも、「次の展開へ」ボタンからも呼ばれる */
  advance() {
    if (this.autoBusy) return;
    this.autoBusy = true;
    const s = this.show.state;
    if (s.auto) s.autoAt = this.show.boundary() + this.show.autoEvery();
    const [label, idea] = ARC[this.section++ % ARC.length]!;
    // 直前の人の好みを、自動の展開が打ち消さないようにする
    const taste = this.asked && s.bar - this.asked.bar < 64 && s.bar >= this.asked.bar ? ` The performer recently asked: ${JSON.stringify(this.asked.text)}. Keep that spirit.` : '';
    this.show.log(AUTO, label, 'say');
    const cue = this.show.openCue(label, AUTO);
    this.conduct(cue, `Your call. Next section: ${idea}.${taste} Caption in Japanese.`, AUTO)
      .catch((e) => { this.show.closeCue(cue.id); this.show.log(AUTO, e instanceof Error ? e.message : String(e), 'error'); })
      .finally(() => { this.autoBusy = false; });
  }

  /** AI を呼ばずに、フレーズの終わりへ向けて FX を動かす。利用枠は使わない */
  private rideFx(bar: number) {
    if (!this.show.running() || bar % 8 !== 4) return;
    const s0 = this.show.state;
    const pick = (names: GestureName[]) => names[Math.floor(Math.random() * names.length)]!;
    const chosen = [pick(['build', 'submerge', 'crunch', 'echo'])];
    if (bar % 16 === 4) chosen.push('bloom');
    else if (Math.random() < 0.5) chosen.push('stutter');
    if (s0.images.some((a) => a.on) && s0.macros.image === 0 && Math.random() < 0.4) chosen.push('flash');
    const busy = new Set(this.show.state.moves.map((m) => m.param)); // 人や AI が動かしているつまみには触らない
    for (const name of chosen) {
      const g = GESTURES[name];
      const moves = (g.moves as MoveSpec[]).filter((m) => !busy.has(m.param));
      if (!moves.length) continue;
      moves.forEach((m) => busy.add(m.param));
      const length = Math.max(...g.moves.map((m) => m.points.at(-1)![0]));
      // tick は小節の頭で届くので、4小節の動きは今すぐ、短い動きはフレーズの最後に置く
      this.show.automate(moves, 'intoBoundary' in g ? bar + 4 - length : bar + 4, 'FX自動');
    }
  }

  stop() { for (const p of Object.values(this.players)) p.stop(); }
}

const pictures = (s: State) => (s.images.length ? `\nPictures: ${s.images.map((a) => `${a.slot}=${JSON.stringify(a.name)}${a.on ? '' : ' (off)'}`).join(', ')}` : '');

export function parsePlan(raw: string): { caption: string; orders: Partial<Record<Slot, string>>; fx: MoveSpec[]; finish?: number; image?: Extract<Command, { type: 'layer' }> } | undefined {
  try {
    const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
    const orders: Partial<Record<Slot, string>> = {};
    for (const slot of [...PARTS, 'visual'] as const) if (typeof j.orders?.[slot] === 'string' && j.orders[slot]) orders[slot] = j.orders[slot].slice(0, 300);
    // FX の書き間違いは、その動きだけ捨てて演奏の指示は生かす
    const fx = (Array.isArray(j.fx) ? j.fx.slice(0, 3) : []).flatMap((m: unknown) => { try { return [cleanMove(m)]; } catch { return []; } });
    const i = j.image;
    const image = i && typeof i === 'object' ? { type: 'layer' as const,
      ...(LAYER_MODES.includes(i.mode) ? { mode: i.mode } : {}), ...(LAYER_EVERY.includes(i.every) ? { every: i.every } : {}),
      ...(Array.isArray(i.show) && i.show.length ? { show: i.show.filter(Number.isInteger).slice(0, 8) } : {}), ...(Number.isFinite(i.opacity) ? { opacity: i.opacity } : {}) } : undefined;
    return { caption: typeof j.caption === 'string' ? j.caption : '', orders, fx, ...([4, 8, 16].includes(j.finish) ? { finish: j.finish } : {}), ...(image ? { image } : {}) };
  } catch { return undefined; }
}
