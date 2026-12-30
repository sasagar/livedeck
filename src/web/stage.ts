import { PARTS, type FromStage, type Part, type State, type ToStage } from '../types';
import { light } from '../ending';
import { Engine } from './engine';
import { Visuals } from './visuals';

const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q)!;
const engine = new Engine();
const visuals = new Visuals($<HTMLCanvasElement>('#view'));
const panes = Object.fromEntries(PARTS.map((p) => [p, $(`[data-part=${p}]`)])) as Record<Part, HTMLElement>;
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
      if (!wasPlaying) visuals.reset(m.state.visual.code);
      state = m.state;
      engine.apply(state);
      visuals.setImages(state.images, state.layer);
      if (wasPlaying !== engine.playing) reported = -1;
      $('#now').textContent = state.now?.caption ?? '';
      $('#caption').classList.toggle('auto', state.auto || state.autoFx);
      for (const dot of document.querySelectorAll<HTMLElement>('#crew i')) dot.classList.toggle('busy', Boolean(state.crew[dot.dataset.role!]?.busy));
      $('#code').hidden = !state.showCode || state.blackout;
      $('#caption').hidden = !state.showCode || state.blackout;
      for (const p of PARTS) panes[p].classList.toggle('muted', state.parts[p].mute);
      break;
    }
    case 'schedule': {
      const { id, slot, bar, code } = m.change;
      if (slot === 'visual') visuals.schedule(id, bar, code); else engine.schedule(slot, id, bar, code);
      break;
    }
    case 'cancel': engine.cancel(m.id); visuals.cancel(m.id); break;
    case 'check':
      try { visuals.check(m.code); send({ type: 'checked', id: m.id }); }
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

function connect() {
  ws = new WebSocket(`ws://${location.host}/ws/stage`);
  ws.onmessage = (e) => { try { receive(JSON.parse(e.data)); } catch (err) { console.error(err); problem(err); } };
  ws.onopen = () => {
    const bar = Math.floor(engine.cycle());
    reported = -1;
    send({ type: 'hello', resume: engine.playing && state ? {
      bpm: state.bpm, quantum: state.quantum, showCode: state.showCode, intake: state.intake, macros: state.macros, moves: state.moves, ending: state.ending, layer: state.layer, now: state.now, bar,
      codes: { drums: engine.codeAt('drums', bar), bass: engine.codeAt('bass', bar), synth: engine.codeAt('synth', bar), visual: visuals.codeAt(bar) },
      mute: { drums: state.parts.drums.mute, bass: state.parts.bass.mute, synth: state.parts.synth.mute, visual: state.visual.mute },
    } : undefined });
  };
  // サーバーが落ちても今の音と映像は続ける。戻ってきたらつなぎ直す
  ws.onclose = () => { if (!replaced) setTimeout(connect, 1000); };
}

function show(el: HTMLElement, code: string) {
  if (el.textContent === code) return;
  el.textContent = code;
  el.classList.remove('fresh');
  void el.offsetWidth;
  el.classList.add('fresh');
}

function highlight() {
  if (!('highlights' in CSS)) return;
  const now = engine.time(), ranges: Range[] = [];
  for (const h of engine.hits) {
    if (h.at > now || h.end < now) continue;
    const text = panes[h.part].firstChild;
    for (const { start, end } of h.locations) {
      if (!text || end > (text.textContent?.length ?? 0)) continue;
      const r = new Range();
      r.setStart(text, start); r.setEnd(text, end);
      ranges.push(r);
    }
  }
  CSS.highlights.set('hit', new Highlight(...ranges));
}

function frame() {
  requestAnimationFrame(frame);
  if (!state) return;
  const bar = engine.cycle();
  const glow = light(state.ending, bar);
  const env = (sounds: string[], k: number) => engine.envelope((h) => sounds.includes(h.sound), k);
  visuals.draw({
    time: performance.now() / 1000, bar, beat: (bar * 4) % 1,
    kick: env(['bd'], 7), snare: env(['sd', 'cp', 'rim'], 9), hat: env(['hh', 'oh'], 18),
    bass: engine.envelope((h) => h.part === 'bass', 8), synth: engine.envelope((h) => h.part === 'synth', 6),
  }, engine.macrosAt(bar), state.blackout || state.visual.mute, glow);
  $('#code').style.opacity = $('#caption').style.opacity = String(glow);
  for (const p of PARTS) show(panes[p], engine.codeAt(p, Math.floor(bar)));
  show($('#glsl'), visuals.codeAt(bar));
  const next = state.next.find((c) => c.caption && c.bar !== undefined);
  const label = next ? `${next.caption}　${Math.max(1, Math.ceil(next.bar! - bar))}` : '';
  if ($('#next').textContent !== label) $('#next').textContent = label;
  $('#caption').style.setProperty('--beat', String(1 - ((bar * 4) % 1)));
  highlight();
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
Object.assign(window, { livedeck: { engine, visuals } }); // 動作確認用
