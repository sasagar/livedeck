import type { ServerWebSocket } from 'bun';
import { z } from 'zod';
import { GESTURE_NAMES, PARAMS } from './automation';
import { Crew } from './crew';
import { join } from 'node:path';
import { handleMcp } from './mcp';
import { Media } from './media';
import { Show } from './show';
import { LAYER_MODES, type Command, type ToStage } from './types';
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

// ほかのサイトを開いているブラウザから操作されないよう、Host と Origin を確かめる
const hosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
const local = (req: Request) => {
  const origin = req.headers.get('origin');
  return hosts.has(req.headers.get('host') ?? '') && (!origin || hosts.has(origin.replace(/^http:\/\//, '')));
};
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
        const trusted = req.headers.has('origin'); // local() が確かめた、この画面自身の Origin
        const name = new URL(req.url).searchParams.get('name') ?? '';
        const result = show.addImage(new Uint8Array(await req.arrayBuffer()), name, trusted ? '操作' : 'API', trusted);
        return Response.json(result, { status: result.ok ? 200 : 422 });
      },
    },
    '/media/:id': (req: Bun.BunRequest<'/media/:id'>) => (local(req) ? show.media!.serve(req.params.id) : deny()),
    '/mcp': (req: Request) => (local(req) ? handleMcp(req, show) : deny()),
    '/ws/:role': (req: Bun.BunRequest<'/ws/:role'>, srv: Bun.Server<{ role: 'stage' | 'control' }>) => {
      const role = req.params.role;
      if (!local(req) || (role !== 'stage' && role !== 'control')) return deny();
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
      if (ws.data.role === 'stage') { if (ws === stageSocket) show.fromStage(m); return; }
      const parsed = commandSchema.safeParse(m);
      if (parsed.success) await show.dispatch(parsed.data as Command, '操作', true);
      else show.log('操作', z.prettifyError(parsed.error), 'error');
    },
  },
});

const quit = () => { crew.stop(); void server.stop(true); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
console.log(`操作画面  http://localhost:${port}/control\nステージ  http://localhost:${port}/stage\nMCP       http://localhost:${port}/mcp`);
