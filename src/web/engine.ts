import { Pattern, repl, stack } from '@strudel/core';
import { getAudioContext, getSuperdoughAudioController, initAudio, registerSynthSounds, webaudioOutput } from '@strudel/webaudio';
import { macrosAt, type Move } from '../automation';
import { endingMacros, plays, type Ending } from '../ending';
import { compileMusic } from '../compile';
import { PARTS, type Macros, type Part, type State } from '../types';
import { registerDrums } from './drums';

interface Entry { id: string; bar: number; code: string; pat: any }
export interface Hit { part: Part; sound: string; at: number; end: number; locations: { start: number; end: number }[] }
const LATENCY = 0.1; // Strudel のスケジューラが先読みする秒数

/** 担当ごとに「何小節目からどのコードか」の表を持ち、問い合わせ時に選ぶ。切り替えは必ず小節の頭になる */
export class Engine {
  private repl: any;
  private lines = Object.fromEntries(PARTS.map((p) => [p, [] as Entry[]])) as Record<Part, Entry[]>;
  private macros: Macros = { filter: 0, crush: 0, space: 0, kaleido: 0, glitch: 0, image: 0 };
  private moves: Move[] = [];
  private ending?: Ending;
  private mute: Partial<Record<Part, boolean>> = {};
  hits: Hit[] = [];
  playing = false;
  bpm = 0;

  async init() {
    const ac: AudioContext = getAudioContext();
    await ac.resume();
    await initAudio({ maxPolyphony: 64 });
    await registerSynthSounds();
    registerDrums();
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
    for (const p of PARTS) this.mute[p] = state.parts[p].mute;
    if (state.bpm !== this.bpm) this.repl.scheduler.setCps((this.bpm = state.bpm) / 240);
    // 演奏中のコードは予約だけで変える。state は少し遅れて届くので、ここで戻してはいけない
    if (!this.playing) for (const p of PARTS) this.lines[p] = [{ id: '', bar: 0, code: state.parts[p].code, pat: compileMusic(state.parts[p].code) }];
    if (state.playing && !this.playing) {
      this.playing = true;
      this.hits = [];
      void this.repl.setPattern(stack(...PARTS.map((p, i) => this.partPattern(p, i + 1))), true);
    } else if (!state.playing && this.playing) {
      this.playing = false;
      this.repl.stop();
    }
  }

  schedule(part: Part, id: string, bar: number, code: string) {
    const line = this.lines[part].filter((e) => e.bar !== bar);
    this.lines[part] = [...line, { id, bar, code, pat: compileMusic(code) }].sort((a, b) => a.bar - b.bar);
    // 終わった分は、今鳴っている1つだけ残す
    const now = Math.floor(this.cycle());
    const from = this.lines[part].findLastIndex((e) => e.bar <= now);
    if (from > 0) this.lines[part] = this.lines[part].slice(from);
  }
  cancel(id: string) { for (const p of PARTS) this.lines[p] = this.lines[p].filter((e) => e.id !== id); }
  codeAt(part: Part, bar: number) { return this.entry(part, bar)?.code ?? ''; }

  macrosAt(bar: number): Macros { return endingMacros(this.ending, macrosAt(this.macros, this.moves, bar), bar); }

  /** いま耳に届いている位置（小節） */
  cycle() { return this.playing ? Math.max(0, this.repl.scheduler.now() - LATENCY * (this.bpm / 240)) : 0; }
  time() { return (getAudioContext() as AudioContext).currentTime; }

  private entry(part: Part, bar: number) { return this.lines[part].findLast((e) => e.bar <= bar) ?? this.lines[part][0]; }
  private partPattern(part: Part, orbit: number) {
    return new Pattern((state: any) => this.entry(part, Math.floor(state.span.begin.valueOf()))?.pat.query(state) ?? [])
      .splitQueries().withValue((v: any) => ({ ...v, orbit }));
  }

  private trigger(hap: any, t: number, cps: number) {
    const part = PARTS[hap.value.orbit - 1]!;
    const at = hap.whole.begin.valueOf();
    if (this.mute[part] || !plays(this.ending, part, at)) return;
    const { filter, crush, space } = this.macrosAt(at); // 鳴る瞬間の値を使う
    const v = { ...hap.value };
    if (filter < -0.03) v.cutoff = Math.min(v.cutoff ?? 20000, 20000 * Math.pow(100 / 20000, -filter));
    if (filter > 0.03) v.hcutoff = Math.max(v.hcutoff ?? 20, 30 * Math.pow(3000 / 30, filter));
    if (crush > 0.03) v.coarse = Math.max(v.coarse ?? 1, 1 + Math.round(crush * 14));
    if (space > 0.03) { v.room = Math.max(v.room ?? 0, space * 0.9); v.delay = Math.max(v.delay ?? 0, space * 0.5); }
    const played = hap.withValue(() => v);
    this.hits = this.hits.filter((h) => h.end > this.time() - 2);
    this.hits.push({ part, sound: v.s ?? 'triangle', at: t, end: t + Math.max(0.08, hap.duration / cps), locations: hap.context.locations ?? [] });
    return webaudioOutput(played, t, cps);
  }

  /** 発音時刻から計算した 0..1 の山。映像はこれで音と揃う */
  envelope(match: (h: Hit) => boolean, speed: number) {
    const now = this.time();
    let last = -Infinity;
    for (const h of this.hits) if (h.at <= now && h.at > last && match(h)) last = h.at;
    return Math.exp(-(now - last) * speed);
  }
}
