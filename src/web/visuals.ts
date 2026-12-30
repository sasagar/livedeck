import { guardLoops } from '../compile';
import { IMAGE_SLOTS, LAYER_MODES, type ImageAsset, type Layer, type Macros } from '../types';

const HEAD = `#version 300 es
precision highp float;
uniform vec2 u_res; uniform float u_time, u_bar, u_beat, u_kick, u_snare, u_hat, u_bass, u_synth;
uniform float x_mix, x_kaleido, x_glitch, x_light, x_image;
uniform highp sampler2DArray x_images; uniform float x_aspect[8]; uniform int x_slot, x_mode; // x_aspect: 0=なし, 負=透明部分なし
out vec4 x_out;
mat2 rot(float a){ float c=cos(a), s=sin(a); return mat2(c,-s,s,c); }
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f); return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
float fbm(vec2 p){ float v=0., a=.5; for(int i=0;i<4;i++){ v+=a*noise(p); p=rot(.5)*p*2.+7.; a*=.5; } return v; }
vec3 palette(float t){ return .5+.5*cos(6.28318*(t+vec3(.0,.33,.62))); }
vec4 x_fetch(int i, vec2 q, vec2 dx, vec2 dy){
  float a=abs(x_aspect[i]); vec2 k=vec2(min(1.,a),min(1.,1./a)); // 正方形の中に縦横比を保って入っている
  vec4 t=textureGrad(x_images,vec3(.5+(clamp(q,.0005,.9995)-.5)*k,float(i)),dx*k,dy*k);
  if(t.a<.002) return vec4(0.);
  vec3 s=pow(clamp(t.rgb/t.a,0.,1.),vec3(2.2)); // 最後の色調整を逆算し、素材の色をそのまま出す
  return vec4(-log(1.-min(s,.995))/1.5*t.a,t.a);
}
vec2 x_uv(int i, vec2 p){ return vec2(p.x/abs(x_aspect[i]),-p.y)*.5+.5; }
bool x_has(int i){ return i>=0 && i<8 && x_aspect[clamp(i,0,7)]!=0.; }
vec4 img(int i, vec2 p){ if(!x_has(i)) return vec4(0.); vec2 q=x_uv(i,p), dx=dFdx(q), dy=dFdy(q); vec2 e=step(vec2(0.),q)*step(q,vec2(1.)); return x_fetch(i,clamp(q,0.,1.),dx,dy)*e.x*e.y; }
vec4 imgTile(int i, vec2 p){ if(!x_has(i)) return vec4(0.); vec2 q=x_uv(i,p); return x_fetch(i,fract(q),dFdx(q),dFdy(q)); }
`;
const TAIL = `
vec3 x_layer(vec3 c, vec2 uv){
  if(x_image<.004 || !x_has(x_slot)) return c;
  float a=abs(x_aspect[x_slot]), wide=u_res.x/u_res.y, fit=min(1.,wide/a);
  vec4 t;
  if(x_mode==1) t=imgTile(x_slot,uv/max(1.,wide/a));
  else if(x_mode==2) t=imgTile(x_slot,rot(.12)*uv*3.5+vec2(u_time*.25,u_time*.1));
  else t=img(x_slot,uv/(fit*(x_mode==3?.85:.6)*(1.+.07*u_kick)));
  if(x_mode==3){ float m=x_aspect[x_slot]<0.?dot(t.rgb,vec3(.3,.6,.1)):t.a; return mix(c,c*min(m*1.6,1.6),x_image); }
  return c*(1.-t.a*x_image)+t.rgb*x_image;
}
void main(){
  if (x_mix < 1. && hash(floor(gl_FragCoord.xy/u_res.y*18.)+3.) > x_mix) discard;
  vec2 uv=(gl_FragCoord.xy*2.-u_res)/u_res.y;
  if (x_glitch>.02){ float row=floor(uv.y*mix(6.,40.,x_glitch)); uv.x+=(hash(vec2(row,floor(u_time*14.)))-.5)*x_glitch*1.4; uv=mix(uv,floor(uv*24.)/24.,step(.6,x_glitch)); }
  if (x_kaleido>.02){ float n=2.+floor(x_kaleido*10.), s=6.28318/n, r=length(uv), a=abs(mod(atan(uv.y,uv.x),s)-s*.5); uv=rot(u_time*.1)*(r*vec2(cos(a),sin(a))-vec2(.6*x_kaleido,0.)); }
  vec3 c=scene(uv);
  c=x_layer(mix(vec3(0.),c,vec3(greaterThanEqual(c,vec3(0.)))),uv);
  x_out=vec4(pow(1.-exp(-c*1.5),vec3(1./2.2))*x_light,1.);
}`;

interface Scene { id: string; bar: number; code: string; program: WebGLProgram }
export type Uniforms = Record<'time' | 'bar' | 'beat' | 'kick' | 'snare' | 'hat' | 'bass' | 'synth', number>;

