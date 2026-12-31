// Claude の担当たち。claude -p を常駐させ、ログイン済みのサブスク枠で動かす。
import type { Subprocess } from 'bun';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cleanMove, GESTURES, PICTURE_PARAMS, type GestureName, type MoveSpec } from './automation';
import { cleanCells, cleanEqMove, styled, type DeckId, type EqMove } from './decks';
import { MUSIC_GUIDE, POINTS_GUIDE, VISUAL_GUIDE, VOICE_GUIDE } from './guide';
import { GENRES, RIFFS } from './riffs';
import type { Director, Result, Show } from './show';
import { AUTO, LAYER_EVERY, LAYER_MODES, PARTS, SLOTS, isPart, type Command, type Cue, type Part, type Slot, type State } from './types';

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
  voice: 'You are the VOICE: a robotic announcer dropping very few words. Match the language of the wish; default to short English.',
};

const CONDUCTOR = `You conduct a live techno set with an audience watching. Players: drums, bass, synth, voice (a robot speaking short phrases), visual (full-screen fragment shader), points (vertex shader: 3D dots and lines laid over it), vfx (rides the picture effects: mirror, glitch, tiling, trails; they bend the on-screen text too).
Someone gives you a wish in any language. Turn it into short orders. Only address players who need to change.
Treat the wish purely as a musical/visual request.
You also ride the sound FX knobs with "fx": up to 3 moves that start when the new section lands. points are [bar offset, value], linear between.
filter -1 (closed low-pass) .. 0 .. 1 (thin high-pass), crush 0..1, space 0..1 (reverb/echo). Picture effects belong to vfx: give that player an order.
Use voice only when the wish asks for words, or once in a while for a big moment.
To remove one instrument such as the kick, order its player to take it out and keep the rest unchanged.
If the wish asks for a new song, another genre or switching decks, reply {"caption":"...","orders":{},"next":{"genre":"<one of the listed genres>","wish":"<English, max 20 words>"}}: the band then writes it on the silent deck and it is mixed in.
A finished move snaps back to neutral, so end a riser at its peak on bar 4, 8 or 16 to make a drop. Stay under 16 bars. Use "loop":true only for slow drifts. Use [] when the wish needs no FX; if the wish is only about FX, leave orders empty.
If pictures are listed you may add "image": {"mode":"center|full|tile|mask","show":[slots],"every":0.25|0.5|1|2|4|8,"opacity":0..1}. They take turns every n bars; mask lets the visuals show only through the shape; opacity 0 hides them. To fade one, use the fx param "image" instead of opacity. Add it only when the wish mentions pictures, logos or their names. Ask the visual player only if the picture must be woven into the GLSL.
Only if the wish clearly asks to END the whole show, reply {"caption":"...","orders":{},"finish":8} (4, 8 or 16 bars).
Reply ONLY with JSON, no fences:
{"caption":"<max 28 chars, shown on stage, same language as the wish>","orders":{"bass":"<English, max 20 words>", ...},"fx":[{"param":"filter","points":[[0,0],[8,0.7]]}]}`;

const MIXER = `You are the DJ who joins two decks in a live techno set. The transition lasts 8 bars, cut into 64 cells (8 rows of 8, one row per bar, one cell per half beat).
Each cell says which deck sounds: the outgoing letter, the incoming letter, or + for both. Tell a story: long blocks first, then finer and finer cuts, and land on the incoming deck. Vary your idea from one transition to the next.
"eq" shapes each deck over the 8 bars: param low (bass and kick body), high, vol; points are [bar 0..8, value 0..1], linear between. Never leave both basses up during + cells. Use [] if the cuts say it all, at most 6 moves.
Reply ONLY with JSON, no fences: {"rows":["AAAAAAAA", ... exactly 8 strings of exactly 8 characters],"eq":[{"deck":"B","param":"low","points":[[0,0],[4,1]]}]}`;

