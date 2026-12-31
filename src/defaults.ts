import type { Part } from './types';

export const DEFAULT_PARTS: Record<Part, string> = {
  drums: 'stack(s("bd*4").gain(.95), s("~ hh ~ hh ~ hh ~ hh").gain(.4), s("~ cp ~ cp").gain(.45).room(.2))',
  bass: 'note("[~ a1 a1 a1]*4").s("sawtooth").lpf(420).lpq(6).decay(.12).sustain(.2).gain(.6)',
  synth: 'note("<a3 a3 c4 g3>*8").struct("x(5,16)").s("square").lpf(900).lpq(8).decay(.15).sustain(.1).delay(.35).gain(.35)',
  voice: 'silence',
};

export const DEFAULT_VISUAL = `vec3 scene(vec2 uv) {
  float r = length(uv), a = atan(uv.y, uv.x);
  float z = .35 / (r + .03) + u_time * .6;
  float grid = smoothstep(.42, .5, abs(fract(z * 2.) - .5)) + smoothstep(.45, .5, abs(fract(a * 12. / 6.2832) - .5));
  vec3 col = palette(z * .12 + u_bar * .02) * grid * (.25 + u_kick);
  col += vec3(1., .85, .6) * smoothstep(.02, .0, abs(r - .15 - (1. - u_kick) * .7)) * u_kick;
  return col * smoothstep(.0, .25, r) * (1. + u_synth * .4);
}`;

export const DEFAULT_POINTS = `// mode=points count=24000
vec4 place(float id) {
  float u = id / COUNT, turn = id * 2.39996;
  float y = 1. - 2. * u, r = sqrt(1. - y * y);
  vec3 p = vec3(cos(turn) * r, y, sin(turn) * r);
  float wave = noise(p.xy * 2.5 + u_time * .4) + .5 * noise(p.zy * 5. - u_time * .3);
  p *= .75 + .35 * wave + .22 * u_kick;
  p.xz = rot(u_time * .25) * p.xz;
  return vec4(p, 1.2 + 1.5 * u_hat);
}
vec3 tint(float id) {
  return palette(id / COUNT * .4 + u_bar * .02) * (.5 + .8 * u_synth);
}`;
