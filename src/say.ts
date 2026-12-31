// 声の担当の言葉を、Mac の読み上げで音声にする。文字はコマンドの引数ではなく標準入力で渡す。
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const MAX = 64;
const cache = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
let chain: Promise<unknown> = Promise.resolve();
export const canSay = process.platform === 'darwin';

export function say(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const known = cache.get(text);
  if (known) return known;
  const job = chain.then(() => render(text)); // 1つずつ作る
  chain = job.catch(() => cache.delete(text));
  cache.set(text, job);
  if (cache.size > MAX) cache.delete(cache.keys().next().value!);
  return job;
}

async function render(text: string) {
  const dir = mkdtempSync(join(tmpdir(), 'livedeck-say-'));
  const file = join(dir, 'a.wav');
  try {
    const voice = process.env.SAY_VOICE ?? (/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(text) ? 'Kyoko' : undefined);
    // 日本語の声は、最初の1回だけ用意に数秒かかる
    const proc = Bun.spawn(['say', ...(voice ? ['-v', voice] : []), '-o', file, '--data-format=LEI16@44100', '-f', '-'], { stdin: new Blob([text]), stdout: 'ignore', stderr: 'ignore', timeout: 25000 });
    if (await proc.exited) throw new Error('読み上げに失敗しました');
    return new Uint8Array(await Bun.file(file).arrayBuffer());
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
