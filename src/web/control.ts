import { GESTURE_NAMES, GESTURES, macrosAt, type Param } from '../automation';
import { cellAt, DECKS, EQ, eqAt, other, STYLE_NAMES, STYLES, swapEnd, type DeckId, type Style } from '../decks';
import { finalBar } from '../ending';
import { AUTO, isPart, SLOTS, type Command, type Cue, type Layer, type Macros, type Slot, type State } from '../types';

const $ = <T extends HTMLElement = HTMLElement>(q: string, root: ParentNode = document) => root.querySelector<T>(q)!;
const input = (q: string) => $<HTMLInputElement>(q);
const NAMES: Record<string, string> = { drums: 'ドラム', bass: 'ベース', synth: 'シンセ', voice: '声', visual: '映像（面）', points: '映像（点と線）', conductor: '指揮者', mixer: 'つなぎ', vfx: '映像の効果', fixSound: '音の直し', fixLight: '光の直し', fixShape: '形の直し' };
const FX: Record<Param, string> = { filter: 'フィルター', crush: '粗さ', space: '響き', kaleido: '万華鏡', glitch: '崩し', tile: '敷き詰め', trail: '残像', image: '画像', city: '街' };
const PROGRESS = { writing: '書いています', ready: '準備できました', failed: '見送り' };
/** 誰の、どんな言葉から来た指示か */
const describe = (c: Cue) => (c.caption && c.caption !== c.text ? `${c.by}「${c.text}」` : c.by);
let state: State | undefined;
let ws: WebSocket;
let barAt = 0;

const send = (c: Command) => { if (ws?.readyState === 1) ws.send(JSON.stringify(c)); };
const settings = (s: Partial<State>) => send({ type: 'settings', settings: s });
let editing: 'focus' | 'idle' = 'focus';
const editDeck = (s: State): DeckId => (editing === 'focus' ? s.focus : other(s.focus));
const track = (s: State, slot: Slot) => (isPart(slot) ? s.decks[editDeck(s)].parts[slot] : s[slot]);
const el = (tag: string, text = '', cls = '') => Object.assign(document.createElement(tag), { textContent: text, className: cls });

for (const slot of SLOTS) {
  const box = el('article', '', 'track');
  box.dataset.slot = slot;
  box.innerHTML = `<header><h2>${NAMES[slot]}</h2><small></small><button class="revert" hidden>戻す</button><button class="send">次の区切りで反映</button><button class="mute">ミュート</button></header><textarea spellcheck="false" aria-label="${NAMES[slot]}のコード" rows="${isPart(slot) ? 3 : 10}"></textarea>`;
  $('#tracks').append(box);
  const area = $<HTMLTextAreaElement>('textarea', box);
  const dirty = (on: boolean) => { box.classList.toggle('dirty', on); $('.revert', box).hidden = !on; };
  const submit = () => { send({ type: 'code', slot, code: area.value, ...(isPart(slot) && editing === 'idle' ? { deck: editDeck(state!) } : {}) }); dirty(false); };
  area.oninput = () => dirty(true);
  area.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } };
  $('.send', box).onclick = submit;
  $('.revert', box).onclick = () => { area.value = track(state!, slot).code; dirty(false); };
  $('.mute', box).onclick = () => send({ type: 'mix', mute: { [slot]: !track(state!, slot).mute } });
}

