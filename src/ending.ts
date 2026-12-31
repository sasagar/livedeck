// 終わり方。区切りから上モノ → 低音 → 太鼓の順に抜き、最後の一打を響かせて暗転する。
import type { Macros, Part } from './types';

export interface Ending { start: number; bars: number; by: string }
export const ENDING_BARS = [0, 4, 8, 16] as const;
/** 最後の一打のあと、余韻を待つ小節数 */
export const TAIL = 2;
const LEAVES: Record<Part, number> = { voice: 0.25, synth: 0.5, bass: 0.75, drums: 1 };

export const finalBar = (e: Ending) => e.start + e.bars;

/** その瞬間に始まる音を鳴らすか。最後の小節は頭の一打だけ残す */
export function plays(e: Ending | undefined, part: Part, at: number): boolean {
  if (!e || at < e.start) return true;
  const end = finalBar(e);
  if (at >= end) return at - end < 0.01;
  return at < e.start + e.bars * LEAVES[part];
}

/** 余韻へ向けて響きを深くする */
export function endingMacros(e: Ending | undefined, m: Macros, bar: number): Macros {
  if (!e || bar < e.start) return m;
  const end = finalBar(e);
  if (bar >= end) return { ...m, filter: 0, crush: 0, space: 1 };
  const rise = Math.max(0, 1 - (end - bar) / 2) * 0.6;
  return { ...m, space: Math.max(m.space, e.bars ? rise : 0) };
}

/** 映像と文字の明るさ 1..0 */
export function light(e: Ending | undefined, bar: number): number {
  if (!e) return 1;
  const from = e.start + e.bars * 0.5, to = finalBar(e) + TAIL;
  return Math.min(1, Math.max(0, (to - bar) / (to - from)));
}
