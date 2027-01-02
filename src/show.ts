// 進行の中枢。操作画面・HTTP・MCP・AI のどこから来た指示も dispatch() だけを通る。
import { cleanMove, GESTURES, isOver, lengthOf, PARAMS, STAYS, type MoveSpec, type Param } from './automation';
import { checkPoints, checkVisual, compileMusic } from './compile';
import { cleanCells, cleanEqMove, DECKS, EQ, flatEq, other, styled, STYLES, swapEnd, type DeckId, type EqMove, type Swap } from './decks';
import { ENDING_BARS, finalBar, TAIL } from './ending';
import { DEFAULT_PARTS, DEFAULT_POINTS, DEFAULT_VISUAL } from './defaults';
import { GENRES, RIFFS } from './riffs';
import type { Cities, Media } from './media';
import { AUTO, OPERATOR, LAYER_EVERY, LAYER_MODES, PARTS, SCREENS, SLOTS, isPart, type Change, type Command, type Cue, type Deck, type FromStage, type InboxItem, type LogLine, type Macros, type Part, type Resume, type Settings, type Slot, type State, type ToStage } from './types';

export interface Result { ok: boolean; message: string; id?: string; bar?: number }
export interface Director { direct(text: string, by: string, target?: Slot): Promise<Result>; next(genre: string | undefined, text: string, by: string, go: boolean): Promise<Result>; tick(bar: number): void; advance(): void }

const clamp = (v: unknown, min: number, max: number) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('数値ではありません');
  return Math.min(max, Math.max(min, n));
};

const deckOf = (genre: string, code: (p: Part) => string, by: string): Deck => ({
  genre, status: 'ready', eq: flatEq(), parts: Object.fromEntries(PARTS.map((p) => [p, { code: code(p), by, mute: false }])) as Deck['parts'],
});
const newState = (): State => {
  const decks = { A: deckOf('techno', (p) => DEFAULT_PARTS[p], '手本'), B: deckOf('acid', (p) => RIFFS.acid![p] ?? 'silence', 'リフ集') };
  return {
    bpm: 132, playing: false, quantum: 4, auto: false, autoFx: false, intake: 'open', showCode: true, blackout: false,
    bar: 0, stage: false, next: [],
    decks, live: 'A', focus: 'A', parts: decks.A.parts, genres: GENRES,
    visual: { code: DEFAULT_VISUAL, by: '手本', mute: false }, points: { code: DEFAULT_POINTS, by: '手本', mute: false },
    macros: { filter: 0, crush: 0, space: 0, kaleido: 0, glitch: 0, tile: 0, trail: 0, image: 0, city: 0 },
    images: [], areas: [], layer: { mode: 'center', every: 1 },
    moves: [], queue: [], inbox: [], log: [], crew: {},
  };
};

export class Show {
  state: State = newState();
  director?: Director;
  private barAt = 0;
  private checks = new Map<string, (error?: string) => void>();
  private seq = 0;
  private later: { bar: number; command: Command; by: string; cue?: string }[] = [];
  /** 取り下げた指示。考え中だった返事が後から届いても使わない。「指示」または「指示:担当」 */
  private dropped = new Set<string>();
  /** 起動してからまだ何も指示を受けていない */
  private fresh = true;

  constructor(private toStage: (m: ToStage) => void, private changed: () => void, private now = () => performance.now(), readonly media?: Media, readonly cities?: Cities) {
    if (media) this.state.images = media.list;
    this.state.areas = cities?.list ?? [];
    const first = this.state.areas.find((a) => a.id === 'shibuya') ?? this.state.areas[0];
    if (first) this.state.city = { area: first.id, bar: 0 };
  }

  /** 音楽コードの検査。サーバーでは、時間切れで止められる別スレッド版に差し替える */
  probe: (code: string) => Promise<void> = async (code) => { compileMusic(code); };

  id() { return `c${++this.seq}`; }

  log(who: string, text: string, kind: LogLine['kind'] = 'info') {
    this.state.log = [...this.state.log.slice(-79), { at: Date.now(), bar: this.state.bar, who, text, kind }];
    this.changed();
  }

