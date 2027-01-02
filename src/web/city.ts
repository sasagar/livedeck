// PLATEAU の街を描く。座標は x=東, y=北, z=上（メートル）で、原点はランドマークの地面。
// 動きはすべて小節から計算するので、テンポが変わっても拍からずれない。

type Pair = readonly [vertex: string, fragment: string];
type Vec = [number, number, number];
interface Meta {
  name: string; terrainSize: number; waterSize: number; gridHalf: number;
  camera: { orbit: number; altitude: number; lookAt: number };
  /** [データ先頭からの位置, 要素数] */
  sections: Record<'vertices' | 'faces' | 'edges' | 'roads' | 'terrain' | 'water', [number, number]>;
}
export interface CityData { meta: Meta; vertices: Int16Array; faces: Uint32Array; edges: Uint32Array; roads: Int16Array; terrain: Int16Array; water: Uint8Array }

/** .city = "CITY" + u32 ヘッダ長 + JSON + 各セクション（リトルエンディアン） */
export function parseCity(buf: ArrayBuffer): CityData {
  const text = (at: number, n: number) => new TextDecoder().decode(new Uint8Array(buf, at, n));
  if (buf.byteLength < 8 || text(0, 4) !== 'CITY') throw new Error('街のデータ（.city）ではありません');
  const n = new DataView(buf).getUint32(4, true), meta = JSON.parse(text(8, n)) as Meta;
  const at = <T>(k: keyof Meta['sections'], Type: new (b: ArrayBuffer, at: number, n: number) => T) => new Type(buf, 8 + n + meta.sections[k][0], meta.sections[k][1]);
  return { meta, vertices: at('vertices', Int16Array), faces: at('faces', Uint32Array), edges: at('edges', Uint32Array), roads: at('roads', Int16Array), terrain: at('terrain', Int16Array), water: at('water', Uint8Array) };
}

const COMMON = `#version 300 es
precision highp float;
uniform mat4 u_vp; uniform vec3 u_cam; uniform float u_sweep, u_kick, u_hat, u_bass, u_reveal, u_warp, u_far;
const float PI=3.14159265;
const vec3 cG=vec3(.18,1.,.62), cD=vec3(.03,.42,.34), cA=vec3(1.,.55,.12);
// x: 残光, y: スイープの縁, z: キックの探知波, w: 出現済み
vec4 radar(vec2 p){
  float r=length(p), ph=fract((atan(p.y,p.x)-u_sweep)/(2.*PI)), rf=1.-smoothstep(900.,1250.,r);
  float ring=(1.-u_kick)*1300., d=ring-r;
  return vec4(exp(-ph*6.5)*rf, exp(-ph*2.*PI*max(r,120.)/14.)*rf, exp(-max(d,0.)/110.)*step(0.,d)*u_kick*rf, smoothstep(u_reveal*1300.+1.,u_reveal*1300.-80.,r));
}
float fog(vec3 w){ return exp(-pow(distance(w,u_cam)/u_far,1.6)); }
vec4 tone(vec3 c, float a){ return vec4(pow(1.-exp(-max(c,0.)*1.5),vec3(1./2.2)),a); } // visuals.ts の TAIL と同じ色調整。POST では掛け直さない
`;
const SOLID: Pair = [COMMON + `layout(location=0) in vec3 a_p; layout(location=1) in vec3 a_b; out vec3 w; flat out float mark;
void main(){ w=a_p*.1; mark=a_b.z; gl_Position=u_vp*vec4(w,1.); }`, COMMON + `in vec3 w; flat in float mark; out vec4 o;
void main(){
  vec3 n=normalize(cross(dFdx(w),dFdy(w))); vec4 R=radar(w.xy);
  float li=.5+.5*abs(dot(n,normalize(vec3(.5,.75,.35)))), wall=1.-smoothstep(.4,.8,abs(n.z));
  float g=w.z/12., fw=fwidth(g), cl=(1.-smoothstep(0.,1.3*fw,abs(fract(g-.5)-.5)))*smoothstep(.5,.15,fw)*wall; // 12m ごとの等高線
  vec3 c=vec3(.0012,.0068,.0066)*li*li+cD*.03*clamp(w.z/220.,0.,1.)*li;
  c+=cD*(R.x*R.x*.24+R.z*.4)*li*li+cG*cl*(.022+.34*R.x+.5*R.z+.1*u_bass)+cG*R.y*.55*wall;
  if(mark>.5) c=vec3(.022,.0095,.0022)*li*1.3+cA*(cl*.26+R.x*.1+R.y*.5+R.z*.25);
  float f=fog(w); o=tone(c*mix(.3,1.,R.w)*f*(1.-u_warp),f);
}`];
const EDGE: Pair = [COMMON + `layout(location=0) in vec3 a_p; layout(location=1) in vec3 a_b; out vec3 w; flat out float mark; out float k;
void main(){ w=a_p*.1; mark=a_b.z; float h=a_b.y*.1;
  k=mark>.5?1.:smoothstep(.0035,.013,h/distance(w,u_cam))*(.35+.65*clamp(h/90.,0.,1.)); gl_Position=u_vp*vec4(w,1.); }`, COMMON + `in vec3 w; flat in float mark; in float k; out vec4 o;
void main(){ vec4 R=radar(w.xy); float top=clamp(w.z/160.,0.,1.);
  vec3 c=mix(cD,cG,.25+.5*top)*(.17+.25*top+.35*u_hat*top)*k+cG*(R.x*.62+R.z*1.1)*k+vec3(.6,1.,.85)*R.y*.9*k;
  if(mark>.5) c=cA*(.62+.9*R.x+1.2*R.y+R.z);
  o=tone(c*.5*mix(.1,1.,R.w)*fog(w)*(1.-smoothstep(.15,.75,u_warp)),0.); } // 加算で重なるぶん暗くしておく`];
