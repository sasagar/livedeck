// 客席に出す文字。canvas に描いて映像の最後の段へ渡すので、万華鏡や敷き詰めに文字も巻き込まれる。
import { cellAt, CELLS, DECKS, EQ, eqAt, swapEnd, type DeckId } from '../decks';
import { PARTS, SCREENS, type Part, type State } from '../types';
import type { Hit } from './engine';

const COLORS: Record<string, string> = { drums: '#ff8a3d', bass: '#ffd34d', synth: '#5ce0c6', voice: '#ff9ad5', visual: '#8fb4ff', points: '#c9a6ff', mixer: '#7be08a', vfx: '#ff7b6b' };
const CREW = ['conductor', 'drums', 'bass', 'synth', 'voice', 'mixer', 'visual', 'points', 'vfx', 'fixSound', 'fixLight', 'fixShape'];
const MONO = '"SF Mono", Menlo, "Hiragino Sans", monospace';
const FRESH = 1200;
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export interface View { state: State; bar: number; time: number; hits: Hit[]; music(deck: DeckId, part: Part): string; screen(slot: 'visual' | 'points'): string }

export class Overlay {
  readonly canvas = document.createElement('canvas');
  private g = this.canvas.getContext('2d')!;
  private shown = '';
  private seen = new Map<string, { code: string; at: number }>();

  /** 描き直したら true */
  render(w: number, h: number, v: View): boolean {
    const { state: s, bar } = v, now = performance.now();
    const visible = s.showCode && !s.blackout;
    const codes = visible ? [...DECKS.flatMap((d) => PARTS.map((p) => v.music(d, p))), ...SCREENS.map((x) => v.screen(x))] : [];
    const lit = visible ? v.hits.filter((x) => x.at <= v.time && x.end > v.time) : [];
    const next = s.next.find((c) => c.caption && c.bar !== undefined);
    const caption = s.now?.caption ?? '', soon = next ? `→ ${next.caption}  ${Math.max(1, Math.ceil(next.bar! - bar))}` : '';
    const busy = CREW.filter((r) => s.crew[r]?.busy);
    const cell = s.swap ? Math.max(-1, Math.min(CELLS, cellAt(s.swap, bar))) : -2;
    const beat = s.auto || s.autoFx ? Math.floor((1 - ((bar * 4) % 1)) * 6) : -1;
    const eqs = DECKS.map((d) => eqAt(s.decks[d].eq, d, s.swap, bar));
    const fresh = codes.map((code, i) => {
      const old = this.seen.get(String(i));
      if (old?.code !== code) this.seen.set(String(i), { code, at: old ? now : -FRESH });
      const age = now - this.seen.get(String(i))!.at;
      return calm.matches || age > FRESH ? 0 : Math.ceil((1 - age / FRESH) * 12) / 12;
    });
    const mutes = [...DECKS.flatMap((d) => PARTS.map((p) => s.decks[d].parts[p].mute)), s.visual.mute, s.points.mute];
    const key = visible ? JSON.stringify([w, h, codes, lit.map((x) => [x.deck, x.part, x.locations]), caption, soon, busy, cell, beat, fresh, eqs.map((e) => EQ.map((k) => e[k].toFixed(2))), mutes, s.focus, s.live, DECKS.map((d) => [s.decks[d].genre, s.decks[d].status])]) : `hidden ${w} ${h}`;
    if (key === this.shown) return false;
    this.shown = key;
    const { g, canvas } = this;
    const k = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.round(w * k)); canvas.height = Math.max(1, Math.round(h * k));
    if (!visible) return true;
    g.scale(k, k);
    g.textBaseline = 'middle';

