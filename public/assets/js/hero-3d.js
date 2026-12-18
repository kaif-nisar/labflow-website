/* LabFlow hero: a slowly turning DNA double helix drawn with raw WebGL points.
   ~800 points, one draw call, additive glow. Loaded lazily by landing.js on capable
   desktops only; it pauses when the hero is off-screen or the tab is hidden. */

const VERT = `
attribute vec4 aData; // x: position along helix, y: kind (0 strand, 1 rung, 2 dust), z: strand/rung offset, w: random
uniform float uTime;
uniform vec2 uRes;
uniform vec2 uMouse;
uniform float uDpr;
varying float vAlpha;
varying vec3 vColor;
const float PI = 3.14159265;

vec3 strandPos(float t, float phase) {
  float a = t * 5.0 + uTime * 0.32 + phase;
  return vec3(t * 1.9, cos(a) * 0.3, sin(a) * 0.3);
}

void main() {
  float t = aData.x, kind = aData.y, k = aData.z, rnd = aData.w;
  vec3 p;
  float size;
  if (kind < 0.5) {
    p = strandPos(t, k * PI);
    size = 6.5;
    vAlpha = 0.9;
  } else if (kind < 1.5) {
    p = mix(strandPos(t, 0.0), strandPos(t, PI), k);
    size = 3.2;
    vAlpha = 0.38;
  } else {
    float ang = rnd * 6.2831 + uTime * 0.045 * (0.6 + k);
    float rad = 0.42 + k * 0.75;
    p = vec3(t * 2.3 + sin(uTime * 0.12 + rnd * 20.0) * 0.06, cos(ang) * rad, sin(ang) * rad);
    size = 2.4 + rnd * 1.6;
    vAlpha = 0.22 + 0.18 * sin(uTime * (0.8 + rnd) + rnd * 30.0);
  }

  float yaw = uMouse.x * 0.14;
  p = vec3(p.x * cos(yaw) + p.z * sin(yaw), p.y, -p.x * sin(yaw) + p.z * cos(yaw));
  float roll = 0.32 - uMouse.y * 0.05;
  p = vec3(p.x * cos(roll) - p.y * sin(roll), p.x * sin(roll) + p.y * cos(roll), p.z);

  float depth = 2.6 - p.z;
  float persp = 2.2 / depth;
  float aspect = uRes.x / uRes.y;
  gl_Position = vec4(p.x * persp / max(aspect, 1.0) * 1.05, p.y * persp * min(aspect, 1.6) * 0.62 - 0.05, 0.0, 1.0);
  gl_PointSize = size * persp * uDpr;

  float front = smoothstep(-0.45, 0.45, p.z);
  vColor = mix(vec3(0.31, 0.49, 1.0), vec3(0.18, 0.86, 0.95), front);
  if (kind > 1.5) vColor = mix(vColor, vec3(0.45, 0.95, 0.85), 0.4);
  vAlpha *= mix(0.45, 1.0, front);
}`;

const FRAG = `
precision mediump float;
varying float vAlpha;
varying vec3 vColor;
void main() {
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  a = a * a * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(vColor, a);
}`;

function buildPoints() {
  const data = [];
  const rand = (() => { let s = 7; return () => ((s = (s * 16807) % 2147483647) / 2147483647); })();
  const STRAND = 150, RUNGS = 30, RUNG_DOTS = 9, DUST = 170;
  for (let i = 0; i < STRAND; i++) {
    const t = -1 + (2 * i) / (STRAND - 1);
    data.push(t, 0, 0, rand(), t, 0, 1, rand());
  }
  for (let r = 0; r < RUNGS; r++) {
    const t = -1 + (2 * (r + 0.5)) / RUNGS;
    for (let j = 1; j < RUNG_DOTS; j++) data.push(t, 1, j / RUNG_DOTS, rand());
  }
  for (let i = 0; i < DUST; i++) data.push(rand() * 2 - 1, 2, rand(), rand());
  return new Float32Array(data);
}

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || 'shader');
  return sh;
}

export function mountHeroHelix(canvas, { hero = canvas.parentElement } = {}) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false, depth: false, powerPreference: 'low-power', premultipliedAlpha: true });
  if (!gl) return null;

  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);

  const points = buildPoints();
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'aData');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
  const count = points.length / 4;

  const u = (name) => gl.getUniformLocation(prog, name);
  const uTime = u('uTime'), uRes = u('uRes'), uMouse = u('uMouse'), uDpr = u('uDpr');
  gl.enable(gl.BLEND);
  gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE, gl.ONE, gl.ONE);
  gl.clearColor(0, 0, 0, 0);

  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  const resize = () => {
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.uniform2f(uRes, w, h);
    gl.uniform1f(uDpr, dpr);
  };
  resize();

  const mouse = { x: 0, y: 0, tx: 0, ty: 0 };
  const onMove = (e) => {
    const r = hero.getBoundingClientRect();
    mouse.tx = ((e.clientX - r.left) / r.width - 0.5) * 2;
    mouse.ty = ((e.clientY - r.top) / r.height - 0.5) * 2;
  };
  const onLeave = () => { mouse.tx = 0; mouse.ty = 0; };
  hero.addEventListener('pointermove', onMove, { passive: true });
  hero.addEventListener('pointerleave', onLeave);

  let raf = 0, visible = true, lost = false;
  const t0 = performance.now();
  const frame = (now) => {
    raf = 0;
    mouse.x += (mouse.tx - mouse.x) * 0.04;
    mouse.y += (mouse.ty - mouse.y) * 0.04;
    gl.uniform1f(uTime, (now - t0) / 1000);
    gl.uniform2f(uMouse, mouse.x, mouse.y);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.POINTS, 0, count);
    schedule();
  };
  const schedule = () => { if (!raf && visible && !lost && !document.hidden) raf = requestAnimationFrame(frame); };
  const stop = () => { cancelAnimationFrame(raf); raf = 0; };

  const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; visible ? schedule() : stop(); });
  io.observe(hero);
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  const onVis = () => (document.hidden ? stop() : schedule());
  document.addEventListener('visibilitychange', onVis);
  const motionMq = window.matchMedia('(prefers-reduced-motion: reduce)');
  const onMotion = (e) => { if (e.matches) destroy(); };
  motionMq.addEventListener('change', onMotion);
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; stop(); canvas.classList.remove('is-ready'); });

  function destroy() {
    stop();
    io.disconnect();
    ro.disconnect();
    document.removeEventListener('visibilitychange', onVis);
    motionMq.removeEventListener('change', onMotion);
    hero.removeEventListener('pointermove', onMove);
    hero.removeEventListener('pointerleave', onLeave);
    canvas.classList.remove('is-ready');
  }

  schedule();
  requestAnimationFrame(() => canvas.classList.add('is-ready'));
  return { destroy };
}
