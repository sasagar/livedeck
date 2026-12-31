// ジャンルのパターンを AI に分析させ、リフの型を riffs.json に溜める。使い方: bun run riffs dubstep "half-time, wobbling bass"
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { compileMusic } from '../src/compile';
import { Player } from '../src/crew';
import { MUSIC_GUIDE } from '../src/guide';
import { RIFFS, RIFFS_FILE, type Riff } from '../src/riffs';

const genre = (process.argv[2] ?? '').trim().toLowerCase(), hint = process.argv[3] ?? '';
if (!/^[a-z0-9 -]{2,24}$/.test(genre)) { console.error('使い方: bun run riffs <ジャンル名（英数字）> ["補足"]'); process.exit(1); }
const analyst = new Player('リフ分析', process.env.MUSIC_MODEL ?? 'opus', `You analyse dance music genres and distil them into reusable Strudel riffs. Do not copy melodies of existing songs.
${MUSIC_GUIDE}
Think of the typical drum placement, bass movement and synth role, then reply ONLY with JSON, no fences: {"feel":"<English, max 20 words>","drums":"<expression>","bass":"<expression>","synth":"<expression>"}`, () => {});
let ask = `Genre: ${genre}. ${hint}\nReference for format:\n${JSON.stringify(RIFFS.acid)}`;
try {
  for (let i = 0; i < 3; i++) {
    const raw = await analyst.ask(ask);
    try {
      const j = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as Riff;
      for (const p of ['drums', 'bass', 'synth'] as const) { try { compileMusic(j[p]); } catch (e) { throw new Error(`${p}: ${(e as Error).message}`); } }
      const saved = existsSync(RIFFS_FILE) ? JSON.parse(readFileSync(RIFFS_FILE, 'utf8')) : {};
      writeFileSync(RIFFS_FILE, JSON.stringify({ ...saved, [genre]: { feel: String(j.feel).slice(0, 200), drums: j.drums, bass: j.bass, synth: j.synth } }, null, 2));
      console.log(`${genre} を加えました。サーバーを起動し直すと使えます。\n${j.feel}\n${j.drums}\n${j.bass}\n${j.synth}`);
      process.exitCode = 0;
      break;
    } catch (e) {
      ask = `Rejected: ${(e as Error).message}\nFix it and reply with the full JSON.`;
      console.error(`書き直させます: ${(e as Error).message}`);
      process.exitCode = 1;
    }
  }
} finally { analyst.stop(); }
