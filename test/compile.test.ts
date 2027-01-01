import { expect, test } from 'bun:test';
import { checkPoints, checkVisual, compileMusic, guardLoops, readPoints } from '../src/compile';
import { RIFFS } from '../src/riffs';
import { Probe } from '../src/probe';
import { DEFAULT_PARTS, DEFAULT_POINTS, DEFAULT_VISUAL } from '../src/defaults';

test('手本のコードはすべて通る', () => {
  for (const [p, code] of Object.entries(DEFAULT_PARTS)) if (p !== 'voice') expect(compileMusic(code).queryArc(0, 1).length).toBeGreaterThan(3);
  checkVisual(DEFAULT_VISUAL);
  expect(readPoints(checkPoints(DEFAULT_POINTS))).toMatchObject({ mode: 'points', count: 24000 });
  for (const [genre, riff] of Object.entries(RIFFS)) for (const p of ['drums', 'bass', 'synth'] as const) expect(compileMusic(riff[p]).queryArc(0, 2).length, `${genre} ${p}`).toBeGreaterThan(1);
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
    .toBe('int x_steps=0; for(int i=0;i<9 && x_steps++ < 8192;i++){ for (float j=0.; j<=4. && x_steps++ < 8192; j+=1.) c+=j; }');
  expect(() => checkVisual('vec3 scene(vec2 uv){ int x_steps=0; return vec3(0.); }')).toThrow();
});

test('呼び出しが倍々に増える GLSL を拒否する', () => {
  const chain = Array.from({ length: 30 }, (_, i) => `float f${i}(float x){ return ${i ? `f${i - 1}(x)+f${i - 1}(x+1.)` : 'x'}; }`).join('\n');
  expect(() => checkVisual(`${chain} vec3 scene(vec2 uv){ return vec3(f29(uv.x)); }`)).toThrow('重すぎ');
  expect(() => checkVisual('float g(float x); vec3 scene(vec2 uv){ return vec3(g(uv.x)); } float g(float x){ return x; }')).toThrow();
  checkVisual('const float A=.5; mat2 rot(float a){ return mat2(cos(a),-sin(a),sin(a),cos(a)); } float h(vec2 p){ return fract(sin(p.x)*4e4); } float n(vec2 p){ return h(p)+h(p+1.)+h(p+2.)+h(p+3.); } float fbm(vec2 p){ float v=0.; for(int i=0;i<5;i++){ v+=n(p); p*=2.; } return v; } vec3 scene(vec2 uv){ return vec3(fbm(rot(A)*uv+fbm(uv))); }');
});

test('重さの計算をすり抜ける GLSL を拒否する', () => {
  const chain = (param: string) => Array.from({ length: 30 }, (_, i) => `float f${i}(${param}){ return ${i ? `f${i - 1}(z)+f${i - 1}(z)` : '1.'}; }`).join('\n') + ' vec3 scene(vec2 uv){ float z[1]; return vec3(f29(z)); }';
  const scene = (b: string) => `vec3 scene(vec2 uv){ vec3 c=vec3(0.); ${b} return c; }`;
  for (const code of [
    chain('float z[(1)]'), chain('float z[1]'),
    'float g(float z[(1)]); ' + scene(''), 'float[2] g(float x); ' + scene(''), 'float g(const float x, float y); ' + scene(''),
    scene('for(int i=0;i<500;i++){ c+=fbm(uv); }'), scene('for(int i=0;i<500;i++) c+=fbm(uv);'),
    'float a(vec2 p){ float v=0.; for(int i=0;i<20;i++){ v+=fbm(p); } return v; } ' + scene('for(int j=0;j<20;j++){ c+=a(uv); }'),
    'void f(inout highp int k){ k=0; } ' + scene('for(int i=0;i<9;i++){ f(i); }'),
    scene('for(float i=0.;i<8.;i+=1.){ float q=modf(.5, i); }'), scene('for(int i=0;i<9;i++){ i%=2; }'), scene('for(int i=0;i<9;i++){ (i)=0; }'), scene('for(int i=0;i<9;i++){ i>>=1; }'),
    scene('}'), scene('') + ' float g(vec2 p){',
    'float[1==1?1:1] g(float x); ' + scene('c+=g(1.)[0];') + ' float[1] g(float x){ return float[1](x); }',
    'float g(vec2 p){ return 1.; } ' + scene('c+=g(1.);') + ' float g(float x){ return fbm(vec2(x)); }',
    scene('for(int i=0;i<500;i++) if(uv.x>9.){} else { c+=fbm(uv); }'), scene('for(int i=0;i<500;i++) if(uv.x>9.); else c+=fbm(uv);'), scene('for(int i=0;i<9;i++) c+=.1;'),
    scene(`for(int i=0;i<500;i++){ ${'c=sin(c)+cos(c*2.);'.repeat(40)} }`), scene(`for(int i=0;i<500;i++){ ${'c=c*c+c/3.;'.repeat(100)} }`),
  ]) expect(() => checkVisual(code), code.slice(0, 80)).toThrow();
  for (const code of [
    'const float K=max(1.,2.); ' + scene('for(int i=0;i<64;i++){ if(i>=3 && i==3) c+=.1; c+=.01*noise(uv*float(i)); }'),
    'float map(vec3 p){ return length(p)-1.+.1*noise(p.xy); } ' + scene('float t=0.; for(int i=0;i<64;i++){ float d=map(vec3(uv,t-3.)); if(d<.01) break; t+=d; } c+=t*.1; c+=fbm(uv)*fbm(uv+1.);'),
    'float noise(vec3 p){ return noise(p.xy+p.z); } ' + scene('for(int i=0;i<40;i++){ if(uv.x>0.) c+=.1; else { c+=noise(vec3(uv,float(i))); } }'),
  ]) checkVisual(code);
});