// ミュートは鳴っているデッキにだけ効くので、裏のデッキの編集中は押せない
for (const b of document.querySelectorAll<HTMLElement>('[data-edit]')) b.onclick = () => {
  editing = b.dataset.edit as typeof editing;
  for (const box of document.querySelectorAll('.track.dirty')) if (isPart((box as HTMLElement).dataset.slot as Slot)) $('.revert', box).click(); // 書きかけを別のデッキへ持ち込まない
  if (state) render(state);
};
for (const d of DECKS) {
  const box = $(`[data-deck=${d}]`);
  box.innerHTML = `<h2>デッキ ${d} <b></b> <small></small></h2>${EQ.map((k) => `<label class="row">${{ low: '低音', high: '高音', vol: '音量' }[k]} <input data-eq="${k}" type="range" min="0" max="1" step="0.01"></label>`).join('')}`;
  for (const i of box.querySelectorAll<HTMLInputElement>('input')) i.oninput = () => send({ type: 'eq', deck: d, [i.dataset.eq!]: Number(i.value) });
}
$('#cells').append(...Array.from({ length: 64 }, () => el('i')));
$('#style').append(...STYLE_NAMES.map((v) => Object.assign(document.createElement('option'), { value: v, textContent: STYLES[v].label })));
const nextTrack = (go: boolean) => {
  send({ type: 'next', genre: $<HTMLSelectElement>('#genre').value || undefined, text: input('#text').value.trim() || undefined, go });
  input('#text').value = '';
};
$('#nextTrack').onclick = () => nextTrack(true);
$('#load').onclick = () => nextTrack(false);
$('#go').onclick = () => send({ type: 'swap', style: $<HTMLSelectElement>('#style').value as Style });
$('#play').onclick = () => settings({ playing: !state?.playing });
$('#end').onclick = () => send(state?.ending ? { type: 'encore' } : { type: 'finish', bars: Number($<HTMLSelectElement>('#bars').value) });
$('#advance').onclick = () => send({ type: 'steer', auto: 'now' });
$('#keep').onclick = () => send({ type: 'steer', auto: 'hold' });
$('#blackout').onclick = () => settings({ blackout: !state?.blackout });
input('#bpm').onchange = (e) => settings({ bpm: Number((e.target as HTMLInputElement).value) });
$('#quantum').onchange = (e) => settings({ quantum: Number((e.target as HTMLSelectElement).value) });
input('#auto').onchange = () => settings({ auto: input('#auto').checked });
input('#autoFx').onchange = () => settings({ autoFx: input('#autoFx').checked });
input('#showCode').onchange = () => settings({ showCode: input('#showCode').checked });
input('#approve').onchange = () => settings({ intake: input('#approve').checked ? 'approve' : 'open' });
input('#space').oninput = () => send({ type: 'mix', macros: { space: Number(input('#space').value) } });
input('#image').oninput = () => send({ type: 'mix', macros: { image: Number(input('#image').value) } });
input('#city').oninput = () => send({ type: 'mix', macros: { city: Number(input('#city').value) } });
$('#area').onchange = () => send({ type: 'city', area: $<HTMLSelectElement>('#area').value });
$('#mode').onchange = () => send({ type: 'layer', mode: $<HTMLSelectElement>('#mode').value as Layer['mode'] });
$('#every').onchange = () => send({ type: 'layer', every: Number($<HTMLSelectElement>('#every').value) });
async function upload(files: Iterable<File>) {
  const errors: string[] = [];
  let done = 0;
  $('#upload').textContent = '読み込み中…';
  for (const f of files) {
    try {
      const r = await fetch(`/api/media?name=${encodeURIComponent(f.name)}`, { method: 'POST', body: f, headers: { 'content-type': 'application/octet-stream' } }).then((x) => x.json());
      if (r.ok) done++; else errors.push(`${f.name}: ${r.message}`);
    } catch { errors.push(`${f.name}: 送れませんでした`); }
  }
  $('#upload').textContent = [done ? `${done}枚を登録しました。「濃さ」を上げると客席に出ます。` : '', ...errors].filter(Boolean).join(' / ');
}
input('#files').onchange = () => { void upload([...input('#files').files!]); input('#files').value = ''; };
document.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); $('#drop').classList.add('over'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('#drop').classList.remove('over'); });
document.addEventListener('drop', (e) => { $('#drop').classList.remove('over'); if (e.dataTransfer?.files.length) { e.preventDefault(); void upload([...e.dataTransfer.files]); } });
let shownImages = '';
function renderImages(s: State) {
  const key = JSON.stringify(s.images);
  if (key === shownImages) return; // 名前の入力中に作り直さない
  shownImages = key;
  $('#images').replaceChildren(...s.images.map((a) => {
    const fig = el('figure', '', a.on ? 'on' : '');
    const pick = Object.assign(document.createElement('button'), { title: a.on ? '使うのをやめる' : '使う', onclick: () => send({ type: 'image', slot: a.slot, on: !a.on }) });
    pick.setAttribute('aria-pressed', String(a.on));
    pick.append(Object.assign(new Image(), { src: `/media/${a.id}`, alt: a.name }), el('b', String(a.slot)));
    const name = Object.assign(document.createElement('input'), { value: a.name, ariaLabel: `${a.slot}番の名前`, maxLength: 40 });
    name.onchange = () => send({ type: 'image', slot: a.slot, name: name.value });
    const remove = Object.assign(document.createElement('button'), { textContent: '外す', onclick: () => send({ type: 'image', slot: a.slot, remove: true }) });
    fig.append(pick, name, remove);
    return fig;
  }));
}

