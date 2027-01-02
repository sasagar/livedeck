import { isPart, PARTS, SCREENS, type FromStage, type Part, type State, type ToStage } from '../types';
import { type DeckId } from '../decks';
import { light } from '../ending';
import { Engine } from './engine';
import { Overlay } from './overlay';
import { Visuals } from './visuals';

const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q)!;
const engine = new Engine();
const visuals = new Visuals($<HTMLCanvasElement>('#view'));
const overlay = new Overlay();
let state: State | undefined;
let ws: WebSocket | undefined;
let replaced = false;
let reported = -1;

const send = (m: FromStage) => { if (ws?.readyState === 1) ws.send(JSON.stringify(m)); };
const problem = (e: unknown) => send({ type: 'problem', text: e instanceof Error ? e.message : String(e) });

visuals.onProblem = problem;

function receive(m: ToStage) {
  switch (m.type) {
    case 'state': {
      const wasPlaying = engine.playing;
      if (!wasPlaying) for (const x of SCREENS) visuals.reset(x, m.state[x].code);
      state = m.state;
      engine.apply(state);
      visuals.setImages(state.images, state.layer);
      visuals.setCity(state.city, engine.playing);
      if (wasPlaying !== engine.playing) reported = -1;
      $('#now').textContent = state.showCode && !state.blackout ? state.now?.caption ?? '' : ''; // 見た目の文字は映像の中にある。これは読み上げ用
      break;
    }
    case 'schedule': {
      const { id, slot, bar, code, deck } = m.change;
      if (isPart(slot)) engine.schedule(deck!, slot, id, bar, code); else visuals.schedule(slot, id, bar, code);
      break;
    }
    case 'cancel': engine.cancel(m.id); visuals.cancel(m.id); break;
    case 'check':
      try { visuals.check(m.slot, m.code); send({ type: 'checked', id: m.id }); }
      catch (e) { send({ type: 'checked', id: m.id, error: e instanceof Error ? e.message : String(e) }); }
      break;
    case 'replaced':
      replaced = true;
      if (state) engine.apply({ ...state, playing: false });
      $('#gate strong').textContent = '別のステージ画面に切り替わりました';
      $('#gate span').textContent = 'クリックすると、この画面に戻します。';
      $('#gate').hidden = false;
      document.body.style.cursor = 'auto';
  }
}

const byPart = <T>(f: (p: Part) => T) => Object.fromEntries(PARTS.map((p) => [p, f(p)])) as Record<Part, T>;
const deckNow = (d: DeckId, bar: number) => ({ genre: state!.decks[d].genre, eq: state!.decks[d].eq, codes: byPart((p) => engine.codeAt(d, p, bar)), mute: byPart((p) => state!.decks[d].parts[p].mute) });

function connect() {
  ws = new WebSocket(`ws://${location.host}/ws/stage`);
  ws.onmessage = (e) => { try { receive(JSON.parse(e.data)); } catch (err) { console.error(err); problem(err); } };
  ws.onopen = () => {
    const bar = Math.floor(engine.cycle());
    reported = -1;
    send({ type: 'hello', resume: engine.playing && state ? {
      bpm: state.bpm, quantum: state.quantum, showCode: state.showCode, intake: state.intake, macros: state.macros, moves: state.moves, ending: state.ending, layer: state.layer, city: state.city, now: state.now, bar,
      live: state.live, swap: state.swap, decks: { A: deckNow('A', bar), B: deckNow('B', bar) },
      screens: { visual: { code: visuals.codeAt('visual', bar), mute: state.visual.mute }, points: { code: visuals.codeAt('points', bar), mute: state.points.mute } },
    } : undefined });
  };
  // サーバーが落ちても今の音と映像は続ける。戻ってきたらつなぎ直す
  ws.onclose = () => { if (!replaced) setTimeout(connect, 1000); };
}

function frame() {
  requestAnimationFrame(frame);
  if (!state) return;
  const bar = engine.cycle();
  const glow = light(state.ending, bar);
  const env = (sounds: string[], k: number) => engine.envelope((h) => sounds.includes(h.sound), k);
  const view = $('#view'), floor = Math.floor(bar);
  if (overlay.render(view.clientWidth, view.clientHeight, { state, bar, time: engine.time(), hits: engine.hits, music: (d, p) => engine.codeAt(d, p, floor), screen: (x) => visuals.codeAt(x, bar) })) visuals.setText(overlay.canvas);
  visuals.draw({
    time: performance.now() / 1000, bar, beat: (bar * 4) % 1,
    kick: env(['bd'], 7), snare: env(['sd', 'cp', 'rim'], 9), hat: env(['hh', 'oh'], 18),
    bass: engine.envelope((h) => h.part === 'bass', 8), synth: engine.envelope((h) => h.part === 'synth', 6), voice: engine.envelope((h) => h.part === 'voice', 2),
  }, engine.macrosAt(bar), { city: !state.blackout, visual: !state.blackout && !state.visual.mute, points: !state.blackout && !state.points.mute, light: state.blackout ? 0 : glow });
}

// 描画が止まる背面タブでも小節の報告は続ける
setInterval(() => {
  if (!engine.playing) return;
  const bar = Math.floor(engine.cycle());
  if (bar !== reported) send({ type: 'bar', bar: (reported = bar) });
}, 40);

let ready = false;
$('#gate').addEventListener('click', async () => {
  try {
    if (!ready) { await engine.init(); ready = true; requestAnimationFrame(frame); }
    replaced = false;
    connect();
    $('#gate').hidden = true;
    document.body.style.cursor = 'none';
  } catch (e) {
    console.error(e);
    $('#gate span').textContent = `準備に失敗しました: ${e instanceof Error ? e.message : e}`;
  }
});
document.addEventListener('keydown', (e) => { if (e.key === 'f') void document.documentElement.requestFullscreen(); });
Object.assign(window, { livedeck: { engine, visuals, overlay } }); // 動作確認用