export class Visuals {
  private gl: WebGL2RenderingContext;
  private scenes: Scene[] = [];
  private scale = 1;
  private slow = 0;
  private last = 0;
  lost = false;
  private images: ImageAsset[] = [];
  private layer: Layer = { mode: 'center', every: 1 };
  private texture: WebGLTexture | null = null;
  private loaded = new Map<number, { id: string; aspect: number }>();
  onProblem: (e: unknown) => void = console.error;

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('この環境では WebGL2 を使えません');
    this.gl = gl;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.texture = null;
      this.loaded.clear();
      this.setImages(this.images, this.layer);
      this.scenes = this.scenes.map((s) => ({ ...s, program: this.compile(s.code) }));
    });
  }

  setImages(images: ImageAsset[], layer: Layer) {
    this.images = images;
    this.layer = layer;
    for (const slot of this.loaded.keys()) if (!images.some((a) => a.slot === slot)) this.loaded.delete(slot);
    for (const a of images) {
      if (this.loaded.get(a.slot)?.id === a.id) continue;
      this.loaded.set(a.slot, { id: a.id, aspect: 0 }); // 読み終わるまでは「なし」として扱う
      void this.load(a).catch(() => this.onProblem(new Error(`画像「${a.name}」を読み込めませんでした`)));
    }
  }

  private async load(a: ImageAsset) {
    const el = new Image();
    el.src = `/media/${a.id}`;
    await el.decode();
    const size = 2048, gl = this.gl;
    const w = el.naturalWidth || 1, h = el.naturalHeight || 1;
    const c = new OffscreenCanvas(size, size), g = c.getContext('2d')!;
    g.imageSmoothingQuality = 'high';
    // 引き伸ばして入れると、縮小表示のときに片方向だけぼける
    const fit = size / Math.max(w, h), dw = w * fit, dh = h * fit;
    g.drawImage(el, (size - dw) / 2, (size - dh) / 2, dw, dh);
    const tiny = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true })!;
    tiny.drawImage(el, 0, 0, 64, 64);
    const opaque = tiny.getImageData(0, 0, 64, 64).data.every((v, i) => i % 4 !== 3 || v > 250);
    if (this.loaded.get(a.slot)?.id !== a.id || this.lost) return; // 読んでいる間に差し替わった
    if (!this.texture) {
      this.texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 12, gl.RGBA8, size, size, IMAGE_SLOTS);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, a.slot, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    this.loaded.set(a.slot, { id: a.id, aspect: (w / h) * (opaque ? -1 : 1) });
  }

  compile(code: string): WebGLProgram {
    const gl = this.gl, program = gl.createProgram()!;
    const add = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        const offset = HEAD.split('\n').length - 1;
        throw new Error((gl.getShaderInfoLog(s) ?? 'GLSL error').replace(/ERROR: 0:(\d+)/g, (_, n) => `line ${n - offset}`).slice(0, 400));
      }
      gl.attachShader(program, s);
      gl.deleteShader(s);
    };
    add(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0.,1.); }');
    add(gl.FRAGMENT_SHADER, HEAD + guardLoops(code) + TAIL);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'link error');
    return program;
  }

  check(code: string) { this.gl.deleteProgram(this.compile(code)); }
  reset(code: string) { if (this.scenes.length !== 1 || this.scenes[0]!.code !== code) this.scenes = [{ id: '', bar: 0, code, program: this.compile(code) }]; }
  schedule(id: string, bar: number, code: string) {
    this.scenes = [...this.scenes.filter((s) => s.bar !== bar), { id, bar, code, program: this.compile(code) }].sort((a, b) => a.bar - b.bar);
  }
  cancel(id: string) { this.scenes = this.scenes.filter((s) => s.id !== id); }
  codeAt(bar: number) { return (this.scenes.findLast((s) => s.bar <= bar) ?? this.scenes[0])?.code ?? ''; }

  draw(u: Uniforms, macros: Macros, hidden: boolean, light = 1) {
    const { gl, canvas } = this;
    if (this.lost) return;
    // 重い絵が来たら解像度を下げて、なめらかさを優先する
    const now = performance.now(), dt = now - this.last;
    this.last = now;
    if (dt < 250) this.slow = this.slow * 0.96 + (dt > 24 ? 1 : 0) * 0.04;
    if (this.slow > 0.6 && this.scale > 0.35) { this.scale *= 0.8; this.slow = 0.2; }
    const w = Math.round(canvas.clientWidth * this.scale), h = Math.round(canvas.clientHeight * this.scale);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (hidden) return;

    const i = Math.max(0, this.scenes.findLastIndex((s) => s.bar <= u.bar));
    const next = this.scenes[i];
    if (!next) return;
    const mix = i === 0 ? 1 : Math.min(1, u.bar - next.bar);
    if (mix < 1) this.paint(this.scenes[i - 1]!, u, macros, 1, light);
    this.paint(next, u, macros, mix, light);
    if (mix === 1 && i > 0) { for (const s of this.scenes.slice(0, i)) gl.deleteProgram(s.program); this.scenes = this.scenes.slice(i); this.scale = Math.min(1, this.scale * 1.25); }
  }

  private paint({ program }: Scene, u: Uniforms, m: Macros, mix: number, light: number) {
    const gl = this.gl, set = (name: string, v: number) => gl.uniform1f(gl.getUniformLocation(program, name), v);
    gl.useProgram(program);
    gl.uniform2f(gl.getUniformLocation(program, 'u_res'), this.canvas.width, this.canvas.height);
    for (const [k, v] of Object.entries(u)) set(`u_${k}`, v);
    const on = this.images.filter((a) => a.on && this.loaded.get(a.slot)?.aspect);
    const aspects = new Float32Array(IMAGE_SLOTS);
    for (const a of on) aspects[a.slot] = this.loaded.get(a.slot)!.aspect;
    gl.uniform1fv(gl.getUniformLocation(program, 'x_aspect'), aspects);
    gl.uniform1i(gl.getUniformLocation(program, 'x_slot'), on.length ? on[Math.floor(u.bar / this.layer.every) % on.length]!.slot : -1);
    gl.uniform1i(gl.getUniformLocation(program, 'x_mode'), LAYER_MODES.indexOf(this.layer.mode));
    set('x_image', m.image);
    set('x_mix', mix); set('x_light', light); set('x_kaleido', m.kaleido); set('x_glitch', m.glitch);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
