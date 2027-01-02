// 公開データから街（.city）を作る。使い方: bun run city haneda
// 建物と橋は PLATEAU の 3D Tiles、道路・線路・滑走路・水面・地面の高さは国土地理院のタイルを使う。
import { VectorTile } from '@mapbox/vector-tile';
import draco3d from 'draco3d';
import earcut from 'earcut';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PbfReader } from 'pbf';
import { type AreaPlan, PLANS } from './areas';

type V3 = [number, number, number];
type P2 = [number, number];
interface Solid { id: string; name: string; lon: number; lat: number; z0: number; /** 三角形ごとに3点。東・北・上（m） */ points: V3[]; /** 平面の形。地図から立ち上げた建物だけが持つ */ rings?: P2[][]; /** 地図のタイルの切れ目にある点。ここの辺は描かない */ seams?: Map<string, string[]>; /** 面の角のほかに描く線。2点ずつ */ lines?: V3[] }

const id = process.argv[2] ?? '', plan = Object.hasOwn(PLANS, id) ? PLANS[id] : undefined;
if (!plan) { console.error(`使い方: bun run city <${Object.keys(PLANS).join(' | ')}>`); process.exit(1); }
const GRID_HALF = 1800, TERRAIN = 48, WATER = 512, RAD = Math.PI / 180;
const [lon0, lat0] = plan.center;

const pooled = async <T, R>(items: T[], f: (x: T) => Promise<R>, n = 8): Promise<R[]> => {
  const out: R[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (next < items.length) { const i = next++; out[i] = await f(items[i]!); } }));
  return out;
};
/** 404 は「その場所にデータが無い」なので undefined を返す */
async function download(url: string): Promise<Uint8Array | undefined> {
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (r.status === 404) return undefined;
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
  return new Uint8Array(await r.arrayBuffer());
}
const json = async (url: string) => JSON.parse(new TextDecoder().decode((await download(url)) ?? (() => { throw new Error(`ありません: ${url}`); })()));

// ---- 座標。地球の中心からの位置（ECEF）と、中心から見た東・北・上 ----
const E2 = 0.00669437999014, AXIS = 6378137;
function ecef(lon: number, lat: number): V3 {
  const s = Math.sin(lat * RAD), c = Math.cos(lat * RAD), n = AXIS / Math.sqrt(1 - E2 * s * s);
  return [n * c * Math.cos(lon * RAD), n * c * Math.sin(lon * RAD), n * (1 - E2) * s];
}
const origin = ecef(lon0, lat0), sinLon = Math.sin(lon0 * RAD), cosLon = Math.cos(lon0 * RAD), sinLat = Math.sin(lat0 * RAD), cosLat = Math.cos(lat0 * RAD);
function local(p: V3): V3 {
  const x = p[0] - origin[0], y = p[1] - origin[1], z = p[2] - origin[2];
  const east = -sinLon * x + cosLon * y, north = -sinLat * cosLon * x - sinLat * sinLon * y + cosLat * z;
  const up = cosLat * cosLon * x + cosLat * sinLon * y + sinLat * z;
  return [east, north, up + (east * east + north * north) / (2 * AXIS)]; // 地球の丸みで下がるぶんを戻す
}
const flat = (lon: number, lat: number) => { const [x, y] = local(ecef(lon, lat)); return [x, y] as const; };

