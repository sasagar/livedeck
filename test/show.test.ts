import { beforeEach, expect, test } from 'bun:test';
import { macrosAt } from '../src/automation';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Media, sniff } from '../src/media';
import { endingMacros, light, plays } from '../src/ending';
import { parsePlan } from '../src/crew';
import { cleanCells, deckOn, eqAt, flatEq, offAt, styled, type Swap } from '../src/decks';
import { Show } from '../src/show';
import { AUTO, type ToStage } from '../src/types';

let show: Show, sent: ToStage[], now: number;
beforeEach(async () => {
  sent = []; now = 0;
  show = new Show((m) => { sent.push(m); if (m.type === 'check') queueMicrotask(() => show.fromStage({ type: 'checked', id: m.id, error: m.code.includes('bad') ? 'GLSL error' : undefined })); }, () => {}, () => now);
  show.setStage(true);
  await show.dispatch({ type: 'settings', settings: { playing: true } }, '操作', true);
});
const code = (c: string, slot: 'bass' | 'visual' = 'bass') => ({ type: 'code' as const, slot, code: c });

test('変更は次の区切りに予約され、そこで確定する', async () => {
  show.fromStage({ type: 'bar', bar: 5 });
  const r = await show.dispatch(code('note("a1")'), 't');
  expect(r.bar).toBe(8);
  show.fromStage({ type: 'bar', bar: 7 });
  expect(show.state.parts.bass.code).not.toBe('note("a1")');
  show.fromStage({ type: 'bar', bar: 8 });
  expect(show.state.parts.bass.code).toBe('note("a1")');
  expect(show.state.queue).toEqual([]);
});
test('区切り直前に届いたら次の区切りへ回す', async () => {
  show.fromStage({ type: 'bar', bar: 7 });
  now += 1700; // 132bpm の 1 小節は約 1818ms
  expect((await show.dispatch(code('note("a1")'), 't')).bar).toBe(12);
});
test('壊れたコードは今の音を変えない', async () => {
  const before = show.state.parts.bass.code;
  expect((await show.dispatch(code('boom('), 't')).ok).toBe(false);
  expect((await show.dispatch(code('vec3 scene(vec2 uv){ return bad; }', 'visual'), 't')).message).toBe('GLSL error');
  expect(show.state.parts.bass.code).toBe(before);
  expect(show.state.queue).toEqual([]);
});
test('同じ区切りの予約は後勝ち、取り消しもできる', async () => {
  await show.dispatch(code('note("a1")'), 't');
  const r = await show.dispatch(code('note("c2")'), 't');
  expect(show.state.queue.map((q) => q.code)).toEqual(['note("c2")']);
  await show.dispatch({ type: 'cancel', id: r.id! }, 't');
  expect(show.state.queue).toEqual([]);
});
test('承認制では外部の指示を止め、外から解除も承認もできない', async () => {
  await show.dispatch({ type: 'settings', settings: { intake: 'approve' } }, '操作', true);
  const r = await show.dispatch(code('note("a1")'), 'MCP');
  expect(show.state.queue).toEqual([]);
  expect((await show.dispatch({ type: 'inbox', id: r.id!, accept: true }, 'MCP')).ok).toBe(false);
  const escape = await show.dispatch({ type: 'settings', settings: { intake: 'open' } }, 'MCP');
  await show.dispatch({ type: 'inbox', id: escape.id!, accept: true }, '操作', true).catch(() => {});
  expect(show.state.intake).toBe('approve');
  await show.dispatch({ type: 'inbox', id: r.id!, accept: true }, '操作', true);
  expect(show.state.queue.length).toBe(1);
});
test('ステージが切れても予約は失われない', async () => {
  await show.dispatch(code('note("a1")'), 't');
  show.setStage(false);
  expect(show.state.parts.bass.code).toBe('note("a1")');
});
test('指揮者の返事から知らない担当を捨てる', () => {
  expect(parsePlan('```json\n{"caption":"暗く","orders":{"bass":"darker","shell":"rm"}}\n```')).toEqual({ caption: '暗く', orders: { bass: 'darker' }, fx: [] });
  expect(parsePlan('{"orders":{},"fx":[{"param":"shell","points":[[0,0],[1,1]]},{"param":"kaleido","points":[[0,0],[4,9]]}]}')!.fx).toEqual([{ param: 'kaleido', points: [[0, 0], [4, 1]] }]);
  expect(parsePlan('sorry')).toBeUndefined();
});
test('再起動したサーバーは演奏を引き継ぎ、指示を受けた後は上書きされない', async () => {
  const { bpm, quantum, showCode, macros } = show.state;
  const mute = { drums: true, bass: false, synth: false, voice: false }, codes = { drums: 's("bd*4")', bass: 'note("e1")', synth: 'silence', voice: 'silence' }, eq = flatEq();
  const deck = { genre: 'goa', eq, codes, mute };
  const resume = { bpm, quantum, showCode, macros, moves: [], layer: { mode: 'tile' as const, every: 2 }, intake: 'approve' as const, bar: 9, live: 'B' as const, decks: { A: { ...deck, genre: 'techno' }, B: deck },
    screens: { visual: { code: show.state.visual.code, mute: false }, points: { code: show.state.points.code, mute: true } } };
  show.fromStage({ type: 'hello', resume });
  expect(show.state.parts.bass.code).not.toBe('note("e1")');
  const next = new Show(() => {}, () => {}, () => 0);
  next.fromStage({ type: 'hello', resume });
  expect(next.state).toMatchObject({ playing: true, stage: true, intake: 'approve', live: 'B', focus: 'B', points: { mute: true }, parts: { bass: { code: 'note("e1")' }, drums: { mute: true } } });
  expect(next.state.parts).toBe(next.state.decks.B.parts);
});
test('FX の動きは区切りちょうどで頂点になり、終わると手の値に戻る', async () => {
  show.fromStage({ type: 'bar', bar: 1 });
  expect((await show.dispatch({ type: 'automate', gesture: 'build' }, 't')).bar).toBe(4);
  const at = (bar: number) => macrosAt(show.state.macros, show.state.moves, bar).filter;
  expect([at(3), at(4), at(6), at(8)]).toEqual([0, 0, 0.375, 0]);
  expect(at(7.99)).toBeGreaterThan(0.7);
  show.fromStage({ type: 'bar', bar: 8 });
  expect(show.state.moves).toEqual([]);
});
test('手で触ったつまみだけ自動操作が外れ、繰り返しは止めるまで続く', async () => {
  await show.dispatch({ type: 'automate', gesture: 'drift' }, 't');
  show.fromStage({ type: 'bar', bar: 90 });
  expect(show.state.moves.map((m) => m.param)).toEqual(['kaleido', 'filter']);
  await show.dispatch({ type: 'mix', macros: { filter: 0.2 } }, 't');
  expect(show.state.moves.map((m) => m.param)).toEqual(['kaleido']);
  await show.dispatch({ type: 'release' }, 't');
  expect(show.state.moves).toEqual([]);
  expect(show.state.macros.filter).toBe(0);
});
test('壊れた FX の指定を拒否する', async () => {
  for (const points of [[[0, 0]], [[1, 0], [1, 1]], [[0, 0], [999, 1]], [[0, NaN], [1, 1]]] as any)
    expect((await show.dispatch({ type: 'automate', moves: [{ param: 'crush', points }] }, 't')).ok).toBe(false);
});
test('締めは上モノから順に抜け、最後の一打のあと止まって暗転する', async () => {
  await show.dispatch({ type: 'settings', settings: { auto: true, autoFx: true } }, '操作', true);
  show.fromStage({ type: 'bar', bar: 2 });
  expect((await show.dispatch({ type: 'finish', bars: 8 }, 't')).bar).toBe(12);
  const e = show.state.ending!;
  expect(show.state).toMatchObject({ auto: false, autoFx: false });
  expect([7.9, 8, 9.9, 10, 11.9, 12, 12.25].map((at) => (['synth', 'bass', 'drums'] as const).filter((p) => plays(e, p, at)).length)).toEqual([3, 2, 2, 1, 1, 3, 0]);
  expect([light(e, 4), light(e, 11), light(e, 14)]).toEqual([1, 0.5, 0]);
  expect(endingMacros(e, show.state.macros, 12).space).toBe(1);
  show.fromStage({ type: 'bar', bar: 13 });
  expect(show.state.playing).toBe(true);
  show.fromStage({ type: 'bar', bar: 14 });
  expect(show.state).toMatchObject({ playing: false, blackout: true, ending: undefined });
  await show.dispatch({ type: 'settings', settings: { playing: true } }, 't');
  expect(show.state).toMatchObject({ playing: true, blackout: false });
});
test('締めは取り消せる', async () => {
  await show.dispatch({ type: 'finish', bars: 0 }, 't');
  await show.dispatch({ type: 'encore' }, 't');
  show.fromStage({ type: 'bar', bar: 20 });
  expect(show.state).toMatchObject({ playing: true, blackout: false });
});

