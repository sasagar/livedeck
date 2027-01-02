import { Pattern, repl, stack } from '@strudel/core';
import { getAudioContext, getSuperdoughAudioController, initAudio, registerSynthSounds, webaudioOutput } from '@strudel/webaudio';
import { macrosAt, type Move } from '../automation';
import { DECKS, deckOn, eqAt, flatEq, offAt, type DeckId, type Eq, type Swap } from '../decks';
import { endingMacros, plays, type Ending } from '../ending';
import { compileMusic, MAX_HAPS_PER_BAR } from '../compile';
import { PARTS, type Macros, type Part, type State } from '../types';
import { registerDrums } from './drums';
import { prepareVoice, registerVoice } from './voice';

interface Entry { id: string; bar: number; code: string; pat: any }
export interface Hit { deck: DeckId; part: Part; sound: string; at: number; end: number; locations: { start: number; end: number }[] }
const LATENCY = 0.1; // Strudel のスケジューラが先読みする秒数

/** 担当ごとに「何小節目からどのコードか」の表を持ち、問い合わせ時に選ぶ。切り替えは必ず小節の頭になる */
export class Engine {
  private repl: any;
  private lines = Object.fromEntries(DECKS.map((d) => [d, Object.fromEntries(PARTS.map((p) => [p, [] as Entry[]]))])) as Record<DeckId, Record<Part, Entry[]>>;
  private live: DeckId = 'A';
  private swap?: Swap;
  private eq: Record<DeckId, Eq> = { A: flatEq(), B: flatEq() };
  private macros: Macros = { filter: 0, crush: 0, space: 0, kaleido: 0, glitch: 0, tile: 0, trail: 0, image: 0, city: 0 };
  private moves: Move[] = [];
  private ending?: Ending;
  private mute: Record<DeckId, Partial<Record<Part, boolean>>> = { A: {}, B: {} };
  private counts: { bar: number; n: number }[] = [];
  hits: Hit[] = [];
  playing = false;
  bpm = 0;

  async init() {
    const ac: AudioContext = getAudioContext();
    await ac.resume();
    await initAudio({ maxPolyphony: 64 });
    await registerSynthSounds();
    registerDrums();
    registerVoice();
    // 担当が増えたり歪ませたりしても割れないよう、最後にリミッターを通す
    const master: GainNode = getSuperdoughAudioController().output.destinationGain;
    const limiter = new DynamicsCompressorNode(ac, { threshold: -8, knee: 4, ratio: 20, attack: 0.002, release: 0.12 });
    master.gain.value = 0.6;
    master.disconnect();
    master.connect(limiter).connect(ac.destination);
    // webaudioRepl は使用中の AudioContext を閉じてしまう（1.4.0）ので、repl を直接使う
    this.repl = repl({ getTime: () => ac.currentTime, onSchedule: (hap: any, t: number, cps: number) => this.trigger(hap, t, cps) });
  }

  apply(state: State) {
    this.macros = state.macros;
    this.moves = state.moves;
    this.ending = state.ending;
    this.live = state.live;
    this.swap = state.swap;
    for (const d of DECKS) { this.eq[d] = state.decks[d].eq; for (const p of PARTS) this.mute[d][p] = state.decks[d].parts[p].mute; }
    if (state.bpm !== this.bpm) this.repl.scheduler.setCps((this.bpm = state.bpm) / 240);
    // 演奏中のコードは予約だけで変える。state は少し遅れて届くので、ここで戻してはいけない
    if (!this.playing) for (const d of DECKS) for (const p of PARTS) this.lines[d][p] = [this.entryOf('', 0, state.decks[d].parts[p].code)];
    if (state.playing && !this.playing) {
      this.playing = true;
      this.hits = [];
      void this.repl.setPattern(stack(...DECKS.flatMap((d, k) => PARTS.map((p, i) => this.partPattern(d, p, k * PARTS.length + i + 1)))), true);
    } else if (!state.playing && this.playing) {
      this.playing = false;
      this.repl.stop();
    }
  }

