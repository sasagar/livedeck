// 画像素材の置き場。番号（スロット）は映像コードから img(番号, …) で参照されるので、登録後は動かさない。
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { IMAGE_SLOTS, type Area, type ImageAsset } from './types';

const MAX_BYTES = 20 * 1024 * 1024;
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml' };

/** 名前や申告ではなく、中身で種類を決める */
export function sniff(b: Uint8Array): keyof typeof TYPES | undefined {
  const text = new TextDecoder('latin1').decode(b.subarray(0, 1024));
  if (text.startsWith('\x89PNG\r\n')) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (/^GIF8[79]a/.test(text)) return 'gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
  if (/^avi[fs]$/.test(text.slice(8, 12)) && text.slice(4, 8) === 'ftyp') return 'avif';
  if (/^(?:ï»¿)?\s*(?:<\?xml|<!--|<!DOCTYPE svg|<svg)/i.test(text) && /<svg[\s>]/i.test(new TextDecoder().decode(b))) return 'svg';
}

const clean = (s: string, max: number) => s.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').trim().slice(0, max);

export class Media {
  list: ImageAsset[] = [];
  constructor(private dir: string) {
    mkdirSync(dir, { recursive: true });
    try { this.list = JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')); }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${join(dir, 'index.json')} を読めません: ${e}`); }
  }

  add(bytes: Uint8Array, name: string, on: boolean): ImageAsset {
    if (bytes.length > MAX_BYTES) throw new Error('画像は1枚20MBまでです');
    const ext = sniff(bytes);
    if (!ext) throw new Error('対応していない形式です（PNG, JPEG, WebP, AVIF, GIF, SVG）');
    const slot = Array.from({ length: IMAGE_SLOTS }, (_, i) => i).find((i) => !this.list.some((a) => a.slot === i));
    if (slot === undefined) throw new Error(`画像は${IMAGE_SLOTS}枚までです。使わないものを外してください`);
    const id = `${crypto.randomUUID()}.${ext}`;
    writeFileSync(join(this.dir, id), bytes);
    const asset: ImageAsset = { id, slot, name: clean(name.replace(/\.\w+$/, ''), 40) || `画像${slot}`, on };
    this.save([...this.list, asset].sort((a, b) => a.slot - b.slot));
    return asset;
  }
  update(slot: number, patch: { name?: string; on?: boolean }) {
    this.find(slot);
    this.save(this.list.map((a) => (a.slot !== slot ? a : { ...a, on: patch.on ?? a.on, name: (patch.name && clean(patch.name, 40)) || a.name })));
  }
  remove(slot: number) {
    const a = this.find(slot);
    this.save(this.list.filter((x) => x !== a));
    rmSync(join(this.dir, a.id), { force: true });
  }
  serve(id: string): Response {
    if (!this.list.some((a) => a.id === id)) return new Response('not found', { status: 404 });
    // SVG を直接開いてもスクリプトが動かないようにする
    return new Response(Bun.file(join(this.dir, id)), { headers: { 'content-type': TYPES[id.split('.').at(-1)!]!, 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox", 'cache-control': 'private, max-age=31536000, immutable' } });
  }

  private find(slot: number) {
    const a = this.list.find((x) => x.slot === slot);
    if (!a) throw new Error(`${slot} 番の画像はありません`);
    return a;
  }
  private save(list: ImageAsset[]) {
    const tmp = join(this.dir, 'index.json.tmp');
    writeFileSync(tmp, JSON.stringify(list, null, 1));
    renameSync(tmp, join(this.dir, 'index.json'));
    this.list = list;
  }
}

/** 街のデータ。media/city/ に置いた .city を起動時に調べる */
export class Cities {
  readonly list: Area[];
  constructor(private dir: string) {
    const names = existsSync(dir) ? readdirSync(dir).filter((f) => /^[a-z0-9-]{1,40}\.city$/.test(f)).sort() : [];
    this.list = names.flatMap((f) => {
      try { return [{ id: f.slice(0, -5), name: clean(readCityHead(join(dir, f)), 40) || f.slice(0, -5) }]; }
      catch (e) { console.error(`${join(dir, f)} を使えません: ${e instanceof Error ? e.message : e}`); return []; }
    });
  }
  /** 受け取った名前からパスを作らず、調べておいた一覧から選ぶ */
  serve(id: string): Response {
    const area = this.list.find((a) => a.id === id), path = area && join(this.dir, `${area.id}.city`);
    if (!path || !existsSync(path)) return new Response('not found', { status: 404 });
    return new Response(Bun.file(path), { headers: { 'content-type': 'application/octet-stream', 'x-content-type-options': 'nosniff', 'cache-control': 'no-cache' } });
  }
}
/** 数十MBを読み込まないよう、先頭の説明だけを読んで地名を返す */
function readCityHead(path: string): string {
  const fd = openSync(path, 'r');
  try {
    const head = Buffer.alloc(8);
    if (readSync(fd, head, 0, 8, 0) < 8 || head.toString('latin1', 0, 4) !== 'CITY') throw new Error('街のデータではありません');
    const size = head.readUInt32LE(4);
    if (size > 65536) throw new Error('先頭の説明が長すぎます');
    const text = Buffer.alloc(size);
    readSync(fd, text, 0, size, 8);
    return String(JSON.parse(text.toString()).name ?? '');
  } finally { closeSync(fd); }
}
