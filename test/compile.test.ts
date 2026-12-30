import { expect, test } from 'bun:test';
import { checkVisual, compileMusic, guardLoops } from '../src/compile';
import { Probe } from '../src/probe';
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

test('倍率や回数は、書き方を変えても計算後の値で拒否する', () => {
  const t = performance.now();
  for (const code of [
    's("bd").fast(1e9)', 's("bd").fast(3000*3000)', 's("bd").slow(0.0000001)', 's("bd").slow(1/9999999)', 's("bd/0.0000001")', 's("bd*<[1] 9999999>")', 's("bd/<1 0.00001>")',
    's("bd").iter(99999999)', 's("bd").every(99999999, x=>x)', 's("bd").every("<9>".add(99999999), x=>x)', 's("bd").chunk(sine, x=>x)', 's("bd").chunk(1e9, x=>x)', 's("bd").fast(sine.range(1,1e9))', 's("bd").slow(0)', 'n("99999999 .. 0").s("sine")',
    `s("bd")${'.superimpose(x=>x)'.repeat(30)}`, `s("bd")${'.every(1, x=>stack(x,x))'.repeat(30)}`,
  ]) expect(() => compileMusic(code), code).toThrow();
  expect(performance.now() - t).toBeLessThan(1000);
  for (const code of ['s("bd").fast("<1 2>")', 's("bd/2").slow(2)', 'note("0 .. 7").s("sine").iter(4)', 's("hh*8").off(1/8, x=>x.gain(.3)).jux(rev)'.replace('jux(rev)', 'jux(x=>x.rev())')]) compileMusic(code);
});
test('GLSL は、検査したコードそのものが返る', () => {
  const scene = (b: string) => `vec3 scene(vec2 uv){ ${b}\n return vec3(0.); }`;
  for (const b of ['// /*\n while(true){} // */', '/* // */ while(true){}', '/* 閉じない', '// \\\n while(true){}', '// x\r while(true){}']) expect(() => checkVisual(scene(b)), b).toThrow();
  expect(checkVisual(scene('// メモ\n /* a */'))).not.toMatch(/メモ|\*/);
});
test('検査が終わらないコードは打ち切られ、次の検査は続けられる', async () => {
  const probe = new Probe(1);
  try {
    const why = (code: string) => probe.check(code).then(() => '', (e: Error) => e.message); // expect().rejects は待つ間に Worker の返事を受け取れない
    expect(await why(`s("[${'bd,'.repeat(100)}bd]*1")`)).toContain('時間切れ');
    (probe as any).limit = 3000;
    await probe.check('s("bd*4")');
    expect(await why('s("piano")')).toContain('知らない音');
  } finally { probe.stop(); }
});

test('ループは、本体で変数を書き換えられても終わるよう回数を数える', () => {
  expect(guardLoops('for(int i=0;i<9;i++){ for (float j=0.; j<=4.; j+=1.) c+=j; }'))
    .toBe('for(int i=0, x_n0=0;i<9 && x_n0++ < 11;i++){ for(float j=0., x_n1=0.; j<=4. && (x_n1+=1.) <= 6.; j+=1.) c+=j; }');
  expect(() => checkVisual('vec3 scene(vec2 uv){ int x_n0=0; return vec3(0.); }')).toThrow();
});
