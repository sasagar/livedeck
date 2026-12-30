import type { ServerWebSocket } from 'bun';
import { z } from 'zod';
import { GESTURE_NAMES, PARAMS } from './automation';
import { Crew } from './crew';
import { join } from 'node:path';
import { handleMcp } from './mcp';
import { Media } from './media';
import { checkVisual } from './compile';
import { Probe } from './probe';
import { Show } from './show';
import { LAYER_MODES, PARTS, type Command, type FromStage, type Resume, type ToStage } from './types';
import control from './web/control.html';
import stage from './web/stage.html';

const port = Number(process.env.PORT ?? 4747);
type Socket = ServerWebSocket<{ role: 'stage' | 'control' }>;
let stageSocket: Socket | undefined;
const controls = new Set<Socket>();

let flush: Timer | undefined;
const show = new Show(
  (m: ToStage) => { stageSocket?.send(JSON.stringify(m)); },
  () => { flush ??= setTimeout(() => { flush = undefined; const s = JSON.stringify(show.state); for (const c of controls) c.send(s); }, 30); },
  undefined,
  new Media(process.env.MEDIA_DIR ?? join(import.meta.dir, '../media')),
);
const crew = new Crew(show, () => controls.size > 0, { music: process.env.MUSIC_MODEL ?? 'opus', visual: process.env.VISUAL_MODEL ?? 'haiku' });
show.director = crew;
const probe = new Probe();
show.probe = probe.check;

const slot = z.enum(['drums', 'bass', 'synth', 'visual']);
const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('direct'), text: z.string().max(400), target: slot.optional() }),
  z.object({ type: z.literal('code'), slot, code: z.string().max(5000) }),
  z.object({ type: z.literal('mix'), mute: z.partialRecord(slot, z.boolean()).optional(), macros: z.partialRecord(z.enum(PARAMS), z.number()).optional() }),
  z.object({ type: z.literal('automate'), gesture: z.enum(GESTURE_NAMES as [string, ...string[]]).optional(), moves: z.array(z.object({ param: z.enum(PARAMS), points: z.array(z.tuple([z.number(), z.number()])).min(2).max(16), loop: z.boolean().optional() })).max(5).optional() }),
  z.object({ type: z.literal('release'), params: z.array(z.enum(PARAMS)).optional() }),
  z.object({ type: z.literal('layer'), mode: z.enum(LAYER_MODES).optional(), every: z.number().optional(), show: z.array(z.number().int()).max(8).optional(), opacity: z.number().optional() }),
  z.object({ type: z.literal('image'), slot: z.number().int(), name: z.string().max(100).optional(), on: z.boolean().optional(), remove: z.boolean().optional() }),
  z.object({ type: z.literal('finish'), bars: z.number().optional() }),
  z.object({ type: z.literal('encore') }),
  z.object({ type: z.literal('settings'), settings: z.object({ bpm: z.number(), playing: z.boolean(), quantum: z.number(), auto: z.boolean(), autoFx: z.boolean(), intake: z.enum(['open', 'approve']), showCode: z.boolean(), blackout: z.boolean() }).partial() }),
  z.object({ type: z.literal('steer'), auto: z.enum(['now', 'hold']) }),
  z.object({ type: z.literal('cancel'), id: z.string() }),
  z.object({ type: z.literal('inbox'), id: z.string(), accept: z.boolean() }),
]);

const count = z.number().finite().min(0).max(1e7);
const bySlot = <T extends z.ZodType>(v: T) => z.object({ drums: v, bass: v, synth: v, visual: v });
const macros = z.object(Object.fromEntries(PARAMS.map((p) => [p, z.number().min(-1).max(1)])) as Record<(typeof PARAMS)[number], z.ZodNumber>);
const resumeSchema = z.object({
  bpm: z.number().min(60).max(200), quantum: z.number().int().min(1).max(64), showCode: z.boolean(), intake: z.enum(['open', 'approve']), bar: count,
  codes: bySlot(z.string().max(5000)), mute: bySlot(z.boolean()), macros,
  moves: z.array(z.object({ param: z.enum(PARAMS), points: z.array(z.tuple([z.number(), z.number()])).min(2).max(16), loop: z.boolean().optional(), id: z.string().max(20), start: count, by: z.string().max(40), cue: z.string().max(20).optional() })).max(16),
  ending: z.object({ start: count, bars: count, by: z.string().max(40) }).optional(),
  layer: z.object({ mode: z.enum(LAYER_MODES), every: z.number().min(0.25).max(8) }),
  now: z.object({ id: z.string().max(20), by: z.string().max(40), text: z.string().max(200), caption: z.string().max(60), bar: count.optional(), slots: z.partialRecord(slot, z.enum(['writing', 'ready', 'failed'])) }).optional(),
});
const stageSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('hello'), resume: z.unknown().optional() }),
  z.object({ type: z.literal('bar'), bar: count }),
  z.object({ type: z.literal('checked'), id: z.string(), error: z.string().max(4000).optional() }),
  z.object({ type: z.literal('problem'), text: z.string().max(4000) }),
]);
async function fromStage(ws: Socket, raw: unknown) {
  const m = stageSchema.safeParse(raw);
  if (!m.success) return;
  if (m.data.type !== 'hello' || !m.data.resume) return show.fromStage(m.data as FromStage);
  // 引き継ぐ演奏も、外から届いたものとして確かめ直す
  show.holdIntake(m.data.resume);
  let resume: Resume | undefined;
  try {
    resume = resumeSchema.parse(m.data.resume) as Resume;
    resume.codes.visual = checkVisual(resume.codes.visual);
    for (const part of PARTS) await probe.check(resume.codes[part]);
  } catch (e) {
    resume = undefined;
    show.log('ステージ', `演奏を引き継げませんでした: ${e instanceof z.ZodError ? z.prettifyError(e).slice(0, 200) : (e as Error).message}`, 'error');
  }
  if (ws === stageSocket) show.fromStage({ type: 'hello', resume });
}

