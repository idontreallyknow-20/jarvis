"use strict";
/* ================================================================
   The memory graph, drawn in 3D with hand-written WebGL2.
   No library, no build step. Everything on screen stands for something:

     solid dot        a memory you said          (amber)
     ring             a memory JARVIS said       (cyan), cut into as many
                      arcs as it has links
     specks near it   one per word in the memory
     solid line       the two share topic words, brighter for more
     dashed line      no shared word, one was said right after the other
     dial             the last 96 memories, clockwise from the top, tick
                      length = length of the text
     moving light     a memory being used for the answer, on its way to
                      the dial

   Without WebGL2 the same picture is drawn on a 2D canvas, only when
   something changes. With reduced motion nothing drifts or flies.
   ================================================================ */
const Graph = (() => {
  const SLOTS = 96, CORE_R = 0.62, CORE_KEEP = 1.02, TEXW = 1024, PHYS_CAP = 260, SEG = 18, WORDS_MAX = 40;
  const AMBER = [1.0, 0.68, 0.30], CYAN = [0.36, 0.83, 0.97];
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  let cv, gl = null, c2 = null, W = 0, H = 0, dpr = 1, quality = 1, orbEl = null, labelBox = null, cb = {};
  let nodes = [], links = [], beams = [], byId = new Map(), order = [];
  let state = "idle", term = "", hover = null, hoverLink = null, selected = null, labelsOff = false;
  let time = 0, last = 0, dirty = true, alpha = 0, beat = 0, structure = true, stateMix = 0;
  let region = { x: 0, y: 0, w: 1, h: 1 }, off = { x: 0, y: 0 }, fit = 1, rad = 2.4;
  const cam = { yaw: 0.5, pitch: 0.28, zoom: 1, tx: 0, ty: 0, tz: 0, vy: 0, vp: 0, gYaw: null, gPitch: null, gZoom: null };
  const goal = { x: 0, y: 0, z: 0 };
  let R = [1, 0, 0, 0, 1, 0, 0, 0, 1], D = 9, F = 2;

  const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
  const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  function dir(r) { const z = r() * 2 - 1, a = r() * 6.2832, q = Math.sqrt(1 - z * z); return [Math.cos(a) * q, z * 0.86, Math.sin(a) * q]; }

  /* ---------------- shaders ---------------- */
  const COMMON = `#version 300 es
precision highp float; precision highp int;
uniform sampler2D uN; uniform mat3 uR; uniform vec3 uT; uniform float uD,uRad,uTime,uPx,uMotion,uSide,uCrowd,uClear; uniform vec2 uF,uO,uV;
const vec3 AMB=vec3(1.,.68,.30), CYA=vec3(.36,.83,.97);
vec4 n0(int i){return texelFetch(uN,ivec2(i%${TEXW},(i/${TEXW})*2),0);}
vec4 n1(int i){return texelFetch(uN,ivec2(i%${TEXW},(i/${TEXW})*2+1),0);}
vec3 view(vec3 p){vec3 v=uR*(p-uT);return vec3(v.xy,uD-v.z);}          // z = distance from the eye
vec2 scr(vec3 v){return v.xy*uF/v.z+uO;}                                 // ndc
float ppu(float z){return uF.y*uV.y*.5/z;}                               // pixels per unit
float near(float z){return clamp(1.-(z-(uD-uRad))/(2.*uRad),0.,1.);}     // 1 front, 0 back
float coc(float z){return max(0.,abs(z-(uD-uRad*.45))-uRad*.35)/z*34.*uPx;} // defocus, px
// things passing in front of the dial fade, so its label stays readable
float clr(vec2 s,float on){if(uSide<0.||on<.5)return 1.;vec3 c=view(vec3(0));return mix(.12,1.,smoothstep(.62,1.05,length((s-scr(c))*uV*.5)/(ppu(c.z)*${CORE_R})));}
bool skip(float z){return z<.35||(uSide>0.&&z>uD)||(uSide<0.&&z<=uD);}`;
  const VS = {
    bg: `#version 300 es
void main(){vec2 p=vec2(gl_VertexID&1,gl_VertexID>>1)*2.;gl_Position=vec4(p*2.-1.,0,1);}`,
    link: COMMON + `
layout(location=0) in vec4 aL; layout(location=1) in vec4 aM; // a,b,strength,type | born,pulse,lit,dim
out float vT,vS,vLen,vW,vBl,vA; out vec3 vC; flat out float vType,vPulse;
void main(){
  int i=gl_VertexID>>1; float side=float(gl_VertexID&1)*2.-1.;
  int ia=int(aL.x), ib=int(aL.y); vec4 a=n0(ia), b=n0(ib), am=n1(ia), bm=n1(ib);
  vec3 mid=(a.xyz+b.xyz)*.5; float len=distance(a.xyz,b.xyz);
  float ml=max(length(mid),.001); vec3 ctl=mid+mid/ml*len*(aL.w>1.5?0.:.20);
  float t=float(i)/${SEG}.*max(aM.x,.001);
  vec3 p=mix(mix(a.xyz,ctl,t),mix(ctl,b.xyz,t),t), d=mix(ctl-a.xyz,b.xyz-ctl,t);
  vec3 v=view(p), v2=view(p+d*.02), vm=view(mix(mid,ctl,.5));
  if(skip(vm.z)||v.z<.35||aM.x<=0.){gl_Position=vec4(2,2,2,1);return;}
  vec2 s=scr(v), dv=(scr(v2)-s)*uV; vec2 n=length(dv)>1e-5?normalize(vec2(-dv.y,dv.x)):vec2(0,1);
  float bl=coc(v.z), w=(aL.w>1.5?1.1:.55+.28*min(aL.z,3.)+aM.z*.7)*uPx, h=w+bl+1.5+(aM.y>=0.?3.*uPx:0.);
  gl_Position=vec4(s+n*side*h*2./uV,0,1);
  vS=side*h; vT=t; vLen=len; vW=w; vBl=bl; vType=aL.w; vPulse=aM.y;
  vC=mix(mix(CYA,AMB,step(am.w,.5)),mix(CYA,AMB,step(bm.w,.5)),aL.w>1.5?0.:t);
  float nr=near(v.z);
  float base=aL.w>1.5?.0:(aL.w>.5?.26:.30+.12*min(aL.z,3.));
  vA=(base*(.22+.78*nr*nr)*mix(uCrowd,1.,min(1.,aM.z*1.4))+aM.z*.55)*aM.w*w/(w+bl*.9)*(aL.w>1.5?1.:clr(s,1.));
}`,
    word: COMMON + `
layout(location=0) in vec4 aP; layout(location=1) in float aI;
out float vA,vR; out vec3 vC;
void main(){
  int i=int(aI); vec4 a=n0(i), m=n1(i); float an=uTime*.12*uMotion*(1.+fract(aP.w*7.)), c=cos(an), s=sin(an);
  vec3 o=vec3(aP.x*c-aP.z*s,aP.y,aP.x*s+aP.z*c)*(1.+m.x*.5);
  vec3 v=view(a.xyz+o*m.z); if(skip(v.z)||m.z<=0.){gl_Position=vec4(2,2,2,1);gl_PointSize=1.;return;}
  gl_Position=vec4(scr(v),0,1); float nr=near(v.z), bl=coc(v.z)*.6, r=max(.65*uPx,.0092*ppu(v.z));
  vR=r; gl_PointSize=(r+bl)*2.+2.; vC=mix(CYA,AMB,step(m.w,.5));
  vA=(.16+.62*nr*nr+m.x*.4)*m.y*r*r/((r+bl)*(r+bl))*clr(scr(v),uClear);
}`,
    node: COMMON + `
layout(location=0) in float aI; layout(location=1) in vec2 aX; // degree, selected
out vec2 vP; out float vR,vB,vA,vH,vDeg,vRole,vSel;
void main(){
  int i=int(aI); vec4 a=n0(i), m=n1(i); vec3 v=view(a.xyz);
  if(skip(v.z)||m.z<=0.){gl_Position=vec4(2,2,2,1);return;}
  float nr=near(v.z); vR=max(2.2*uPx,a.w*ppu(v.z))*m.z; vB=coc(v.z); vH=m.x; vDeg=aX.x; vSel=aX.y; vRole=m.w;
  vA=(.34+.66*nr)*m.y*clr(scr(v),uClear); float h=vR*4.6+vB+3.*uPx;
  vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vP=q*h; gl_Position=vec4(scr(v)+vP*2./uV,0,1);
}`,
    tick: COMMON + `
layout(location=0) in vec4 aT; layout(location=1) in float aH; // slot,len,role,used | heat
out vec2 vP; out float vL,vW,vU,vH; out vec3 vC;
void main(){
  vec3 v=view(vec3(0)); float s=ppu(v.z)*${CORE_R}, an=aT.x/${SLOTS}.*6.28318530718; vec2 d=vec2(sin(an),cos(an)), n=vec2(d.y,-d.x);
  float r0=s*.80, L=aT.w>.5?s*(.09+.17*aT.y)*(1.+aH*.35):1.4*uPx, w=(aT.w>.5?s*.0165+aH*.8*uPx:.7*uPx);
  vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1); vL=L; vW=w; vU=aT.w; vH=aH;
  vP=vec2((q.x*2.-1.)*(w+2.),mix(-2.,L+2.,q.y)); vC=mix(CYA,AMB,step(aT.z,.5));
  gl_Position=vec4(scr(v)+(d*(r0+vP.y)+n*vP.x)*2./uV,0,1);
}`,
    core: COMMON + `
out vec2 vP; out float vS;
void main(){vec3 v=view(vec3(0)); vS=ppu(v.z)*${CORE_R}; vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1)*2.-1.; vP=q*1.5; gl_Position=vec4(scr(v)+q*1.5*vS*2./uV,0,1);}`
  };
  const FS = {
    bg: `#version 300 es
precision highp float; uniform vec2 uV,uO; out vec4 o;
float h(vec2 p){return fract(sin(dot(p,vec2(12.9898,78.233)))*43758.5453);}
void main(){vec2 p=(gl_FragCoord.xy/uV*2.-1.-uO); p.x*=uV.x/uV.y; float d=length(p*vec2(.8,1.));
 vec3 c=mix(vec3(.022,.066,.088),vec3(.008,.026,.038),smoothstep(0.,1.25,d)); o=vec4(c+(h(gl_FragCoord.xy)-.5)/255.*1.6,1);}`,
    link: `#version 300 es
precision highp float; in float vT,vS,vLen,vW,vBl,vA; in vec3 vC; flat in float vType,vPulse; out vec4 o;
void main(){ float d=abs(vS), e=.7+vBl; float a=1.-smoothstep(max(0.,vW-e*.5),vW+e,d);
 if(vType>.5&&vType<1.5){float x=fract(vT*vLen*11.); a*=smoothstep(0.,.12,x)*(1.-smoothstep(.42,.54,x));}
 vec3 c=vC*a*vA;
 if(vPulse>=0.){float g=(vT-vPulse)*vLen; float k=g<0.?exp(g*4.5):exp(-g*g*900.); k*=smoothstep(0.,.08,vPulse)*(1.-smoothstep(.93,1.,vPulse)); c+=mix(vC,vec3(1),.45)*k*(1.-smoothstep(0.,vW+1.6*e,d));}
 o=vec4(c,0);}`,
    word: `#version 300 es
precision highp float; in float vA,vR; in vec3 vC; out vec4 o;
void main(){float d=length(gl_PointCoord*2.-1.); o=vec4(vC*vA*(1.-smoothstep(.45,1.,d)),0);}`,
    node: `#version 300 es
precision highp float; in vec2 vP; in float vR,vB,vA,vH,vDeg,vRole,vSel; out vec4 o;
float ring(float d,float r,float w,float s){return 1.-smoothstep(w-s*.5,w+s,abs(d-r));}
void main(){ float d=length(vP), s=.8+vB, you=step(vRole,.5); vec3 c=mix(vec3(.36,.83,.97),vec3(1.,.68,.30),you);
 float soft=vR*vR/((vR+vB*.6)*(vR+vB*.6));
 float th=(atan(vP.x,vP.y)/6.2831853+.5)*max(vDeg,1.), seg=1.;
 if(vDeg>1.){float f=abs(fract(th)-.5)*2.; float gap=.20*min(vDeg,8.)/4.+.08; seg=1.-smoothstep(1.-gap,1.-gap+.08,f); seg=mix(seg,.8,smoothstep(.12,.5,vB/vR));}
 float disc=1.-smoothstep(vR*.62-s*.5,vR*.62+s,d);
 float orbit=ring(d,vR*1.28,max(.55,vR*.045),s)*.62*seg;
 float r2=ring(d,vR*.95,max(.8,vR*.13),s)*seg, dot=1.-smoothstep(vR*.24-s*.5,vR*.24+s,d);
 float body=mix(r2+dot*.9,disc+orbit,you);
 float halo=exp(-d/vR*1.15)*(.13+.5*vH);
 vec3 col=mix(c,vec3(1),.18+.45*vH)*body*soft+c*halo;
 if(vSel>.5) col+=vec3(.86,.97,1.)*ring(d,vR*2.05,.9,1.)*.9;
 o=vec4(col*vA,min(1.,body*soft*vA)*.55);}`,
    tick: `#version 300 es
precision highp float; in vec2 vP; in float vL,vW,vU,vH; in vec3 vC; out vec4 o;
void main(){float a=(1.-smoothstep(vW-.5,vW+.7,abs(vP.x)))*smoothstep(-.8,.4,vP.y)*(1.-smoothstep(vL-.4,vL+.8,vP.y));
 vec3 c=vU>.5?mix(vC,vec3(1),.15+vH*.6)*(.82+vH*.5):vec3(.36,.83,.97)*.34; o=vec4(c*a,a*.6);}`,
    core: `#version 300 es
precision highp float; in vec2 vP; in float vS; uniform float uTime,uBeat,uMotion; uniform vec4 uSt; out vec4 o; // uSt idle,listen,think,speak
void main(){ float d=length(vP), px=1./vS; vec3 cy=vec3(.36,.83,.97), am=vec3(1.,.68,.30);
 float r=.70; float ln=1.-smoothstep(.6*px,1.9*px,abs(d-r));
 float ln2=1.-smoothstep(1.2*px,2.6*px,abs(d-r));
 float an=fract(atan(vP.x,vP.y)/6.2831853+1.-uTime*.9);
 vec3 c=cy*ln*.42*(uSt.x+uSt.z*.6+uSt.w);
 c+=am*ln2*uSt.y*(.8+.2*sin(uTime*5.*uMotion));
 c+=vec3(.8,.97,1.)*ln2*uSt.z*(uMotion>.5?smoothstep(.62,1.,an):.6);
 float w=.70*(1.-uBeat)+1.25*uBeat; // one expanding ring per spoken word
 c+=vec3(.7,.95,1.)*(1.-smoothstep(.8*px,2.6*px,abs(d-w)))*(1.-uBeat)*step(.001,uBeat)*.9;
 c+=mix(cy,am,uSt.y)*exp(-max(0.,.72-d)*9.)*step(d,.72)*(.05+.22*(uSt.y+uSt.w));
 float shade=(1.-smoothstep(.62,1.2,d))*.80; o=vec4(c,shade);}`
  };

  let P = {}, B = {}, V = {}, tex, texData, texRows = 0, wordCount = 0, linkData, nodeAttr, tickData;
  function program(v, f) {
    const p = gl.createProgram();
    for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) {
      const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h);
      if (!gl.getShaderParameter(h, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(h) || "shader");
      gl.attachShader(p, h);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p) || "link");
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name] = gl.getUniformLocation(p, a.name); }
    return { p, u };
  }
  function vao(name, attrs, stride, div) {
    V[name] = gl.createVertexArray(); B[name] = gl.createBuffer();
    gl.bindVertexArray(V[name]); gl.bindBuffer(gl.ARRAY_BUFFER, B[name]);
    let o = 0; attrs.forEach((n, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, stride * 4, o * 4); gl.vertexAttribDivisor(i, div); o += n; });
  }
  function setupGL() {
    P = {}; for (const k of Object.keys(VS)) P[k] = program(VS[k], FS[k]);
    V.none = gl.createVertexArray();
    vao("link", [4, 4], 8, 1); vao("node", [1, 2], 3, 1); vao("tick", [4, 1], 5, 1); vao("word", [4, 1], 5, 0);
    tex = gl.createTexture(); texRows = 0; gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST);
    structure = true;
  }

  /* ---------------- data ---------------- */
  function make(m) {
    const r = rng(hash(m.id)), d = dir(r), q = 1.4 + r() * 1.1;
    const n = { id: m.id, mem: m, role: m.role === "user" ? 0 : 1, x: d[0] * q, y: d[1] * q, z: d[2] * q, vx: 0, vy: 0, vz: 0,
      deg: 0, heat: 0, born: 1, delay: 0, sx: 0, sy: 0, sz: 0, spx: 6, hay: (m.text || "").toLowerCase() };
    nodes.push(n); byId.set(n.id, n); return n;
  }
  function wire(l) {
    const a = byId.get(l.a), b = byId.get(l.b); if (!a || !b) return null;
    const w = { a, b, strength: l.strength || 1, words: Memory.sharedWords(a.mem.topics, b.mem.topics), born: 1, delay: 0, pulse: -1 };
    w.seq = w.strength < 1 || !w.words.length;
    a.deg++; b.deg++; links.push(w); return w;
  }
  function load(mems, lnks, opts = {}) {
    nodes = []; links = []; beams = []; byId.clear(); hover = hoverLink = null; selected = null; goal.x = goal.y = goal.z = 0;
    (mems || []).forEach(make); (lnks || []).forEach(wire);
    index();
    // only the newest memories are laid out; older ones keep a fixed place on the outside
    for (const n of nodes.slice(0, -PHYS_CAP)) { const q = rad * (.8 + .35 * (hash(n.id) % 97) / 97) / Math.hypot(n.x, n.y, n.z); n.x *= q; n.y *= q; n.z *= q; }
    settle();
    if (opts.intro && !still.matches) {
      const span = Math.min(1.7, nodes.length * 0.08);
      nodes.forEach((n, i) => { n.born = 0; n.delay = 0.25 + i / Math.max(1, nodes.length) * span; });
      links.forEach(l => { l.born = 0; l.delay = Math.max(l.a.delay, l.b.delay) + 0.25; });
    }
    wake();
  }
  function index() { nodes.forEach((n, i) => { n.i = i; n.len = clamp(Math.log(n.mem.text.length / 12) / 3.7, 0.05, 1); }); rad = clamp(2.15 * Math.cbrt(Math.max(nodes.length, 12) / 26), 1.9, 4.2); structure = true; }

  // the app links the memory (Memory.linkOne); the graph only shows the result
  function add(mem, made) {
    const n = make(mem), near = made.map(l => byId.get(l.a === mem.id ? l.b : l.a)).filter(Boolean);
    let x = n.x * .4, y = n.y * .4, z = n.z * .4;
    near.forEach(o => { x += o.x / near.length; y += o.y / near.length; z += o.z / near.length; });
    const q = Math.hypot(x, y, z) || 1, go = still.matches ? 1.7 : 0.7; // it leaves the dial and drifts to its neighbours
    n.x = x / q * go; n.y = y / q * go; n.z = z / q * go; n.heat = 1; n.born = still.matches ? 1 : 0;
    made.forEach((l, i) => { const w = wire(l); if (w && !still.matches) { w.born = 0; w.delay = 0.35 + i * 0.12; w.pulse = 0; } });
    index(); alpha = 1; if (still.matches) settle(); wake();
  }

  /* ---------------- layout: linked memories pull together ---------------- */
  function step(k) {
    const act = nodes.length <= PHYS_CAP ? nodes : nodes.slice(-PHYS_CAP), n = act.length, keep = CORE_KEEP;
    for (let i = 0; i < n; i++) {
      const a = act[i];
      for (let j = i + 1; j < n; j++) {
        const b = act[j]; let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z; const d2 = dx * dx + dy * dy + dz * dz + 0.02;
        if (d2 > 9) continue;
        const f = 0.030 * k / d2; dx *= f; dy *= f; dz *= f;
        a.vx += dx; a.vy += dy; a.vz += dz; b.vx -= dx; b.vy -= dy; b.vz -= dz;
      }
    }
    for (const l of links) {
      const a = l.a, b = l.b, dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z, d = Math.hypot(dx, dy, dz) || .01;
      const f = (d - (l.seq ? 1.5 : 0.95)) * (l.seq ? 0.008 : 0.028 * Math.min(l.strength, 3)) * k / d;
      a.vx += dx * f; a.vy += dy * f; a.vz += dz * f; b.vx -= dx * f; b.vy -= dy * f; b.vz -= dz * f;
    }
    for (const a of act) {
      const d = Math.hypot(a.x, a.y, a.z) || .01; let f = 0;
      if (d < keep + .25) f = (keep + .25 - d) * .09; else if (d > rad) f = -(d - rad) * .07;
      a.vx += a.x / d * f; a.vy += a.y / d * f - a.y * .004 * k; a.vz += a.z / d * f;
      a.vx *= .82; a.vy *= .82; a.vz *= .82; a.x += a.vx; a.y += a.vy; a.z += a.vz;
    }
  }
  function settle() {
    const n = Math.min(nodes.length, PHYS_CAP), it = Math.round(clamp(4e6 / (n * n + 1), 40, 320));
    for (let i = 0; i < it; i++) step(1 - i / it * .8); alpha = 0;
  }

  /* ---------------- camera ---------------- */
  function resize() {
    W = innerWidth; H = innerHeight; dpr = Math.min(devicePixelRatio || 1, 2) * quality;
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    if (cb.region) region = cb.region(); wake();
  }
  function setRegion(r, now) { region = r; if (now) { off.x = r.x + r.w / 2; off.y = r.y + r.h / 2; fit = Math.min(r.w * .96, r.h) / H; } wake(); }
  let focusZoom = 1;
  function camera(dt) {
    const e = still.matches ? 1 : 1 - Math.exp(-dt * 4.2);
    focusZoom += ((selected ? 1.45 : 1) - focusZoom) * e;
    const ox = region.x + region.w / 2, oy = region.y + region.h / 2, ft = Math.min(region.w * .96, region.h) / H;
    off.x += (ox - off.x) * e; off.y += (oy - off.y) * e; fit += (ft - fit) * e;
    cam.tx += (goal.x - cam.tx) * e; cam.ty += (goal.y - cam.ty) * e; cam.tz += (goal.z - cam.tz) * e;
    if (cam.gYaw != null) {
      let d = (cam.gYaw - cam.yaw) % 6.2831853; if (d > Math.PI) d -= 6.2831853; if (d < -Math.PI) d += 6.2831853;
      cam.yaw += d * e; cam.pitch += (cam.gPitch - cam.pitch) * e;
      if (Math.abs(d) < .002) cam.gYaw = null;
    }
    if (cam.gZoom != null) { cam.zoom += (cam.gZoom - cam.zoom) * e; if (Math.abs(cam.gZoom - cam.zoom) < .002) cam.gZoom = null; }
    if (!drag) {
      cam.yaw += cam.vy; cam.pitch += cam.vp; const f = Math.exp(-dt * 3); cam.vy *= f; cam.vp *= f;
      if (!still.matches && !selected && !hover && !hoverLink && idleFor > 2.5) cam.yaw += dt * .055 * Math.min(1, (idleFor - 2.5) / 2);
    }
    cam.pitch = clamp(cam.pitch, -1.25, 1.25);
    const cy = Math.cos(cam.yaw), sy = Math.sin(cam.yaw), cp = Math.cos(cam.pitch), sp = Math.sin(cam.pitch);
    // rows of the world-to-view rotation
    R = [cy, 0, sy, sy * sp, cp, -cy * sp, -sy * cp, sp, cy * cp];
    D = rad * 3.05; F = 1 / Math.tan(.5 * 2 * Math.asin(Math.min(.98, (rad * 1.12) / D))) * fit * cam.zoom * focusZoom;
  }
  function project(x, y, z, o) {
    x -= cam.tx; y -= cam.ty; z -= cam.tz;
    const vx = R[0] * x + R[1] * y + R[2] * z, vy = R[3] * x + R[4] * y + R[5] * z, d = D - (R[6] * x + R[7] * y + R[8] * z);
  const s = F * H / 2 / d; o.sx = off.x + vx * s; o.sy = off.y - vy * s; o.sz = d; o.s = s; return o;
  }
  const NR = n => 0.055 + Math.min(n.deg, 9) * 0.0062;
  const nearness = z => clamp(1 - (z - (D - rad)) / (2 * rad), 0, 1);

  /* ---------------- which memories are lit ---------------- */
  const matches = n => !term || n.hay.includes(term) || n.mem.topics.some(t => t.includes(term));
  const kin = (n, l) => l.a === n || l.b === n;
  function nodeDim(n) {
    const f = selected || hover;
    if (hoverLink && !selected) return n === hoverLink.a || n === hoverLink.b ? 1 : .22;
    if (f) return n === f || links.some(l => kin(f, l) && kin(n, l)) ? 1 : (selected ? .13 : .3);
    return matches(n) ? 1 : .1;
  }
  function linkLook(l) {
    const f = selected || hover;
    if (hoverLink && l === hoverLink) return [1, 1];
    if (hoverLink && !selected) return [0, .25];
    if (f) return kin(f, l) ? [.75, 1] : [0, selected ? .1 : .28];
    return [0, term ? (matches(l.a) && matches(l.b) ? 1.2 : .1) : 1];
  }

  /* ---------------- frame ---------------- */
  let running = false, idleFor = 9, drag = null, slow = 0, frames = 0;
  function wake() { dirty = true; if (!running && cv) { running = true; last = 0; requestAnimationFrame(frame); } }
  const busy = () => !still.matches && !c2 || drag || alpha > .02 || cam.gYaw != null || cam.gZoom != null;
  function frame(t) {
    const raw = last ? (t - last) / 1000 : 1 / 60, dt = Math.min(raw, .05); last = t; time += dt; idleFor += dt; dirty = false;
    if (alpha > .02) { step(alpha); alpha *= .985; }
    const e = still.matches || c2 ? 9 : dt;
    for (const n of nodes) { if (n.delay > 0) { n.delay -= e; } else if (n.born < 1) n.born = Math.min(1, n.born + e * 2.6); n.heat = Math.max(0, n.heat - dt * (still.matches ? .6 : .35)); if (n.heat > 0) dirty = true; n.dim = nodeDim(n); if (term && n.dim === 1) n.heat = Math.max(n.heat, .5); }
    for (const l of links) {
      if (l.delay > 0) l.delay -= e; else { if (l.born < 1) l.born = Math.min(1, l.born + e * 1.9); if (l.pulse >= 0) { l.pulse += e * .9; if (l.pulse > 1) l.pulse = -1; } }
      [l.lit, l.dim] = linkLook(l);
    }
    beams = beams.filter(b => { if (b.delay > 0) { b.delay -= e; return true; } b.pulse += e * 1.15; return b.pulse < 1; });
    if (beat > 0) { beat += dt * 2.4; if (beat >= 1) beat = 0; dirty = true; }
    camera(dt);
    for (const n of nodes) project(n.x, n.y, n.z, n);
    if (gl) drawGL(); else draw2D();
    placeOrb(); labels(); cb.onFrame && cb.onFrame();
    // too slow for this machine: draw fewer pixels
    if (gl && !document.hidden && frames++ > 20 && raw < .5) { slow = slow * .96 + raw * .04; if (frames > 90 && slow > .0215 && quality > .5) { quality = Math.max(.5, quality - .2); frames = 0; slow = 0; resize(); } }
    if (dirty || busy()) requestAnimationFrame(frame); else running = false;
  }

  const stv = [1, 0, 0, 0];
  function drawGL() {
    if (gl.isContextLost()) return;
    const N = nodes.length, rows = Math.ceil((N + 1) / TEXW) * 2;
    if (rows !== texRows) { texRows = rows; texData = new Float32Array(TEXW * rows * 4); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, TEXW, rows, 0, gl.RGBA, gl.FLOAT, null); }
    const put = (i, a, b) => { const o = ((Math.floor(i / TEXW) * 2) * TEXW + i % TEXW) * 4; texData.set(a, o); texData.set(b, o + TEXW * 4); };
    for (const n of nodes) { const b = n.born, pop = b < 1 ? 1 - Math.pow(1 - b, 3) : 1; put(n.i, [n.x, n.y, n.z, NR(n) * (n === hover ? 1.2 : 1)], [n.heat, n.dim, pop, n.role]); }
    put(N, [0, 0, 0, 0], [0, 1, 1, 1]);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const used = Math.min(TEXW, N + 1); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, TEXW); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, rows > 2 ? TEXW : used, rows, gl.RGBA, gl.FLOAT, texData); gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);

    const total = links.length + beams.length;
    if (!linkData || linkData.length < total * 8) linkData = new Float32Array((total + 64) * 8);
    let o = 0;
    for (const l of links) { const d = linkData; d[o++] = l.a.i; d[o++] = l.b.i; d[o++] = l.strength; d[o++] = l.seq ? 1 : 0; d[o++] = l.born; d[o++] = l.pulse; d[o++] = l.lit; d[o++] = l.dim; }
    for (const b of beams) { const d = linkData; d[o++] = b.n.i; d[o++] = N; d[o++] = 1; d[o++] = 2; d[o++] = b.delay > 0 ? 0 : 1; d[o++] = b.pulse; d[o++] = .35 * Math.sin(clamp(b.pulse, 0, 1) * Math.PI); d[o++] = 1; }
    up("link", linkData, o);
    if (!nodeAttr || nodeAttr.length < N * 3) nodeAttr = new Float32Array((N + 64) * 3);
    nodes.forEach((n, i) => { nodeAttr[i * 3] = i; nodeAttr[i * 3 + 1] = n.deg; nodeAttr[i * 3 + 2] = n === selected ? 1 : 0; }); up("node", nodeAttr, N * 3);
    tickData = tickData || new Float32Array(SLOTS * 5);
    const from = Math.max(0, N - SLOTS);
    for (let i = 0; i < SLOTS; i++) { const n = nodes[from + i], on = n && n.born > .5; tickData.set([i, on ? n.len : 0, n ? n.role : 0, on ? 1 : 0, on ? Math.max(n.heat, n === hover || n === selected ? 1 : 0) : 0], i * 5); }
    up("tick", tickData, SLOTS * 5);
    if (structure) {
      structure = false; const pts = [];
      for (const n of nodes) { const r = rng(hash(n.id + "w")), k = Math.min(WORDS_MAX, n.mem.text.split(/\s+/).length); for (let i = 0; i < k; i++) { const d = dir(r), q = .17 + .16 * Math.sqrt(r()); pts.push(d[0] * q, d[1] * q, d[2] * q, r(), n.i); } }
      wordCount = pts.length / 5; up("word", new Float32Array(pts), pts.length);
    }
    const want = { idle: 0, listening: 1, thinking: 2, speaking: 3 }[state] || 0, k = still.matches ? 1 : .14;
    for (let i = 0; i < 4; i++) stv[i] += ((i === want ? 1 : 0) - stv[i]) * k;

    gl.viewport(0, 0, cv.width, cv.height);
    const O = [off.x / W * 2 - 1, 1 - off.y / H * 2];
    const use = (name, side) => {
      const { p, u } = P[name]; gl.useProgram(p); gl.bindVertexArray(V[name] || V.none);
      if (u.uN) gl.uniform1i(u.uN, 0);
      if (u.uR) gl.uniformMatrix3fv(u.uR, true, R); if (u.uT) gl.uniform3f(u.uT, cam.tx, cam.ty, cam.tz);
      if (u.uD) gl.uniform1f(u.uD, D); if (u.uRad) gl.uniform1f(u.uRad, rad); if (u.uTime) gl.uniform1f(u.uTime, time); if (u.uPx) gl.uniform1f(u.uPx, dpr);
      if (u.uMotion) gl.uniform1f(u.uMotion, still.matches ? 0 : 1); if (u.uSide) gl.uniform1f(u.uSide, side); if (u.uClear) gl.uniform1f(u.uClear, selected ? 0 : 1);
      if (u.uCrowd) gl.uniform1f(u.uCrowd, Math.min(1, Math.pow(130 / Math.max(1, links.length), .8))); // many links: each one fainter
      if (u.uF) gl.uniform2f(u.uF, F * H / W, F); if (u.uO) gl.uniform2f(u.uO, O[0], O[1]); if (u.uV) gl.uniform2f(u.uV, cv.width, cv.height);
      if (u.uSt) gl.uniform4f(u.uSt, ...stv); if (u.uBeat) gl.uniform1f(u.uBeat, beat);
    };
    gl.disable(gl.BLEND); use("bg", 0); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.enable(gl.BLEND);
    for (const side of [-1, 1]) {
      use("link", side); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, (SEG + 1) * 2, total);
      if (wordCount) { use("word", side); gl.drawArrays(gl.POINTS, 0, wordCount); }
      if (N) { use("node", side); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, N); }
      if (side < 0) { use("core", 0); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); use("tick", 0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, SLOTS); }
    }
  }
  function up(name, data, n) { gl.bindBuffer(gl.ARRAY_BUFFER, B[name]); gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, n), gl.DYNAMIC_DRAW); }

  /* ---------------- the same picture without WebGL, redrawn only on change ---------------- */
  function draw2D() {
    const g = c2, rgb = (c, a) => `rgba(${c.map(v => v * 255 | 0)},${a})`, col = n => n.role ? CYAN : AMBER, o = {}, q = {}, m = {};
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.fillStyle = "#03090d"; g.fillRect(0, 0, W, H);
    for (const l of links) {
      const mx = (l.a.x + l.b.x) / 2, my = (l.a.y + l.b.y) / 2, mz = (l.a.z + l.b.z) / 2, ml = Math.hypot(mx, my, mz) || 1, len = Math.hypot(l.a.x - l.b.x, l.a.y - l.b.y, l.a.z - l.b.z), k = 1 + len * .2 / ml;
      project(mx * k, my * k, mz * k, m); const nr = nearness(m.sz);
      g.strokeStyle = rgb(l.lit ? [.85, .97, 1] : col(l.b), clamp((.12 + .35 * nr) * l.dim * Math.min(1, 160 / links.length) + l.lit * .4, 0, 1)); g.lineWidth = l.seq ? .8 : .8 + .3 * Math.min(l.strength, 3); g.setLineDash(l.seq ? [4, 5] : []);
      g.beginPath(); g.moveTo(l.a.sx, l.a.sy); g.quadraticCurveTo(m.sx, m.sy, l.b.sx, l.b.sy); g.stroke();
    }
    g.setLineDash([]); project(0, 0, 0, o); const s = CORE_R * o.s;
    g.fillStyle = "rgba(3,9,13,.8)"; g.beginPath(); g.arc(o.sx, o.sy, s, 0, 7); g.fill();
    g.strokeStyle = rgb(state === "listening" ? AMBER : CYAN, .6); g.lineWidth = 1; g.beginPath(); g.arc(o.sx, o.sy, s * .7, 0, 7); g.stroke();
    const from = Math.max(0, nodes.length - SLOTS);
    for (let i = 0; i < SLOTS; i++) { const n = nodes[from + i], a = i / SLOTS * Math.PI * 2, x = Math.sin(a), y = -Math.cos(a), r1 = s * .8, r2 = n ? s * (.89 + .17 * n.len) : r1 + 1.4; g.strokeStyle = n ? rgb(col(n), n.dim > .5 ? .95 : .4) : rgb(CYAN, .3); g.lineWidth = n ? 1.8 : 1; g.beginPath(); g.moveTo(o.sx + x * r1, o.sy + y * r1); g.lineTo(o.sx + x * r2, o.sy + y * r2); g.stroke(); }
    for (const n of [...nodes].sort((a, b) => b.sz - a.sz)) {
      const r = Math.max(2.2, NR(n) * n.s), a = (.35 + .65 * nearness(n.sz)) * n.dim; q.r = r;
      g.fillStyle = g.strokeStyle = rgb(col(n), a); g.lineWidth = Math.max(1, r * .2);
      g.beginPath(); g.arc(n.sx, n.sy, n.role ? r * .25 : r * .62, 0, 7); g.fill();
      g.beginPath(); g.arc(n.sx, n.sy, n.role ? r * .95 : r * 1.28, 0, 7); g.globalAlpha = n.role ? 1 : .5; g.stroke(); g.globalAlpha = 1;
      if (n === selected) { g.strokeStyle = "#dff6fd"; g.lineWidth = 1; g.beginPath(); g.arc(n.sx, n.sy, r * 2.05, 0, 7); g.stroke(); }
    }
  }

  /* ---------------- labels and the talk button follow the picture ---------------- */
  const pool = [], short = (t, n) => t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, "") + "…";
  let labelAt = 0, shown = [];
  function pickLabels() {
    const f = selected || (hover && hover), tight = region.w < 560, box = [], out = [], co = {};
    project(0, 0, 0, co); const cr = CORE_R * co.s * 1.08; box.push([co.sx - cr, co.sy - cr, co.sx + cr, co.sy + cr]);
    for (const n of nodes) if (n.dim > .5 && (nearness(n.sz) > .45 || n.dim && (selected || term))) { const r = NR(n) * n.s; box.push([n.sx - r, n.sy - r, n.sx + r, n.sy + r]); }
    const fits = (x, y, w, h) => { const b = [x - 4, y - 3, x + w + 4, y + h + 3]; if (b[0] < region.x + 6 || b[2] > region.x + region.w - 6 || b[1] < region.y + 4 || b[3] > region.y + region.h - 4) return false; if (box.some(k => b[0] < k[2] && b[2] > k[0] && b[1] < k[3] && b[3] > k[1])) return false; box.push(b); return true; };
    if (!labelsOff) {
      let list = f ? nodes.filter(n => n !== hover && n.dim === 1) : nodes.filter(n => n.born > .6 && n.dim > .5 && (term ? matches(n) : nearness(n.sz) > .52));
      const was = new Set(shown.map(s => s.n));
      list = list.sort((a, b) => (was.has(b) ? .12 : 0) + nearness(b.sz) - (was.has(a) ? .12 : 0) - nearness(a.sz));
      if (selected) list = [selected, ...list.filter(n => n !== selected)];
      const max = tight ? 4 : f || term ? 9 : 7;
      for (const n of list) {
        if (out.length >= max) break; const text = short(n.mem.text, tight ? 26 : 42), w = text.length * 6.35 + 4, r = Math.max(5, NR(n) * n.s) * (n === selected ? 2.1 : 1.35) + 7;
        const right = fits(n.sx + r, n.sy - 9, w, 18); if (right || fits(n.sx - r - w, n.sy - 9, w, 18)) out.push({ n, text, right, r });
      }
      // name the reason on the lines of the memory in focus
      if (f) for (const l of links) { if (!kin(f, l) || out.length > 14 || l.seq) continue; const m = linkMid(l), text = l.words.join(", "), w = text.length * 6 + 8; if (fits(m.sx - w / 2, m.sy - 8, w, 16)) out.push({ l, text }); }
    }
    shown = out;
    out.forEach((s, i) => { let el = pool[i]; if (!el) { el = pool[i] = document.createElement("span"); labelBox.append(el); } if (el.textContent !== s.text) el.textContent = s.text; el.className = s.l ? "why" : (s.n.role ? "j" : "u") + (s.right ? "" : " left"); s.el = el; });
    for (let i = out.length; i < pool.length; i++) pool[i].style.opacity = 0;
  }
  function linkMid(l) { const x = (l.a.x + l.b.x) / 2, y = (l.a.y + l.b.y) / 2, z = (l.a.z + l.b.z) / 2, q = Math.hypot(x, y, z) || 1, k = 1 + Math.hypot(l.a.x - l.b.x, l.a.y - l.b.y, l.a.z - l.b.z) * .1 / q; return project(x * k, y * k, z * k, {}); }
  function labels() {
    if (!labelBox) return;
    if (time - labelAt > .22 || dirty || still.matches) { labelAt = time; pickLabels(); }
    for (const s of shown) {
      if (s.l) { const m = linkMid(s.l); s.el.style.transform = `translate(${m.sx.toFixed(1)}px,${m.sy.toFixed(1)}px) translate(-50%,-50%)`; s.el.style.opacity = 1; }
      else { s.el.style.transform = `translate(${(s.n.sx + (s.right ? s.r : -s.r)).toFixed(1)}px,${s.n.sy.toFixed(1)}px) translate(${s.right ? 0 : -100}%,-50%)`; s.el.style.opacity = (selected || term || hover ? 1 : clamp((nearness(s.n.sz) - .42) * 3, .35, .95)).toFixed(2); }
    }
  }
  const op = {};
  function placeOrb() { if (!orbEl) return; project(0, 0, 0, op); const d = CORE_R * op.s * 1.36; orbEl.style.width = orbEl.style.height = d.toFixed(1) + "px"; orbEl.style.fontSize = clamp(d * .135, 10.5, 16).toFixed(1) + "px"; orbEl.classList.toggle("small", d < 116); orbEl.classList.toggle("tiny", d < 88); orbEl.style.transform = `translate(${op.sx.toFixed(1)}px,${op.sy.toFixed(1)}px) translate(-50%,-50%)`; }

  /* ---------------- pointer and keys ---------------- */
  const pts = new Map(); let pinch = 0, moved = 0;
  function pickAt(x, y, touch) {
    let best = null, bd = 1e9;
    for (const n of nodes) { const r = Math.max(NR(n) * n.s * 1.5, touch ? 24 : 13), d = Math.hypot(n.sx - x, n.sy - y); if (d < r) { const s = d + (n.sz - D) * 3; if (s < bd) { bd = s; best = n; } } }
    return best;
  }
  function pickLink(x, y) {
    let best = null, bd = 7; const a = {}, k = {};
    for (const l of links) { const m = linkMid(l); k.x = 2 * m.sx - (l.a.sx + l.b.sx) / 2; k.y = 2 * m.sy - (l.a.sy + l.b.sy) / 2;
      let px = l.a.sx, py = l.a.sy;
      for (let i = 1; i <= 8; i++) { const t = i / 8, u = 1 - t; a.x = u * u * l.a.sx + 2 * u * t * k.x + t * t * l.b.sx; a.y = u * u * l.a.sy + 2 * u * t * k.y + t * t * l.b.sy;
        const dx = a.x - px, dy = a.y - py, q = clamp(((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1), 0, 1), d = Math.hypot(px + dx * q - x, py + dy * q - y); if (d < bd) { bd = d; best = l; } px = a.x; py = a.y; } }
    return best;
  }
  function setHover(n, l, x, y) { if (n !== hover || l !== hoverLink) { hover = n; hoverLink = l; labelAt = -1; wake(); } cv.style.cursor = n ? "pointer" : l ? "help" : drag ? "grabbing" : "grab"; cb.onHover && cb.onHover(n, l, x, y); }
  function bind() {
    cv.addEventListener("pointerdown", e => { cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; drag = true; cam.vy = cam.vp = 0; cam.gYaw = null; idleFor = 0; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = Math.hypot(a[0] - b[0], a[1] - b[1]); } wake(); });
    cv.addEventListener("pointermove", e => {
      const p = pts.get(e.pointerId);
      if (!p) { if (e.pointerType !== "touch") { const n = pickAt(e.clientX, e.clientY), l = n ? null : pickLink(e.clientX, e.clientY); if (n || l) idleFor = Math.min(idleFor, 1); setHover(n, l, e.clientX, e.clientY); } return; }
      const dx = e.clientX - p[0], dy = e.clientY - p[1]; p[0] = e.clientX; p[1] = e.clientY; moved += Math.abs(dx) + Math.abs(dy); idleFor = 0;
      if (pts.size === 2) { const [a, b] = [...pts.values()], q = Math.hypot(a[0] - b[0], a[1] - b[1]); if (pinch) cam.zoom = clamp(cam.zoom * q / pinch, .6, 3); pinch = q; moved = 99; }
      else if (moved > 4) { setHover(null, null); const k = 3.6 / Math.min(W, H * 1.2); cam.yaw += dx * k; cam.pitch += dy * k; cam.vy = still.matches ? 0 : dx * k * .5; cam.vp = still.matches ? 0 : dy * k * .5; }
      wake();
    });
    const end = e => { if (!pts.delete(e.pointerId)) return; pinch = 0; if (!pts.size) drag = null; if (e.type === "pointerup" && moved <= 6) { const n = pickAt(e.clientX, e.clientY, e.pointerType !== "mouse"), l = n ? null : pickLink(e.clientX, e.clientY); if (n) { setHover(null, null); cb.onSelect && cb.onSelect(n.mem); } else if (l) setHover(null, l, e.clientX, e.clientY); else { setHover(null, null); cb.onSelect && cb.onSelect(null); } } wake(); };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end);
    cv.addEventListener("pointerleave", () => { if (!drag) setHover(null, null); });
    cv.addEventListener("wheel", e => { e.preventDefault(); cam.gZoom = clamp((cam.gZoom || cam.zoom) * Math.exp(-e.deltaY * (e.deltaMode ? .03 : .0012)), .6, 3); idleFor = 0; wake(); }, { passive: false });
    cv.addEventListener("dblclick", reset);
    cv.addEventListener("keydown", e => { const k = { ArrowLeft: [-.16, 0], ArrowRight: [.16, 0], ArrowUp: [0, -.12], ArrowDown: [0, .12] }[e.key]; if (k) { cam.gYaw = (cam.gYaw ?? cam.yaw) + k[0]; cam.gPitch = clamp((cam.gPitch ?? cam.pitch) + k[1], -1.2, 1.2); } else if (e.key === "+" || e.key === "=") cam.gZoom = clamp((cam.gZoom || cam.zoom) * 1.15, .6, 3); else if (e.key === "-") cam.gZoom = clamp((cam.gZoom || cam.zoom) / 1.15, .6, 3); else if (e.key === "0") reset(); else return; e.preventDefault(); idleFor = 0; wake(); });
  }
  function reset() { cam.gZoom = 1; cam.gYaw = cam.yaw; cam.gPitch = .28; goal.x = goal.y = goal.z = 0; if (selected) cb.onSelect && cb.onSelect(null); wake(); }

  /* ---------------- public ---------------- */
  function init(canvas, opts) {
    cv = canvas; cb = opts; orbEl = opts.orb; labelBox = opts.labels;
    try { if (!opts.no3d) { gl = cv.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "high-performance" }); if (gl) setupGL(); } }
    catch (e) { console.warn("3D view unavailable, drawing a still one.", e); gl = null; const n = cv.cloneNode(); cv.replaceWith(n); cv = n; }
    if (!gl) { c2 = cv.getContext("2d"); document.documentElement.dataset.view = "still"; }
    else { cv.addEventListener("webglcontextlost", e => e.preventDefault()); cv.addEventListener("webglcontextrestored", () => { setupGL(); wake(); }); }
    resize(); setRegion(region, true); addEventListener("resize", resize, { passive: true }); still.addEventListener("change", wake); bind(); wake();
  }
  function select(id) {
    selected = id ? byId.get(id) || null : null; hover = hoverLink = null; labelAt = -1;
    if (selected) { const n = selected, q = Math.hypot(n.x, n.z) || .01; n.heat = Math.max(n.heat, .6); goal.x = n.x * .55; goal.y = n.y * .55; goal.z = n.z * .55; cam.gYaw = Math.atan2(-n.x / q, n.z / q); cam.gPitch = clamp(Math.atan2(n.y, q) * .55 + .08, -.9, .9); links.forEach(l => { if (kin(n, l) && !still.matches) l.pulse = 0; }); }
    else goal.x = goal.y = goal.z = 0;
    wake();
  }
  // light the memories behind an answer and send each one to the dial
  function recall(ids) {
    beams = []; ids.map(id => byId.get(id)).filter(Boolean).forEach((n, i) => { n.heat = 1; if (!still.matches && gl) beams.push({ n, pulse: 0, delay: i * .12 }); }); wake();
  }
  const neighbours = id => { const n = byId.get(id); return n ? links.filter(l => kin(n, l)).map(l => ({ mem: (l.a === n ? l.b : l.a).mem, words: l.words, seq: l.seq, adjacent: Math.abs(l.a.i - l.b.i) === 1 })).sort((a, b) => b.words.length - a.words.length) : []; };

  return { init, load, add, select, recall, neighbours, setRegion, reset, wake,
    setState(s) { state = s; wake(); }, highlight(t) { term = (t || "").trim().toLowerCase(); labelAt = -1; wake(); },
    beat() { if (!still.matches) { beat = .001; wake(); } }, showLabels(v) { labelsOff = !v; wake(); },
    get mode() { return gl ? "3d" : "still"; }, get fps() { return slow ? 1 / slow : 0; }, cam };
})();
