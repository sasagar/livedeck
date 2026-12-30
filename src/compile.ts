// Strudel のコードを eval せずに Pattern へ変換する。
// 指示は外部からも届くので、ここで許可した名前と構文以外は実行されない。
import * as strudel from '@strudel/core';
import { m as miniAt } from '@strudel/mini';
import { parseExpressionAt, type Node } from 'acorn';

const lib = strudel as unknown as Record<string, any>;

export const SOUNDS = ['bd', 'sd', 'cp', 'hh', 'oh', 'rim', 'perc', 'sine', 'sawtooth', 'square', 'triangle', 'supersaw', 'white', 'pink', 'brown'];
const ROOTS = new Set('s sound note n freq stack cat slowcat fastcat seq silence sine cosine saw square tri rand perlin irand'.split(' '));
const METHODS = new Set((
  's sound note n freq gain velocity pan stack ' +
  'lpf cutoff hpf bpf lpq hpq lpenv lpa lpd lps lpr hpenv ftype vowel ' +
  'attack decay sustain release adsr clip legato penv pdecay pattack fm fmh fmi detune spread unison vib vibmod noise ' +
  'distort shape crush coarse delay delaytime delayfeedback room size roomsize phaser phaserdepth tremolosync tremolodepth ' +
  'fast slow early late rev palindrome iter ply segment euclid euclidRot struct mask swingBy swing ' +
  'every sometimes sometimesBy often rarely degradeBy degrade firstOf lastOf off superimpose jux when whenmod chunk ' +
  'range rangex add sub mul div floor round'
).split(' '));
/** 引数の回数だけイベントが増えるもの */
const MULTIPLIERS = new Set(['fast', 'ply', 'segment', 'slow']);
/** 引数の数だけ内部で繰り返すもの */
const COUNTS = new Set(['iter', 'every', 'firstOf', 'lastOf', 'chunk', 'euclid', 'euclidRot', 'swingBy', 'swing', 'irand']);
/** 元の音に写しを重ねるもの */
const COPIES = new Set(['off', 'superimpose', 'jux']);
const NUMBER = /\d*\.?\d+/g;
const LIMITS: Record<string, number> = { gain: 1, velocity: 1, shape: 0.8, delay: 0.8, delayfeedback: 0.8, room: 1, roomsize: 8, resonance: 25, hresonance: 25 };
const MAX_DENSITY = 2048;
const MAX_HAPS_PER_BAR = 128;