const svg = (s = '') => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg">${s}</svg>`);
test('画像は番号を保って登録され、外部からの登録は選ぶまで表示されない', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'livedeck-'));
  try {
    const s = new Show(() => {}, () => {}, () => 0, new Media(dir));
    expect(s.addImage(svg('a'), 'ロゴ.svg', '操作', true).ok).toBe(true);
    s.addImage(svg('b'), '../../x.svg', '操作', true);
    s.addImage(svg('c'), 'outside.svg', 'API', false);
    await s.dispatch({ type: 'image', slot: 0, remove: true }, '操作', true);
    expect(s.state.images.map((a) => [a.slot, a.on])).toEqual([[1, true], [2, false]]);
    expect(s.state.images.every((a) => /^[0-9a-f-]{36}\.svg$/.test(a.id))).toBe(true);
    expect((await s.dispatch({ type: 'layer', show: [2], mode: 'mask', every: 4, opacity: 5 }, 't')).ok).toBe(true);
    expect(s.state).toMatchObject({ layer: { mode: 'mask', every: 4 }, macros: { image: 1 } });
    expect((await s.dispatch({ type: 'layer', show: [6] }, 't')).ok).toBe(false);
    await s.dispatch({ type: 'release' }, 't');
    expect(s.state.macros.image).toBe(1);
    expect(new Media(dir).list.map((a) => [a.slot, a.on])).toEqual([[1, false], [2, true]]); // 再起動しても残る
    expect(readdirSync(dir).length).toBe(3);
    expect(s.media!.serve('../index.json').status).toBe(404);
    for (let i = 0; i < 6; i++) expect(s.addImage(svg(), 'x', '操作', true).ok).toBe(true);
    expect(s.addImage(svg(), 'x', '操作', true).ok).toBe(false);
  } finally { rmSync(dir, { recursive: true }); }
});
test('画像でないものは名前にかかわらず拒否する', () => {
  expect(sniff(new TextEncoder().encode('<html><script>1</script></html>'))).toBeUndefined();
  expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('jpg');
});
test('指揮者の画像指示を読み、おかしな値は捨てる', () => {
  expect(parsePlan('{"orders":{},"image":{"mode":"mask","show":[1,"x"],"every":3,"opacity":1}}')!.image).toEqual({ type: 'layer', mode: 'mask', show: [1], opacity: 1 });
});