// ほかのサイトを開いているブラウザから操作されないよう、Host と Origin を確かめる
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const local = (req: Request) => {
  const origin = req.headers.get('origin');
  return hosts.has(req.headers.get('host') ?? '') && (!origin || hosts.has(origin.replace(/^http:\/\//, '')));
};
// ブラウザは WebSocket に必ず Origin を付ける。付いていない接続は、この2つの画面ではない
const fromPage = (req: Request) => local(req) && req.headers.has('origin');
const deny = () => new Response('forbidden', { status: 403 });

const server = Bun.serve<{ role: 'stage' | 'control' }>({
  port,
  hostname: '127.0.0.1',
  idleTimeout: 120,
  development: process.env.NODE_ENV !== 'production' && { hmr: false },
  routes: {
    '/': Response.redirect('/control'),
    '/stage': stage,
    '/control': control,
    '/api/state': (req: Request) => (local(req) ? Response.json(show.state) : deny()),
    '/api/command': {
      POST: async (req: Request) => {
        if (!local(req)) return deny();
        if (!req.headers.get('content-type')?.startsWith('application/json')) return Response.json({ ok: false, message: 'application/json で送ってください' }, { status: 415 });
        const body = await req.json().catch(() => null) as any;
        const parsed = commandSchema.safeParse(body);
        if (!parsed.success) return Response.json({ ok: false, message: z.prettifyError(parsed.error) }, { status: 400 });
        const by = typeof body.by === 'string' && body.by.trim() ? `API:${body.by.trim().slice(0, 20)}` : 'API';
        const result = await show.dispatch(parsed.data as Command, by);
        return Response.json(result, { status: result.ok ? 200 : 422 });
      },
    },
    '/api/media': {
      POST: async (req: Request) => {
        if (!local(req)) return deny();
        if (Number(req.headers.get('content-length') ?? 0) > 21 * 1024 * 1024) return Response.json({ ok: false, message: '画像は1枚20MBまでです' }, { status: 413 });
        const trusted = fromPage(req);
        const name = new URL(req.url).searchParams.get('name') ?? '';
        const result = show.addImage(new Uint8Array(await req.arrayBuffer()), name, trusted ? '操作' : 'API', trusted);
        return Response.json(result, { status: result.ok ? 200 : 422 });
      },
    },
    '/media/:id': (req: Bun.BunRequest<'/media/:id'>) => (local(req) ? show.media!.serve(req.params.id) : deny()),
    '/mcp': (req: Request) => (local(req) ? handleMcp(req, show) : deny()),
    '/ws/:role': (req: Bun.BunRequest<'/ws/:role'>, srv: Bun.Server<{ role: 'stage' | 'control' }>) => {
      const role = req.params.role;
      if (!fromPage(req) || (role !== 'stage' && role !== 'control')) return deny();
      return srv.upgrade(req, { data: { role } }) ? undefined : new Response('websocket only', { status: 400 });
    },
  },
  websocket: {
    open(ws) {
      if (ws.data.role === 'control') { controls.add(ws); ws.send(JSON.stringify(show.state)); return; }
      const old = stageSocket;
      if (old) show.setStage(false);
      stageSocket = ws; // hello を受け取ってから接続扱いにする。 音が二重に鳴らないよう、ステージは常に1つ
      old?.send(JSON.stringify({ type: 'replaced' } satisfies ToStage));
    },
    close(ws) {
      controls.delete(ws);
      if (ws === stageSocket) { stageSocket = undefined; show.setStage(false); }
    },
    async message(ws, raw) {
      let m: any;
      try { m = JSON.parse(String(raw)); } catch { return; }
      if (ws.data.role === 'stage') { if (ws === stageSocket) await fromStage(ws, m); return; }
      const parsed = commandSchema.safeParse(m);
      if (parsed.success) await show.dispatch(parsed.data as Command, '操作', true);
      else show.log('操作', z.prettifyError(parsed.error), 'error');
    },
  },
});

const quit = () => { crew.stop(); probe.stop(); void server.stop(true); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
console.log(`操作画面  http://localhost:${port}/control\nステージ  http://localhost:${port}/stage\nMCP       http://localhost:${port}/mcp`);
