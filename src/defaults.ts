import type { Part } from './types';

export const DEFAULT_PARTS: Record<Part, string> = {
  drums: 'stack(s("bd*4").gain(.95), s("~ hh ~ hh ~ hh ~ hh").gain(.4), s("~ cp ~ cp").gain(.45).room(.2))',
  bass: 'note("[~ a1 a1 a1]*4").s("sawtooth").lpf(420).lpq(6).decay(.12).sustain(.2).gain(.6)',
  synth: 'note("<a3 a3 c4 g3>*8").struct("x(5,16)").s("square").lpf(900).lpq(8).decay(.15).sustain(.1).delay(.35).gain(.35)',
};

export const DEFAULT_VISUAL = `vec3 scene(vec2 uv) {
  float r = length(uv), a = atan(uv.y, uv.x);
  float z = .35 / (r + .03) + u_time * .6;
  float grid = smoothstep(.42, .5, abs(fract(z * 2.) - .5)) + smoothstep(.45, .5, abs(fract(a * 12. / 6.2832) - .5));
  vec3 col = palette(z * .12 + u_bar * .02) * grid * (.25 + u_kick);
  col += vec3(1., .85, .6) * smoothstep(.02, .0, abs(r - .15 - (1. - u_kick) * .7)) * u_kick;
  return col * smoothstep(.0, .25, r) * (1. + u_synth * .4);
}`;
