import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { GESTURE_NAMES, MAX_KNOTS, PARAMS, type GestureName, type Point } from './automation';
import { DECKS, STYLE_NAMES, type Style } from './decks';
import { MUSIC_GUIDE, POINTS_GUIDE, VISUAL_GUIDE, VOICE_GUIDE } from './guide';
import { GENRES } from './riffs';
import type { Result, Show } from './show';
import { LAYER_MODES, SLOTS, type Command } from './types';

export async function handleMcp(req: Request, show: Show): Promise<Response> {
  const server = new McpServer({ name: 'livedeck', version: '0.1.0' }, {
    instructions: 'Live techno/VJ set. Changes land on the next musical boundary. Use `direct` to ask the on-stage AI players in words; to write code yourself call get_guide first, then set_code. If intake is "approve", commands wait for the human operator.',
  });
  const send = async (command: Command) => {
    const r: Result = await show.dispatch(command, 'MCP');
    return { content: [{ type: 'text' as const, text: r.message + (r.id ? ` (id: ${r.id})` : '') }], isError: !r.ok };
  };
  const slot = z.enum(SLOTS), deck = z.enum(DECKS);
  const unit = z.number().min(0).max(1).optional();

  server.registerTool('get_state', { description: 'Current bar, tempo, code of every part, queue, mixer and recent log.', annotations: { readOnlyHint: true } }, async () => {
    const { log, inbox, crew: _, ...rest } = show.state;
    return { content: [{ type: 'text', text: JSON.stringify({ ...rest, inbox: inbox.length, log: log.slice(-12) }, null, 1) }] };
  });
  server.registerTool('get_guide', { description: 'Rules for the Strudel subset and the GLSL scene format. Read before set_code.', annotations: { readOnlyHint: true } },
    async () => ({ content: [{ type: 'text', text: `# music\n${MUSIC_GUIDE}\n\n# voice\n${VOICE_GUIDE}\n\n# visual (fragment shader)\n${VISUAL_GUIDE}\n\n# points (vertex shader)\n${POINTS_GUIDE}` }] }));
  server.registerTool('direct', { description: 'Give the AI players a wish in plain words (any language), e.g. "darker, drop the drums". Omit target to let the conductor decide who changes.', inputSchema: { text: z.string().min(1).max(400), target: slot.optional() } },
    ({ text, target }) => send({ type: 'direct', text, target }));
  server.registerTool('set_code', { description: 'Queue your own code for one part. It is validated, then lands on the next boundary. deck (music only) defaults to the one on air; the silent deck changes at once without being heard.', inputSchema: { slot, code: z.string().max(5000), deck: deck.optional() } },
    ({ slot, code, deck }) => send({ type: 'code', slot, code, deck }));
  server.registerTool('next_track', { description: `Have the AI players write a new track on the silent deck while the current one plays, then mix it in over 8 bars. go:false only prepares it. Genres: ${GENRES.join(', ')}.`, inputSchema: { genre: z.enum(GENRES as [string, ...string[]]).optional(), text: z.string().max(400).optional(), go: z.boolean().optional() } },
    (args) => send({ type: 'next', ...args }));
  server.registerTool('swap_decks', { description: 'Mix from the deck on air to the other one, starting at the next boundary, over 8 bars. style: chop, blend or drop; or write your own cells: 8 strings of 8 characters (one row per bar), each A, B or + (both), ending on the incoming deck.', inputSchema: { style: z.enum(STYLE_NAMES as [Style, ...Style[]]).optional(), cells: z.array(z.string().max(20)).length(8).optional() } },
    (args) => send({ type: 'swap', ...args }));
  server.registerTool('set_eq', { description: 'Deck equaliser, immediate. 1 is neutral, 0 removes it.', inputSchema: { deck, low: z.number().min(0).max(1).optional(), high: z.number().min(0).max(1).optional(), vol: z.number().min(0).max(1).optional() } }, (args) => send({ type: 'eq', ...args }));
  server.registerTool('set_mix', {
    description: 'Immediate mixer moves. filter: -1 closes a low-pass, 0 neutral, 1 opens a high-pass. Others 0..1. Return them to 0 after a transition.',
    inputSchema: { mute: z.partialRecord(slot, z.boolean()).optional(), macros: z.object({ filter: z.number().min(-1).max(1).optional(), crush: unit, space: unit, kaleido: unit, glitch: unit, tile: unit, trail: unit, image: unit, city: unit }).optional() },
  }, ({ mute, macros }) => send({ type: 'mix', mute, macros }));
  server.registerTool('automate_fx', {
    description: `Move the FX knobs over time, in sync with the bars. Either a named gesture (build, submerge, crunch and echo resolve exactly on a boundary) or your own moves: points are [barOffset, value], linearly interpolated, starting next bar. When a move ends the knob returns to its manual value; loop:true repeats until release_fx. filter -1..1 (low-pass..high-pass), others 0..1; image is the opacity of the picture layer, city of the 3D city.`,
    inputSchema: { gesture: z.enum(GESTURE_NAMES as [GestureName, ...GestureName[]]).optional(), moves: z.array(z.object({ param: z.enum(PARAMS), points: z.array(z.array(z.number()).length(2)).min(2).max(MAX_KNOTS), loop: z.boolean().optional() })).max(5).optional() },
  }, ({ gesture, moves }) => send({ type: 'automate', gesture, moves: moves?.map((m) => ({ ...m, points: m.points as Point[] })) }));
  server.registerTool('release_fx', { description: 'Stop FX automation and return knobs to neutral. Omit params for all.', inputSchema: { params: z.array(z.enum(PARAMS)).optional() } }, ({ params }) => send({ type: 'release', params }));
  server.registerTool('set_images', {
    description: 'Picture layer over the visuals, using the images listed in get_state. show: slots in use (they take turns every `every` bars: 0.25, 0.5, 1, 2, 4, 8). mode: center (pulses with the kick), full, tile, mask (the visuals show only through its shape). opacity 0 hides it. In your own GLSL use img(slot, uv).',
    inputSchema: { mode: z.enum(LAYER_MODES).optional(), show: z.array(z.number().int().min(0).max(7)).max(8).optional(), every: z.number().optional(), opacity: unit },
  }, (args) => send({ type: 'layer', ...args }));
  server.registerTool('set_city', { description: 'Fly the 3D city layer to another area (id from areas in get_state), arriving on the next boundary. The layer is visible only while the city knob is above 0: set it with set_mix or automate_fx.', inputSchema: { area: z.string().max(40) } }, ({ area }) => send({ type: 'city', area }));
  server.registerTool('finish', { description: 'End the performance musically: from the next boundary synth, bass, then drums leave over `bars` (default 8; 0 = one last hit at the boundary), the final hit rings out, the picture fades to black and playback stops. Prefer this over stopping the transport.', inputSchema: { bars: z.union([z.literal(0), z.literal(4), z.literal(8), z.literal(16)]).optional() } }, ({ bars }) => send({ type: 'finish', bars }));
  server.registerTool('cancel_finish', { description: 'Call off a running finish and keep playing.' }, () => send({ type: 'encore' }));
  server.registerTool('set_transport', { description: 'Play/stop, tempo, and the boundary in bars at which changes land.', inputSchema: { playing: z.boolean().optional(), bpm: z.number().min(60).max(200).optional(), quantum: z.union([z.literal(1), z.literal(2), z.literal(4), z.literal(8), z.literal(16)]).optional() } },
    (settings) => send({ type: 'settings', settings }));
  server.registerTool('steer_auto', { description: 'now: ask the AI for the next section right away. hold: keep the current section for 16 more bars while auto mode is on. Any direct/set_code already takes priority over auto mode.', inputSchema: { auto: z.enum(['now', 'hold']) } }, ({ auto }) => send({ type: 'steer', auto }));
  server.registerTool('cancel', { description: 'Withdraw an upcoming instruction (id from state.next) or a queued change (id from state.queue).', inputSchema: { id: z.string() } }, ({ id }) => send({ type: 'cancel', id }));

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(req);
}
