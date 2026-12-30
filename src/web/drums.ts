// サンプル音源をダウンロードせずに鳴らせる、合成のドラム。会場の回線が切れても音は出る。
import { getAudioContext, registerSound } from '@strudel/webaudio';

let noise: AudioBuffer | undefined;
const noiseSource = (ac: AudioContext) => {
  if (!noise || noise.sampleRate !== ac.sampleRate) {
    noise = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  }
  return new AudioBufferSourceNode(ac, { buffer: noise, loop: true });
};

type Build = (ac: AudioContext, t: number, out: GainNode, start: (n: AudioScheduledSourceNode, len: number) => void) => void;
const decay = (g: GainNode, t: number, level: number, len: number) => {
  g.gain.setValueAtTime(level, t);
  g.gain.exponentialRampToValueAtTime(0.0005, t + len);
};
const burst = (freq: number, type: BiquadFilterType, level: number, len: number, q = 0.8): Build => (ac, t, out, start) => {
  const src = noiseSource(ac), f = new BiquadFilterNode(ac, { type, frequency: freq, Q: q }), g = new GainNode(ac, { gain: 0 });
  src.connect(f).connect(g).connect(out);
  decay(g, t, level, len);
  start(src, len);
};
const tone = (from: number, to: number, drop: number, level: number, len: number, type: OscillatorType = 'sine'): Build => (ac, t, out, start) => {
  const o = new OscillatorNode(ac, { type, frequency: from }), g = new GainNode(ac, { gain: 0 });
  o.frequency.setValueAtTime(from, t);
  o.frequency.exponentialRampToValueAtTime(to, t + drop);
  o.connect(g).connect(out);
  decay(g, t, level, len);
  start(o, len);
};
const clap: Build = (ac, t, out, start) => {
  for (const d of [0, 0.011, 0.023]) burst(1500, 'bandpass', 0.7, 0.03, 1.2)(ac, t + d, out, start);
  burst(1300, 'bandpass', 0.8, 0.18, 1)(ac, t + 0.03, out, start);
};

const KIT: Record<string, Build[]> = {
  bd: [tone(190, 47, 0.07, 0.95, 0.38), tone(900, 60, 0.012, 0.35, 0.03)],
  sd: [tone(240, 170, 0.04, 0.5, 0.14, 'triangle'), burst(2600, 'highpass', 0.5, 0.17)],
  cp: [clap],
  hh: [burst(8500, 'highpass', 0.5, 0.045)],
  oh: [burst(7500, 'highpass', 0.45, 0.28)],
  rim: [tone(1750, 1600, 0.01, 0.5, 0.035, 'triangle'), burst(3500, 'bandpass', 0.4, 0.02)],
  perc: [tone(520, 310, 0.05, 0.55, 0.14)],
};

export function registerDrums() {
  for (const [name, layers] of Object.entries(KIT)) {
    registerSound(name, (t: number, _value: unknown, onended: () => void) => {
      const ac: AudioContext = getAudioContext();
      const node = new GainNode(ac);
      const sources: AudioScheduledSourceNode[] = [];
      let left = 0;
      const start = (src: AudioScheduledSourceNode, len: number, at = t) => {
        left++;
        sources.push(src);
        src.onended = () => { src.disconnect(); if (--left === 0) { node.disconnect(); onended(); } };
        src.start(at);
        src.stop(at + len + 0.06);
      };
      for (const build of layers) build(ac, t, node, start);
      return { node, stop: (end: number) => { for (const s of sources) try { s.stop(end); } catch { /* 停止済み */ } } };
    }, { type: 'synth' });
  }
}