    const size = Math.min(14, Math.max(10, w * 0.0076)), line = Math.round(size * 1.5), left = w * 0.02;
    let y = h - h * 0.02 - line;
    // 担当の点・今の言葉・次の言葉
    CREW.forEach((r, i) => {
      g.globalAlpha = busy.includes(r) ? 1 : 0.35;
      g.fillStyle = COLORS[r] ?? '#fff';
      g.beginPath(); g.arc(left + 6 + i * 11, y + line / 2, busy.includes(r) ? 4 : 2.7, 0, 7); g.fill();
    });
    if (beat >= 0) { g.globalAlpha = 0.25 + beat * 0.1; g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); g.roundRect(left - 3, y + line / 2 - 8, CREW.length * 11 + 7, 16, 8); g.stroke(); }
    g.font = `${size}px ${MONO}`;
    const x = left + CREW.length * 11 + 16, wide = g.measureText(caption).width;
    g.shadowColor = '#000'; g.shadowBlur = 5;
    g.globalAlpha = 1; g.fillStyle = '#fff'; g.fillText(caption, x, y + line / 2);
    g.globalAlpha = 0.65; g.fillText(soon, x + (caption ? wide + 14 : 0), y + line / 2);
    g.shadowBlur = 0;
    y -= line * 0.8;

    // デッキ。下から積む
    const width = w * 0.44;
    for (const d of [...DECKS].reverse()) {
      const on = s.swap && bar >= s.swap.start && bar < swapEnd(s.swap) ? ['+', d].includes(s.swap.cells[Math.max(0, cell)]!) : d === s.live;
      const k0 = DECKS.indexOf(d) * PARTS.length;
      for (const p of [...PARTS].reverse()) {
        const i = k0 + PARTS.indexOf(p), code = codes[i]!;
        if (p === 'voice' && code === 'silence') continue;
        const marks = lit.filter((q) => q.deck === d && q.part === p).flatMap((q) => q.locations);
        y -= this.block(code, left, y, width, size, line, { color: COLORS[p]!, alpha: mutes[i] ? 0.25 : on ? 1 : 0.38, lines: on || d === s.focus ? 5 : 2, fresh: fresh[i]!, marks }) + 3;
      }
      const deck = s.decks[d], word = s.swap ? (bar >= s.swap.start ? 'mixing' : d === s.live ? 'on air' : 'next') : d === s.live ? 'on air' : deck.status === 'writing' ? 'writing' : 'ready';
      y -= line;
      g.globalAlpha = on ? 1 : 0.5;
      g.font = `700 ${size}px ${MONO}`;
      const tag = ` deck ${d} `, tw = g.measureText(tag).width;
      g.fillStyle = on ? '#fff' : '#555'; g.fillRect(left, y + 1, tw, line - 3);
      g.fillStyle = on ? '#000' : '#fff'; g.fillText(tag, left, y + line / 2);
      g.font = `${size}px ${MONO}`;
      g.fillStyle = '#fff'; g.shadowBlur = 5; g.fillText(`${deck.genre}  ${word}`, left + tw + 8, y + line / 2); g.shadowBlur = 0;
      EQ.forEach((q, i) => {
        const ex = left + width - (3 - i) * 46;
        g.fillStyle = '#ffffff33'; g.fillRect(ex, y + line / 2 - 1, 38, 3);
        g.fillStyle = '#fff'; g.fillRect(ex, y + line / 2 - 1, 38 * eqs[DECKS.indexOf(d)]![q], 3);
      });
      y -= 8;
    }
    if (s.swap) { // 切り返しの順番
      const cw = width / CELLS;
      for (let i = 0; i < CELLS; i++) {
        const c = s.swap.cells[i]!;
        g.globalAlpha = i === cell ? 1 : i < cell ? 0.25 : 0.65;
        g.fillStyle = i === cell ? '#fff' : c === '+' ? '#7be08a' : c === 'A' ? '#8fb4ff' : '#ff8a3d';
        g.fillRect(left + i * cw, y - 7, cw - (i % 8 === 7 ? 2.5 : 1), i === cell ? 9 : 6);
      }
    }

    // 映像のコードは右下に、さらに小さく
    const small = Math.min(10.5, Math.max(8, w * 0.0054)), row = Math.round(small * 1.42);
    let gy = h - h * 0.02;
    for (const x of [...SCREENS].reverse()) {
      const i = DECKS.length * PARTS.length + SCREENS.indexOf(x);
      const gw = w * 0.31, gx = w - left - gw;
      gy -= this.block(codes[i]!, gx, gy, gw, small, row, { color: COLORS[x]!, alpha: mutes[i] ? 0.25 : 0.85, lines: Math.floor((h * 0.36) / row), fresh: fresh[i]!, marks: [] });
      g.globalAlpha = 0.9; g.fillStyle = COLORS[x]!; g.shadowBlur = 5;
      g.fillText(x === 'visual' ? 'main.frag' : 'points.vert', gx, gy - row * 0.6);
      g.shadowBlur = 0;
      gy -= row * 1.7;
    }
    g.globalAlpha = 1;
    return true;
  }

  /** 下端 bottom に合わせてコードを描き、高さを返す */
  private block(code: string, x: number, bottom: number, width: number, size: number, line: number, o: { color: string; alpha: number; lines: number; fresh: number; marks: { start: number; end: number }[] }) {
    const g = this.g;
    g.font = `${size}px ${MONO}`;
    const cw = g.measureText('M').width, cols = Math.max(10, Math.floor((width - 14) / cw));
    const rows: { text: string; from: number }[] = [];
    let from = 0;
    for (const part of code.split('\n')) {
      for (let i = 0; i === 0 || i < part.length; i += cols) rows.push({ text: part.slice(i, i + cols), from: from + i });
      from += part.length + 1;
    }
    const cut = rows.slice(0, o.lines), height = cut.length * line + 4, top = bottom - height;
    g.globalAlpha = o.alpha;
    g.fillStyle = '#0009'; g.fillRect(x, top, Math.max(...cut.map((r) => r.text.length)) * cw + 14, height);
    if (o.fresh) { g.globalAlpha = o.alpha * o.fresh * 0.6; g.fillStyle = '#fff'; g.fillRect(x, top, width, height); g.globalAlpha = o.alpha; }
    g.fillStyle = o.color; g.fillRect(x, top, 2, height);
    cut.forEach((r, i) => {
      const ty = top + 2 + (i + 0.5) * line;
      g.fillStyle = '#fff'; g.fillText(r.text, x + 8, ty);
      for (const m of o.marks) {
        const a = Math.max(m.start, r.from) - r.from, b = Math.min(m.end, r.from + r.text.length) - r.from;
        if (b <= a) continue;
        g.fillStyle = o.color; g.fillRect(x + 8 + a * cw, ty - line / 2 + 1, (b - a) * cw, line - 2);
        g.fillStyle = '#000'; g.fillText(r.text.slice(a, b), x + 8 + a * cw, ty);
      }
    });
    return height;
  }
}