export function compileMusic(code: string): any {
  const src = code.trim().replace(/;$/, '');
  if (!src) throw new Error('コードが空です');
  if (src.length > 1200) throw new Error('コードが長すぎます（1200文字まで）');
  const ast = parseExpressionAt(src, 0, { ecmaVersion: 2022 }) as any;
  const rest = src.slice(ast.end).replace(/\/\/.*$/gm, '').trim();
  if (rest) throw new Error(`式は1つだけ書けます: ${rest.slice(0, 40)}`);

  let density = 1;
  const multiply = (n: number) => {
    if (n > 1) density *= n;
    if (!(density <= MAX_DENSITY)) throw new Error('音が細かすぎます');
  };
  // 速くする・遅くする倍率。0.001 で割るのも 1000 倍と同じに数える
  const speed = (n: number, inverse = false) => {
    const by = Math.abs(inverse ? 1 / n : n);
    if (!Number.isFinite(by)) throw new Error('倍率が正しくありません');
    multiply(by);
  };
  let copies = 1;
  const copy = (n: number) => { if ((copies *= n) > 256) throw new Error('重ねすぎです'); };
  const pattern = (text: string, offset: number) => {
    if (/\d\.?[eE][-+]?\d/.test(text)) throw new Error('指数表記は使えません');
    for (const m of text.matchAll(/\/\s*(-?\d*\.?\d+)/g)) speed(Number(m[1]), true);
    // 倍率が <> や [] や {} のときは入れ子もあるので、以降の数字をすべて候補とみなす
    for (const m of text.matchAll(/([*!/%])\s*[<[{(]/g)) {
      const all = (text.slice(m.index).match(NUMBER) ?? []).map(Number);
      if (m[1] === '/') speed(Math.min(1, ...all), true); else speed(Math.max(1, ...all));
    }
    for (const m of text.matchAll(/(-?\d+)\s*\.\.\s*(-?\d+)/g)) multiply(Math.abs(Number(m[2]) - Number(m[1])) + 1);
    if (/\.\.\s*[^\s\d-]/.test(text)) throw new Error('.. は数字どうしで使ってください');
    for (const m of text.matchAll(/[*!]\s*(-?\d*\.?\d+)/g)) speed(Number(m[1]));
    for (const m of text.matchAll(/\(([^)]*)\)/g)) {
      if ((m[1]!.match(/\d+/g) ?? []).some((d) => Number(d) > 64)) throw new Error('ユークリッドは64まで');
    }
    for (const m of text.matchAll(/[%@]\s*(\d+)/g)) if (Number(m[1]) > 64) throw new Error('% と @ は64まで');
    return miniAt(text, offset); // offset はコード中の発音位置を光らせるため
  };

  /** 回数や倍率は、書かれた文字ではなく計算後の値で確かめる */
  const limit = (name: string, nodes: any[], args: any[]) => {
    args.forEach((arg, i) => {
      if (typeof arg === 'function') return;
      const node = nodes[i];
      const text = typeof node.value === 'string' ? node.value : node.type === 'TemplateLiteral' ? node.quasis[0].value.cooked : undefined;
      if (typeof arg !== 'number' && text === undefined) {
        throw new Error(`.${name} の値は、数か文字で書いてください`);
      }
      const numbers = typeof arg === 'number' ? [arg] : (text!.match(NUMBER) ?? []).map(Number);
      if (!numbers.length) return;
      if (name === 'slow') speed(Math.min(...numbers.map(Math.abs)), true);
      else if (MULTIPLIERS.has(name)) speed(Math.max(...numbers.map(Math.abs)));
      else if (!numbers.every((n: number) => Math.abs(n) <= 128)) throw new Error(`.${name} は128まで`);
    });
  };

  const run = (node: any, env: Map<string, any>): any => {
    switch ((node as Node).type) {
      case 'Literal':
        if (typeof node.value === 'string') return node.raw[0] === '"' ? pattern(node.value, node.start) : node.value;
        if (typeof node.value === 'number' || typeof node.value === 'boolean') return node.value;
        break;
      case 'TemplateLiteral':
        if (node.expressions.length === 0) return pattern(node.quasis[0].value.cooked, node.start);
        break;
      case 'UnaryExpression':
        if (node.operator === '-' && node.argument.type === 'Literal') return -node.argument.value;
        break;
      case 'BinaryExpression': {
        const [a, b] = [run(node.left, env), run(node.right, env)];
        if (typeof a !== 'number' || typeof b !== 'number') break;
        if (node.operator === '+') return a + b;
        if (node.operator === '-') return a - b;
        if (node.operator === '*') return a * b;
        if (node.operator === '/') return a / b;
        break;
      }
      case 'Identifier':
        if (env.has(node.name)) return env.get(node.name);
        if (ROOTS.has(node.name)) return lib[node.name];
        throw new Error(`使えない名前です: ${node.name}`);
      case 'ArrowFunctionExpression': {
        const p = node.params;
        if (p.length !== 1 || p[0].type !== 'Identifier' || node.body.type === 'BlockStatement') break;
        return (x: any) => run(node.body, new Map(env).set(p[0].name, x));
      }
      case 'CallExpression': {
        const { callee } = node;
        if (callee.type === 'Identifier' && !ROOTS.has(callee.name)) throw new Error(`使えない名前です: ${callee.name}`);
        const args = node.arguments.map((a: any) => run(a, env));
        if (callee.type === 'Identifier' && ROOTS.has(callee.name)) {
          const fn = lib[callee.name];
          if (typeof fn !== 'function') throw new Error(`関数ではありません: ${callee.name}`);
          if (env.size) copy(Math.max(1, args.length)); // x => stack(x, x) は倍々に増えうる
          if (COUNTS.has(callee.name)) limit(callee.name, node.arguments, args);
          return fn(...args);
        }
        if (callee.type !== 'MemberExpression' || callee.computed) break;
        const name: string = callee.property.name;
        if (!METHODS.has(name)) throw new Error(`使えないメソッドです: .${name}`);
        if (MULTIPLIERS.has(name) || COUNTS.has(name)) limit(name, node.arguments, args);
        if (COPIES.has(name)) copy(2);
        const self = run(callee.object, env);
        if (!strudel.isPattern(self) || typeof (self as any)[name] !== 'function') throw new Error(`.${name} は存在しません`);
        return (self as any)[name](...args);
      }
    }
    throw new Error(`使えない書き方です: ${src.slice(node.start, node.end).slice(0, 40)}`);
  };

  const pat = run(ast, new Map());
  if (!strudel.isPattern(pat)) throw new Error('パターンになっていません');

  // 8小節ぶん試しに展開して、音名と密度を確かめる
  for (let bar = 0; bar < 8; bar++) {
    const haps = (pat as any).queryArc(bar, bar + 1);
    if (haps.length > MAX_HAPS_PER_BAR) throw new Error(`音数が多すぎます（1小節 ${haps.length}）`);
    for (const h of haps) {
      if (typeof h.value !== 'object' || h.value === null) throw new Error('s() か note() で音にしてください');
      if (h.value.s !== undefined && !SOUNDS.includes(h.value.s)) throw new Error(`知らない音です: ${h.value.s}`);
      for (const [k, v] of Object.entries(h.value)) if (typeof v === 'number' && !Number.isFinite(v)) throw new Error(`${k} が数値になっていません`);
    }
  }
  return (pat as any).withValue(clampValue);
}

function clampValue(value: any) {
  const out = { ...value };
  for (const [k, max] of Object.entries(LIMITS)) if (typeof out[k] === 'number') out[k] = Math.min(max, Math.max(0, out[k]));
  return out;
}

// 1: 型, 2: 変数, 3: 比べる変数, 4: 上限, 5・6: 増やす変数
const LOOP = /\bfor\s*\(\s*(int|float)\s+(\w+)\s*=\s*[\d.]+\s*;\s*(\w+)\s*<=?\s*(\d+)\.?\d*\s*;\s*(?:(\w+)\s*(?:\+\+|\+=\s*1(?:\.0*)?)|\+\+\s*(\w+))\s*\)/g;

/** 1画素で回せるループの合計。超えたら途中で抜ける */
const MAX_STEPS = 8192;
/** 入れ子でも、本体で変数を書き換えられても必ず終わるよう、全ループ共通の回数制限を付ける。GPU に渡す直前に通す */
export function guardLoops(src: string): string {
  return 'int x_steps=0; ' + src.replace(LOOP, (head) => {
    const [init, cond, step] = head.split(';') as [string, string, string];
    return `${init};${cond} && x_steps++ < ${MAX_STEPS};${step}`;
  });
}

/** 用意済みの関数の、おおよその重さ */
const WEIGHTS = { hash: 1, noise: 5, fbm: 25, palette: 2, rot: 2, img: 10, imgTile: 10 };
/** 計算式は、この文字数を組み込み関数1回分と数える */
const CHARS_PER_UNIT = 20;
const MAX_COST = 10000;
const FUNCTION = /^\s*(?:(?:highp|mediump|lowp)\s+)?\w+(?:\s*\[\s*\d*\s*\])?\s+(\w+)\s*\([^()]*\)\s*$/;

/** ループと関数の呼び出しを掛け合わせた、1画素あたりの重さを確かめる。知らない形は通さない */
function checkCost(src: string) {
  const cost = new Map<string, number>(Object.entries(WEIGHTS));
  // まだ重さの分からない定義の数。宣言だけ先に書く方法を見落としても、ここで止まる
  const ahead = new Map<string, number>();
  for (const m of src.matchAll(/(\w+)\s*\([^()]*\)\s*\{/g)) ahead.set(m[1]!, (ahead.get(m[1]!) ?? 0) + 1);
  let depth = 0, from = 0, name: string | undefined;
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '{' && depth++ === 0) {
      const head = src.slice(from, i);
      name = head.match(FUNCTION)?.[1];
      if (!name && !/^\s*struct\s+\w+\s*$/.test(head)) throw new Error(`関数の書き方を読み取れません: ${head.trim().slice(0, 40)}`);
      from = i;
    } else if (src[i] === '}') {
      if (--depth < 0) throw new Error('} が多すぎます');
      if (depth) continue;
      if (name) {
        ahead.set(name, (ahead.get(name) ?? 0) - 1);
        const c = bodyCost(src.slice(from, i + 1), cost, ahead);
        if (!(c <= MAX_COST)) throw new Error(`${name} が重すぎます（ループと関数の呼び出しを減らしてください）`);
        cost.set(name, Math.max(c, cost.get(name) ?? 0));
      }
      from = i + 1;
    } else if (src[i] === ';' && depth === 0) {
      // 後ろで定義する関数は重さが分からない
      const line = src.slice(from, i);
      if (/^[^=]*\(/.test(line) || /^[^=]*\[(?!\s*\d*\s*\])/.test(line)) throw new Error('関数は、使う前に中身ごと書いてください');
      from = i + 1;
    }
  }
  if (depth || src.slice(from).trim()) throw new Error('コードが途中で終わっています');
}

function bodyCost(body: string, cost: Map<string, number>, ahead: Map<string, number>): number {
  let sum = 1, times = 1, pending = 1, last = 0; // pending: 直前の for の回数。続く {} に掛かる
  const outer: number[] = [];
  for (const m of body.matchAll(new RegExp(`(?<loop>${LOOP.source})|(?<call>\\w+)\\s*\\(|[{};]`, 'g'))) {
    const { loop, call } = m.groups!;
    sum += (times * (m.index - last)) / CHARS_PER_UNIT;
    last = m.index;
    if (loop) {
      if (!/^\s*\{/.test(body.slice(m.index + loop.length))) throw new Error('for の本体は { } で囲んでください');
      pending = Number(m[5]) + 1;
      sum += times * pending;
    } else if (call) {
      if ((ahead.get(call) ?? 0) > 0) throw new Error(`${call} は、使う前に中身ごと書いてください`);
      sum += times * (cost.get(call) ?? 1);
    }
    else if (m[0] === '{') { outer.push(times); times *= pending; pending = 1; }
    else if (m[0] === '}') times = outer.pop() ?? 1;
  }
  return sum;
}

/** GPU を固めやすい書き方を、コンパイル前に弾く。必ず戻り値（コメントを除いた、検査済みのコード）を使うこと */
export function checkVisual(code: string): string {
  if (code.includes('\\')) throw new Error('\\ は使えません');
  const src = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g, ' ').trim();
  if (/\/\*|\*\//.test(src)) throw new Error('コメントが閉じていません');
  if (src.length > 5000) throw new Error('コードが長すぎます（5000文字まで）');
  if (!/vec3\s+scene\s*\(\s*vec2\s+\w+\s*\)/.test(src)) throw new Error('vec3 scene(vec2 uv) を定義してください');
  if (/\b(while|do)\b/.test(src)) throw new Error('while は使えません');
  if (/#/.test(src)) throw new Error('プリプロセッサは使えません');
  if (/\buniform\b|\bvoid\s+main\b/.test(src)) throw new Error('uniform と main は用意済みです');
  if (/\bx_/.test(src)) throw new Error('x_ で始まる名前は使えません');
  // 大きな配列や入れ子の struct は、短いコードでも丸ごとのコピーが重い
  if (/\[(?!\s*[0-4]\s*\])/.test(src) || /\]\s*\[[^\]]*\]\s*\[/.test(src)) throw new Error('[ ] の中は 0〜4 の数字だけ使えます（配列は使わず、計算で書いてください）');
  const structs = [...src.matchAll(/\bstruct\b([^}]*)/g)];
  if (structs.length > 1 || structs.some((m) => m[1]!.length > 200)) throw new Error('struct は小さいものを1つだけ使えます');
  // ループ変数を、関数の中から書き換える書き方
  if (/\b(?:in)?out\b[^,)]*\b(?:int|float)\b/.test(src)) throw new Error('数値の out 引数は使えません');
  if (/\b(?:modf|frexp)\b/.test(src)) throw new Error('modf と frexp は使えません（fract と floor を使ってください）');
  let total = 1;
  const loops = src.match(/\bfor\b/g)?.length ?? 0;
  const bounded = [...src.matchAll(LOOP)]
    .filter((m) => m[2] === m[3] && m[2] === (m[5] ?? m[6]));
  if (bounded.length !== loops) throw new Error('for は for(int i=0;i<定数;i++) の形だけ使えます');
  for (const m of bounded) {
    total *= Math.max(1, Number(m[4]));
    // 止まらなくなるのは guardLoops が防ぐ。ここは分かりやすい誤りを先に知らせるため
    const writes = src.match(new RegExp(`\\b${m[2]}[\\s)]*(?:(?:[-+*/%&|^]|<<|>>)?=(?!=)|\\+\\+|--)|(?:\\+\\+|--)[\\s(]*${m[2]}\\b`, 'g'))?.length ?? 0;
    const heads = bounded.filter((b) => b[2] === m[2]).length;
    if (writes > heads * 2) throw new Error(`ループ変数 ${m[2]} は書き換えられません`);
  }
  if (total > 512) throw new Error('ループが重すぎます（掛け合わせて512まで）');
  checkCost(src);
  return src;
}