const GROUND: Pair = [COMMON + `layout(location=0) in vec3 a_p; uniform float u_half; out vec3 w; out vec2 uv;
void main(){ w=vec3(a_p.xy,a_p.z*.1-1.2); uv=a_p.xy/u_half*.5+.5; gl_Position=u_vp*vec4(w,1.); }`, COMMON + `in vec3 w; in vec2 uv; uniform sampler2D u_water; out vec4 o;
float ln(float v,float s,float px){ float g=v/s,f=fwidth(g); return (1.-smoothstep(f*px*.5,f*px*.5+f,abs(fract(g-.5)-.5)))*smoothstep(.5,.1,f); }
void main(){ vec4 R=radar(w.xy); float wa=texture(u_water,uv).r, r=length(w.xy);
  vec3 c=mix(vec3(.0007,.0036,.0036),vec3(.0008,.0085,.017),wa);
  c+=vec3(.01,.1,.15)*ln(w.y,14.,.7)*wa*.55+vec3(.05,.55,.62)*smoothstep(.1,.5,wa)*(1.-smoothstep(.5,.9,wa))*.5;
  c+=cG*(ln(r,250.,1.2)*.16+ln(r,1000.,2.)*.42)*(1.-smoothstep(1100.,1300.,r))+cD*(R.x*R.x*.26+R.z*.4)+cG*R.y*.7;
  float f=fog(w)*(1.-smoothstep(1300.,1750.,r)); o=tone(c*mix(.4,1.,R.w)*f*(1.-.85*u_warp),f); }`];
const ROAD: Pair = [COMMON + `layout(location=0) in vec3 a_p; layout(location=1) in float a_field; out vec3 w; flat out float field; void main(){ w=a_p*.1; field=a_field; gl_Position=u_vp*vec4(w,1.); }`, COMMON + `in vec3 w; flat in float field; out vec4 o; // field: 滑走路と誘導路。灯火のように青白く、遠くまで見せる
void main(){ vec4 R=radar(w.xy); vec3 c=field>.5?vec3(.1,.42,.6)*(.55+.5*u_hat)+cG*(R.x*.4+R.z*.6):cD*.2+cG*(R.x*.3+R.z*.4);
  o=tone(c*exp(-pow(distance(w,u_cam)/(field>.5?1700.:900.),1.5))*mix(.15,1.,R.w)*(1.-smoothstep(.1,.6,u_warp)),0.); }`];