  /** 今が何小節目か（小数）。ステージからの報告の間を時計で補う */
  position() {
    if (!this.running()) return this.state.bar;
    return this.state.bar + Math.min(1, ((this.now() - this.barAt) / 1000) * (this.state.bpm / 240));
  }
  running() { return this.state.playing && this.state.stage; }

  /** lead 小節以上先にある、次の区切り */
  boundary(lead = 0.3) {
    const q = this.state.quantum;
    return Math.ceil((this.position() + lead) / q) * q;
  }

  async dispatch(command: Command, by: string, trusted = false): Promise<Result> {
    if (!trusted && command.type !== 'inbox' && this.state.intake === 'approve') {
      if (this.state.inbox.length >= 30) return { ok: false, message: '承認待ちがいっぱいです' };
      const item: InboxItem = { id: this.id(), by, summary: summarize(command), command };
      this.state.inbox = [...this.state.inbox, item];
      this.changed();
      return { ok: true, id: item.id, message: '承認待ちに入りました。操作画面で承認されると反映されます' };
    }
    if (trusted && by === OPERATOR) this.fresh = false; // 外からの指示や、それを受けた AI の操作では、引き継ぎをやめない
    try {
      return await this.run(command, by, trusted);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.log(by, message, 'error');
      return { ok: false, message };
    }
  }