const auto = async () => {
  await show.dispatch({ type: 'settings', settings: { auto: true } }, '操作', true);
  const cue = show.openCue('全開で落とす', AUTO);
  show.planCue(cue.id, '全開', ['bass', 'synth'], 8);
  await show.propose('bass', 'note("a1")', AUTO, 8, cue.id);
  return cue;
};
test('指示は「つぎ」に並び、反映された小節で「いま」になる', async () => {
  const cue = show.openCue('暗く', '操作');
  expect(show.state.next[0]).toMatchObject({ text: '暗く', caption: '' });
  show.planCue(cue.id, '闇', ['bass', 'visual'], 4);
  await show.propose('bass', 'note("a1")', '操作', 4, cue.id);
  expect(show.state.next[0]!.slots).toEqual({ bass: 'ready', visual: 'writing' });
  show.fromStage({ type: 'bar', bar: 4 });
  expect(show.state.next).toEqual([]);
  expect(show.state.now).toMatchObject({ caption: '闇', bar: 4 });
});
test('人の指示が反映されてから、自動は8小節待つ', async () => {
  await show.dispatch({ type: 'settings', settings: { auto: true } }, '操作', true);
  const cue = show.openCue('暗く', '操作');
  show.planCue(cue.id, '闇', [], 12);
  show.fromStage({ type: 'bar', bar: 12 });
  expect(show.state.autoAt).toBe(20);
});
test('全員が遅れた指示は次の区切りまで「つぎ」に残る', () => {
  const cue = show.openCue('暗く', '操作');
  show.planCue(cue.id, '闇', ['bass'], 4);
  show.fromStage({ type: 'bar', bar: 4 });
  expect(show.state.now).toBeUndefined();
  expect(show.state.next[0]!.bar).toBe(8);
});
test('人の指示は、準備中の自動の変更を取り下げて優先される', async () => {
  const cue = await auto();
  show.director = { direct: async () => ({ ok: true, message: '' }), next: async () => ({ ok: true, message: '' }), tick() {}, advance() {} };
  await show.dispatch({ type: 'direct', text: '静かに' }, 'MCP');
  expect(show.state.next).toEqual([]);
  expect(show.state.queue).toEqual([]);
  expect((await show.propose('synth', 'note("a3")', AUTO, 8, cue.id)).ok).toBe(false); // 遅れて届いた返事
  expect(show.state.autoAt).toBe(12);
  expect(show.state.auto).toBe(true);
});
test('人が1つの担当のコードを書いたら、自動はその担当だけ譲る', async () => {
  const cue = await auto();
  await show.dispatch(code('note("c2")'), '操作');
  expect(show.state.queue.map((q) => q.code)).toEqual(['note("c2")']);
  expect((await show.propose('bass', 'note("a1")', AUTO, 8, cue.id)).ok).toBe(false);
  expect((await show.propose('synth', 'note("a3")', AUTO, 8, cue.id)).ok).toBe(true);
});
test('自動の指示は、人の別の指示を取り下げない', async () => {
  const mine = show.openCue('暗く', '操作');
  show.planCue(mine.id, '闇', ['drums'], 4);
  await auto();
  await show.dispatch({ type: 'steer', auto: 'hold' }, '操作', true);
  expect(show.state.next.map((c) => c.id)).toEqual([mine.id]);
  expect(show.state.autoAt).toBe(20);
});
test('止めて再生し直した後に届いた古い返事は、遠い小節に置かれない', async () => {
  expect((await show.propose('bass', 'note("a1")', '操作', 200)).bar).toBe(4);
});

