import { guardLoops, readPoints } from '../compile';
import { IMAGE_SLOTS, LAYER_MODES, type CityAt, type ImageAsset, type Layer, type Macros, type Screen } from '../types';
import { City, parseCity } from './city';

// 頂点シェーダーとフラグメントシェーダーの両方で使う道具
const TOOLS = `#version 300 es
precision highp float;
uniform vec2 u_res; uniform float u_time, u_bar, u_beat, u_kick, u_snare, u_hat, u_bass, u_synth, u_voice;
uniform float x_mix, x_image;
uniform highp sampler2DArray x_images; uniform float x_aspect[8]; uniform int x_slot, x_mode; // x_aspect: 0=なし, 負=透明部分なし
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
`;
const HEAD = TOOLS + `out vec4 x_out;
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
  vec3 c=scene(uv);
  c=x_layer(mix(vec3(0.),c,vec3(greaterThanEqual(c,vec3(0.)))),uv);
  x_out=vec4(pow(1.-exp(-c*1.5),vec3(1./2.2)),1.);
}`;

/** 頂点シェーダー。担当が書くのは place() と tint() だけで、カメラと明るさはここで持つ */
const POINT_HEAD = (count: number) => TOOLS + `out vec3 x_col; const float COUNT=${count}.;
vec4 img(int i, vec2 p){ if(!x_has(i)) return vec4(0.); vec2 q=x_uv(i,p), e=step(vec2(0.),q)*step(q,vec2(1.)); return x_fetch(i,clamp(q,0.,1.),vec2(.003,0.),vec2(0.,.003))*e.x*e.y; }
vec4 imgTile(int i, vec2 p){ if(!x_has(i)) return vec4(0.); return x_fetch(i,fract(x_uv(i,p)),vec2(.003,0.),vec2(0.,.003)); }
`;
const POINT_TAIL = `
void main(){
  float id=float(gl_VertexID); vec4 p=place(id); vec3 c=tint(id);
  float z=p.z+3.; bool ok=dot(p,p)<1e6 && dot(c,c)<1e6 && z>.05; // 計算が壊れた点は画面の外へ
  x_col=ok?clamp(c,0.,4.)*x_mix*smoothstep(.05,.6,z):vec3(0.);
  gl_Position=ok?vec4(p.x*1.8*u_res.y/u_res.x,p.y*1.8,0.,z):vec4(2.,2.,2.,1.);
  gl_PointSize=ok?clamp(p.w*u_res.y*.0075/z,1.,u_res.y*.03):1.;
}`;
const POINT_FRAG = `#version 300 es
precision highp float; in vec3 x_col; uniform float x_round; out vec4 x_out;
void main(){ float a=x_round>.5?smoothstep(1.,.3,length(gl_PointCoord*2.-1.)):1.; x_out=vec4((1.-exp(-x_col*1.5))*a,1.); }`;

const COVER = '#version 300 es\nvoid main(){ vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2); gl_Position=vec4(p*2.-1.,0.,1.); }';
/** 最後の1段。絵と文字をまとめてゆがめるので、エフェクトに文字も巻き込まれる */
const POST = `#version 300 es
precision highp float;
uniform sampler2D x_scene, x_text, x_prev; uniform vec2 u_res; uniform float u_time, x_kaleido, x_glitch, x_tile, x_trail, x_light; out vec4 x_out;
float hash(vec2 p){ p=fract(p*vec2(123.34,456.21)); p+=dot(p,p+45.32); return fract(p.x*p.y); }
void main(){
  vec2 s=gl_FragCoord.xy/u_res, asp=vec2(u_res.x/u_res.y,1.);
  if(x_tile>.02){ float n=2.+floor(min(x_tile,.99)*5.); s=fract(s*n); }
  vec2 uv=(s*2.-1.)*asp;
  if(x_glitch>.02){ float row=floor(uv.y*mix(6.,40.,x_glitch)); uv.x+=(hash(vec2(row,floor(u_time*14.)))-.5)*x_glitch*1.4; uv=mix(uv,floor(uv*24.)/24.,step(.6,x_glitch)); }
  if(x_kaleido>.02){ float n=2.+floor(x_kaleido*10.), w=6.28318/n, r=length(uv), a=abs(mod(atan(uv.y,uv.x),w)-w*.5), t=u_time*.1; uv=mat2(cos(t),-sin(t),sin(t),cos(t))*(r*vec2(cos(a),sin(a))-vec2(.6*x_kaleido,0.)); }
  vec2 q=abs(mod(uv/asp*.5+.5+1.,2.)-1.); // 画面の外は折り返す
  vec4 t=textureLod(x_text,q,0.);
  vec3 c=(textureLod(x_scene,q,0.).rgb*(1.-t.a)+t.rgb)*x_light;
  if(x_trail>.02){ vec2 b=(gl_FragCoord.xy/u_res-.5)*.992+.5; c=max(c,textureLod(x_prev,b,0.).rgb*(.6+.37*x_trail)-.006); }
  x_out=vec4(c,1.);
}`;