export interface CityLook { bar: number; kick: number; hat: number; bass: number; /** 出現の進み 0..1 */ reveal: number; /** エリアを替えるときのゆがみ 0..1 */ warp: number; /** 描く建物の割合 0..1 */ detail: number }
interface Program { p: WebGLProgram; at: (name: string) => WebGLUniformLocation | null }

export class City {
  private prog: Record<'solid' | 'edge' | 'ground' | 'road', Program>;
  private buffers: WebGLBuffer[] = [];
  private vaos: Record<'solid' | 'edge' | 'ground' | 'road', WebGLVertexArrayObject>;
  private count: Record<'solid' | 'edge' | 'ground' | 'road', number>;
  private water: WebGLTexture;
  private meta: Meta;

  constructor(private gl: WebGL2RenderingContext, data: CityData, link: (vertex: string, fragment: string) => WebGLProgram) {
    const meta = (this.meta = data.meta);
    const program = (pair: Pair): Program => {
      const p = link(...pair), known = new Map<string, WebGLUniformLocation | null>();
      return { p, at: (name) => { if (!known.has(name)) known.set(name, gl.getUniformLocation(p, name)); return known.get(name)!; } };
    };
    this.prog = { solid: program(SOLID), edge: program(EDGE), ground: program(GROUND), road: program(ROAD) };

    const buffer = (target: number, d: AllowSharedBufferSource) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, d, gl.STATIC_DRAW); this.buffers.push(b); return b; };
    const vao = (fill: () => void) => { const v = gl.createVertexArray(); gl.bindVertexArray(v); fill(); gl.bindVertexArray(null); return v; };
    const attribute = (i: number, type: number, stride: number, offset = 0) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, 3, type, false, stride, offset); };
    const points = buffer(gl.ARRAY_BUFFER, data.vertices as Int16Array<ArrayBuffer>);
    const mesh = (index: Uint32Array) => vao(() => {
      gl.bindBuffer(gl.ARRAY_BUFFER, points);
      attribute(0, gl.SHORT, 12);
      attribute(1, gl.SHORT, 12, 6);
      buffer(gl.ELEMENT_ARRAY_BUFFER, index as Uint32Array<ArrayBuffer>);
    });
    const n = meta.terrainSize, half = meta.gridHalf, land = new Float32Array(n * n * 3), index: number[] = [];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const a = y * n + x;
      land.set([(x / (n - 1) * 2 - 1) * half, (y / (n - 1) * 2 - 1) * half, data.terrain[a]!], a * 3);
      if (x < n - 1 && y < n - 1) index.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
    }
    this.vaos = {
      solid: mesh(data.faces), edge: mesh(data.edges),
      road: vao(() => { buffer(gl.ARRAY_BUFFER, data.roads as Int16Array<ArrayBuffer>); attribute(0, gl.SHORT, 8); gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 1, gl.SHORT, false, 8, 6); }),
      ground: vao(() => { buffer(gl.ARRAY_BUFFER, land); attribute(0, gl.FLOAT, 12); buffer(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index)); }),
    };
    this.count = { solid: data.faces.length, edge: data.edges.length, road: data.roads.length / 4, ground: index.length };

    this.water = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.water);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, meta.waterSize, meta.waterSize, 0, gl.RED, gl.UNSIGNED_BYTE, data.water);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v);
  }

  /** 16小節で1周し、8小節ごとに近づいて離れる */
  private camera(bar: number, warp: number) {
    const c = this.meta.camera, a = bar / 16 * 2 * Math.PI, b = bar / 8 * 2 * Math.PI, r = c.orbit * (1.75 - .35 * Math.cos(b));
    return { from: [Math.cos(a) * r, Math.sin(a) * r, c.altitude * (1.05 + .12 * Math.sin(b))] as Vec, to: [0, 0, c.lookAt * .7] as Vec, roll: .07 * Math.sin(b), fov: 52 + 40 * warp };
  }

  /** 深度つきの描画先を bind し、色と深度を消してから呼ぶ。出力は不透明度を掛け終えた色 */
  draw(look: CityLook, aspect: number) {
    const { gl, prog, vaos, count } = this, cam = this.camera(look.bar, look.warp), view = matrix(cam, aspect);
    const values = { u_sweep: -(look.bar % 2) * Math.PI, u_kick: look.kick, u_hat: look.hat, u_bass: look.bass, u_reveal: look.reveal, u_warp: look.warp, u_far: 1500 };
    const use = (k: keyof typeof prog) => {
      const q = prog[k];
      gl.useProgram(q.p);
      gl.uniformMatrix4fv(q.at('u_vp'), false, view);
      gl.uniform3fv(q.at('u_cam'), cam.from);
      for (const [name, v] of Object.entries(values)) gl.uniform1f(q.at(name), v);
      gl.bindVertexArray(vaos[k]);
    };
    // 背の高い建物から並んでいるので、先頭から一部だけ描けば低い建物から減る
    const part = (total: number, unit: number) => Math.floor(total * look.detail / unit) * unit;

    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.POLYGON_OFFSET_FILL); // 面を少し奥へずらし、輪郭の線が埋もれないようにする
    gl.polygonOffset(1.5, 3);
    use('ground');
    gl.uniform1f(prog.ground.at('u_half'), this.meta.gridHalf);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.water);
    gl.uniform1i(prog.ground.at('u_water'), 0);
    gl.drawElements(gl.TRIANGLES, count.ground, gl.UNSIGNED_SHORT, 0);
    use('solid');
    gl.drawElements(gl.TRIANGLES, part(count.solid, 3), gl.UNSIGNED_INT, 0);
    gl.disable(gl.POLYGON_OFFSET_FILL);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.depthMask(false);
    use('road');
    gl.drawArrays(gl.LINES, 0, count.road);
    use('edge');
    gl.drawElements(gl.LINES, part(count.edge, 2), gl.UNSIGNED_INT, 0);

    // ほかの絵は VAO も深度も使わない前提で描くので、必ず元へ戻す
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  dispose() {
    const { gl } = this;
    for (const b of this.buffers) gl.deleteBuffer(b);
    for (const v of Object.values(this.vaos)) gl.deleteVertexArray(v);
    for (const q of Object.values(this.prog)) gl.deleteProgram(q.p);
    gl.deleteTexture(this.water);
  }
}

function matrix({ from, to, roll, fov }: { from: Vec; to: Vec; roll: number; fov: number }, aspect: number) {
  const sub = (a: Vec, b: Vec): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const mix = (a: Vec, x: number, b: Vec, y: number): Vec => [a[0] * x + b[0] * y, a[1] * x + b[1] * y, a[2] * x + b[2] * y];
  const unit = (a: Vec) => mix(a, 1 / Math.hypot(...a), a, 0);
  const f = unit(sub(to, from)), side = unit(cross(f, [0, 0, 1])), top = cross(side, f), c = Math.cos(roll), s = Math.sin(roll);
  const r = mix(side, c, top, s), u = mix(top, c, side, -s), t = 1 / Math.tan(fov * Math.PI / 360), x = t / aspect, near = 6, far = 6000;
  const A = (far + near) / (near - far), B = 2 * far * near / (near - far);
  return new Float32Array([
    r[0] * x, u[0] * t, -f[0] * A, f[0],
    r[1] * x, u[1] * t, -f[1] * A, f[1],
    r[2] * x, u[2] * t, -f[2] * A, f[2],
    -dot(r, from) * x, -dot(u, from) * t, dot(f, from) * A + B, -dot(f, from),
  ]);
}
