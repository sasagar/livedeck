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
const MULTIPLIERS = new Set(['fast', 'ply', 'segment', 'irand']);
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
  const pattern = (text: string, offset: number) => {
    if (/\d[eE]\d/.test(text)) throw new Error('指数表記は使えません');
    for (const m of text.matchAll(/(?:[*!]|\.\.)\s*(\d*\.?\d+)/g)) multiply(Number(m[1]));
    for (const m of text.matchAll(/[*!]\s*[<[{]([^>\]}]*)/g)) multiply(Math.max(1, ...(m[1]!.match(/\d+/g) ?? []).map(Number)));
    for (const m of text.matchAll(/\(([^)]*)\)/g)) {
      if ((m[1]!.match(/\d+/g) ?? []).some((d) => Number(d) > 64)) throw new Error('ユークリッドは64まで');
    }
    for (const m of text.matchAll(/[%@]\s*(\d+)/g)) if (Number(m[1]) > 64) throw new Error('% と @ は64まで');
    return miniAt(text, offset); // offset はコード中の発音位置を光らせるため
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
          return fn(...args);
        }
        if (callee.type !== 'MemberExpression' || callee.computed) break;
        const name: string = callee.property.name;
        if (!METHODS.has(name)) throw new Error(`使えないメソッドです: .${name}`);
        if (MULTIPLIERS.has(name)) {
          const raw = src.slice(node.arguments[0]?.start ?? 0, node.arguments[0]?.end ?? 0);
          multiply(Math.max(1, ...(raw.match(/\d*\.?\d+/g) ?? []).map(Number)));
        }
        if (name.startsWith('euclid') && args.some((a: any) => typeof a === 'number' && Math.abs(a) > 64)) throw new Error('ユークリッドは64まで');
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

/** GPU を固めやすい書き方を、コンパイル前に弾く */
export function checkVisual(code: string): void {
  const src = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  if (src.length > 5000) throw new Error('コードが長すぎます（5000文字まで）');
  if (!/vec3\s+scene\s*\(\s*vec2\s+\w+\s*\)/.test(src)) throw new Error('vec3 scene(vec2 uv) を定義してください');
  if (/\b(while|do)\b/.test(src)) throw new Error('while は使えません');
  if (/#/.test(src)) throw new Error('プリプロセッサは使えません');
  if (/\buniform\b|\bvoid\s+main\b/.test(src)) throw new Error('uniform と main は用意済みです');
  let total = 1;
  const loops = src.match(/\bfor\b/g)?.length ?? 0;
  const bounded = [...src.matchAll(/\bfor\s*\(\s*(?:int|float)\s+(\w+)\s*=\s*[\d.]+\s*;\s*(\w+)\s*<=?\s*(\d+)\.?\d*\s*;\s*(?:(\w+)\s*(?:\+\+|\+=\s*1(?:\.0*)?)|\+\+\s*(\w+))\s*\)/g)]
    .filter((m) => m[1] === m[2] && m[1] === (m[4] ?? m[5]));
  if (bounded.length !== loops) throw new Error('for は for(int i=0;i<定数;i++) の形だけ使えます');
  for (const m of bounded) {
    total *= Math.max(1, Number(m[3]));
    // ループ変数をどこかで書き換えると止まらなくなりうる
    const writes = src.match(new RegExp(`\\b${m[1]}\\s*(?:[-+*/]?=(?!=)|\\+\\+|--)|(?:\\+\\+|--)\\s*${m[1]}\\b`, 'g'))?.length ?? 0;
    const heads = bounded.filter((b) => b[1] === m[1]).length;
    if (writes > heads * 2) throw new Error(`ループ変数 ${m[1]} は書き換えられません`);
  }
  if (total > 512) throw new Error('ループが重すぎます（掛け合わせて512まで）');
}
