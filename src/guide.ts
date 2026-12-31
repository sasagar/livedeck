import { MAX_POINTS, SOUNDS } from './compile';

export const MUSIC_GUIDE = `A part is ONE Strudel expression. 1 cycle = 1 bar of 4/4. Double quotes are mini-notation.
Sounds: ${SOUNDS.join(' ')}. Nothing else exists (no samples, no banks, no .scale()).
Write note names directly, e.g. note("a1 c2"). Home key: A minor.
Effects: lpf hpf lpq lpenv decay sustain release distort crush coarse delay room pan fm penv vib.
Rhythm: fast slow euclid struct mask ply off every(4, x => x.fast(2)) sometimesBy(.3, x => x.gain(.2)) sine.range(300,1200).slow(8).
Keep gain: kick .95, bass about .6, everything else .2-.5. Stay below 64 events per bar. No variables, no $:, no comments.`;

export const VISUAL_GUIDE = `Write GLSL ES 3.00 defining exactly: vec3 scene(vec2 uv). uv is centered, y in -1..1. Return linear color.
Already provided, do not redeclare: u_time (sec), u_bar (float bar), u_beat (0..1 inside the beat), u_kick, u_snare, u_hat, u_bass, u_synth, u_voice (0..1 envelopes that jump to 1 on a hit),
mat2 rot(float), float hash(vec2), float noise(vec2), float fbm(vec2), vec3 palette(float).
Pictures supplied by the performer: vec4 img(int slot, vec2 p) shows it once, centered, filling y -1..1 (premultiplied rgb, a=0 outside); vec4 imgTile(int slot, vec2 p) repeats it. Composite with: vec4 t = img(0, uv*2.); col = col*(1.-t.a) + t.rgb;
Use only slots you are told exist, and only when the order or their names call for it.
Helper functions before scene() are fine. Loops only as for(int i=0;i<CONST;i++), product of all bounds <= 512. No while, uniforms, textures, main or #directives.
Always wrap for bodies in { }. No arrays, no [ ] and no struct: compute values instead, and access components as v.x. Helpers must be fully defined before use (no prototypes). No modf/frexp, no int/float out parameters, no names starting with x_. Keep it light: loop counts times helper calls are capped, so call fbm at most about 100 times per pixel in total, and keep the body short in loops over 100.
Under 45 lines. Must run at 60fps full screen. Motion follows the music envelopes, not only time.`;


export const VOICE_GUIDE = `say("words") speaks a phrase of 1-4 short words (max 40 characters, letters and plain punctuation only) as one sound per bar; at most 6 different phrases.
Place it with struct and chop it with clip, e.g. say("feel the machine").struct("<[x ~ ~ ~] ~ ~ ~>").room(.4).gain(.6) or stack(say("again").struct("~ ~ ~ [x x]").clip(.5).gain(.5), say("let go").struct("<~ ~ ~ x>").delay(.5).gain(.6)).
This part contains nothing but say(): never s(), note(), n() or any drums, bass or chords; other players do those. Say something the crowd should hear; never read the order or a visual request aloud.
Leave long gaps: usually one phrase every 2-4 bars. To stay quiet reply exactly: silence`;

export const POINTS_GUIDE = `You write a VERTEX shader that places points or lines in 3D. It is added as light on top of another player's full-screen picture.
Line 1 must be exactly like: // mode=points count=24000
mode: points (dots), lines (every two ids 2k,2k+1 are one segment), strip (one continuous line). count: 2..${MAX_POINTS}.
Then GLSL ES 3.00 defining exactly these two functions:
vec4 place(float id)  // id = 0,1,2..COUNT-1. xyz: position; the camera looks along +z at the origin, so x,y within -1.5..1.5 are visible and z within -1.5..3. w: dot size, 1 is normal, max 8.
vec3 tint(float id)   // light added per dot, linear. Many dots overlap: stay near .05-.4 per channel.
COUNT is a float constant already provided. Also provided, do not redeclare: u_time, u_bar, u_beat, u_kick, u_snare, u_hat, u_bass, u_synth, u_voice (0..1 envelopes that jump to 1 on a hit),
mat2 rot(float), float hash(vec2), float noise(vec2), float fbm(vec2), vec3 palette(float), vec4 img(int slot, vec2 p).
img samples a performer's picture (a=0 outside, p.y -1..1). To turn a picture or face into a point cloud: lay ids on a grid, push z by its brightness, and use its color in tint. Only use slots you are told exist.
Shapes that work: spheres, tori, knots, tunnels, terrain grids, attractor-like curves, nets of lines. Move them with the music envelopes.
Rules: every helper fully defined before use; loops only as for(int i=0;i<CONST;i++){ }; no while, arrays, [ ], struct, uniform, #, main, gl_ names, dFdx, modf/frexp, names starting with x_. Keep the work per point small. Under 35 lines.`;