test('大きな値を丸ごとコピーさせる GLSL を拒否する', () => {
  const scene = (b: string) => `vec3 scene(vec2 uv){ vec3 c=vec3(0.); ${b} return c; }`;
  for (const code of [
    scene('float a[4096], b[4096]; for(int i=0;i<500;i++){ a=b; }'), 'const int N=4096; ' + scene('float x=0., a[N];'), scene('mat4[999] a;'), scene('float a[0x1000];'),
    'struct S{ mat4 a[4],b[4]; }; ' + scene('S x[4],y[4]; x=y;'), 'struct S{ float a; }; ' + scene(''), scene('c[0]=1.;'),
    scene('mat4 a[4][4][4];'), scene('float a[]=float[](1.,2.);'), 'struct A{ mat4 a,b; }; struct B{ A a,b,c; }; ' + scene(''), `struct A{ ${'mat4 m;'.repeat(40)} }; ` + scene(''),
  ]) expect(() => checkVisual(code), code.slice(0, 80)).toThrow();
  checkVisual(scene('mat2 m=rot(1.); c.x+=(m*uv).y;'));
});

test('頂点シェーダーも同じ決まりで調べる', () => {
  const body = 'vec4 place(float id){ return vec4(id/COUNT,0.,0.,1.); } vec3 tint(float id){ return vec3(.1); }';
  expect(checkPoints(`// mode=lines count=500 メモ\n${body}`)).toBe(`// mode=lines count=500\n${body}`);
  for (const code of [body, `// mode=mesh count=9\n${body}`, `// mode=points count=9999999\n${body}`, '// mode=points count=9\nvec4 place(float id){ return vec4(0.); }', `// mode=points count=9\n#define A\n${body}`,
    `// mode=points count=9\n${body.replace('return vec4', 'while(true){} return vec4')}`, `// mode=points count=9\n${body.replace('return vec4', 'float v=0.; for(int i=0;i<200;i++){ v+=fbm(vec2(id)); } return vec4')}`])
    expect(() => checkPoints(code), code.slice(0, 60)).toThrow();
});
test('声は決まった形の言葉だけを受け付ける', () => {
  expect(compileMusic('say("feel the machine").struct("x ~ ~ ~").gain(.5)').queryArc(0, 1)[0].value).toMatchObject({ s: 'say', phrase: 'feel the machine' });
  const phrases = new Set<string>();
  compileMusic("stack(say('夜を裂け').struct(\"x ~\"), say('go'))", phrases);
  expect([...phrases]).toEqual(['夜を裂け', 'go']);
  for (const code of ['say("[[slnc 99999]]")', 'say("a\\nb")', 'say(1)', 'say("a","b")', 's("say")', `say("${'a'.repeat(41)}")`, `stack(${'abcdefg'.split('').map((c) => `say("${c}")`)})`]) expect(() => compileMusic(code), code).toThrow();
});
test('x => ... を使ったコードは、長く演奏しても無音にならない', () => {
  const pat = compileMusic('s("bd*4").sometimesBy(.5, x => x.ply(2)).every(2, x => x.fast(2))');
  for (let bar = 0; bar < 500; bar++) expect(pat.queryArc(bar, bar + 1).length, String(bar)).toBeGreaterThan(3);
  expect(() => compileMusic('s("bd*4").sometimesBy(.9, x => x.ply(99))')).toThrow();
  expect(() => compileMusic('s("bd*4").sometimesBy(.9, x => x.nope())')).toThrow();
});
test('並べた音の細かさは掛け合わせず、それでも上限は守る', () => {
  compileMusic('stack(s("bd*4"), s("[~ oh]*4"), s("hh*16").gain("[.1 .2]*8"), s("rim*8"), s("cp*2").ply(2))');
  compileMusic('stack(s("<[bd*2 ~ bd ~]!3 [bd*4 ~ bd*2 bd*3]>").gain("[1 .8]*4"), s("hh*16").gain("[.1 .3 .2 .4]*4").pan("[0 1]*8"))');
  compileMusic('note("<[a1 a1*2 c2 a1]*4 [a1!3 g1]*4>").s("sawtooth").lpf("<400 800>*2").gain("[.6 .4]*8")');
  for (const code of ['stack(s("bd*4"), s("hh*4")).fast(64).ply(16)', 'stack(s("bd*64").ply(64), s("hh"))', 's("[[[bd*16]*16 hh]*16 sd]")', 's("bd*16*16*16")', 's("<bd*16 hh>*16 * 16")', 's("[bd(3,8)*64]*64")', 's("{bd*16 hh}%64").fast(4)', 's("bd").struct("x*64").ply(64)', 's("[bd ]*64").struct("[x*64]*64")', `stack(${'s("hh*128"),'.repeat(40)} s("bd"))`]) expect(() => compileMusic(code), code).toThrow();
});
test('試し演奏より後の小節に隠した大量の音を拒否する', () => {
  const late = (n: number) => `[${Array(n).fill('bd*2000').join(',')}]`;
  for (const code of [`s("<~ ~ ~ ~ ~ ~ ~ ~ ${late(60)}>")`, `s("<~!8 ${late(5)}>")`, `stack(${Array(3).fill('stack(s("<~!8 bd*1500>"), s("<~!8 hh*1500>"))').join(',')})`, 's("<~!8 [bd*1000,hh*1000]>").gain("[1 1 1]*4").ply(2).fast(3)'])
    expect(() => compileMusic(code), code.slice(0, 60)).toThrow();
});
test('和音の値、struct、ユークリッドで音を増やす書き方も数える', () => {
  const chord = (n: number, x: string) => `<1!8 [${Array(n).fill(x).join(',')}]>`;
  for (const code of [
    `s("bd*4").gain("${chord(40, '.5')}").pan("${chord(40, '.5')}").lpf("${chord(12, '900')}")`, `s("bd*4").every(1, x => x.gain("${chord(40, '.5')}").pan("${chord(40, '.5')}").lpf("${chord(12, '900')}"))`,
    `s("<bd!8 [${Array(60).fill('bd').join(',')}]>").struct("<x!8 [x*64,x*64,x*64]>")`, `s("<~!8 [${Array(150).fill('bd(64,64)').join(',')}]>")`, `s("<~!8 [${Array(150).fill('bd').join(',')}]>").euclid(64,64)`,
  ]) expect(() => compileMusic(code), code.slice(0, 60)).toThrow();
  for (const code of ['note("<[a3,c4,e4] [f3,a3,c4]>").struct("x(3,8)").add("<0,12>").gain("[.5 .3]*4")', 's("[bd(3,8),hh(5,16,2)]").gain(.4)', 's("bd").euclid(3,8).off(1/8, x => x.gain(.2))']) compileMusic(code);
});
test('見積もりをすり抜けて後の小節に隠した音は、展開の途中で打ち切る', () => {
  const chord = (n: number, x: string, sep = ',') => `<1!8 [${Array(n).fill(x).join(sep)}]>`, late = `s("<~!8 [${Array(60).fill('bd').join(',')}]>")`;
  for (const code of [
    `s("bd*4").gain("${chord(40, '.5', '\\x2c')}").pan("${chord(40, '.5', '\\x2c')}").lpf("${chord(12, '900', '\\x2c')}")`,
    `s("<bd!8 [${Array(30).fill('bd').join(',')}]>").every(1, x => x.gain(x).pan(x))`,
    `${late}.gain("1*64").pan("1*64").lpf("900*64")`,
  ]) {
    const pat = compileMusic(code);
    expect(pat.queryArc(8, 9).length, code.slice(0, 60)).toBe(0);
    expect(pat.queryArc(0, 1).length, '軽い小節は、打ち切ったあとも鳴る').toBe(code.startsWith(late) ? 0 : code.includes('bd*4') ? 4 : 1);
  }
});