test('引き継ぎを確かめる前に承認制へ戻り、外からの指示では引き継ぎが無効にならない', async () => {
  const next = new Show(() => {}, () => {}, () => 0);
  await next.dispatch(code('note("e1")'), 'MCP');
  await next.dispatch({ type: 'mix', macros: { space: 0 } }, 'MCP', true); // 外からの指示を受けた AI の操作
  next.holdIntake({ intake: 'approve', codes: 'こわれている' });
  next.fromStage({ type: 'hello' });
  expect((await next.dispatch(code('note("a1")'), 'MCP')).message).toContain('承認待ち');
  expect(next.state.parts.bass.code).toBe('note("e1")');
  const open = new Show(() => {}, () => {}, () => 0);
  open.holdIntake({ intake: 'open' });
  expect(open.state.intake).toBe('open');
});

// ---- デッキ ----
const swapOf = (cells: string): Swap => ({ id: 'x', start: 8, from: 'A', to: 'B', cells: cleanCells(cells, 'B'), eq: [], by: 't' });
test('切り返しはマスごとに鳴るデッキを決め、伸びた音を次のマスで切る', () => {
  const w = swapOf(styled('chop', 'A', 'B').cells);
  expect(w.cells.length).toBe(64);
  expect([7.9, 8, 8.99, 9, 10, 11, 12, 12.5, 14, 14.125, 16].map((b) => (deckOn('A', 'A', w, b) ? 'A' : '') + (deckOn('B', 'A', w, b) ? 'B' : '')).join('')).toBe('AAABABABABB');
  expect(offAt('A', w, 8.5, 10)).toBe(9);
  expect(offAt('A', w, 7, 7.5)).toBe(7.5);
  expect(offAt('A', w, 14, 14.5)).toBe(14.125);
  expect(offAt('B', w, 15.5, 18)).toBe(18);
});
test('切り返しの並びは64マスに直し、直せないものは拒否する', () => {
  expect(cleanCells(['AAAAAAAA', 'BBBBBBBB', 'AAAA', 'AB', 'A', 'B', '++++++++', 'BBBBBBBB'], 'B')).toBe('A'.repeat(8) + 'B'.repeat(8) + 'A'.repeat(8) + 'AAAABBBB' + 'A'.repeat(8) + 'B'.repeat(8) + '+'.repeat(8) + 'B'.repeat(8));
  expect(cleanCells('AB', 'B')).toBe('A'.repeat(32) + 'B'.repeat(32));
  for (const bad of ['', 'A'.repeat(64), 'ABC', 'AAB', 'B'.repeat(65), undefined]) expect(() => cleanCells(bad, 'B'), String(bad)).toThrow();
});
test('なめらかなつなぎでは、低音が同時に鳴らない', () => {
  const w = { ...swapOf('B'), ...styled('blend', 'A', 'B') };
  for (const b of [8, 10, 11.9, 12, 14]) expect(eqAt(flatEq(), 'A', w, b).low * eqAt(flatEq(), 'B', w, b).low, String(b)).toBeLessThan(0.01);
  expect(eqAt(flatEq(), 'B', w, 16)).toEqual(flatEq());
});
test('つなぎ始めると指示の宛先が次の曲に移り、8小節で放送も移る', async () => {
  const to = show.state.decks.B.parts.bass.code;
  expect((await show.dispatch({ type: 'swap' }, '操作', true)).bar).toBe(4);
  expect((await show.dispatch(code('note("c2")'), 't')).bar).toBe(4); // つなぎ始めに届くコードは次の曲へ
  expect(show.state).toMatchObject({ live: 'A', focus: 'A' });
  show.fromStage({ type: 'bar', bar: 4 });
  expect(show.state).toMatchObject({ live: 'A', focus: 'B' });
  expect(show.state.parts.bass.code).toBe('note("c2")');
  expect(show.state.decks.A.parts.bass.code).not.toBe('note("c2")');
  expect(to).not.toBe('note("c2")');
  expect((await show.dispatch({ type: 'swap' }, '操作', true)).ok).toBe(false);
  show.fromStage({ type: 'bar', bar: 12 });
  expect(show.state).toMatchObject({ live: 'B', focus: 'B', swap: undefined });
});
test('裏のデッキはすぐ書き換わり、鳴っているデッキには触らない', async () => {
  const before = show.state.parts.bass.code;
  expect((await show.dispatch({ type: 'code', slot: 'bass', code: 'note("d2")', deck: 'B' }, 't')).bar).toBe(1);
  show.fromStage({ type: 'bar', bar: 1 });
  expect(show.state.decks.B.parts.bass.code).toBe('note("d2")');
  expect(show.state.parts.bass.code).toBe(before);
});
test('自動のつなぎは人の指示で取り下げられ、止めると放送中のデッキにそろう', async () => {
  const cue = show.openCue('次へ', AUTO);
  show.planCue(cue.id, '次へ', ['bass']);
  show.startSwap(styled('chop', 'A', 'B'), AUTO, cue.id);
  show.director = { direct: async () => ({ ok: true, message: '' }), next: async () => ({ ok: true, message: '' }), tick() {}, advance() {} };
  await show.dispatch({ type: 'direct', text: '静かに' }, 'MCP');
  expect(show.state.swap).toBeUndefined();
  await show.dispatch({ type: 'swap', style: 'drop' }, '操作', true);
  show.fromStage({ type: 'bar', bar: 6 });
  await show.dispatch({ type: 'settings', settings: { playing: false } }, '操作', true);
  expect(show.state).toMatchObject({ live: 'B', focus: 'B', swap: undefined });
});
test('締めに入ったら、始まっていないつなぎはやめ、新しいつなぎも受けない', async () => {
  await show.dispatch({ type: 'swap' }, '操作', true);
  expect((await show.dispatch({ type: 'finish', bars: 8 }, 't')).ok).toBe(true);
  expect(show.state.swap).toBeUndefined();
  expect((await show.dispatch({ type: 'swap' }, '操作', true)).ok).toBe(false);
});
test('リフの型を置いたデッキは、AI の返事が無くてもつなげる', async () => {
  expect(await show.loadDeck('jungle')).toBe('B');
  expect((await show.dispatch({ type: 'swap' }, '操作', true)).ok).toBe(false); // 書いている途中
  show.deckReady('B');
  show.fromStage({ type: 'bar', bar: 1 });
  expect(show.state.decks.B).toMatchObject({ genre: 'jungle', parts: { bass: { by: 'リフ集' } } });
  expect((await show.dispatch({ type: 'swap' }, '操作', true)).ok).toBe(true);
});
test('声の担当は、ほかの担当の音を書けない', async () => {
  const say = (code: string) => show.dispatch({ type: 'code', slot: 'voice', code }, 't');
  expect((await say('stack(s("bd*4"), say("go"))')).ok).toBe(false);
  expect((await say('say("go").struct("x ~").gain(.5)')).ok).toBe(true);
  expect((await say('silence')).ok).toBe(true);
});
test('指揮者は、映像の効果と次の曲を頼める', () => {
  const p = parsePlan('{"caption":"次","orders":{"vfx":"tile it","points":"a torus"},"next":{"genre":"goa","wish":"brighter"}}')!;
  expect(p).toMatchObject({ vfx: 'tile it', orders: { points: 'a torus' }, next: { genre: 'goa', wish: 'brighter' } });
  expect(parsePlan('{"orders":{},"next":{"genre":"polka"}}')!.next).toEqual({ genre: undefined, wish: '' });
});
test('拍ごとに刻む細かい動きも受け付ける', async () => {
  const points = Array.from({ length: 33 }, (_, i): [number, number] => [i * 0.125, i % 2]);
  expect((await show.dispatch({ type: 'automate', moves: [{ param: 'glitch', points }] }, 't')).ok).toBe(true);
});