  private async run(c: Command, by: string, trusted: boolean): Promise<Result> {
    const s = this.state;
    switch (c.type) {
      case 'direct': {
        const text = c.text.trim().slice(0, 400);
        if (!text) throw new Error('指示が空です');
        if (!this.director) throw new Error('AI 担当が動いていません');
        this.log(by, c.target ? `→${c.target} ${text}` : text, 'say');
        this.takeOver();
        return this.director.direct(text, by, c.target);
      }
      case 'code':
        {
          const r = await this.propose(c.slot, c.code, by, undefined, undefined, c.deck);
          if (!c.deck || c.deck === s.focus) this.takeOver(c.slot);
          return r;
        }
      case 'next': {
        if (c.genre !== undefined && !GENRES.includes(c.genre)) throw new Error(`ジャンルは ${GENRES.join(', ')} のどれかです`);
        if (!this.director) throw new Error('AI 担当が動いていません');
        const text = (c.text ?? '').trim().slice(0, 400);
        this.assertIdle();
        this.log(by, `次の曲: ${[c.genre, text].filter(Boolean).join(' ') || 'おまかせ'}`, 'say');
        this.takeOver();
        return this.director.next(c.genre, text, by, c.go ?? true);
      }
      case 'swap': {
        if (c.style !== undefined && !(c.style in STYLES)) throw new Error(`知らないつなぎ方です: ${c.style}`);
        const to = other(s.focus), plan = styled(c.style ?? 'chop', s.focus, to);
        if (c.cells !== undefined) Object.assign(plan, { cells: cleanCells(c.cells, to), eq: [] });
        this.assertIdle();
        if (s.swap && s.swap.by !== AUTO) throw new Error('もうつなぐ予定が入っています');
        this.takeOver();
        return this.startSwap(plan, by);
      }
      case 'eq': {
        for (const k of EQ) if (c[k] !== undefined) s.decks[c.deck].eq[k] = clamp(c[k], 0, 1);
        this.sync();
        return { ok: true, message: '反映しました' };
      }
      case 'mix': {
        for (const [slot, mute] of Object.entries(c.mute ?? {})) {
          if ((SLOTS as readonly string[]).includes(slot)) this.track(slot as Slot).mute = Boolean(mute);
        }
        for (const [k, v] of Object.entries(c.macros ?? {})) {
          if (!(k in s.macros)) continue;
          s.macros[k as Param] = clamp(v, k === 'filter' ? -1 : 0, 1);
          s.moves = s.moves.filter((m) => m.param !== k); // 手で触ったつまみは、手が勝つ
        }
        this.sync();
        return { ok: true, message: '反映しました' };
      }
      case 'automate': {
        const g = c.gesture && GESTURES[c.gesture];
        if (c.gesture && !g) throw new Error(`知らない動きです: ${c.gesture}`);
        const specs: MoveSpec[] = g ? g.moves : (c.moves ?? []);
        if (!specs.length || specs.length > 5) throw new Error('動きは1〜5個で指定してください');
        const length = Math.max(...specs.map((m) => lengthOf(cleanMove(m))));
        const soon = Math.ceil(this.position() + 0.15);
        return this.automate(specs, g && 'intoBoundary' in g ? this.boundary(length + 0.15) - length : soon, by);
      }
      case 'release': {
        const params = c.params ?? PARAMS.filter((p) => !STAYS.includes(p) || s.moves.some((m) => m.param === p));
        s.moves = s.moves.filter((m) => !params.includes(m.param));
        for (const p of params) if (c.params || !STAYS.includes(p)) s.macros[p] = 0;
        this.sync();
        return { ok: true, message: 'つまみを戻しました' };
      }
      case 'layer': {
        if (c.mode !== undefined && !LAYER_MODES.includes(c.mode)) throw new Error(`知らない出し方です: ${c.mode}`);
        if (c.every !== undefined && !(LAYER_EVERY as readonly number[]).includes(c.every)) throw new Error(`切り替えは ${LAYER_EVERY.join(', ')} 小節のどれかです`);
        if (c.show) {
          for (const slot of c.show) if (!s.images.some((a) => a.slot === slot)) throw new Error(`${slot} 番の画像はありません`);
          for (const a of s.images) if (a.on !== c.show.includes(a.slot)) this.media!.update(a.slot, { on: c.show.includes(a.slot) });
          s.images = this.media?.list ?? [];
        }
        s.layer = { mode: c.mode ?? s.layer.mode, every: c.every ?? s.layer.every };
        if (c.opacity !== undefined) {
          s.macros.image = clamp(c.opacity, 0, 1);
          s.moves = s.moves.filter((m) => m.param !== 'image');
        }
        this.sync();
        return { ok: true, message: '画像レイヤーを変えました' };
      }
      case 'image': {
        if (!this.media) throw new Error('画像の置き場がありません');
        if (c.remove) this.media.remove(c.slot); else this.media.update(c.slot, c);
        s.images = this.media.list;
        this.sync();
        return { ok: true, message: c.remove ? '画像を外しました' : '画像の設定を変えました' };
      }
      case 'city': {
        const area = s.areas.find((a) => a.id === c.area);
        if (!area) throw new Error(s.areas.length ? `街は ${s.areas.map((a) => a.id).join(', ')} のどれかです` : '街のデータがありません。media/city/ に置いて起動し直してください');
        if (s.city?.area === area.id) return { ok: true, message: `${area.name}が選ばれています`, bar: s.city.bar };
        // 手前の1小節をかけて街をゆがませるので、そのぶん先の区切りにする
        s.city = { area: area.id, bar: this.running() ? this.boundary(1.3) : 0 };
        this.log(by, `街を${area.name}へ`, 'ok');
        this.sync();
        return { ok: true, bar: s.city.bar, message: s.city.bar ? `${s.city.bar + 1} 小節目の頭で${area.name}に着きます` : `${area.name}に変えました` };
      }
      case 'finish': {
        const bars = c.bars ?? 8;
        if (!(ENDING_BARS as readonly number[]).includes(bars)) throw new Error(`終わるまでの長さは ${ENDING_BARS.join(', ')} 小節のどれかです`);
        if (!this.running()) throw new Error('再生中ではありません');
        if (s.ending) return { ok: true, message: 'もう終わりに向かっています', bar: finalBar(s.ending) };
        this.takeOver();
        if (s.swap && this.position() < s.swap.start) this.dropSwap();
        s.ending = { start: this.boundary(), bars, by };
        s.auto = s.autoFx = false;
        s.autoAt = undefined; // 終わりぎわに新しい展開を始めない
        const end = finalBar(s.ending);
        this.log(by, `${end + 1} 小節目の頭で締めます`, 'ok');
        this.sync();
        return { ok: true, bar: end, message: `${end + 1} 小節目の頭で締めます` };
      }
      case 'encore': {
        if (!s.ending) return { ok: false, message: '終わりに向かっていません' };
        s.ending = undefined;
        this.log(by, '締めるのをやめて続けます', 'ok');
        this.sync();
        return { ok: true, message: '演奏を続けます' };
      }
      case 'settings': {
        const n: Partial<Settings> = c.settings;
        // 承認制の解除を外から行えると、承認の意味がなくなる
        if (n.intake !== undefined && !trusted) throw new Error('受け付け方は操作画面でだけ変えられます');
        if (n.bpm !== undefined) s.bpm = Math.round(clamp(n.bpm, 60, 200));
        if (n.quantum !== undefined) {
          if (![1, 2, 4, 8, 16].includes(n.quantum)) throw new Error('区切りは 1, 2, 4, 8, 16 のどれかです');
          s.quantum = n.quantum;
        }
        if (n.intake === 'open' || n.intake === 'approve') s.intake = n.intake;
        for (const k of ['auto', 'autoFx', 'showCode', 'blackout'] as const) if (n[k] !== undefined) s[k] = Boolean(n[k]);
        if (n.auto !== undefined) {
          if (n.auto) s.autoAt = this.running() ? this.boundary() : this.autoEvery();
          else { s.autoAt = undefined; this.dropAuto(); }
        }
        if (n.playing !== undefined && Boolean(n.playing) !== s.playing) {
          if (n.playing) s.blackout = false; // 締めたあとの暗転から、再生だけで戻れるようにする
          this.transport(Boolean(n.playing));
        }
        this.sync();
        return { ok: true, message: '反映しました' };
      }
      case 'steer': {
        if (!this.running()) throw new Error('再生中ではありません');
        if (c.auto === 'hold') {
          if (!s.auto) throw new Error('自動進行は動いていません');
          this.dropAuto();
          s.autoAt = this.boundary() + 16;
          this.log(by, `自動進行は ${s.autoAt + 1} 小節目まで待ちます`, 'ok');
          return { ok: true, bar: s.autoAt, message: `${s.autoAt + 1} 小節目まで今のまま続けます` };
        }
        if (s.next.some((q) => q.by === AUTO)) return { ok: true, message: '次の展開はもう準備中です' };
        if (!this.director) throw new Error('AI 担当が動いていません');
        this.director.advance();
        return { ok: true, message: '次の展開を考え始めました' };
      }
      case 'cancel': {
        if (s.next.some((q) => q.id === c.id)) {
          this.dropCue(c.id);
          this.log(by, '指示を取り下げました', 'ok');
          this.sync();
          return { ok: true, message: '取り下げました' };
        }
        const had = s.queue.some((q) => q.id === c.id);
        s.queue = s.queue.filter((q) => q.id !== c.id);
        this.toStage({ type: 'cancel', id: c.id });
        this.changed();
        return { ok: had, message: had ? '取り消しました' : 'その予約はありません' };
      }
      case 'inbox': {
        if (!trusted) throw new Error('承認は操作画面でだけできます');
        const item = s.inbox.find((i) => i.id === c.id);
        if (!item) return { ok: false, message: 'その指示はありません' };
        s.inbox = s.inbox.filter((i) => i !== item);
        this.changed();
        return c.accept ? this.run(item.command, item.by, false) : { ok: true, message: '見送りました' };
      }
    }
  }

