// 2台のデッキのつなぎ。1マスずつ「どちらを鳴らすか」を書いた文字列だけを持ち、鳴らすかどうかは位置から計算する。
// ステージとサーバーが同じ計算をするので、切り替わる瞬間がずれない。
import { cleanPoints, interpolate, type Point } from './automation';

export const DECKS = ['A', 'B'] as const;
export type DeckId = (typeof DECKS)[number];
export const EQ = ['low', 'high', 'vol'] as const;
export type Eq = Record<(typeof EQ)[number], number>;
export const flatEq = (): Eq => ({ low: 1, high: 1, vol: 1 });
export interface EqMove { deck: DeckId; param: keyof Eq; points: Point[] }

/** つなぎは8小節を64マスに刻む。マスは A・B・+（両方） */
export const SWAP_BARS = 8;
export const CELLS = 64;
export interface Swap { id: string; start: number; from: DeckId; to: DeckId; cells: string; eq: EqMove[]; by: string; cue?: string }

export const other = (d: DeckId): DeckId => (d === 'A' ? 'B' : 'A');
export const swapEnd = (s: Swap) => s.start + SWAP_BARS;
const PER_BAR = CELLS / SWAP_BARS;

export const cellAt = (s: Swap, bar: number) => Math.floor((bar - s.start) * PER_BAR + 1e-6);

/** その瞬間に始まる音を、このデッキで鳴らすか */
export function deckOn(deck: DeckId, live: DeckId, swap: Swap | undefined, bar: number): boolean {
  if (!swap || bar < swap.start) return deck === live;
  if (bar >= swapEnd(swap)) return deck === swap.to;
  const c = swap.cells[cellAt(swap, bar)];
  return c === '+' || c === deck;
}

/** 鳴り始めた音を切る位置。切り返しの後ろへ音が伸びて濁らないようにする */
export function offAt(deck: DeckId, swap: Swap | undefined, bar: number, until: number): number {
  if (!swap || until <= swap.start || bar >= swapEnd(swap)) return until;
  for (let i = Math.max(0, cellAt(swap, bar) + 1); i <= CELLS; i++) {
    const at = swap.start + i / PER_BAR;
    if (at >= until) return until;
    if (at > bar && !deckOn(deck, swap.from, swap, at)) return at;
  }
  return until;
}

export function eqAt(base: Eq, deck: DeckId, swap: Swap | undefined, bar: number): Eq {
  const out = { ...base };
  if (swap && bar >= swap.start && bar < swapEnd(swap)) {
    for (const m of swap.eq) if (m.deck === deck) out[m.param] *= interpolate(m.points, bar - swap.start);
  }
  return out;
}

export const STYLES = {
  chop: { label: '刻んで切り返す' },
  blend: { label: '重ねてなめらかに' },
  drop: { label: '最後に落とす' },
} as const;
export type Style = keyof typeof STYLES;
export const STYLE_NAMES = Object.keys(STYLES) as Style[];

/** AI を呼ばない定型のつなぎ */
export function styled(style: Style, from: DeckId, to: DeckId): Pick<Swap, 'cells' | 'eq'> {
  const f = from, t = to;
  if (style === 'chop') {
    return { cells: [f.repeat(8), t.repeat(8), f.repeat(8), t.repeat(8), f.repeat(4) + t.repeat(4), (f + f + t + t).repeat(2), (f + t).repeat(4), t.repeat(8)].join(''), eq: [] };
  }
  if (style === 'drop') {
    return { cells: f.repeat(52) + (f + t).repeat(4) + t.repeat(4), eq: [{ deck: f, param: 'low', points: [[0, 1], [4, 1], [6, 0]] }] };
  }
  return { cells: '+'.repeat(56) + t.repeat(8), eq: [ // 低音は同時に鳴らさず、半分で入れ替える
    { deck: t, param: 'low', points: [[0, 0], [3.99, 0], [4, 1]] }, { deck: f, param: 'low', points: [[0, 1], [3.99, 1], [4, 0]] },
    { deck: t, param: 'vol', points: [[0, 0.3], [3, 1]] }, { deck: f, param: 'vol', points: [[4, 1], [7, 0.2]] }] };
}

/** 外や AI から来た並びを64マスに直す。直せなければ例外 */
export function cleanCells(raw: unknown, to: DeckId): string {
  const rows = (Array.isArray(raw) ? raw : [raw]).map((r) => String(r).toUpperCase().replace(/[\s|,]/g, ''));
  let cells = rows.length === 8 && rows.every((r) => [1, 2, 4, 8].includes(r.length)) ? rows.map(stretch(8)).join('') : rows.join('');
  if (!/^[AB+]+$/.test(cells) || CELLS % cells.length) throw new Error('切り返しは A・B・+ を64マス（または32・16・8マス）で書いてください');
  cells = stretch(CELLS)(cells);
  if (!cells.includes(to)) throw new Error('次のデッキが一度も鳴りません');
  return cells.slice(0, -1) + to;
}
const stretch = (n: number) => (r: string) => [...r].map((c) => c.repeat(n / r.length)).join('');

export function cleanEqMove(raw: any): EqMove {
  if (!DECKS.includes(raw?.deck) || !EQ.includes(raw?.param)) throw new Error('デッキか EQ の名前が違います');
  return { deck: raw.deck, param: raw.param, points: cleanPoints(raw.points, 0) };
}