for (const name of GESTURE_NAMES) {
  const b = el('button', GESTURES[name].label);
  b.onclick = () => send({ type: 'automate', gesture: name });
  $('#gestures').append(b);
}
const reset = el('button', 'すべて戻す', 'reset');
reset.onclick = () => send({ type: 'release' });
$('#gestures').append(reset);
$('#direct').onsubmit = (e) => {
  e.preventDefault();
  const text = input('#text').value.trim();
  if (!text) return;
  send({ type: 'direct', text, target: ($<HTMLSelectElement>('#target').value || undefined) as Slot | undefined });
  input('#text').value = '';
};

for (const pad of document.querySelectorAll<HTMLElement>('.pad')) {
  const kx = pad.dataset.x as keyof Macros, ky = pad.dataset.y as keyof Macros, center = 'center' in pad.dataset;
  let queued: Partial<Macros> | undefined;
  const push = (x: number, y: number) => {
    if (!queued) requestAnimationFrame(() => { send({ type: 'mix', macros: queued }); queued = undefined; });
    queued = { [kx]: x, [ky]: y };
  };
  const move = (e: PointerEvent) => {
    const r = pad.getBoundingClientRect(), unit = (v: number) => Math.min(1, Math.max(0, v));
    const x = unit((e.clientX - r.left) / r.width);
    push(center ? x * 2 - 1 : x, unit(1 - (e.clientY - r.top) / r.height));
  };
  pad.onpointerdown = (e) => { pad.setPointerCapture(e.pointerId); move(e); };
  pad.onpointermove = (e) => { if (pad.hasPointerCapture(e.pointerId)) move(e); };
  pad.onpointerup = pad.onpointercancel = () => { if (!input('#hold').checked) push(0, 0); };
}

document.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).matches('input, textarea, select') || e.metaKey || e.ctrlKey) return;
  const slot = SLOTS[Number(e.key) - 1];
  if (slot && state) send({ type: 'mix', mute: { [slot]: !(isPart(slot) ? state.parts[slot] : state[slot]).mute } });
  if (e.key === '/') { e.preventDefault(); input('#text').focus(); }
});