  // ---- デッキ ----

  track(slot: Slot, deck: DeckId = this.state.focus) { return isPart(slot) ? this.state.decks[deck].parts[slot] : this.state[slot]; }
  private setFocus(deck: DeckId) { this.state.focus = deck; this.state.parts = this.state.decks[deck].parts; }
  /** 空いているデッキを書き換えたり、つないだりしてよいか */
  assertIdle() {
    const s = this.state;
    if (s.ending) throw new Error('終わりに向かっています');
    if (s.swap && this.position() >= s.swap.start) throw new Error('つないでいる途中です');
  }
  /** 裏のデッキに、そのジャンルのリフの型を置く。AI の返事が使えない担当は、このまま鳴る */
  async loadDeck(genre: string): Promise<DeckId> {
    this.assertIdle();
    if (this.state.swap) this.dropSwap();
    const id = other(this.state.focus), riff = RIFFS[genre]!;
    this.dropChanges((q) => q.deck === id);
    const old = this.state.decks[id];
    old.genre = genre;
    old.eq = flatEq();
    old.status = 'writing';
    for (const p of PARTS) old.parts[p].mute = false;
    for (const p of PARTS) await this.propose(p, riff[p] ?? 'silence', 'リフ集', undefined, undefined, id);
    this.sync();
    return id;
  }
  deckReady(id: DeckId) { this.state.decks[id].status = 'ready'; this.sync(); }

