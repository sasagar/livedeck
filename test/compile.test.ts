import { expect, test } from 'bun:test';
import { checkVisual, compileMusic } from '../src/compile';
import { DEFAULT_PARTS, DEFAULT_VISUAL } from '../src/defaults';

test('手本のコードはすべて通る', () => {
  for (const code of Object.values(DEFAULT_PARTS)) expect(compileMusic(code).queryArc(0, 1).length).toBeGreaterThan(3);
  checkVisual(DEFAULT_VISUAL);
});
test('AI がよく書く形を解釈できる', () => {
  for (const code of [
    'note("a1*8").s("sawtooth").lpf(sine.range(300, 1200).slow(8)).lpq(6).gain(.6)',
    's("bd*4").every(4, x => x.fast(2)).sometimesBy(.3, x => x.gain(.5))',
    'stack(s("bd(3,8)"), s("hh*16").gain("[.2 .4]*8"));',
    'silence',
  ]) compileMusic(code);
});
test('任意コードの実行につながる書き方を拒否する', () => {
  for (const code of [
    'fetch("http://x")', 'globalThis', 's.constructor("return process")()', 's("bd").constructor("x")',
    's("bd")["constructor"]', '(() => { while(true){} })()', 's("bd").onTrigger(x => x)', 'process.exit(1)', 's("bd"); fetch("x")',
    's("bd").every(2, x => x.__proto__)', 's(`${1}`)', 'import("fs")',
  ]) expect(() => compileMusic(code)).toThrow();
});
test('重すぎるパターンは展開する前に拒否する', () => {
  const t = performance.now();
  for (const code of ['s("bd*1000000")', 's("bd*1e9")', 's("[[bd*64]*64]*64")', 's("bd").fast(99999)', 's("bd!99999")', 's("bd").ply(64).ply(64).ply(64)', 's("bd(3,999999)")', 'n("0 .. 99999999").s("sine")', 's("bd*<9999999>")', 's("hh*200")'])
    expect(() => compileMusic(code)).toThrow();
  expect(performance.now() - t).toBeLessThan(1000);
});
test('知らない音とただの数を拒否し、音量は抑える', () => {
  expect(() => compileMusic('s("piano")')).toThrow('知らない音');
  expect(() => compileMusic('sine.range(0,1)')).toThrow();
  expect(compileMusic('s("bd").gain(50)').queryArc(0, 1)[0].value.gain).toBe(1);
});
test('GPU を固めうる GLSL を拒否する', () => {
  const wrap = (b: string) => `vec3 scene(vec2 uv){ vec3 c=vec3(0.); ${b} return c; }`;
  checkVisual(wrap('for(int i=0;i<32;i++){ c+=.01; }'));
  for (const b of ['while(true){}', 'for(;;){}', 'for(int i=0;i<100000;i++){}', 'for(int i=0;i<10;i++){ i=0; }', 'for(int i=0;i<64;i++){for(int j=0;j<64;j++){}}'])
    expect(() => checkVisual(wrap(b))).toThrow();
});