function render(s: State) {
  if (s.bar !== state?.bar || s.playing !== state?.playing) barAt = performance.now();
  state = s;
  $('#play').textContent = s.playing ? '停止' : '再生';
  $('#play').classList.toggle('on', s.playing);
  $('#end').textContent = s.ending ? '締めるのをやめる' : '締める';
  $('#end').setAttribute('aria-pressed', String(Boolean(s.ending)));
  $<HTMLButtonElement>('#end').disabled = !(s.playing && s.stage);
  $('#bars').hidden = Boolean(s.ending);
  $('#blackout').setAttribute('aria-pressed', String(s.blackout));
  if (document.activeElement !== input('#bpm')) input('#bpm').value = String(s.bpm);
  $<HTMLSelectElement>('#quantum').value = String(s.quantum);
  input('#auto').checked = s.auto;
  renderImages(s);
  const area = $<HTMLSelectElement>('#area');
  if (area.childElementCount !== s.areas.length) area.replaceChildren(...s.areas.map((a) => new Option(a.name, a.id)));
  area.value = s.city?.area ?? '';
  area.disabled = input('#city').disabled = !s.areas.length;
  const fly = el('b');
  if (s.city && s.playing && s.stage && s.city.bar > s.bar) fly.dataset.bar = String(s.city.bar);
  $('#fly').replaceChildren(s.areas.length ? fly : 'データがありません（media/city/）');
  $<HTMLSelectElement>('#mode').value = s.layer.mode;
  $<HTMLSelectElement>('#every').value = String(s.layer.every);
  input('#autoFx').checked = s.autoFx;
  input('#showCode').checked = s.showCode;
  input('#approve').checked = s.intake === 'approve';
  $('#offline').textContent = s.stage ? '' : 'ステージがつながっていません。「ステージを開く」で開き、画面をクリックすると音が出ます。';
  for (const slot of SLOTS) {
    const box = $(`[data-slot=${slot}]`), t = track(s, slot), area = $<HTMLTextAreaElement>('textarea', box);
    if (!box.classList.contains('dirty') && area.value !== t.code) area.value = t.code;
    $('small', box).textContent = t.by;
    $('.mute', box).setAttribute('aria-pressed', String(t.mute));
    $<HTMLButtonElement>('.mute', box).disabled = isPart(slot) && editing === 'idle';
  }
  for (const b of document.querySelectorAll<HTMLElement>('[data-edit]')) {
    b.setAttribute('aria-pressed', String(b.dataset.edit === editing));
    b.textContent = b.dataset.edit === 'focus' ? `鳴っているデッキ ${s.focus}` : `裏のデッキ ${other(s.focus)}`;
  }
  for (const d of DECKS) {
    const box = $(`[data-deck=${d}]`), deck = s.decks[d];
    box.classList.toggle('on', d === s.live);
    $('h2 b', box).textContent = deck.genre;
    $('h2 small', box).textContent = d === s.live ? '放送中' : deck.status === 'writing' ? '書いています' : '待機中';
  }
  if ($('#genre').childElementCount === 1) $('#genre').append(...s.genres.map((g) => Object.assign(document.createElement('option'), { value: g, textContent: g })));
  const idle = s.decks[other(s.focus)], busySwap = Boolean(s.swap), live = s.playing && s.stage;
  $('#swap p').textContent = s.swap ? '' : idle.status === 'writing' ? `${idle.genre} を書いています` : `次は ${idle.genre}`;
  $<HTMLButtonElement>('#go').disabled = !live || busySwap || idle.status === 'writing' || Boolean(s.ending);
  $<HTMLButtonElement>('#nextTrack').disabled = !live || busySwap || Boolean(s.ending);
  $<HTMLButtonElement>('#load').disabled = busySwap || Boolean(s.ending);
  $('#crew').replaceChildren(...Object.entries(s.crew).map(([role, c]) =>
    el('span', `${NAMES[role]} (${c.model}) ${c.busy ? '考え中…' : c.ms ? `${(c.ms / 1000).toFixed(1)}秒` : '待機'}・${c.turns}回`, c.busy ? 'busy' : '')));
  const button = (label: string, fn: () => void) => { const b = el('button', label); b.onclick = fn; return b; };
  const item = (head: string, body: string, ...buttons: HTMLElement[]) => { const li = el('li'); li.append(el('b', head), body, el('br'), ...buttons); return li; };
  $('#moves').replaceChildren(...s.moves.map((m) => item(FX[m.param], `${m.loop ? '繰り返し中' : `${m.start + 1}〜${m.start + Math.ceil(m.points.at(-1)![0])}小節目`}（${m.by}）`, button('止める', () => send({ type: 'release', params: [m.param] })))));
  $('#inbox').replaceChildren(...s.inbox.map((i) => item(i.by, i.summary.slice(0, 300), button('通す', () => send({ type: 'inbox', id: i.id, accept: true })), button('見送る', () => send({ type: 'inbox', id: i.id, accept: false })))));
  $('#now p').textContent = s.now ? s.now.caption || s.now.text : 'まだ指示はありません';
  $('#now small').textContent = s.now ? describe(s.now) : '';
  const loose = s.queue.filter((q) => !s.next.some((c) => c.id === q.cue)); // 手で書いたコードと、遅れて届いた担当の分
  $('#next ul').replaceChildren(
    ...s.next.map((c) => {
      const li = el('li', '', c.by === AUTO ? 'by-auto' : ''), count = el('b', '', 'count');
      if (c.bar !== undefined) count.dataset.bar = String(c.bar); else count.textContent = '考え中';
      const head = el('p', c.caption || c.text), slots = el('span', '', 'slots');
      for (const slot of SLOTS) if (c.slots[slot]) slots.append(el('i', `${NAMES[slot]} ${PROGRESS[c.slots[slot]!]}`, `${slot} ${c.slots[slot]}`));
      li.append(count, head, el('small', describe(c)), slots, button('やめる', () => send({ type: 'cancel', id: c.id })));
      return li;
    }),
    ...loose.map((q) => {
      const li = el('li'), count = el('b', '', 'count');
      count.dataset.bar = String(q.bar);
      li.append(count, el('p', `${NAMES[q.slot]}のコード${q.deck && q.deck !== s.focus ? `（デッキ ${q.deck}）` : ''}`), el('small', q.by), button('やめる', () => send({ type: 'cancel', id: q.id })));
      return li;
    }));
  $<HTMLButtonElement>('#advance').disabled = !(s.playing && s.stage) || s.next.some((c) => c.by === AUTO);
  $<HTMLButtonElement>('#keep').disabled = !(s.playing && s.stage && s.auto);
  $('#log').replaceChildren(...s.log.toReversed().map((l) => { const li = el('li', '', l.kind); li.append(el('b', `${l.bar + 1} ${NAMES[l.who] ?? l.who}`), l.text); return li; }));
}