  /** 次の区切りから、裏のデッキへつなぐ */
  startSwap(plan: { cells: string; eq: EqMove[] }, by: string, cue?: string): Result {
    const s = this.state, to = other(s.focus);
    if (!this.running()) throw new Error('再生中ではありません');
    this.assertIdle();
    if (s.decks[to].status === 'writing') throw new Error('次の曲を書いているところです');
    const swap: Swap = { id: this.id(), start: this.boundary(), from: s.focus, to, cells: cleanCells(plan.cells, to), eq: plan.eq.slice(0, 8).map(cleanEqMove), by, cue };
    s.swap = swap;
    if (s.auto) s.autoAt = Math.max(s.autoAt ?? 0, swapEnd(swap) + this.autoEvery());
    const waiting = s.next.find((c) => c.id === cue);
    if (waiting) waiting.bar = swap.start;
    this.log(by, `${s.decks[to].genre} へ ${swap.start + 1} 小節目からつなぎます`, 'ok');
    this.sync();
    return { ok: true, id: swap.id, bar: swap.start, message: `${swap.start + 1} 小節目からデッキ ${to}（${s.decks[to].genre}）へつなぎます` };
  }
  private dropSwap() { this.state.swap = undefined; }
  /** 小節に合わせて、指示の宛先と客席に出すデッキを進める */
  private moveDecks(bar: number) {
    const { swap } = this.state;
    if (!swap || bar < swap.start) return;
    this.setFocus(swap.to);
    if (bar >= swapEnd(swap)) this.settleDecks();
    this.sync();
  }
  private settleDecks() {
    this.state.live = this.state.focus;
    this.state.swap = undefined;
  }

  // ---- 指示の進み具合 ----

  openCue(text: string, by: string, caption = ''): Cue {
    const cue: Cue = { id: this.id(), by, text: text.slice(0, 200), caption: caption.slice(0, 60), slots: {} };
    this.state.next = [...this.state.next, cue];
    this.sync();
    return cue;
  }
  /** 指揮者の判断が出た。false なら、その間に取り下げられている */
  planCue(id: string, caption: string, slots: Slot[], bar?: number): boolean {
    const cue = this.state.next.find((c) => c.id === id);
    if (!cue) return false;
    cue.caption = caption.slice(0, 60);
    cue.bar = bar;
    cue.slots = Object.fromEntries(slots.filter((s) => !this.dropped.has(`${id}:${s}`)).map((s) => [s, 'writing']));
    if (!this.running()) this.land(cue);
    this.sync();
    return true;
  }
  isDropped(cue: string, slot?: Slot) { return this.dropped.has(cue) || slot !== undefined && this.dropped.has(`${cue}:${slot}`); }
  mark(id: string | undefined, slot: Slot, status: 'ready' | 'failed') {
    const cue = id === undefined ? undefined : this.state.next.find((c) => c.id === id) ?? (this.state.now?.id === id ? this.state.now : undefined);
    if (cue && slot in cue.slots) cue.slots[slot] = status;
  }
  /** 指示がもう何も変えないと分かったとき */
  closeCue(id: string) { this.state.next = this.state.next.filter((c) => c.id !== id); this.sync(); }

  private land(cue: Cue) {
    this.state.now = cue;
    // 人の指示は、反映されてから一定の間そのまま聴かせる
    if (this.state.auto && cue.by !== AUTO) this.state.autoAt = Math.max(this.state.autoAt ?? 0, (cue.bar ?? 0) + this.autoEvery());
    this.state.next = this.state.next.filter((c) => c !== cue);
  }
  private landCues(bar: number) {
    for (const cue of this.state.next.filter((c) => c.bar !== undefined && c.bar <= bar).sort((a, b) => a.bar! - b.bar!)) {
      const states = Object.values(cue.slots);
      if (!states.length || states.includes('ready')) this.land(cue);
      else if (states.includes('writing')) cue.bar = this.boundary(); // 全員が遅れている。次の区切りで見直す
      else this.state.next = this.state.next.filter((c) => c !== cue);
    }
  }

