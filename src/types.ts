import type { GestureName, Move, MoveSpec, Param } from './automation';
import type { DeckId, Eq, Style, Swap } from './decks';
import type { Ending } from './ending';
import type { GenreName } from './riffs';

export const PARTS = ['drums', 'bass', 'synth', 'voice'] as const;
export type Part = (typeof PARTS)[number];
/** 映像は2人で書いて重ねる。visual が面（フラグメントシェーダー）、points が点と線（頂点シェーダー） */
export const SCREENS = ['visual', 'points'] as const;
export type Screen = (typeof SCREENS)[number];
export type Slot = Part | Screen;
export const SLOTS = [...PARTS, ...SCREENS] as const;
export const isPart = (s: Slot): s is Part => (PARTS as readonly string[]).includes(s);
export interface Deck { genre: string; status: 'ready' | 'writing'; parts: Record<Part, Track>; eq: Eq }

export const IMAGE_SLOTS = 8;
/** on が false の画像は、映像コードから参照されても表示しない */
export interface ImageAsset { id: string; slot: number; name: string; on: boolean }
export const LAYER_MODES = ['center', 'full', 'tile', 'mask'] as const;
export interface Layer { mode: (typeof LAYER_MODES)[number]; /** 何小節ごとに次の画像へ替えるか */ every: number }
export const LAYER_EVERY = [0.25, 0.5, 1, 2, 4, 8] as const;

/** 街のデータ。id はファイル名、name はデータの中に書かれた地名 */
export interface Area { id: string; name: string }
/** bar は街が入れ替わる小節。過ぎていれば、もう着いている */
export interface CityAt { area: string; bar: number }

export type Macros = Record<Param, number>;
export interface Track { code: string; by: string; mute: boolean }
export interface Change { id: string; slot: Slot; code: string; bar: number; by: string; cue?: string; /** 音の担当だけ */ deck?: DeckId }
/** 自動進行が出した指示の by。人の指示があると取り下げられる */
export const AUTO = '自動';
/** 操作画面から直接来た指示の by。MCP と HTTP の名前には必ず接頭辞が付くので、かぶらない */
export const OPERATOR = '操作';
/** 1つの指示が、考える → 予約 → 反映 と進む様子。画面の「いま」「つぎ」はこれを出す */
export interface Cue {
  id: string; by: string; text: string; /** 客席に出す短い言葉。指揮者が決めるまで空 */ caption: string;
  /** 反映される小節。決まるまでは無い */ bar?: number;
  slots: Partial<Record<Slot, 'writing' | 'ready' | 'failed'>>;
}
export interface InboxItem { id: string; by: string; summary: string; command: Command }
export interface LogLine { at: number; bar: number; who: string; text: string; kind: 'say' | 'ok' | 'error' | 'info' }
export interface Settings {
  bpm: number; playing: boolean; quantum: number; auto: boolean; autoFx: boolean;
  intake: 'open' | 'approve'; showCode: boolean; blackout: boolean;
}
export interface State extends Settings {
  bar: number; stage: boolean; now?: Cue; next: Cue[];
  /** 自動進行が次に動く小節 */ autoAt?: number;
  decks: Record<DeckId, Deck>; /** 客席に出ているデッキ */ live: DeckId; swap?: Swap;
  /** 指示を受けるデッキ。つなぎが始まると次の曲へ移る */ focus: DeckId;
  /** decks[focus].parts と同じもの */ parts: Record<Part, Track>;
  /** リフ集にあるジャンル */ genres: string[];
  visual: Track; points: Track; macros: Macros; moves: Move[]; ending?: Ending;
  images: ImageAsset[]; layer: Layer;
  /** 手元にデータがある街 */ areas: Area[]; /** データが1つも無ければ無い */ city?: CityAt;
  queue: Change[]; inbox: InboxItem[]; log: LogLine[];
  crew: Record<string, { model: string; busy: boolean; ms: number; turns: number }>;
}

export type Command =
  | { type: 'direct'; text: string; target?: Slot }
  | { type: 'code'; slot: Slot; code: string; deck?: DeckId }
  | { type: 'next'; genre?: GenreName; text?: string; /** false なら書くだけで、つながない */ go?: boolean }
  | { type: 'swap'; style?: Style; cells?: string | string[] }
  | { type: 'eq'; deck: DeckId; low?: number; high?: number; vol?: number }
  | { type: 'mix'; mute?: Partial<Record<Slot, boolean>>; macros?: Partial<Macros> }
  | { type: 'automate'; gesture?: GestureName; moves?: MoveSpec[] }
  | { type: 'release'; params?: Param[] }
  | { type: 'layer'; mode?: Layer['mode']; every?: number; show?: number[]; opacity?: number }
  | { type: 'image'; slot: number; name?: string; on?: boolean; remove?: boolean }
  | { type: 'city'; area: string }
  | { type: 'finish'; bars?: number }
  | { type: 'encore' }
  | { type: 'settings'; settings: Partial<Settings> }
  | { type: 'steer'; auto: 'now' | 'hold' }
  | { type: 'cancel'; id: string }
  | { type: 'inbox'; id: string; accept: boolean };

export type ToStage =
  | { type: 'state'; state: State }
  | { type: 'schedule'; change: Change }
  | { type: 'cancel'; id: string }
  | { type: 'check'; id: string; slot: Screen; code: string }
  | { type: 'replaced' };
/** サーバーだけが再起動したとき、鳴っている内容をステージから返すためのもの */
export interface Resume { bpm: number; quantum: number; showCode: boolean; intake: Settings['intake']; bar: number; 
  live: DeckId; swap?: Swap; decks: Record<DeckId, { genre: string; eq: Eq; codes: Record<Part, string>; mute: Record<Part, boolean> }>;
  screens: Record<Screen, { code: string; mute: boolean }>;  macros: Macros; moves: Move[]; ending?: Ending; layer: Layer; city?: CityAt; now?: Cue }
export type FromStage =
  | { type: 'hello'; resume?: Resume }
  | { type: 'bar'; bar: number }
  | { type: 'checked'; id: string; error?: string }
  | { type: 'problem'; text: string };
