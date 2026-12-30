import type { GestureName, Move, MoveSpec, Param } from './automation';
import type { Ending } from './ending';

export const PARTS = ['drums', 'bass', 'synth'] as const;
export type Part = (typeof PARTS)[number];
export type Slot = Part | 'visual';

export const IMAGE_SLOTS = 8;
/** on が false の画像は、映像コードから参照されても表示しない */
export interface ImageAsset { id: string; slot: number; name: string; on: boolean }
export const LAYER_MODES = ['center', 'full', 'tile', 'mask'] as const;
export interface Layer { mode: (typeof LAYER_MODES)[number]; /** 何小節ごとに次の画像へ替えるか */ every: number }
export const LAYER_EVERY = [0.25, 0.5, 1, 2, 4, 8] as const;

export type Macros = Record<Param, number>;
export interface Track { code: string; by: string; mute: boolean }
export interface Change { id: string; slot: Slot; code: string; bar: number; by: string; cue?: string }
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
  parts: Record<Part, Track>; visual: Track; macros: Macros; moves: Move[]; ending?: Ending;
  images: ImageAsset[]; layer: Layer;
  queue: Change[]; inbox: InboxItem[]; log: LogLine[];
  crew: Record<string, { model: string; busy: boolean; ms: number; turns: number }>;
}

export type Command =
  | { type: 'direct'; text: string; target?: Slot }
  | { type: 'code'; slot: Slot; code: string }
  | { type: 'mix'; mute?: Partial<Record<Slot, boolean>>; macros?: Partial<Macros> }
  | { type: 'automate'; gesture?: GestureName; moves?: MoveSpec[] }
  | { type: 'release'; params?: Param[] }
  | { type: 'layer'; mode?: Layer['mode']; every?: number; show?: number[]; opacity?: number }
  | { type: 'image'; slot: number; name?: string; on?: boolean; remove?: boolean }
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
  | { type: 'check'; id: string; code: string }
  | { type: 'replaced' };
/** サーバーだけが再起動したとき、鳴っている内容をステージから返すためのもの */
export interface Resume { bpm: number; quantum: number; showCode: boolean; intake: Settings['intake']; bar: number; codes: Record<Slot, string>; mute: Record<Slot, boolean>; macros: Macros; moves: Move[]; ending?: Ending; layer: Layer; now?: Cue }
export type FromStage =
  | { type: 'hello'; resume?: Resume }
  | { type: 'bar'; bar: number }
  | { type: 'checked'; id: string; error?: string }
  | { type: 'problem'; text: string };