  private dropCue(id: string) {
    this.dropped.add(id);
    this.dropChanges((q) => q.cue === id);
    this.later = this.later.filter((l) => l.cue !== id);
    if (this.state.swap?.cue === id && this.position() < this.state.swap.start) this.dropSwap();
    this.state.moves = this.state.moves.filter((m) => m.cue !== id || m.start <= this.position()); // 鳴り始めた FX は最後まで
    this.state.next = this.state.next.filter((c) => c.id !== id);
  }
  private dropChanges(match: (q: Change) => boolean) {
    for (const q of this.state.queue.filter(match)) this.toStage({ type: 'cancel', id: q.id });
    this.state.queue = this.state.queue.filter((q) => !match(q));
  }
  private dropAuto() {
    const now = this.state.now;
    if (now?.by === AUTO) { this.dropped.add(now.id); this.dropChanges((q) => q.cue === now.id); } // 遅れて届く分
    for (const c of this.state.next.filter((c) => c.by === AUTO)) this.dropCue(c.id);
    this.sync();
  }

  autoEvery() { return Math.max(8, this.state.quantum * 2); }

  /** 人が動いたら、自動進行のまだ反映されていない分を退けて、しばらく任せない */
  private takeOver(slot?: Slot) {
    if (slot) {
      for (const c of [this.state.now, ...this.state.next]) {
        if (c?.by !== AUTO) continue;
        this.dropped.add(`${c.id}:${slot}`);
        if (c !== this.state.now) delete c.slots[slot];
      }
      this.dropChanges((q) => q.by === AUTO && q.slot === slot);
    } else this.dropAuto();
    if (this.state.auto) this.state.autoAt = Math.max(this.state.autoAt ?? 0, this.boundary() + this.autoEvery());
    this.sync();
  }

  /** 画像を登録する。操作画面以外から来たものは、誰かが選ぶまで表示しない */
  addImage(bytes: Uint8Array, name: string, by: string, trusted: boolean): Result {
    try {
      if (!this.media) throw new Error('画像の置き場がありません');
      const a = this.media.add(bytes, name, trusted);
      this.state.images = this.media.list;
      this.log(by, `画像「${a.name}」を ${a.slot} 番に登録`, 'ok');
      this.sync();
      return { ok: true, id: a.id, message: `${a.slot} 番に登録しました${trusted ? '' : '（まだ表示対象ではありません）'}` };
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.log(by, message, 'error');
      return { ok: false, message };
    }
  }

  /** コードの切り替えと同じ小節で実行する */
  at(bar: number, command: Command, by: string, cue?: string) {
    if (!this.running() || bar <= this.state.bar) return void this.dispatch(command, by, true);
    this.later.push({ bar, command, by, cue });
  }

  private transport(playing: boolean) {
    this.later = [];
    if (this.state.auto) this.state.autoAt = this.autoEvery();
    this.settleDecks();
    this.state.playing = playing;
    this.state.bar = 0;
    this.state.ending = undefined;
    if (this.state.city) this.state.city.bar = 0;
    this.barAt = this.now();
    this.commit(Infinity);
    this.rewind(0);
  }

  /** つまみの動きを予約する。同じつまみの動きは新しいものに置き換わる */
  automate(specs: MoveSpec[], start: number, by: string, cue?: string): Result {
    if (!this.running()) throw new Error('つまみの自動操作は、再生中だけ使えます');
    const moves = specs.map((m) => ({ ...cleanMove(m), id: this.id(), start, by, cue }));
    this.state.moves = [...this.state.moves.filter((m) => !moves.some((n) => n.param === m.param)), ...moves];
    this.log(by, `FX: ${moves.map((m) => m.param).join('・')} を ${start + 1} 小節目から`, 'ok');
    this.sync();
    return { ok: true, bar: start, message: `${start + 1} 小節目から動かします` };
  }

  /** 小節が数え直しになったとき、繰り返しの動きだけを残す */
  private rewind(bar: number) { this.state.moves = this.state.moves.filter((m) => m.loop).map((m) => ({ ...m, start: bar })); }