// ---- PLATEAU ----
const draco = await draco3d.createDecoderModule({});
/** タイル1枚を読む。b3dm（3D Tiles 1.0）と glb（1.1）では、建物の情報の入れ方だけが違う */
function readTile(b: Uint8Array): Solid[] {
  const view = new DataView(b.buffer, b.byteOffset, b.byteLength), u32 = (at: number) => view.getUint32(at, true), text = (at: number, n: number) => new TextDecoder().decode(b.subarray(at, at + n));
  const old = text(0, 4) === 'b3dm';
  if (old && !u32(20)) return []; // 建物の番号がない、遠景用の粗いタイル
  const table = old ? 28 + u32(12) + u32(16) : 0, extra = table + (old ? u32(20) : 0), glb = old ? extra + u32(24) : 0;
  if (text(glb, 4) !== 'glTF') throw new Error('知らない形式のタイルです');
  const size = u32(glb + 12), gltf = JSON.parse(text(glb + 20, size)), bin = glb + 20 + size + 8;
  const center: V3 = [0, 0, 0], start = (i: number): number => bin + (gltf.bufferViews[i].byteOffset ?? 0);
  let count: number, string: (k: string, i: number) => string, number: (k: string, i: number) => number;
  if (old) {
    const batch = JSON.parse(text(table, u32(20)));
    (gltf.extensions?.CESIUM_RTC?.center ?? []).forEach((v: number, i: number) => { center[i] = v; });
    count = batch.gml_id.length;
    string = (k, i) => batch[k]?.[i] ?? '';
    number = (k, i) => (!batch[k] ? NaN : Array.isArray(batch[k]) ? batch[k][i] : view.getFloat64(extra + batch[k].byteOffset + i * 8, true));
  } else {
    const t = gltf.extensions?.EXT_structural_metadata?.propertyTables?.[0];
    if (!t) return [];
    const [x, y, z] = gltf.nodes?.[0]?.translation ?? [0, 0, 0];
    center.splice(0, 3, x, -z, y); // glTF は y が上
    count = t.count;
    string = (k, i) => { const p = t.properties[k]; if (!p) return ''; const from = u32(start(p.stringOffsets) + i * 4); return text(start(p.values) + from, u32(start(p.stringOffsets) + i * 4 + 4) - from); };
    number = (k, i) => (t.properties[k] ? view.getFloat64(start(t.properties[k].values) + i * 8, true) : NaN);
  }
  const solids: Solid[] = Array.from({ length: count }, (_, i) => ({ id: string('gml_id', i), name: string('gml:name', i), lon: number('_x', i), lat: number('_y', i), z0: number('_zmin', i), points: [] }));
  for (const mesh of gltf.meshes) for (const prim of mesh.primitives) {
    const packed = prim.extensions?.KHR_draco_mesh_compression, id = old ? '_BATCHID' : '_FEATURE_ID_0';
    const add = (corner: number[], pos: (i: number) => number, owner: (i: number) => number) => solids[Math.round(owner(corner[0]!))]!.points.push(...corner.map((i) => local([center[0] + pos(i * 3), center[1] - pos(i * 3 + 2), center[2] + pos(i * 3 + 1)])));
    if (!packed) {
      const other = gltf.extensionsRequired?.filter((e: string) => e !== 'CESIUM_RTC') ?? [];
      if (other.length || (prim.mode ?? 4) !== 4) throw new Error(`対応していない形式です: ${other.join(', ') || `mode ${prim.mode}`}`);
      const read = (index: number) => {
        const a = gltf.accessors[index], [bytes, get] = ({ 5121: [1, 'getUint8'], 5123: [2, 'getUint16'], 5125: [4, 'getUint32'], 5126: [4, 'getFloat32'] } as const)[a.componentType as 5121]!;
        const n = a.type === 'VEC3' ? 3 : 1, from = start(a.bufferView) + (a.byteOffset ?? 0), stride = gltf.bufferViews[a.bufferView].byteStride ?? bytes * n;
        return { count: a.count as number, get: (i: number) => (view[get] as (at: number, little: boolean) => number).call(view, from + Math.floor(i / n) * stride + (i % n) * bytes, true) };
      };
      const pos = read(prim.attributes.POSITION), owner = read(prim.attributes[id]), corners = prim.indices === undefined ? { count: pos.count, get: (i: number) => i } : read(prim.indices);
      for (let f = 0; f + 2 < corners.count; f += 3) add([corners.get(f), corners.get(f + 1), corners.get(f + 2)], pos.get, owner.get);
      continue;
    }
    const at = start(packed.bufferView), decoder = new draco.Decoder(), m = new draco.Mesh(), raw = new draco.DecoderBuffer();
    const bytes = b.subarray(at, at + gltf.bufferViews[packed.bufferView].byteLength);
    raw.Init(new Int8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), bytes.byteLength);
    const status = decoder.DecodeBufferToMesh(raw, m);
    if (!status.ok()) throw new Error(status.error_msg());
    const read = (key: string) => { const a = new draco.DracoFloat32Array(); decoder.GetAttributeFloatForAllPoints(m, decoder.GetAttributeByUniqueId(m, packed.attributes[key]), a); return a; };
    const pos = read('POSITION'), owner = read(id), tri = new draco.DracoInt32Array();
    for (let f = 0; f < m.num_faces(); f++) {
      decoder.GetFaceFromMesh(m, f, tri);
      add([tri.GetValue(0), tri.GetValue(1), tri.GetValue(2)], (i) => pos.GetValue(i), (i) => owner.GetValue(i));
    }
    for (const x of [pos, owner, tri, raw, m, decoder]) draco.destroy(x);
  }
  return solids;
}
async function solidsOf(url: string): Promise<Solid[]> {
  const near = { lon: (plan!.radius + 200) / (111320 * cosLat), lat: (plan!.radius + 200) / 110950 }, tiles: { url: string; depth: number }[] = [];
  const walk = (t: any, depth: number) => {
    const r = t.boundingVolume.region?.map((v: number) => v / RAD);
    if (r && (r[0] > lon0 + near.lon || r[2] < lon0 - near.lon || r[1] > lat0 + near.lat || r[3] < lat0 - near.lat)) return;
    for (const c of t.contents ?? [t.content]) if (c?.uri ?? c?.url) tiles.push({ url: new URL(c.uri ?? c.url, url).href, depth });
    for (const c of t.children ?? []) walk(c, depth + 1);
  };
  walk((await json(url)).root, 0);
  // 粗いタイルにも同じ建物が入っているので、いちばん細かいものを採る
  const found = new Map<string, Solid>();
  const read = await pooled(tiles.sort((a, b) => b.depth - a.depth), async (t) => { const b = await download(t.url); return b ? readTile(b) : []; });
  for (const s of read.flat()) if (!found.has(s.id) && s.points.length) found.set(s.id, s);
  return [...found.values()];
}