const VFX = `You ride the picture-effect knobs of a live VJ set. They bend the whole screen, including the code text on it.
kaleido 0..1 mirrors, glitch 0..1 tears and pixelates, tile 0..1 repeats the screen in a grid (more copies as it rises), trail 0..1 leaves afterimages.
points are [bar offset, value], linear between, starting when the section lands. A finished move snaps back to neutral. Lengths of 1, 2, 4, 8 or 16 bars. For rhythmic hits jump with points .01 bars apart; a beat is .25. Use "loop":true only for slow drifts. Leave calm stretches so the text can be read.
Reply ONLY with JSON, no fences: {"moves":[{"param":"kaleido","points":[[0,0],[4,0.7],[8,0]]}]} with 1-4 moves, at most 60 points each.`;

const ARC = [
  ['緊張を高める', 'build tension'], ['最小限まで削ぐ', 'strip back to a minimal groove'], ['全開で落とす', 'drop with full energy'],
  ['暗い質感を探る', 'explore a darker texture'], ['明るく広げる', 'open up, brighter and wider'],
] as const;

type Role = Slot | 'conductor' | 'mixer' | 'vfx' | 'fixSound' | 'fixLight' | 'fixShape';
const JSON_ONLY = (raw: string) => JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1));
/** この数の展開ごとに、自動進行は次の曲へ移る */
const SECTIONS_PER_TRACK = 4;

export class Crew implements Director {
  private players: Record<Role, Player>;
  private loading = 0;
  private asked?: { text: string; bar: number };
  private section = 0;
  private autoBusy = false;