  /** 検証に通ったコードだけを、次の区切りに予約する */
  async propose(slot: Slot, code: string, by: string, at?: number, cue?: string, deck?: DeckId): Promise<Result> {
    if (!(SLOTS as readonly string[]).includes(slot)) throw new Error(`知らない担当です: ${slot}`);
    // ほかの担当の音まで書くと、ドラムやベースが二重に鳴る
    if (slot === 'voice' && /\b(?:s|sound|note|n|freq)\s*\(/.test(code)) throw new Error('声の担当は say() だけを使えます（s・note・n・freq は使えません）');
    if (isPart(slot)) await this.probe(code);
    else {
      code = slot === 'visual' ? checkVisual(code) : checkPoints(code); // 検査したものと動かすものを同じにする
      if (this.state.stage) await this.checkOnStage(slot, code);
    }

    if (cue && (this.dropped.has(cue) || this.dropped.has(`${cue}:${slot}`))) return { ok: false, message: '取り下げ済みです' };
    // 止めて数え直した後に、前の演奏の遠い小節番号が届くことがある
    const wanted = at !== undefined && at <= this.position() + 32 ? at : 0;
    const { swap, focus, live } = this.state;
    const silent = deck !== undefined && deck !== focus && deck !== live; // 裏のデッキは鳴っていないので、区切りを待たない
    const bar = !this.running() ? 0 : silent ? Math.ceil(this.position() + 0.3) : Math.max(wanted, this.boundary());
    if (isPart(slot)) deck ??= swap && bar >= swap.start ? swap.to : focus; else deck = undefined;
    const same = (q: Change) => q.slot === slot && q.bar === bar && q.deck === deck;
    const change: Change = { id: this.id(), slot, code: code.trim(), bar, by, cue, deck };
    this.mark(cue, slot, 'ready');
    // 同じ担当・同じ区切りの予約は後勝ち
    for (const old of this.state.queue.filter(same)) this.toStage({ type: 'cancel', id: old.id });
    this.state.queue = [...this.state.queue.filter((q) => !same(q)), change];
    if (this.running()) {
      this.toStage({ type: 'schedule', change });
      if (!silent) this.log(by, `${slot} を ${bar + 1} 小節目に予約`, 'ok');
      this.changed();
    } else {
      this.commit(Infinity);
      this.log(by, `${slot} を差し替え`, 'ok');
      this.sync();
    }
    return { ok: true, id: change.id, bar, message: silent ? `デッキ ${deck} に入れました` : this.running() ? `${bar + 1} 小節目から反映されます` : '差し替えました' };
  }

  private checkOnStage(slot: 'visual' | 'points', code: string) {
    const id = this.id();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.checks.delete(id); reject(new Error('ステージが映像を確認できませんでした（時間切れ）')); }, 6000);
      this.checks.set(id, (error) => {
        clearTimeout(timer);
        this.checks.delete(id);
        error ? reject(new Error(error)) : resolve();
      });
      this.toStage({ type: 'check', id, slot, code });
    });
  }

  private commit(bar: number) {
    const due = this.state.queue.filter((q) => q.bar <= bar).sort((a, b) => a.bar - b.bar);
    if (!due.length) return;
    this.state.queue = this.state.queue.filter((q) => q.bar > bar);
    for (const { slot, code, by, deck } of due) Object.assign(this.track(slot, deck), { code, by });
  }

  fromStage(m: FromStage) {
    if (m.type === 'bar') {
      if (!this.state.playing) return;
      this.state.bar = m.bar;
      this.barAt = this.now();
      this.commit(m.bar);
      this.moveDecks(m.bar);
      const due = this.later.filter((l) => l.bar <= m.bar);
      this.later = this.later.filter((l) => l.bar > m.bar);
      for (const l of due) void this.dispatch(l.command, l.by, true);
      this.landCues(m.bar);
      if (this.state.moves.some((v) => isOver(v, m.bar))) { this.state.moves = this.state.moves.filter((v) => !isOver(v, m.bar)); this.sync(); }
      if (this.state.ending && m.bar >= finalBar(this.state.ending) + TAIL) {
        this.transport(false);
        Object.assign(this.state, { blackout: true, now: undefined, next: [], moves: [] });
        this.log('ステージ', '演奏を締めました', 'ok');
        this.sync();
        return;
      }
      this.director?.tick(m.bar);
      this.changed();
    } else if (m.type === 'hello') {
      if (m.resume && this.fresh) this.adopt(m.resume);
      this.setStage(true, m.resume?.bar);
    } else if (m.type === 'checked') this.checks.get(m.id)?.(m.error);
    else this.log('ステージ', m.text.slice(0, 300), 'error');
  }

  /** 引き継ぎの中身を確かめる前に、承認制だけは先に戻す。引き継ぎに失敗しても、承認なしにはならない */
  holdIntake(resume: unknown) {
    if (this.fresh && (resume as Resume | null)?.intake !== 'open') { this.state.intake = 'approve'; this.changed(); }
  }

  private adopt(r: Resume) {
    const s = this.state;
    for (const d of DECKS) {
      const { genre, eq, codes, mute } = r.decks[d];
      Object.assign(s.decks[d], { genre, eq, status: 'ready' });
      for (const p of PARTS) Object.assign(s.decks[d].parts[p], { code: codes[p], mute: mute[p], by: '引き継ぎ' });
    }
    for (const x of SCREENS) Object.assign(s[x], r.screens[x], { by: '引き継ぎ' });
    s.live = r.live;
    s.swap = r.swap;
    this.setFocus(r.swap && r.bar >= r.swap.start ? r.swap.to : r.live);
    Object.assign(s, { bpm: r.bpm, quantum: r.quantum, showCode: r.showCode, intake: r.intake, macros: r.macros, moves: r.moves, ending: r.ending, layer: r.layer, now: r.now, playing: true });
    if (r.city && s.areas.some((a) => a.id === r.city!.area)) s.city = r.city;
    this.fresh = false;
    this.log('ステージ', '演奏中の内容を引き継ぎました');
  }

  setStage(connected: boolean, bar?: number) {
    this.state.stage = connected;
    // 予約はステージ側にしか載っていないので、つなぎ直したら今の状態にまとめる
    this.commit(Infinity);
    if (connected) { this.state.bar = bar ?? 0; this.barAt = this.now(); if (bar === undefined) { this.state.ending = undefined; if (this.state.city) this.state.city.bar = 0; this.settleDecks(); this.later = []; this.rewind(0); } }
    this.log('ステージ', connected ? '接続しました' : '切断しました', connected ? 'info' : 'error');
    if (connected) this.sync();
  }

  sync() { this.toStage({ type: 'state', state: this.state }); this.changed(); }
}