/** 別に描いた街を、絵の上へ濃さを掛けて重ねる */
const OVER = `#version 300 es
precision highp float; uniform sampler2D x_city; uniform float x_opacity; out vec4 x_out;
void main(){ x_out=texelFetch(x_city,ivec2(gl_FragCoord.xy),0)*x_opacity; }`;
/** 建物をこれより減らすと街に見えないので、ここから先は解像度を下げる */
const MIN_DETAIL = 0.4;

interface Scene { id: string; bar: number; code: string; program: WebGLProgram }
export type Uniforms = Record<'time' | 'bar' | 'beat' | 'kick' | 'snare' | 'hat' | 'bass' | 'synth' | 'voice', number>;

export class Visuals {
  private gl: WebGL2RenderingContext;
  private scenes: Record<Screen, Scene[]> = { visual: [], points: [] };
  private post!: WebGLProgram;
  private targets: { fb: WebGLFramebuffer; tex: WebGLTexture; w: number; h: number }[] = [];
  private text!: WebGLTexture;
  private over!: WebGLProgram;
  private city: City | null = null;
  /** 行き先。next は読み終えて、入れ替わるのを待っている街 */
  private going: CityAt | undefined;
  private next: City | null = null;
  private rolling = false;
  /** 入れ替える小節と、入れ替えた小節 */
  private swapAt: number | undefined;
  private leftAt: number | undefined;
  private loading = 0;
  private cityProblem = '';
  /** 街だけを描く先。線がぎざぎざにならないよう複数点で描き、targets[3] へまとめる */
  private cityBuffer!: { fb: WebGLFramebuffer; color: WebGLRenderbuffer; depth: WebGLRenderbuffer; w: number; h: number };
  /** 街が現れ始めた小節。出ていない間は無い */
  private cityFrom: number | undefined;
  private detail = 1;
  private turn = 0;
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
    this.setup();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => {
      this.lost = false;
      this.texture = null;
      this.city = this.next = null;
      this.loaded.clear();
      this.setImages(this.images, this.layer);
      this.setup();
      for (const k of ['visual', 'points'] as const) this.scenes[k] = this.scenes[k].map((s) => ({ ...s, program: this.compile(k, s.code) }));
      if (this.going) void this.loadCity(this.going.area);
    });
  }

  /** 行き先が変わったら裏で読み始める。今の街は、着く小節まで出したままにする */
  setCity(at: CityAt | undefined, playing: boolean) {
    this.rolling = playing;
    const before = this.going?.area;
    this.going = at;
    if (at && at.area !== before) void this.loadCity(at.area);
  }

  private async loadCity(area: string) {
    this.cityProblem = '';
    this.next?.dispose();
    this.next = null;
    this.swapAt = undefined;
    const run = ++this.loading;
    try {
      const r = await fetch(`/city/${encodeURIComponent(area)}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const data = parseCity(await r.arrayBuffer());
      if (run !== this.loading || this.lost) return; // 読んでいる間に行き先が変わった。描画が失われたときは、戻ってから読み直す
      this.next = new City(this.gl, data, (v, f) => this.link(v, f));
    } catch (e) { if (run === this.loading) this.cityProblem = `街「${area}」を表示できません: ${e instanceof Error ? e.message : e}`; }
  }

  /** 読み終えた街へ入れ替える。見えているときは前後1小節ずつゆがませ、そのゆがみ 0..1 を返す */
  private travel(bar: number, seen: boolean): number {
    if (this.next) {
      const quiet = !seen || !this.city || !this.rolling;
      // 読み終えるのが遅れたら、次の小節の頭へずらす
      this.swapAt ??= this.going!.bar - bar > 0.25 ? this.going!.bar : Math.ceil(bar) + 1;
      if (quiet || bar >= this.swapAt) {
        this.city?.dispose();
        this.city = this.next;
        this.leftAt = quiet ? undefined : this.swapAt;
        this.next = null;
        this.swapAt = undefined;
        this.detail = 1;
      }
    }
    if (this.leftAt !== undefined && (bar < this.leftAt || bar >= this.leftAt + 1 || !this.rolling)) this.leftAt = undefined;
    const near = this.leftAt !== undefined ? 1 - (bar - this.leftAt) : this.swapAt !== undefined ? Math.max(0, 1 - (this.swapAt - bar)) : 0;
    return near * near * (3 - 2 * near);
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

  private setup() {
    const gl = this.gl;
    this.post = this.link(COVER, POST);
    this.over = this.link(COVER, OVER);
    this.cityBuffer = { fb: gl.createFramebuffer(), color: gl.createRenderbuffer(), depth: gl.createRenderbuffer(), w: 0, h: 0 };
    const make = (filter: number) => {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, filter], [gl.TEXTURE_MAG_FILTER, filter], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
      return tex;
    };
    this.targets = [0, 1, 2, 3].map(() => ({ fb: gl.createFramebuffer()!, tex: make(gl.LINEAR), w: 0, h: 0 })); // 0: 絵、1・2: 残像のため交互に使う、3: 街
    this.text = make(gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  private target(i: number, w: number, h: number) {
    const gl = this.gl, t = this.targets[i]!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fb);
    if (t.w !== w || t.h !== h) {
      gl.bindTexture(gl.TEXTURE_2D, t.tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
      Object.assign(t, { w, h });
    }
    gl.viewport(0, 0, w, h);
    return t;
  }

  /** 客席に出す文字。変わったときだけ送る */
  setText(source: HTMLCanvasElement) {
    if (this.lost) return;
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.text);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.activeTexture(gl.TEXTURE0);
  }

  compile(slot: Screen, code: string): WebGLProgram {
    if (slot === 'visual') return this.link(COVER, HEAD + guardLoops(code) + TAIL, HEAD);
    const { count, body } = readPoints(code), head = POINT_HEAD(count);
    return this.link(head + guardLoops(body) + POINT_TAIL, POINT_FRAG, head, 1);
  }

  /** head と skip は、エラーの行番号を担当が書いたコードの行に合わせるため */
  private link(vertex: string, fragment: string, head = '', skip = 0): WebGLProgram {
    const gl = this.gl, program = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        const offset = head.split('\n').length - 1 - skip;
        throw new Error((gl.getShaderInfoLog(s) ?? 'GLSL error').replace(/ERROR: 0:(\d+)/g, (_, n) => `line ${n - offset}`).slice(0, 400));
      }
      gl.attachShader(program, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(program) ?? 'link error');
    return program;
  }

  check(slot: Screen, code: string) { this.gl.deleteProgram(this.compile(slot, code)); }
  reset(slot: Screen, code: string) {
    const now = this.scenes[slot];
    if (now.length !== 1 || now[0]!.code !== code) this.scenes[slot] = [{ id: '', bar: 0, code, program: this.compile(slot, code) }];
  }
  schedule(slot: Screen, id: string, bar: number, code: string) {
    this.scenes[slot] = [...this.scenes[slot].filter((s) => s.bar !== bar), { id, bar, code, program: this.compile(slot, code) }].sort((a, b) => a.bar - b.bar);
  }
  cancel(id: string) { for (const k of ['visual', 'points'] as const) this.scenes[k] = this.scenes[k].filter((s) => s.id !== id); }
  codeAt(slot: Screen, bar: number) { const all = this.scenes[slot]; return (all.findLast((s) => s.bar <= bar) ?? all[0])?.code ?? ''; }

  draw(u: Uniforms, m: Macros, show: { visual: boolean; points: boolean; city: boolean; light: number }) {
    const { gl, canvas } = this;
    if (this.lost) return;
    // 重い絵が来たら絵の解像度を下げて、なめらかさを優先する。文字は下げない
    const now = performance.now(), dt = now - this.last;
    this.last = now;
    if (dt < 250) this.slow = this.slow * 0.96 + (dt > 24 ? 1 : 0) * 0.04;
    const city = show.city ? m.city : 0;
    if (city < 0.004) { this.cityFrom = undefined; this.detail = 1; }
    // 街が出ているときは、先に低い建物を減らす。解像度を下げるより見た目が保てる
    if (this.slow > 0.6 && this.cityFrom !== undefined && this.detail > MIN_DETAIL) { this.detail = Math.max(MIN_DETAIL, this.detail * 0.8); this.slow = 0.2; }
    else if (this.slow > 0.6 && this.scale > 0.35) { this.scale *= 0.8; this.slow = 0.2; }
    // 仕上げと文字は画面の細かさに合わせ、絵は軽さを優先して1倍で描く
    const fine = Math.min(devicePixelRatio || 1, 2), cw = canvas.clientWidth, ch = canvas.clientHeight;
    const w = Math.max(1, Math.round(cw * fine)), h = Math.max(1, Math.round(ch * fine));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }

    const scene = this.target(0, Math.max(1, Math.round(cw * this.scale)), Math.max(1, Math.round(ch * this.scale)));
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (show.visual) this.layerOf('visual', u, m, scene);
    const warp = this.travel(u.bar, city >= 0.004);
    if (city >= 0.004) this.paintCity(u, city, warp, scene);
    if (show.points) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      this.layerOf('points', u, m, scene);
      gl.disable(gl.BLEND);
    }

    this.turn = 3 - (this.turn || 2);
    const out = this.target(this.turn, w, h), prev = this.targets[3 - this.turn]!, p = this.post;
    if (prev.w !== w || prev.h !== h) { this.target(3 - this.turn, w, h); gl.clear(gl.COLOR_BUFFER_BIT); this.target(this.turn, w, h); }
    gl.useProgram(p);
    const set = (name: string, v: number) => gl.uniform1f(gl.getUniformLocation(p, name), v);
    [scene.tex, this.text, prev.tex].forEach((tex, i) => {
      gl.activeTexture(gl.TEXTURE0 + i + 1);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(gl.getUniformLocation(p, ['x_scene', 'x_text', 'x_prev'][i]!), i + 1);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(gl.getUniformLocation(p, 'u_res'), w, h);
    set('u_time', u.time); set('x_light', show.light);
    for (const k of ['kaleido', 'glitch', 'tile', 'trail'] as const) set(`x_${k}`, m[k]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, out.fb);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  }

  private paintCity(u: Uniforms, opacity: number, warp: number, { w, h }: { w: number; h: number }) {
    const gl = this.gl, b = this.cityBuffer;
    if (!this.city) {
      if (this.cityProblem) { this.onProblem(new Error(this.cityProblem)); this.cityProblem = ''; }
      return;
    }
    if (this.cityFrom === undefined || u.bar < this.cityFrom) this.cityFrom = u.bar;
    const resolved = this.target(3, w, h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.fb);
    if (b.w !== w || b.h !== h) {
      const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
      for (const [buffer, format, at] of [[b.color, gl.RGBA8, gl.COLOR_ATTACHMENT0], [b.depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]] as const) {
        gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, buffer);
      }
      Object.assign(b, { w, h });
    }
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.clearColor(0, 0, 0, 1);
    this.city.draw({ bar: u.bar, kick: u.kick, hat: u.hat, bass: u.bass, reveal: Math.min(1, u.bar - this.cityFrom), warp, detail: this.detail }, w / h);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolved.fb);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);

    this.target(0, w, h);
    gl.useProgram(this.over);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, resolved.tex);
    gl.uniform1i(gl.getUniformLocation(this.over, 'x_city'), 0);
    gl.uniform1f(gl.getUniformLocation(this.over, 'x_opacity'), opacity);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }

  /** 今の1枚と、切り替え中なら前の1枚も描く */
  private layerOf(slot: Screen, u: Uniforms, m: Macros, size: { w: number; h: number }) {
    const gl = this.gl, all = this.scenes[slot];
    const i = Math.max(0, all.findLastIndex((s) => s.bar <= u.bar)), next = all[i];
    if (!next) return;
    const mix = i === 0 ? 1 : Math.min(1, u.bar - next.bar);
    // 面は少しずつ塗り替え、点は光なので前のものを弱めながら重ねる
    if (mix < 1) this.paint(slot, all[i - 1]!, u, m, slot === 'points' ? 1 - mix : 1, size);
    this.paint(slot, next, u, m, mix, size);
    if (mix === 1 && i > 0) { for (const s of all.slice(0, i)) gl.deleteProgram(s.program); this.scenes[slot] = all.slice(i); this.scale = Math.min(1, this.scale * 1.25); this.detail = Math.min(1, this.detail * 1.25); }
  }

  private paint(slot: Screen, { program, code }: Scene, u: Uniforms, m: Macros, mix: number, size: { w: number; h: number }) {
    const gl = this.gl, at = (name: string) => gl.getUniformLocation(program, name);
    gl.useProgram(program);
    gl.uniform2f(at('u_res'), size.w, size.h);
    for (const [k, v] of Object.entries(u)) gl.uniform1f(at(`u_${k}`), v);
    const on = this.images.filter((a) => a.on && this.loaded.get(a.slot)?.aspect);
    const aspects = new Float32Array(IMAGE_SLOTS);
    for (const a of on) aspects[a.slot] = this.loaded.get(a.slot)!.aspect;
    if (this.texture) gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.uniform1fv(at('x_aspect'), aspects);
    gl.uniform1i(at('x_slot'), on.length ? on[Math.floor(u.bar / this.layer.every) % on.length]!.slot : -1);
    gl.uniform1i(at('x_mode'), LAYER_MODES.indexOf(this.layer.mode));
    gl.uniform1f(at('x_image'), m.image);
    gl.uniform1f(at('x_mix'), mix);
    if (slot === 'visual') { gl.drawArrays(gl.TRIANGLES, 0, 3); return; }
    const { mode, count } = readPoints(code);
    gl.uniform1f(at('x_round'), mode === 'points' ? 1 : 0);
    gl.drawArrays({ points: gl.POINTS, lines: gl.LINES, strip: gl.LINE_STRIP }[mode], 0, mode === 'lines' ? count - (count % 2) : count);
  }
}