function tick() {
  requestAnimationFrame(tick);
  if (!state) return;
  const live = state.playing && state.stage;
  const pos = state.bar + (live ? Math.min(1, ((performance.now() - barAt) / 1000) * (state.bpm / 240)) : 0);
  const q = state.quantum;
  const macros = macrosAt(state.macros, live ? state.moves : [], pos);
  for (const pad of document.querySelectorAll<HTMLElement>('.pad')) {
    const kx = pad.dataset.x as Param, ky = pad.dataset.y as Param, x = macros[kx];
    const dot = $('i', pad);
    dot.style.left = `${('center' in pad.dataset ? (x + 1) / 2 : x) * 100}%`;
    dot.style.top = `${(1 - macros[ky]) * 100}%`;
    dot.classList.toggle('moving', state.moves.some((m) => m.param === kx || m.param === ky));
  }
  for (const d of DECKS) {
    const eq = eqAt(state.decks[d].eq, d, live ? state.swap : undefined, pos);
    for (const i of document.querySelectorAll<HTMLInputElement>(`[data-deck=${d}] input`)) if (!i.matches(':active')) i.value = String(eq[i.dataset.eq as keyof typeof eq]);
  }
  const w = state.swap, at = w ? cellAt(w, pos) : -1;
  [...$('#cells').children].forEach((c, i) => { const v = w?.cells[i] ?? ''; c.className = `${v === '+' ? 'both' : v}${i === at ? ' at' : i < at ? ' past' : ''}`; c.textContent = v; });
  if (w) $('#swap p').textContent = pos < w.start ? `あと${Math.ceil(w.start - pos)}小節でつなぎます` : `つないでいます（残り${Math.max(1, Math.ceil(swapEnd(w) - pos))}小節）`;
  for (const p of ['space', 'image', 'city'] as const) if (!input(`#${p}`).matches(':active')) input(`#${p}`).value = String(macros[p]);
  $('#clock b').textContent = live ? String(Math.floor(pos) + 1) : '–';
  $('#clock span').textContent = !live ? '停止中' : state.ending ? (pos < finalBar(state.ending) ? `終わりまで ${Math.ceil(finalBar(state.ending) - pos)}` : '余韻') : `次の区切り ${Math.ceil(q - (pos % q))}`;
  for (const b of document.querySelectorAll<HTMLElement>('[data-bar]')) b.textContent = live ? `あと${Math.max(1, Math.ceil(Number(b.dataset.bar) - pos))}小節` : '';
  $('#steer p').textContent = !state.auto ? 'オフ。押したときだけ展開します' : !live ? '再生すると始まります'
    : state.next.some((c) => c.by === AUTO) ? '次の展開を準備しています' : state.next.length ? 'あなたの指示を優先しています'
    : `あと${Math.max(1, Math.ceil((state.autoAt ?? 0) - pos))}小節で次を考えます`;
  $('#clock i').style.width = live ? `${((pos % q) / q) * 100}%` : '0';
}
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws/control`);
  ws.onmessage = (e) => render(JSON.parse(e.data));
  ws.onclose = () => { $('#offline').textContent = 'サーバーとつながっていません。つなぎ直しています…'; setTimeout(connect, 1000); };
}
connect();
tick();