export function summarize(c: Command): string {
  switch (c.type) {
    case 'direct': return `${c.target ? `→${c.target} ` : ''}${c.text}`;
    case 'next': return `次の曲を${c.go === false ? '仕込む' : 'つなぐ'} ${c.genre ?? ''} ${c.text ?? ''}`;
    case 'swap': return `デッキを切り替える ${c.cells ?? (c.style ? STYLES[c.style].label : '')}`;
    case 'eq': return `デッキ ${c.deck} の EQ ${JSON.stringify({ low: c.low, high: c.high, vol: c.vol })}`;
    case 'code': return `${c.deck ? `デッキ ${c.deck} の ` : ''}${c.slot} のコード: ${c.code}`;
    case 'mix': return `ミキサー ${JSON.stringify({ ...c.mute, ...c.macros })}`;
    case 'automate': return `FX ${c.gesture ? GESTURES[c.gesture].label : JSON.stringify(c.moves)}`;
    case 'release': return `FX を戻す ${c.params?.join('・') ?? '（すべて）'}`;
    case 'layer': return `画像レイヤー ${JSON.stringify({ ...c, type: undefined })}`;
    case 'image': return `${c.slot} 番の画像を${c.remove ? '外す' : '変更'}`;
    case 'city': return `街を ${c.area} へ`;
    case 'finish': return `${c.bars ?? 8} 小節で締める`;
    case 'encore': return '締めるのをやめる';
    case 'settings': return `設定 ${JSON.stringify(c.settings)}`;
    case 'steer': return c.auto === 'now' ? 'すぐ次の展開へ' : '今のまま続ける';
    case 'cancel': return `予約 ${c.id} の取り消し`;
    case 'inbox': return '承認';
  }
}
