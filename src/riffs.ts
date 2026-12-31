// ジャンルごとのリフの型。次の曲を書くときの出発点で、AI の返事が使えなかった担当はこのまま鳴らす。
// `bun run riffs <ジャンル名>` で AI に書き足させたものは riffs.json に入り、起動時に加わる。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Riff { feel: string; drums: string; bass: string; synth: string; voice?: string }
export type GenreName = string;

const BUILT_IN: Record<string, Riff> = {
  techno: {
    feel: 'hypnotic four-on-the-floor, rolling offbeat bass, one stubborn stab',
    drums: 'stack(s("bd*4").gain(.95), s("~ oh ~ oh ~ oh ~ oh").gain(.28), s("hh*16").gain("[.12 .22 .3 .18]*4"), s("~ cp ~ cp").gain(.4).room(.2))',
    bass: 'note("[~ a1 a1 a1]*4").s("sawtooth").lpf(420).lpq(6).decay(.12).sustain(.2).gain(.6)',
    synth: 'note("[a3,c4,e4]").struct("x(3,8,2)").s("square").lpf(sine.range(500,2200).slow(8)).lpq(6).decay(.12).sustain(0).delay(.4).gain(.3)',
  },
  drill: {
    feel: 'half-time snare on beat 3, triplet hats, sliding jumpy sub bass',
    drums: 'stack(s("<[bd ~ ~ bd ~ ~ bd ~] [bd ~ ~ ~ ~ bd ~ ~]>").gain(.95), s("~ ~ sd ~").gain(.6).room(.2), s("hh(3,8)").fast(2).gain("[.35 .2 .28]*2"), s("~ ~ ~ [hh hh hh]").gain(.25))',
    bass: 'note("<[a1 ~ ~ e2 ~ g1 ~ ~] [f1 ~ ~ c2 ~ ab1 ~ a1]>").s("sine").penv(12).pdecay(.06).distort(.5).decay(.4).sustain(.4).gain(.6)',
    synth: 'note("<[e4 ~ ~ c4 ~ ~ b3 ~] [a3 ~ ~ c4 ~ ~ e4 f4]>").s("triangle").decay(.25).sustain(0).delay(.35).room(.4).gain(.35)',
  },
  acid: {
    feel: 'squelching resonant 16th-note line whose filter never stops moving, dry 909-like drums',
    drums: 'stack(s("bd*4").gain(.95), s("[~ hh]*4").gain(.35), s("~ cp ~ cp").gain(.4), s("rim(5,16)").gain(.2))',
    bass: 'note("a1*4").struct("~ x ~ x ~ x ~ x").s("square").lpf(300).decay(.1).sustain(0).gain(.5)',
    synth: 'note("<[a2 a2 a3 a2 c3 a2 g2 a2 a2 e3 a2 a3 a2 c3 d3 eb3] [a2 a2 a3 a2 c3 a2 g2 a2 e3 e2 a2 a3 bb2 a2 g2 a2]>").s("sawtooth").lpf(sine.range(300,2400).slow(8)).lpq(16).lpenv(3).decay(.1).sustain(.1).distort(.6).gain(.4)',
  },
  goa: {
    feel: 'endless spiralling 16th arpeggio in phrygian, galloping K-B-B-B bass',
    drums: 'stack(s("bd*4").gain(.95), s("[~ oh]*4").gain(.3), s("hh*16").gain(.14), s("~ cp ~ cp").gain(.3))',
    bass: 'note("[~ a1 a1 a1]*4").s("sawtooth").lpf(600).lpq(4).decay(.08).sustain(0).gain(.6)',
    synth: 'note("<[a3 bb3 e4 a4 g4 e4 d4 bb3]*2 [a3 c4 e4 bb4 a4 f4 e4 c4]*2>").s("sawtooth").lpf(sine.range(600,4000).slow(16)).lpq(9).decay(.1).sustain(0).delay(.5).gain(.32)',
  },
  twilight: {
    feel: 'short clipped minor chords, shuffling drums, warm and nocturnal',
    drums: 'stack(s("bd ~ ~ bd ~ ~ bd ~").gain(.9), s("~ sd ~ sd").gain(.45).room(.25), s("[hh ~ hh]*4").gain(.24), s("~ ~ ~ rim ~ ~ rim ~").gain(.25))',
    bass: 'note("<a1 f1 c2 g1>").struct("x ~ ~ x ~ x ~ ~").s("triangle").lpf(500).decay(.3).sustain(.3).gain(.6)',
    synth: 'note("<[a3,c4,e4,g4] [f3,a3,c4,e4] [c4,e4,g4,b4] [g3,b3,d4,f4]>").struct("~ x ~ ~ x ~ x ~").s("supersaw").lpf(1800).decay(.12).sustain(0).delay(.4).room(.5).gain(.3)',
  },
  jungle: {
    feel: 'chopped fast breakbeats, ghost snares, deep dub sub, jazzy ninth chords',
    drums: 'stack(s("<[bd ~ bd ~ ~ ~ bd ~ ~ ~ bd ~ ~ bd ~ ~] [bd ~ bd ~ ~ ~ ~ ~ ~ bd bd ~ ~ ~ ~ ~]>").gain(.9), s("~ ~ ~ ~ sd ~ ~ sd ~ sd ~ ~ sd ~ ~ sd").gain("[.5 .5 .5 .22 .5 .2 .5 .25]*2"), s("hh*8").gain("[.3 .2]*4")).sometimesBy(.15, x => x.ply(2))',
    bass: 'note("<[a1 ~ ~ ~ ~ ~ e1 ~] [g1 ~ ~ a1 ~ ~ ~ ~]>").s("sine").distort(.3).decay(.6).sustain(.5).gain(.65)',
    synth: 'note("<[a3,c4,e4,b4] [d3,f3,c4,e4]>").struct("x ~ ~ ~ ~ x ~ ~").s("triangle").fm(1).attack(.01).decay(.4).sustain(0).room(.6).gain(.35)',
  },
  hyper: {
    feel: 'overexcited bright supersaw hooks, doubled kicks, sudden ratchets',
    drums: 'stack(s("<[bd bd bd bd]@3 [bd bd [bd bd] [bd bd bd bd]]>").gain(.95), s("~ cp ~ cp").gain(.5), s("[~ oh]*4").gain(.3), s("hh*16").gain(.18))',
    bass: 'note("<a1 f1 c2 g1>").struct("~ x x x ~ x x x").s("sawtooth").lpf(900).distort(.5).decay(.12).sustain(.2).gain(.55)',
    synth: 'note("<[e4 b4 a4 ~ e4 c5 b4 ~] [f4 c5 a4 ~ g4 e5 d5 b4]>").s("supersaw").lpf(5000).decay(.15).sustain(.1).delay(.25).gain(.34)',
  },
};

const FILE = join(import.meta.dir ?? '.', '../riffs.json');
function extra(): Record<string, Riff> {
  try { return existsSync(FILE) ? JSON.parse(readFileSync(FILE, 'utf8')) : {}; } catch { console.warn('riffs.json を読めないので使いません'); return {}; }
}
export const RIFFS_FILE = FILE;
export const RIFFS: Record<GenreName, Riff> = { ...BUILT_IN, ...extra() };
export const GENRES = Object.keys(RIFFS);