// ---- 国土地理院のタイル ----
const tileAt = (lon: number, lat: number, z: number) => [((lon + 180) / 360) * 2 ** z, ((1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2) * 2 ** z] as const;
const lonLat = (x: number, y: number, z: number) => [(x / 2 ** z) * 360 - 180, Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / RAD] as const;
function around(z: number) {
  const dLon = (GRID_HALF * 1.02) / (111320 * cosLat), dLat = (GRID_HALF * 1.02) / 110950;
  const [x0, y0] = tileAt(lon0 - dLon, lat0 + dLat, z), [x1, y1] = tileAt(lon0 + dLon, lat0 - dLat, z), out: [number, number][] = [];
  for (let y = Math.floor(y0); y <= y1; y++) for (let x = Math.floor(x0); x <= x1; x++) out.push([x, y]);
  return out;
}
const GSI = 'https://cyberjapandata.gsi.go.jp/xyz';
type Heights = Map<string, number[][]>;
async function heights(layer: string, z: number): Promise<Heights> {
  const out: Heights = new Map();
  await pooled(around(z), async ([x, y]) => {
    const b = await download(`${GSI}/${layer}/${z}/${x}/${y}.txt`);
    if (b) out.set(`${x}/${y}`, new TextDecoder().decode(b).trim().split('\n').map((r) => r.split(',').map((v) => (v === 'e' ? NaN : Number(v)))));
  });
  return out;
}
const [fine, coarse] = await Promise.all([heights('dem5a', 15), heights('dem', 14)]);
const FROM: [Heights, number][] = [[fine, 15], [coarse, 14]];
/** 海など、測っていない場所は 0m とする */
function ground(lon: number, lat: number): number {
  for (const [map, z] of FROM) {
    const [x, y] = tileAt(lon, lat, z), v = map.get(`${Math.floor(x)}/${Math.floor(y)}`)?.[Math.floor((y % 1) * 256)]?.[Math.floor((x % 1) * 256)];
    if (v !== undefined && !Number.isNaN(v)) return v;
  }
  return 0;
}
const g0 = ground(lon0, lat0);

const clamp16 = (v: number) => Math.max(-32767, Math.min(32767, Math.round(v)));
const roads: number[] = [], rings: [number, number][][][] = [];
const Z = 15;
await pooled(around(Z), async ([tx, ty]) => {
  let b = await download(`${GSI}/optimal_bvmap-v1/${Z}/${tx}/${ty}.pbf`);
  if (!b) return;
  if (b[0] === 0x1f) b = Bun.gunzipSync(b as Uint8Array<ArrayBuffer>);
  const tile = new VectorTile(new PbfReader(b));
  for (const [name, layer] of Object.entries(tile.layers)) {
    const line = ['RdCL', 'RailCL', 'SpcfArea', 'StrctArea'].includes(name);
    if (!line && name !== 'WA') continue;
    for (let i = 0; i < layer.length; i++) {
      const f = layer.feature(i), p = f.properties, size = layer.extent;
      if (/トンネル|地下/.test(String(p.vt_railstate ?? '')) || (name === 'RdCL' && Number(p.vt_code) % 10 === 4)) continue; // 地中を通るもの
      const at = (x: number, y: number) => { const [lon, lat] = lonLat(tx + x / size, ty + y / size, Z); return [lon, lat, ...flat(lon, lat)] as const; };
      const shape = f.loadGeometry();
      if (!line) { rings.push(shape.map((r) => r.map((q) => { const [, , x, y] = at(q.x, q.y); return [x, y] as [number, number]; }))); continue; }
      for (const r of shape) for (let j = 1; j < r.length; j++) {
        const a = r[j - 1]!, c = r[j]!;
        const out = (v: number, w: number) => (v <= 0 && w <= 0) || (v >= size && w >= size);
        if (out(a.x, c.x) || out(a.y, c.y)) continue; // タイルの切れ目の線
        const ends = [at(a.x, a.y), at(c.x, c.y)];
        if (ends.some(([, , x, y]) => Math.hypot(x, y) > GRID_HALF)) continue;
        for (const [lon, lat, x, y] of ends) roads.push(clamp16(x * 10), clamp16(y * 10), clamp16((ground(lon, lat) - g0) * 10 + 3), name === 'SpcfArea' && plan.airport ? 1 : 0); // 最後は飛行場の線の印
      }
    }
  }
});

/** 水面の形を塗る。縁をなめらかにするため縦横3倍で塗って平均する */
function paintWater(): Uint8Array {
  const n = WATER * 3, big = new Uint8Array(n * n), px = (v: number) => ((v / GRID_HALF + 1) / 2) * n - 0.5;
  for (const shape of rings) {
    const edges = shape.flatMap((r) => r.map((p, i) => [px(p[0]), px(p[1]), px(r[(i + 1) % r.length]![0]), px(r[(i + 1) % r.length]![1])] as const));
    const ys = edges.flatMap((e) => [e[1], e[3]]);
    for (let y = Math.max(0, Math.ceil(ys.reduce((a, b) => Math.min(a, b), n))); y <= Math.min(n - 1, ys.reduce((a, b) => Math.max(a, b), 0)); y++) {
      const cross = edges.filter((e) => e[1] <= y !== e[3] <= y).map((e) => e[0] + ((y - e[1]) / (e[3] - e[1])) * (e[2] - e[0])).sort((a, b) => a - b);
      for (let i = 0; i + 1 < cross.length; i += 2) big.fill(1, y * n + Math.min(n, Math.max(0, Math.ceil(cross[i]!))), y * n + Math.min(n, Math.max(0, Math.floor(cross[i + 1]!) + 1)));
    }
  }
  return Uint8Array.from({ length: WATER * WATER }, (_, i) => {
    const x = (i % WATER) * 3, y = Math.floor(i / WATER) * 3;
    let s = 0;
    for (let b = 0; b < 3; b++) for (let a = 0; a < 3; a++) s += big[(y + b) * n + x + a]!;
    return Math.round((s / 9) * 255);
  });
}

// ---- 地図の建物の形を立ち上げる（PLATEAU に建物がない街） ----
const inside = (rings: P2[][], x: number, y: number) => rings.reduce((odd, r) => r.reduce((o, [x1, y1], i) => {
  const [x2, y2] = r[(i + 1) % r.length]!;
  return y1 > y !== y2 > y && x < x1 + ((y - y1) / (y2 - y1)) * (x2 - x1) ? !o : o;
}, odd), false);
/** 点から建物の縁までの距離 */
const gapTo = (rings: P2[][], x: number, y: number) => Math.min(...rings.flatMap((r) => r.map(([a, b], i) => {
  const [c, d] = r[(i + 1) % r.length]!, t = Math.max(0, Math.min(1, ((x - a) * (c - a) + (y - b) * (d - b)) / ((c - a) ** 2 + (d - b) ** 2 || 1)));
  return Math.hypot(a + (c - a) * t - x, b + (d - b) * t - y);
})));
const spanOf = (r: P2[]) => r.reduce((s, [x, y], i) => { const [a, b] = r[(i + 1) % r.length]!; return s + (x * b - a * y) / 2; }, 0);
const seamKey = (x: number, y: number) => `${clamp16(x * 10)},${clamp16(y * 10)}`;
/** タイルの外へはみ出した分を切る。隣のタイルにも同じ部分が入っているため */
function clip(ring: P2[], size: number): P2[] {
  let out = ring;
  for (const [axis, edge, sign] of [[0, 0, 1], [0, size, -1], [1, 0, 1], [1, size, -1]] as const) {
    const from = out;
    out = [];
    from.forEach((b, i) => {
      const a = from[(i + from.length - 1) % from.length]!, da = (a[axis] - edge) * sign, db = (b[axis] - edge) * sign;
      if (da < 0 !== db < 0) { const t = da / (da - db), p: P2 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; p[axis] = edge; out.push(p); }
      if (db >= 0) out.push(b);
    });
  }
  return out;
}
async function footprints(): Promise<Solid[]> {
  const z = 16;
  interface Piece { code: number; polygon: P2[][]; cuts: { line: string; from: number; to: number }[]; seams: Map<string, string[]>; root: Piece }
  const pieces: Piece[] = [];
  await pooled(around(z), async ([tx, ty]) => {
    let b = await download(`${GSI}/optimal_bvmap-v1/${z}/${tx}/${ty}.pbf`);
    if (!b) return;
    if (b[0] === 0x1f) b = Bun.gunzipSync(b as Uint8Array<ArrayBuffer>);
    const layer = new VectorTile(new PbfReader(b)).layers.BldA;
    for (let i = 0; i < (layer?.length ?? 0); i++) {
      const f = layer!.feature(i), size = layer!.extent, groups: P2[][][] = [];
      for (const raw of f.loadGeometry()) {
        const ring = raw.slice(0, -1).map((p): P2 => [p.x, p.y]), last = groups.at(-1);
        if (spanOf(ring) > 0 || !last) groups.push([ring]); else last.push(ring); // 正の向きが外側、逆が穴
      }
      for (const group of groups) {
        const cut = group.map((r) => clip(r, size)).filter((r) => r.length > 2 && Math.abs(spanOf(r)) > 1);
        if (!cut.length) continue;
        const p = { code: Number(f.properties.vt_code), cuts: [], seams: new Map() } as unknown as Piece;
        p.root = p;
        p.polygon = cut.map((r) => r.map((q, j) => {
          const next = r[(j + 1) % r.length]!, at = flat(...lonLat(tx + q[0] / size, ty + q[1] / size, z));
          for (const k of [0, 1] as const) if (q[k] === 0 || q[k] === size) {
            const line = `${k}:${(k ? ty : tx) + q[k] / size}`, o = (k ? tx : ty) * size;
            p.seams.set(seamKey(...at), [...(p.seams.get(seamKey(...at)) ?? []), line]);
            if (next[k] === q[k]) p.cuts.push({ line, from: o + Math.min(q[1 - k]!, next[1 - k]!), to: o + Math.max(q[1 - k]!, next[1 - k]!) });
          }
          return [at[0], at[1]] as P2;
        }));
        pieces.push(p);
      }
    }
  });
  // 切れ目で接しているものは、もとは1つの建物
  const top = (p: Piece): Piece => (p.root === p ? p : (p.root = top(p.root))), lines = new Map<string, { p: Piece; from: number; to: number }[]>();
  for (const p of pieces) for (const c of p.cuts) {
    const near = lines.get(c.line) ?? [];
    for (const n of near) if (n.p.code === p.code && Math.min(n.to, c.to) - Math.max(n.from, c.from) > 4) top(p).root = top(n.p);
    near.push({ p, ...c });
    lines.set(c.line, near);
  }
  const whole = new Map<Piece, Piece[]>();
  for (const p of pieces) whole.set(top(p), [...(whole.get(top(p)) ?? []), p]);
  const known = (plan!.heights ?? []).map(([lon, lat, h]) => ({ at: flat(lon, lat), h }));
  const groups = [...whole.values()].map((parts) => ({ parts, rings: parts.flatMap((p) => p.polygon), h: 0 }));
  for (const [i, k] of known.entries()) {
    // 凹んだ建物では代表点が外に落ちるので、含むものがなければ近くのものにする
    const over = groups.filter((g) => inside(g.rings, ...k.at)), near = groups.map((g) => ({ g, d: gapTo(g.rings, ...k.at) })).reduce((a, b) => (b.d < a.d ? b : a), { g: groups[0]!, d: Infinity });
    if (!over.length) console.warn(`高さ ${k.h}m の位置 ${plan!.heights![i]!.slice(0, 2)} に建物がありません。${near.d < 40 ? `${near.d.toFixed(0)}m 隣の建物に使います` : `いちばん近い建物まで ${near.d.toFixed(0)}m`}`);
    for (const g of over.length ? over : near.d < 40 ? [near.g] : []) g.h = Math.max(g.h, k.h);
  }
  const solids = groups.map(({ parts, rings, h: given }, i): Solid => {
    const area = Math.abs(parts.reduce((s, p) => s + p.polygon.reduce((a, r) => a + spanOf(r), 0), 0));
    const h = given || (area > 1000 ? 10 : 6.5); // 地図に高さはないので、調べたもの以外は仮の高さ
    const all = rings.flat(), cx = all.reduce((s, p) => s + p[0], 0) / all.length, cy = all.reduce((s, p) => s + p[1], 0) / all.length;
    const z0 = ground(lon0 + cx / (111320 * cosLat), lat0 + cy / 110950), points: V3[] = [], seams = new Map(parts.flatMap((p) => [...p.seams]));
    for (const { polygon } of parts) {
      const list = polygon.flat(), holes: number[] = [];
      polygon.slice(0, -1).reduce((n, r) => { holes.push(n + r.length); return n + r.length; }, 0);
      for (const k of earcut(list.flat(), holes)) points.push([...list[k]!, z0 + h]);
      for (const r of polygon) r.forEach((a, j) => {
        const b = r[(j + 1) % r.length]!;
        if (seams.get(seamKey(...a))?.some((l) => seams.get(seamKey(...b))?.includes(l))) return; // 切れ目に壁は立てない
        points.push([...a, z0], [...b, z0], [...b, z0 + h], [...a, z0], [...b, z0 + h], [...a, z0 + h]);
      });
    }
    return { id: `map-${i}`, name: '', lon: NaN, lat: NaN, z0, points, rings, seams };
  });
  return solids;
}
/** 管制塔。地図では足もとの建物と区別できないので、細い塔を立てる */
const towers = (plan.towers ?? []).map(([lon, lat, h], i): Solid => {
  const [x, y] = flat(lon, lat), z0 = ground(lon, lat), points: V3[] = [];
  const at = (k: number, r: number, z: number): V3 => [x + r * Math.cos((k * Math.PI) / 4), y + r * Math.sin((k * Math.PI) / 4), z0 + z];
  const steps = [[5, 0], [5, h - 12], [9, h - 8], [9, h - 3], [6, h]] as const;
  for (let k = 0; k < 8; k++) {
    steps.slice(1).forEach(([r, z], j) => { const [r0, z1] = steps[j]!; points.push(at(k, r0, z1), at(k + 1, r0, z1), at(k + 1, r, z), at(k, r0, z1), at(k + 1, r, z), at(k, r, z)); });
    points.push(at(k, 6, h), at(k + 1, 6, h), [x, y, z0 + h]);
  }
  return { id: `tower-${i}`, name: '管制塔', lon, lat, z0, points };
});

// ---- 建物を集める ----
const all: any[] = !plan.cities.length ? [] : (await json('https://api.plateauview.mlit.go.jp/datacatalog/plateau-datasets')).datasets;
const sources = plan.cities.flatMap((code) => ['bldg', 'brid'].flatMap((type) => {
  const mine = all.filter((d) => (d.ward_code ?? d.city_code) === code && d.type_en === type && d.format === '3D Tiles' && ['1', '2'].includes(String(d.lod)));
  // 新しい年、細かい形、絵のないもの（軽い）の順に選ぶ
  const best = mine.sort((a, b) => b.year - a.year || Number(b.lod) - Number(a.lod) || Number(a.texture) - Number(b.texture))[0];
  if (!best) { if (type === 'bldg') throw new Error(`${code} の建物データがありません`); return []; }
  console.log(`${best.city}${best.ward ?? ''} ${best.name} LOD${best.lod} ${best.year}年`);
  return [{ type, url: best.url as string }];
}));
const unique = new Map<string, Solid & { bridge: boolean }>();
for (const [i, list] of (await Promise.all(sources.map((s) => solidsOf(s.url)))).entries()) for (const s of list) if (!unique.has(s.id)) unique.set(s.id, { ...s, bridge: sources[i]!.type === 'brid' });
if (plan.footprints) for (const s of await footprints()) unique.set(s.id, { ...s, bridge: false });
for (const s of towers) unique.set(s.id, { ...s, bridge: false });
const solids = [...unique.values()];

// 3D Tiles の高さは楕円体から、地図の高さは海面から測っている。その差を、両方がわかる建物から求める
const low = (s: Solid) => s.points.reduce((a, p) => Math.min(a, p[2]), Infinity), high = (s: Solid) => s.points.reduce((a, p) => Math.max(a, p[2]), -Infinity);
const gaps = solids.filter((s) => !Number.isNaN(s.z0)).map((s) => low(s) - s.z0).sort((a, b) => a - b), gap = gaps[gaps.length >> 1];
if (gap === undefined) throw new Error('高さの基準を決められません');
console.log(`海面との差 ${gap.toFixed(2)}m（ばらつき ${(gaps[Math.floor(gaps.length * 0.95)]! - gaps[Math.floor(gaps.length * 0.05)]!).toFixed(2)}m）、中心の地面 ${g0.toFixed(1)}m`);

const middle = (s: Solid) => { let x = 0, y = 0; for (const p of s.points) { x += p[0]; y += p[1]; } return [x / s.points.length, y / s.points.length] as const; };
const marked = new Set<Solid>(plan.marks.flatMap(([lon, lat]) => {
  const [x, y] = flat(lon, lat), far = (s: Solid) => { const [a, b] = middle(s); return Math.hypot(a - x, b - y); };
  const tower = towers.findIndex((t) => far(t) < 5);
  if (tower >= 0) return solids.filter((s) => s.id === `tower-${tower}`);
  const over = solids.filter((s) => s.rings && inside(s.rings, x, y));
  return over.length ? over : solids.filter((s) => s.bridge === !!plan.bridge).reduce((a, b) => (far(b) < far(a) ? b : a));
}));
function addDome(s: Solid, { edge, top, grid }: NonNullable<AreaPlan['dome']>) {
  const z0 = low(s), flatTop = high(s) - 0.5, roof = s.points.filter((p) => p[2] > flatTop), walls: V3[] = [];
  const span = (k: 0 | 1) => { const v = roof.map((p) => p[k]); return (Math.min(...v) + Math.max(...v)) / 2; };
  const cx = span(0), cy = span(1);
  // 真上から見た縁。中心から見た向きの順に並べる
  const rim = [...new Map(roof.map((p) => [seamKey(p[0], p[1]), [p[0] - cx, p[1] - cy] as P2])).values()].map((p) => ({ p, a: Math.atan2(p[1], p[0]) })).sort((a, b) => a.a - b.a).map((q) => q.p);
  for (let t = 0; t < s.points.length; t += 3) {
    const face = s.points.slice(t, t + 3);
    if (!face.every((p) => p[2] > flatTop)) walls.push(...face.map((p): V3 => [p[0], p[1], Math.min(p[2], z0 + edge)]));
  }
  const on = (x: number, y: number, r: number): V3 => [cx + x * r, cy + y * r, z0 + edge + (top - edge) * (1 - r * r)];
  const steps = 20;
  rim.forEach((a, i) => {
    const b = rim[(i + 1) % rim.length]!;
    for (let k = 0; k < steps; k++) {
      const r = k / steps, q = (k + 1) / steps;
      walls.push(on(...a, r), on(...a, q), on(...b, q));
      if (k) walls.push(on(...a, r), on(...b, q), on(...b, r));
    }
  });
  /** 中心からの割合。縁で1になる */
  const ratio = (x: number, y: number) => {
    for (const [i, a] of rim.entries()) {
      const b = rim[(i + 1) % rim.length]!, d = a[0] * b[1] - a[1] * b[0], u = (x * b[1] - y * b[0]) / d, v = (a[0] * y - a[1] * x) / d;
      if (u >= -1e-9 && v >= -1e-9) return u + v;
    }
    return 0;
  };
  s.lines = [];
  const reach = Math.ceil(150 / grid), at = (along: number, side: number, turn: number): V3 | undefined => {
    const x = (along - side * turn) * Math.SQRT1_2, y = (along * turn + side) * Math.SQRT1_2, r = ratio(x, y);
    return r < 1 ? [cx + x, cy + y, z0 + edge + (top - edge) * (1 - r * r) + 0.3] : undefined;
  };
  for (const turn of [1, -1]) for (let n = -reach + 0.5; n <= reach; n++) for (let d = -150; d < 150; d += 3) {
    const a = at(d, n * grid, turn), b = at(d + 3, n * grid, turn);
    if (a && b) s.lines.push(a, b);
  }
  s.points = walls;
}
if (plan.dome) for (const s of marked) addDome(s, plan.dome);
const chosen = solids.map((s) => ({ s, h: high(s) - low(s), d: Math.hypot(...middle(s)) }))
  .filter(({ s, h, d }) => marked.has(s) || (d < plan.radius && (h > 6 || d < 500 || s.bridge))).sort((a, b) => b.h - a.h);

// 目印を選ぶ手がかり
const spot = (s: Solid) => { const [x, y] = middle(s); return `[${(lon0 + x / (111320 * cosLat)).toFixed(5)}, ${(lat0 + y / 110950).toFixed(5)}]`; };
console.log(['目印: ' + [...marked].map((s) => `${s.name || '名前なし'} ${(high(s) - low(s)).toFixed(0)}m`).join('、'), '中心から700m以内の高い建物:',
  ...chosen.filter((c) => c.d < 700 && !c.s.bridge).slice(0, 6).map((c) => `  ${c.h.toFixed(0)}m ${c.s.name || '名前なし'} ${spot(c.s)}`)].join('\n'));

if (chosen.some((c) => c.s.bridge && c.h > 30)) console.log(`高い橋:\n${chosen.filter((c) => c.s.bridge && c.h > 30).slice(0, 12).map((c) => `  ${c.h.toFixed(0)}m ${c.s.name || '名前なし'} ${spot(c.s)}`).join('\n')}`);

const vertices: number[] = [], faces: number[] = [], edges: number[] = [];
for (const { s, h } of chosen) {
  const known = new Map<string, number>(), base = clamp16((low(s) - gap - g0) * 10), sides = new Map<string, { a: number; b: number; n: V3; sharp: boolean; count: number }>();
  const vertex = (p: V3) => {
    const q = [clamp16(p[0] * 10), clamp16(p[1] * 10), clamp16((p[2] - gap - g0) * 10)], key = q.join();
    let i = known.get(key);
    if (i === undefined) { known.set(key, (i = vertices.length / 6)); vertices.push(...q, base, clamp16(h * 10), marked.has(s) ? 1 : 0); }
    return i;
  };
  for (let t = 0; t < s.points.length; t += 3) {
    const [p, q, r] = [s.points[t]!, s.points[t + 1]!, s.points[t + 2]!], v = [vertex(p), vertex(q), vertex(r)];
    if (v[0] === v[1] || v[1] === v[2] || v[2] === v[0]) continue;
    faces.push(...v);
    const u = q.map((c, i) => c - p[i]!), w = r.map((c, i) => c - p[i]!), n: V3 = [u[1]! * w[2]! - u[2]! * w[1]!, u[2]! * w[0]! - u[0]! * w[2]!, u[0]! * w[1]! - u[1]! * w[0]!], l = Math.hypot(...n) || 1;
    for (let i = 0; i < 3; i++) {
      const a = Math.min(v[i]!, v[(i + 1) % 3]!), b = Math.max(v[i]!, v[(i + 1) % 3]!), key = `${a},${b}`, side = sides.get(key), unit: V3 = [n[0] / l, n[1] / l, n[2] / l];
      if (!side) sides.set(key, { a, b, n: unit, sharp: false, count: 1 });
      else { side.count++; side.sharp ||= Math.abs(side.n[0] * unit[0] + side.n[1] * unit[1] + side.n[2] * unit[2]) < 0.9; }
    }
  }
  for (let i = 0; i < (s.lines?.length ?? 0); i += 2) edges.push(vertex(s.lines![i]!), vertex(s.lines![i + 1]!));
  // 平らな面を三角形に割った線は捨て、角と縁だけを輪郭にする
  const curved = s.lines && plan.dome ? base + plan.dome.edge * 10 + 3 : Infinity; // ドームの屋根は格子だけを描く
  const lines = (i: number) => s.seams?.get(`${vertices[i * 6]},${vertices[i * 6 + 1]}`);
  for (const e of sides.values()) if (Math.max(vertices[e.a * 6 + 2]!, vertices[e.b * 6 + 2]!) < curved && (e.sharp || e.count === 1) && !lines(e.a)?.some((l) => lines(e.b)?.includes(l))) edges.push(e.a, e.b);
}

const terrain = Int16Array.from({ length: TERRAIN * TERRAIN }, (_, i) => {
  const x = ((i % TERRAIN) / (TERRAIN - 1) * 2 - 1) * GRID_HALF, y = (Math.floor(i / TERRAIN) / (TERRAIN - 1) * 2 - 1) * GRID_HALF;
  return clamp16((ground(lon0 + x / (111320 * cosLat), lat0 + y / 110950) - g0) * 10);
});

// ---- 書き出し ----
const parts = { vertices: Int16Array.from(vertices), faces: Uint32Array.from(faces), edges: Uint32Array.from(edges), roads: Int16Array.from(roads), terrain, water: paintWater() };
const sections: Record<string, [number, number]> = {}, body: Uint8Array[] = [];
let at = 0;
for (const [k, a] of Object.entries(parts)) {
  const pad = (4 - (at % 4)) % 4;
  body.push(new Uint8Array(pad), new Uint8Array(a.buffer, a.byteOffset, a.byteLength));
  sections[k] = [at + pad, a.length];
  at += pad + a.byteLength;
}
const meta = new TextEncoder().encode(JSON.stringify({ name: plan.name, landmark: plan.landmark, radius: plan.radius, terrainSize: TERRAIN, waterSize: WATER, gridHalf: GRID_HALF, camera: plan.camera, sections }));
const head = new Uint8Array(8 + meta.length + ((4 - (meta.length % 4)) % 4)).fill(32);
head.set(new TextEncoder().encode('CITY'));
new DataView(head.buffer).setUint32(4, head.length - 8, true);
head.set(meta, 8);
const dir = join(process.env.MEDIA_DIR ?? join(import.meta.dir, '../media'), 'city'), file = join(dir, `${id}.city`);
mkdirSync(dir, { recursive: true });
writeFileSync(file, Buffer.concat([head, ...body]));
console.log(`${file}\n建物と橋 ${chosen.length}、面 ${faces.length / 3}、線 ${edges.length / 2}、道路など ${roads.length / 8}、${((head.length + at) / 1e6).toFixed(1)}MB`);