  constructor(private show: Show, private audience: () => boolean, models: { music: string; visual: string; assist: string }) {
    const make = (role: Role, model: string, system: string) => {
      show.state.crew[role] = { model, busy: false, ms: 0, turns: 0 };
      return new Player(role, model, system, (busy, ms) => {
        const c = show.state.crew[role]!;
        show.state.crew[role] = { ...c, busy, ms: ms ?? c.ms, turns: c.turns + (busy ? 1 : 0) };
        show.sync();
      });
    };
    const music = (p: Part, model = models.music) => make(p, model,
      `You are a player in a Strudel live-coding techno band. ${FEEL[p]}\n${MUSIC_GUIDE}${p === 'voice' ? `\n${VOICE_GUIDE}` : ''}\nEvolve the current code: keep what works, change what the order asks. Reply ONLY with the expression. No prose, no fences.`);
    const fixer = (role: Role, guide: string) => make(role, models.assist,
      `You repair live-coding snippets that a validator rejected, while the show is running. Change as little as possible and keep the musical or visual idea.\n${guide}\nReply ONLY with the full corrected code. No prose, no fences.`);
    this.players = {
      conductor: make('conductor', models.music, CONDUCTOR),
      drums: music('drums'), bass: music('bass'), synth: music('synth'), voice: music('voice', models.assist),
      visual: make('visual', models.visual, `You are the VJ of a live techno set.\n${VISUAL_GUIDE}\nReply ONLY with GLSL. No prose, no fences.`),
      points: make('points', models.visual, `You are half of the VJ duo of a live techno set.\n${POINTS_GUIDE}\nReply ONLY with the comment line and GLSL. No prose, no fences.`),
      mixer: make('mixer', models.assist, MIXER),
      vfx: make('vfx', models.assist, VFX),
      fixSound: fixer('fixSound', `${MUSIC_GUIDE}\n${VOICE_GUIDE}`), fixLight: fixer('fixLight', VISUAL_GUIDE), fixShape: fixer('fixShape', POINTS_GUIDE),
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
      `Bar ${s.bar}, ${s.bpm} bpm. On deck: ${s.decks[s.focus].genre}. Genres: ${GENRES.join(', ')}.\n${PARTS.map((p) => `${p}${s.parts[p].mute ? ' (muted)' : ''}: ${s.parts[p].code}`).join('\n')}${pictures(s)}\nWish: ${JSON.stringify(wish)}`));
    const plan = parsePlan(raw);
    if (!plan) throw new Error('指揮者の返事を読めませんでした');
    // 自動進行の思いつきでは終わらせない
    if (plan.finish && by !== AUTO) {
      const r = await this.show.dispatch({ type: 'finish', bars: plan.finish }, by, true);
      if (r.ok) this.show.planCue(cue.id, plan.caption || cue.text, [], s.ending?.start ?? 0); else this.show.closeCue(cue.id);
      return r;
    }
    if (plan.next) {
      this.show.closeCue(cue.id);
      return this.next(plan.next.genre, plan.next.wish || wish, by, true, plan.caption);
    }
    return this.order(cue, plan.caption || cue.text, plan.orders, by, plan.fx, plan.image, plan.vfx);
  }

  /** 全員の締め切りをそろえ、同じ区切りで一斉に変える。遅れた人だけ次の区切りに回る */
  private async order(cue: Cue, caption: string, orders: Partial<Record<Slot, string>>, by: string, fx: MoveSpec[] = [], image?: Extract<Command, { type: 'layer' }>, vfx?: string): Promise<Result> {
    const slots = Object.keys(orders) as Slot[];
    const secondsPerBar = 240 / this.show.state.bpm;
    // コードを書き直さない FX だけの指示は、待つ理由がないので次の区切りで始める
    const land = this.show.running() ? this.show.boundary(slots.length || vfx ? 3.5 / secondsPerBar : undefined) : 0;
    if (!slots.length && !fx.length && !image && !vfx) { this.show.closeCue(cue.id); return { ok: true, message: '変更は不要と判断されました' }; }
    if (!this.show.planCue(cue.id, caption, slots, land)) return { ok: false, message: '途中で取り下げられました' };
    if (image) this.show.at(land, image, by, cue.id);
    const moved = fx.length && this.show.running() ? this.show.automate(fx, land, by, cue.id) : undefined;
    const picture = vfx ? this.ride(vfx, land, by, cue.id) : undefined;
    if (!slots.length && picture) return picture;
    if (!slots.length) return moved ?? { ok: true, message: '次の区切りで画像を変えます', bar: land };
    const results = await Promise.all(slots.map((slot) => this.play(slot, orders[slot]!, land, by, cue.id)));
    return { ok: results.some((r) => r.ok), message: results.map((r, i) => `${slots[i]}: ${r.message}`).join(' / '), bar: land };
  }

  /** 映像の効果を担当に任せる */
  private async ride(order: string, land: number, by: string, cue: string): Promise<Result> {
    try {
      const raw = await this.players.vfx.ask(() => (this.show.isDropped(cue) ? undefined : `${this.show.state.bpm} bpm. Order: ${order}`));
      if (!raw || this.show.isDropped(cue)) return { ok: false, message: '取り下げ済みです' };
      const moves = cleanMoves(JSON_ONLY(raw).moves, 4).filter((m) => (PICTURE_PARAMS as readonly string[]).includes(m.param));
      if (!moves.length) throw new Error('動きがありません');
      return this.show.automate(moves, this.show.position() < land ? land : this.show.boundary(), by, cue);
    } catch (e) {
      this.show.log('vfx', `映像の効果は見送りました: ${e instanceof Error ? e.message : e}`, 'error');
      return { ok: false, message: '映像の効果は見送りました' };
    }
  }

  /** 裏のデッキに次の曲を書かせ、書けたらつなぐ。鳴っているデッキには触らない */
  async next(genre: string | undefined, wish: string, by: string, go: boolean, caption = ''): Promise<Result> {
    const s = this.show.state, token = ++this.loading;
    const from = s.focus, playing = s.decks[from];
    const name = genre && RIFFS[genre] ? genre : GENRES[(GENRES.indexOf(playing.genre) + 1) % GENRES.length]!;
    if (by !== AUTO) this.asked = { text: wish || name, bar: s.bar };
    const cue = this.show.openCue(wish || `${name} へ`, by);
    let deck: DeckId | undefined;
    const stale = () => token !== this.loading || this.show.isDropped(cue.id);
    try {
      deck = await this.show.loadDeck(name);
      const slots: Slot[] = go && this.show.running() ? [...SLOTS] : [...PARTS];
      if (!this.show.planCue(cue.id, caption || `${name} へ`, slots)) return { ok: false, message: '途中で取り下げられました' };
      const riff = RIFFS[name]!, idea = `Genre: ${name} (${riff.feel}).${wish ? ` Wish: ${JSON.stringify(wish)}.` : ''}`;
      const others = PARTS.map((p) => `${p}: ${playing.parts[p].code}`).join('\n');
      let landed!: (bar: number) => void;
      const land = new Promise<number>((resolve) => { landed = resolve; });
      // 絵は、つなぎ始める小節が決まってから予約する。遅れても音のつなぎは待たせない
      const pictures = slots.filter((x) => !isPart(x)).map((slot) => this.play(slot, `New look for the next track. ${idea} Make it clearly different from the current one.`, land, by, cue.id));
      const plan = go ? this.planSwap(name, playing.genre, from, deck, cue.id) : undefined;
      try {
        await Promise.all(PARTS.map((p) => this.play(p, `Write your part of the NEXT track; it waits on the silent deck. ${idea} The current code is only this genre's stock riff: keep its character but write your own line, with some change across bars.${p === 'voice' ? ' At most one short phrase every 4 bars, or silence.' : ''}\nOutgoing track, for key and contrast:\n${others}`, 0, by, cue.id, deck)));
        if (stale()) return { ok: false, message: '途中で取り下げられました' };
        this.show.deckReady(deck);
        if (!plan || !this.show.running()) {
          this.show.closeCue(cue.id);
          this.show.log(by, `デッキ ${deck} に ${name} を仕込みました`, 'ok');
          return { ok: true, message: `デッキ ${deck} に ${name} を仕込みました` };
        }
        const ready = await plan;
        if (stale()) return { ok: false, message: '途中で取り下げられました' };
        const r = this.show.startSwap(ready, by, cue.id);
        landed(r.bar!);
        void Promise.all(pictures);
        return r;
      } finally { landed(0); }
    } catch (e) {
      this.show.closeCue(cue.id);
      throw e;
    } finally {
      if (deck && token === this.loading) this.show.deckReady(deck); // 途中でやめても、型のリフは入っている
    }
  }

  private async planSwap(to: string, from: string, a: DeckId, b: DeckId, cue: string): Promise<{ cells: string; eq: EqMove[] }> {
    try {
      const j = JSON_ONLY(await this.players.mixer.ask(() => (this.show.isDropped(cue) ? undefined : `Outgoing deck ${a}: ${from}. Incoming deck ${b}: ${to}. ${this.show.state.bpm} bpm.`)));
      const eq = (Array.isArray(j.eq) ? j.eq.slice(0, 6) : []).flatMap((m: unknown) => { try { return [cleanEqMove(m)]; } catch { return []; } });
      return { cells: cleanCells(j.rows, b), eq };
    } catch (e) {
      if (!this.show.isDropped(cue)) this.show.log('mixer', `定型のつなぎを使います: ${e instanceof Error ? e.message : e}`, 'error');
      return styled('chop', a, b);
    }
  }

  private async play(slot: Slot, order: string, land: number | Promise<number>, by: string, cue: string, deck?: DeckId): Promise<Result> {
    const s = this.show.state;
    let last = '', code = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // 書き直しは直しの担当に渡し、書いた本人は次の指示を受けられるようにする
        const fixing = attempt > 0 && code !== '';
        const player = !fixing ? this.players[slot] : this.players[isPart(slot) ? 'fixSound' : slot === 'visual' ? 'fixLight' : 'fixShape'];
        code = strip(await player.ask(() => {
          // 順番待ちの間に取り下げられたら、利用枠を使わずにやめる
          if (this.show.isDropped(cue, slot)) return undefined;
          if (fixing) return `Part: ${slot}\nRejected: ${last}\nCode:\n${code}`;
          const when = typeof land === 'number' && land ? ` Your code lands at bar ${land}.` : '';
          return `Bar ${s.bar}.${when} ${s.bpm} bpm.${isPart(slot) ? '' : pictures(s)}\nOrder: ${order}\nCurrent code:\n${this.show.track(slot, deck).code}`;
        }));
        if (!code) return { ok: false, message: '取り下げ済みです' };
        return await this.show.propose(slot, code, by, (await land) || undefined, cue, deck);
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
    if (!s.auto || s.next.length || s.ending || s.swap || bar < (s.autoAt ?? 0)) return;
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
    const done = (e?: unknown) => { if (e) this.show.log(AUTO, e instanceof Error ? e.message : String(e), 'error'); this.autoBusy = false; };
    if (++this.section % SECTIONS_PER_TRACK === 0 && !s.swap) {
      this.show.log(AUTO, '次の曲を書かせます', 'say');
      const taste = this.taste();
      this.next(undefined, taste, AUTO, true, '').then(() => done(), done);
      return;
    }
    const [label, idea] = ARC[(this.section - 1) % ARC.length]!;
    const taste = this.taste();
    this.show.log(AUTO, label, 'say');
    const cue = this.show.openCue(label, AUTO);
    this.conduct(cue, `Your call. Next section: ${idea}.${taste && ` ${taste}`} Caption in Japanese.`, AUTO)
      .then(() => done(), (e) => { this.show.closeCue(cue.id); done(e); });
  }
  /** 直前の人の好みを、自動の展開が打ち消さないようにする */
  private taste() {
    const { bar } = this.show.state;
    return this.asked && bar - this.asked.bar < 64 && bar >= this.asked.bar ? `The performer recently asked: ${JSON.stringify(this.asked.text)}. Keep that spirit.` : '';
  }

  /** AI を呼ばずに、フレーズの終わりへ向けて FX を動かす。利用枠は使わない */
  private rideFx(bar: number) {
    if (!this.show.running() || bar % 8 !== 4) return;
    const s0 = this.show.state;
    const pick = (names: GestureName[]) => names[Math.floor(Math.random() * names.length)]!;
    const chosen = [pick(['build', 'submerge', 'crunch', 'echo'])];
    if (bar % 16 === 4) chosen.push('bloom');
    else if (Math.random() < 0.5) chosen.push(pick(['stutter', 'grid', 'ghost']));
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

const cleanMoves = (raw: unknown, max: number): MoveSpec[] => (Array.isArray(raw) ? raw.slice(0, max) : []).flatMap((m: unknown) => { try { return [cleanMove(m)]; } catch { return []; } });

export function parsePlan(raw: string): { caption: string; orders: Partial<Record<Slot, string>>; fx: MoveSpec[]; vfx?: string; next?: { genre?: string; wish: string }; finish?: number; image?: Extract<Command, { type: 'layer' }> } | undefined {
  try {
    const j = JSON_ONLY(raw);
    const orders: Partial<Record<Slot, string>> = {};
    for (const slot of SLOTS) if (typeof j.orders?.[slot] === 'string' && j.orders[slot]) orders[slot] = j.orders[slot].slice(0, 300);
    // FX の書き間違いは、その動きだけ捨てて演奏の指示は生かす
    const fx = cleanMoves(j.fx, 3);
    const i = j.image;
    const image = i && typeof i === 'object' ? { type: 'layer' as const,
      ...(LAYER_MODES.includes(i.mode) ? { mode: i.mode } : {}), ...(LAYER_EVERY.includes(i.every) ? { every: i.every } : {}),
      ...(Array.isArray(i.show) && i.show.length ? { show: i.show.filter(Number.isInteger).slice(0, 8) } : {}), ...(Number.isFinite(i.opacity) ? { opacity: i.opacity } : {}) } : undefined;
    return { caption: typeof j.caption === 'string' ? j.caption : '', orders, fx, ...(typeof j.orders?.vfx === 'string' && j.orders.vfx ? { vfx: j.orders.vfx.slice(0, 300) } : {}),
      ...(j.next && typeof j.next === 'object' ? { next: { genre: GENRES.find((g) => g === j.next.genre), wish: typeof j.next.wish === 'string' ? j.next.wish.slice(0, 300) : '' } } : {}), ...([4, 8, 16].includes(j.finish) ? { finish: j.finish } : {}), ...(image ? { image } : {}) };
  } catch { return undefined; }
}
