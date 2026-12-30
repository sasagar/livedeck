import { SOUNDS } from './compile';

export const MUSIC_GUIDE = `A part is ONE Strudel expression. 1 cycle = 1 bar of 4/4. Double quotes are mini-notation.
Sounds: ${SOUNDS.join(' ')}. Nothing else exists (no samples, no banks, no .scale()).
Write note names directly, e.g. note("a1 c2"). Home key: A minor.
Effects: lpf hpf lpq lpenv decay sustain release distort crush coarse delay room pan fm penv vib.
Rhythm: fast slow euclid struct mask ply off every(4, x => x.fast(2)) sometimesBy(.3, x => x.gain(.2)) sine.range(300,1200).slow(8).
Keep gain: kick .95, bass about .6, everything else .2-.5. Stay below 64 events per bar. No variables, no $:, no comments.`;

export const VISUAL_GUIDE = `Write GLSL ES 3.00 defining exactly: vec3 scene(vec2 uv). uv is centered, y in -1..1. Return linear color.
Already provided, do not redeclare: u_time (sec), u_bar (float bar), u_beat (0..1 inside the beat), u_kick, u_snare, u_hat, u_bass, u_synth (0..1 envelopes that jump to 1 on a hit),
mat2 rot(float), float hash(vec2), float noise(vec2), float fbm(vec2), vec3 palette(float).
Pictures supplied by the performer: vec4 img(int slot, vec2 p) shows it once, centered, filling y -1..1 (premultiplied rgb, a=0 outside); vec4 imgTile(int slot, vec2 p) repeats it. Composite with: vec4 t = img(0, uv*2.); col = col*(1.-t.a) + t.rgb;
Use only slots you are told exist, and only when the order or their names call for it.
Helper functions before scene() are fine. Loops only as for(int i=0;i<CONST;i++), product of all bounds <= 512. No while, uniforms, textures, main or #directives.
Always wrap for bodies in { }. No arrays (compute values instead); index vectors only with constants like v[0]. At most one small struct. Helpers must be fully defined before use (no prototypes). No modf/frexp, no int/float out parameters, no names starting with x_. Keep it light: loop counts times helper calls are capped, so call fbm at most about 100 times per pixel in total, and keep the body short in loops over 100.
Under 45 lines. Must run at 60fps full screen. Motion follows the music envelopes, not only time.`;
