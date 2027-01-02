// つまみの自動操作。「何小節目から、どう動かすか」だけを持ち、値は現在位置から計算する。
// ステージ・操作画面・サーバーが同じ計算をするので、音とも画面ともずれない。
export const PARAMS = ['filter', 'crush', 'space', 'kaleido', 'glitch', 'tile', 'trail', 'image', 'city'] as const;
/** 出しっぱなしにする「濃さ」。「すべて戻す」では消さない */
export const STAYS: readonly Param[] = ['image', 'city'];
/** 映像の効果の担当（AI）が動かせるもの */
export const PICTURE_PARAMS = ['kaleido', 'glitch', 'tile', 'trail', 'image'] as const satisfies readonly Param[];
export type Param = (typeof PARAMS)[number];
/** [先頭からの小節数, 値]。間は直線でつなぐ */
export type Point = [bar: number, value: number];
export interface MoveSpec { param: Param; points: Point[]; loop?: boolean }
export interface Move extends MoveSpec { id: string; start: number; by: string; cue?: string }

export interface Gesture { label: string; /** 終わりを区切りに合わせる */ intoBoundary?: boolean; moves: MoveSpec[] }
export const GESTURES = {
  build: { label: '溜める', intoBoundary: true, moves: [
    { param: 'filter', points: [[0, 0], [4, 0.75]] }, { param: 'space', points: [[0, 0], [4, 0.7]] }, { param: 'glitch', points: [[2, 0], [4, 0.45]] }] },
  submerge: { label: '沈めて開く', intoBoundary: true, moves: [{ param: 'filter', points: [[0, 0], [0.5, -0.75], [4, 0]] }] },
  crunch: { label: '粗く砕く', intoBoundary: true, moves: [{ param: 'crush', points: [[0, 0], [2, 0.8]] }, { param: 'glitch', points: [[0, 0], [2, 0.7]] }] },
  echo: { label: '響かせる', intoBoundary: true, moves: [{ param: 'space', points: [[0, 0], [1, 0.9], [2, 0.9]] }] },
  bloom: { label: '万華鏡を咲かせる', moves: [{ param: 'kaleido', points: [[0, 0], [2, 0.7], [6, 0.4], [8, 0]] }] },
  stutter: { label: '映像を刻む', moves: [{ param: 'glitch', points: [[0, 0.7], [0.25, 0], [0.5, 0.7], [0.75, 0], [1, 0.7], [1.25, 0], [1.5, 0.9], [2, 0]] }] },
  grid: { label: '画面を敷き詰める', moves: [{ param: 'tile', points: [[0, 0.5], [1, 0.5], [1.01, 1], [2, 1], [2.01, 0]] }] },
  ghost: { label: '残像を引く', moves: [{ param: 'trail', points: [[0, 0], [1, 0.85], [3, 0.85], [4, 0]] }] },
  flash: { label: '画像を一瞬出す', moves: [{ param: 'image', points: [[0, 1], [1, 1], [1.5, 0]] }] },
  reveal: { label: '画像を浮かべる', moves: [{ param: 'image', points: [[0, 0], [2, 1], [6, 1], [8, 0]] }] },
  drift: { label: 'ゆっくり揺らし続ける', moves: [
    { param: 'kaleido', points: [[0, 0], [8, 0.6], [16, 0]], loop: true }, { param: 'filter', points: [[0, 0], [6, -0.35], [12, 0]], loop: true }] },
} satisfies Record<string, Gesture>;
export type GestureName = keyof typeof GESTURES;
export const GESTURE_NAMES = Object.keys(GESTURES) as GestureName[];

export const lengthOf = (m: Pick<MoveSpec, 'points'>) => m.points.at(-1)![0];
export const isOver = (m: Move, bar: number) => !m.loop && bar >= m.start + lengthOf(m);

export function valueAt(m: Move, bar: number): number | undefined {
  let t = bar - m.start;
  if (t < 0 || isOver(m, bar)) return undefined;
  if (m.loop) t %= lengthOf(m);
  return interpolate(m.points, t);
}
/** 点の間は直線、両端の外はその値のまま */
export function interpolate(points: Point[], t: number): number {
  const i = points.findIndex(([b]) => b > t);
  if (i === 0) return points[0]![1];
  if (i < 0) return points.at(-1)![1];
  const [b0, v0] = points[i - 1]!, [b1, v1] = points[i]!;
  return v0 + ((v1 - v0) * (t - b0)) / (b1 - b0);
}

/** 手で決めた値に、動作中の自動操作を重ねる。終わると手の値へ戻るので、効果がかかったままにならない */
export function macrosAt(base: Record<Param, number>, moves: Move[], bar: number): Record<Param, number> {
  const out = { ...base };
  for (const m of moves) { const v = valueAt(m, bar); if (v !== undefined) out[m.param] = v; }
  return out;
}

/** 拍ごとに刻む動きは、数小節でも点が多くなる */
export const MAX_KNOTS = 64;
export function cleanPoints(raw: any, min: number): Point[] {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_KNOTS) throw new Error(`points は2〜${MAX_KNOTS}個にしてください`);
  const points = raw.map((p: any): Point => {
    const bar = Number(p?.[0]), v = Number(p?.[1]);
    if (!Number.isFinite(bar) || !Number.isFinite(v) || bar < 0 || bar > 64) throw new Error('points は [小節(0〜64), 値] で書いてください');
    return [bar, Math.min(1, Math.max(min, v))];
  });
  for (let i = 1; i < points.length; i++) if (points[i]![0] <= points[i - 1]![0]) throw new Error('points の小節は増える順に書いてください');
  return points;
}

/** 外部や AI から来た動きを、必ず演奏できる形に直す。直せなければ例外 */
export function cleanMove(raw: any): MoveSpec {
  if (!PARAMS.includes(raw?.param)) throw new Error(`知らないつまみです: ${String(raw?.param)}`);
  const points = cleanPoints(raw.points, raw.param === 'filter' ? -1 : 0);
  if (raw.loop && lengthOf({ points }) < 0.5) throw new Error('繰り返しは半小節以上にしてください');
  return { param: raw.param, points, ...(raw.loop ? { loop: true } : {}) };
}