  private entryOf(id: string, bar: number, code: string): Entry {
    const phrases = new Set<string>(), pat = compileMusic(code, phrases);
    for (const text of phrases) prepareVoice(text);
    return { id, bar, code, pat };
  }
  schedule(deck: DeckId, part: Part, id: string, bar: number, code: string) {
    const all = [...this.lines[deck][part].filter((e) => e.bar !== bar), this.entryOf(id, bar, code)].sort((a, b) => a.bar - b.bar);
    // 終わった分は、今鳴っている1つだけ残す
    const from = all.findLastIndex((e) => e.bar <= Math.floor(this.cycle()));
    this.lines[deck][part] = from > 0 ? all.slice(from) : all;
  }
  cancel(id: string) { for (const d of DECKS) for (const p of PARTS) this.lines[d][p] = this.lines[d][p].filter((e) => e.id !== id); }
  codeAt(deck: DeckId, part: Part, bar: number) { return this.entry(deck, part, bar)?.code ?? ''; }

  macrosAt(bar: number): Macros { return endingMacros(this.ending, macrosAt(this.macros, this.moves, bar), bar); }

  /** いま耳に届いている位置（小節） */
  cycle() { return this.playing ? Math.max(0, this.repl.scheduler.now() - LATENCY * (this.bpm / 240)) : 0; }
  time() { return (getAudioContext() as AudioContext).currentTime; }

  private entry(deck: DeckId, part: Part, bar: number) { const all = this.lines[deck][part]; return all.findLast((e) => e.bar <= bar) ?? all[0]; }
  private partPattern(deck: DeckId, part: Part, orbit: number) {
    return new Pattern((state: any) => {
      const haps = this.entry(deck, part, Math.floor(state.span.begin.valueOf()))?.pat.query(state) ?? [];
      return haps.length > MAX_HAPS_PER_BAR ? haps.slice(0, MAX_HAPS_PER_BAR) : haps; // 検査した8小節より後で増えても、鳴らす数は増やさない
    })
      .splitQueries().withValue((v: any) => ({ ...v, orbit }));
  }

  private trigger(hap: any, t: number, cps: number) {
    const index = hap.value.orbit - 1, deck = DECKS[Math.floor(index / PARTS.length)]!, part = PARTS[index % PARTS.length]!;
    const at = hap.whole.begin.valueOf();
    if (this.mute[deck][part] || !plays(this.ending, part, at) || !deckOn(deck, this.live, this.swap, at)) return;
    // 1小節に鳴らす数の上限。Strudel は小節を細かく区切って聞いてくるので、鳴らすところで数える
    const count = this.counts[index] ??= { bar: -1, n: 0 }, bar = Math.floor(at);
    if (count.bar !== bar) Object.assign(count, { bar, n: 0 });
    if (++count.n > MAX_HAPS_PER_BAR) return;
    const eq = eqAt(this.eq[deck], deck, this.swap, at);
    if (eq.vol < 0.02) return;
    const { filter, crush, space } = this.macrosAt(at); // 鳴る瞬間の値を使う
    const v = { ...hap.value };
    if (filter < -0.03) v.cutoff = Math.min(v.cutoff ?? 20000, 20000 * Math.pow(100 / 20000, -filter));
    if (filter > 0.03) v.hcutoff = Math.max(v.hcutoff ?? 20, 30 * Math.pow(3000 / 30, filter));
    if (crush > 0.03) v.coarse = Math.max(v.coarse ?? 1, 1 + Math.round(crush * 14));
    if (space > 0.03) { v.room = Math.max(v.room ?? 0, space * 0.9); v.delay = Math.max(v.delay ?? 0, space * 0.5); }
    if (eq.vol < 1) v.gain = (v.gain ?? 0.8) * eq.vol;
    if (eq.low < 0.97) v.hcutoff = Math.max(v.hcutoff ?? 20, 40 * Math.pow(12, 1 - eq.low));
    if (eq.high < 0.97) v.cutoff = Math.min(v.cutoff ?? 20000, 20000 * Math.pow(0.03, 1 - eq.high));
    const full = hap.duration.valueOf(), length = offAt(deck, this.swap, at, at + full) - at;
    this.hits = this.hits.filter((h) => h.end > this.time() - 2);
    this.hits.push({ deck, part, sound: v.s ?? 'triangle', at: t, end: t + Math.max(0.08, length / cps), locations: hap.context.locations ?? [] });
    return webaudioOutput({ value: v, duration: length, whole: hap.whole, ensureObjectValue() {} }, t, cps);
  }

  /** 発音時刻から計算した 0..1 の山。映像はこれで音と揃う */
  envelope(match: (h: Hit) => boolean, speed: number) {
    const now = this.time();
    let last = -Infinity;
    for (const h of this.hits) if (h.at <= now && h.at > last && match(h)) last = h.at;
    return Math.exp(-(now - last) * speed);
  }
}
