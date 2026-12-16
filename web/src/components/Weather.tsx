/**
 * The app's weather: a purple storm behind every page, seen through liquid glass in the nav.
 *
 * - The sky canvas sits behind the page. A low-resolution pass ray-marches volumetric clouds through
 *   tileable 3D noise, lit from above and from inside by lightning; a full-resolution pass composites
 *   them over the sky gradient and adds the bolt and the rain.
 * - The glass canvas sits between the page and the nav. Each frame it copies the finished sky canvas
 *   into a texture (a clean copy of the live scene), bends it through every `[data-glass]` capsule
 *   with lens.glsl and runs water along their rims with water.glsl. The nav's labels stay in the DOM.
 * Without WebGL2 nothing is drawn and the nav keeps its translucent CSS fill.
 */
import { useEffect, useRef } from "react";
import { currentTheme, onTheme } from "../lib/theme";
import lensSrc from "../glass/lens.glsl?raw";
import waterSrc from "../glass/water.glsl?raw";

const MAX_SEGMENTS = 40;
/** Height of the glass canvas in CSS px: the nav plus room for drops to fall off it. */
const GLASS_H = 250;

const vertex = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2. - 1., 0., 1.);
}`;

/** Height of the horizon above the bottom of the screen, as a fraction of its height. */
const HORIZON = 0.02;

/** Camera shared by the cloud pass and the lightning light: looking out and up, horizon low on screen. */
const camera = /* glsl */ `
vec3 rayDir(vec2 s) {
  vec2 v = (s - vec2(screen.x * .5, screen.y * ${HORIZON.toFixed(2)})) / screen.y;
  return normalize(vec3(v.x, v.y * .9, 1.));
}`;

const CLOUD_BASE = 1.1;

/** Where the strike leaves the cloud base, in the cloud pass's world space; mirrors `rayDir`. */
function boltPosition(x: number, w: number, h: number): [number, number, number] {
  const vx = (x - w / 2) / h, vy = (0.86 - HORIZON) * 0.9;
  const k = (CLOUD_BASE + 0.5) / vy;
  return [vx * k, vy * k, k];
}

const clouds = `#version 300 es
precision highp float;
precision highp sampler3D;
uniform sampler3D noiseTex;
uniform vec2 screen;
uniform float scale;
uniform float time;
uniform float flash;
uniform vec3 boltPos;
uniform float ready;
out vec4 o;
${camera}
const float CLOUD_BASE = ${CLOUD_BASE.toFixed(2)};
const float BASE = CLOUD_BASE, TOP = 3.1, FAR = 26.;
float remap(float v, float a, float b, float c, float d) { return c + (clamp(v, a, b) - a) / (b - a) * (d - c); }
float density(vec3 p) {
  float h = (p.y - BASE) / (TOP - BASE);
  // Flat bellies, rounded towering tops.
  float shape = clamp(h / .08, 0., 1.) * clamp((1. - h) / .45, 0., 1.);
  vec3 wind = vec3(time * .035, 0., time * .09);
  float body = textureLod(noiseTex, p * .13 + wind * .13, 0.).r;
  float d = remap(body * mix(.82, 1., shape), .6, 1., 0., 1.) * shape;
  if (d <= 0.) return 0.;
  float detail = textureLod(noiseTex, p * .55 + wind * .45, 0.).g;
  return remap(d, (1. - detail) * .3, 1., 0., 1.) * 3.;
}
// A per-pixel random start for the march, so the steps never show as bands.
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
float hg(float c, float g) { float g2 = g * g; return (1. - g2) / pow(1. + g2 - 2. * g * c, 1.5) * .0796; }
void main() {
  vec2 s = gl_FragCoord.xy / scale;
  vec3 rd = rayDir(s);
  if (rd.y < .02 || ready <= 0.) { o = vec4(0.); return; }
  float t0 = BASE / rd.y;
  if (t0 > FAR) { o = vec4(0.); return; }
  float t1 = min(TOP / rd.y, FAR + 4.);
  const int STEPS = 44;
  float dt = (t1 - t0) / float(STEPS);
  float t = t0 + dt * hash(gl_FragCoord.xy);
  // A hidden moon high on the right, behind the clouds: it gives the tops their silver edges.
  vec3 L = normalize(vec3(.55, .75, .9));
  float phase = mix(hg(dot(rd, L), .55), hg(dot(rd, L), -.2), .35) * 6.;
  vec3 col = vec3(0.);
  float T = 1.;
  for (int i = 0; i < STEPS; i++) {
    vec3 p = rd * t;
    float d = density(p);
    if (d > .005) {
      float dl = 0.;
      for (int j = 0; j < 5; j++) dl += density(p + L * (.08 + .16 * float(j))) * .16;
      float beer = exp(-dl * 2.2);
      float powder = 1. - exp(-d * 3.);
      float h = clamp((p.y - BASE) / (TOP - BASE), 0., 1.);
      vec3 ambient = mix(vec3(.018, .006, .045), vec3(.13, .07, .25), h * h);
      vec3 lum = ambient + vec3(.72, .55, 1.) * beer * powder * phase;
      vec3 q = p - boltPos;
      float near = 1. / (1. + dot(q, q) * 1.8);
      lum += vec3(.9, .74, 1.) * flash * near * 3.2 * (.25 + .75 * powder) * exp(-dl * .9);
      float a = 1. - exp(-d * dt * 2.2);
      col += T * a * lum;
      T *= 1. - a;
      if (T < .02) break;
    }
    t += dt;
  }
  float fade = (1. - smoothstep(FAR * .45, FAR, t0)) * ready;
  col = 1. - exp(-col * 1.15); // soft shoulder so a strike glows instead of clipping
  o = vec4(col * fade, (1. - T) * fade);
}`;

const sky = `#version 300 es
precision highp float;
uniform sampler2D cloudTex;
uniform vec2 screen;
uniform float scale;
uniform vec3 rainOff;
uniform float wet;
uniform float flash;
uniform float boltA;
uniform vec2 boltTop;
uniform vec4 bolt[${MAX_SEGMENTS}];
uniform int boltN;
uniform float day;
out vec4 o;
float hash1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
vec3 over(vec3 c, vec2 p, vec2 at, vec2 r, vec3 tint, float a) {
  return mix(c, tint, a * clamp(1. - length((p - at) / r) / .7, 0., 1.));
}
// One layer of rain. Each column holds one streak per period; the layer's offset wraps by that period,
// so the motion never jumps. Columns are fixed in x, so streaks never shimmer sideways.
float rain(vec2 p, float cw, float period, float len, float th, float off, float slant, float seed, float density) {
  vec2 q = vec2(p.x + p.y * slant, p.y);
  float col = floor(q.x / cw);
  if (hash1(col * 1.37 + seed) > density) return 0.;
  float dx = (q.x - (col + .2 + .6 * hash1(col * 2.71 + seed)) * cw) / th;
  float line = exp(-dx * dx);
  if (line < .02) return 0.;
  float f = mod(q.y + off + hash1(col * 5.3 + seed) * period, period);
  float l = len * (.7 + .6 * hash1(col * 7.9 + seed));
  float body = smoothstep(0., 3., f) * pow(1. - clamp(f / l, 0., 1.), 1.4);
  return line * body * (.55 + .45 * hash1(col * 3.3 + seed));
}
void main() {
  vec2 s = gl_FragCoord.xy / scale;
  vec2 uv = s / screen;
  vec3 c = mix(vec3(.098, .020, .208), vec3(.086, .016, .184), uv.y);
  c = mix(c, vec3(.055, .008, .125), .7 * clamp(1. - abs(uv.y - .55) * 2.2, 0., 1.));
  c = over(c, s, vec2(.08, 1.) * screen, vec2(.9, .55) * screen, vec3(.545, .184, .902), .30);
  c = over(c, s, vec2(1., .58) * screen, vec2(.8, .6) * screen, vec3(.427, .129, .788), .26);
  c = over(c, s, vec2(.2, 0.) * screen, vec2(.9, .55) * screen, vec3(.659, .333, .969), .24);

  // Sky behind the clouds brightens with each flash, most around the strike.
  float near = exp(-length(s - boltTop) / (.6 * screen.x));
  c += vec3(.3, .15, .52) * flash * (.15 + .85 * near) * (.3 + .7 * uv.y);

  if (boltA > .001) {
    float d = 1e5;
    for (int i = 0; i < ${MAX_SEGMENTS}; i++) {
      if (i >= boltN) break;
      vec2 pa = s - bolt[i].xy, ba = bolt[i].zw - bolt[i].xy;
      d = min(d, length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0., 1.)));
    }
    c += (vec3(.97, .92, 1.) * smoothstep(2.4, .5, d) + vec3(.56, .3, .96) * (exp(-d / 26.) * .55 + exp(-d / 150.) * .22)) * boltA;
  }

  // Clouds in front of the sky and the bolt: the strike comes down out of them.
  vec4 cl = texture(cloudTex, uv);
  c = c * (1. - cl.a) + cl.rgb;

  float r = rain(s, 6., 260., 22., .8, rainOff.x, .10, 1., .55) * .22
          + rain(s, 10., 430., 40., 1.05, rainOff.y, .12, 7., .45) * .30
          + rain(s, 17., 720., 74., 1.4, rainOff.z, .14, 13., .35) * .38;
  c += vec3(.80, .70, 1.) * r * wet * (1. + 1.8 * flash);

  if (day > .001) {
    // Daylight: a pale lavender sky, the same clouds lit white with violet shadows, darker rain.
    vec3 d = mix(vec3(.97, .95, 1.), vec3(.84, .77, .99), uv.y);
    d = mix(d, vec3(.91, .84, 1.), .5 * clamp(1. - length((s - vec2(.15, .9) * screen) / screen), 0., 1.));
    float a = clamp(cl.a, 0., 1.);
    float lum = dot(cl.rgb / max(cl.a, .02), vec3(.3, .45, .25));
    vec3 cloud = mix(vec3(.66, .56, .86), vec3(1., .99, 1.), clamp(lum * 2.4, 0., 1.));
    d = mix(d, cloud, a * .92);
    d += vec3(.12, .08, .2) * flash * (.2 + .8 * near);
    d -= vec3(.34, .40, .16) * r * wet;
    c = mix(c, d, day);
  }
  o = vec4(clamp(c, 0., 1.), 1.);
}`;

const glass = `#version 300 es
precision highp float;
uniform sampler2D sceneTex;
uniform vec2 screen;
uniform float offY;
uniform float scale;
uniform float clock;
uniform vec4 seasonMix;
uniform float day;
${lensSrc}
${waterSrc}
out vec4 o;
// The scene texture is the whole sky canvas; this canvas covers only the top of the screen.
vec3 sceneAt(vec2 q) { return texture(sceneTex, clamp((q * glassViewport + vec2(0., offY)) / screen, 0., 1.)).rgb; }
float cover(vec2 px) {
  float c = 0.;
  for (int i = 0; i < 4; i++) {
    vec4 r = glassRects[i];
    if (r.w < 1.) continue;
    float rad = min(r.z, r.w);
    vec2 l = abs(px - r.xy) - (r.zw - rad);
    c = max(c, 1. - smoothstep(-.75, .75, length(max(l, 0.)) + min(max(l.x, l.y), 0.) - rad));
  }
  return c;
}
void main() {
  vec2 px = gl_FragCoord.xy / scale;
  vec2 uv = px / glassViewport;
  bool nearGlass = false;
  for (int i = 0; i < 4; i++) {
    vec4 r = glassRects[i];
    vec2 p = px - r.xy;
    if (r.w >= 1. && abs(p.x) < r.z + 16. && p.y < r.w + 56. && p.y > -r.w - 90.) nearGlass = true;
  }
  if (!nearGlass) { o = vec4(0.); return; }

  float k = cover(px);
  vec4 result = vec4(0.);
  if (k < 1.) {
    // Off the glass only the water shows. The shower is an affine blend, so running it over black and
    // white gives its colour and coverage to composite over the page.
    vec3 m = vec3(0.), w = vec3(1.);
    glassShower(px, m);
    glassShower(px, w);
    result = vec4(m, 1. - (w.g - m.g));
  }
  if (k > 0.) {
    float face, rim;
    vec2 reflection, light;
    vec2 q = glassRay(uv, vec4(0.), 0., face, rim, reflection, light);
    vec2 d = (q - uv) * .045 * (1. - abs(face));
    vec3 rgb = vec3(sceneAt(q + d).r, sceneAt(q).g, sceneAt(q - d).b);
    rgb = mix(rgb, sceneAt(reflection), rim);
    rgb = mix(rgb, mix(vec3(.09, .025, .2), vec3(1., .98, 1.), day), .38 * abs(face));
    rgb = rgb * (1. - .9 * light.y) + vec3(.96, .9, 1.) * light.x * 1.5;
    glassShower(px, rgb);
    result = mix(result, vec4(rgb, 1.), k);
  }
  o = result;
}`;

type Uniforms = Record<string, WebGLUniformLocation | null>;

function program(gl: WebGL2RenderingContext, frag: string) {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? "shader");
    return s;
  };
  const p = gl.createProgram()!;
  gl.attachShader(p, make(gl.VERTEX_SHADER, vertex));
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, frag));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "link");
  const u: Uniforms = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i)!.name.replace(/\[0\]$/, "");
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

function texture2d(gl: WebGL2RenderingContext) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

interface Strike { at: number; segments: Float32Array; count: number; top: [number, number]; sheet: boolean }

/** A jagged bolt from inside the clouds, with a few side branches. CSS px, bottom-left origin. */
function makeStrike(w: number, h: number, at: number): Strike {
  const segments = new Float32Array(MAX_SEGMENTS * 4);
  let count = 0;
  const push = (a: number[], b: number[]) => {
    if (count >= MAX_SEGMENTS) return;
    segments.set([a[0], a[1], b[0], b[1]], count * 4);
    count++;
  };
  const x0 = w * (0.12 + 0.76 * Math.random());
  const end = h * (0.22 + 0.3 * Math.random());
  const trunk = [[x0, h + 20]];
  while (trunk[trunk.length - 1][1] > end && trunk.length < 28) {
    const [x, y] = trunk[trunk.length - 1];
    trunk.push([x + (Math.random() - 0.5) * 46, y - 16 - Math.random() * 34]);
  }
  for (let i = 1; i < trunk.length; i++) push(trunk[i - 1], trunk[i]);
  for (let b = 0; b < 3; b++) {
    let p = trunk[2 + Math.floor(Math.random() * (trunk.length - 3))];
    const dir = Math.random() < 0.5 ? -1 : 1;
    for (let s = 0; s < 3 + Math.floor(Math.random() * 3); s++) {
      const q = [p[0] + dir * (10 + Math.random() * 30), p[1] - 12 - Math.random() * 26];
      push(p, q);
      p = q;
    }
  }
  return { at, segments, count, top: [x0, h], sheet: Math.random() < 0.35 };
}

/** Flicker envelope of one strike, over 0–1 of its duration. */
function envelope(t: number) {
  const keys = [[0, 0], [0.04, 1], [0.1, 0.2], [0.17, 0.9], [0.25, 0.3], [0.33, 0.6], [1, 0]];
  if (t <= 0 || t >= 1) return 0;
  for (let i = 1; i < keys.length; i++) {
    if (t <= keys[i][0]) {
      const [t0, v0] = keys[i - 1], [t1, v1] = keys[i];
      return v0 + ((v1 - v0) * (t - t0)) / (t1 - t0);
    }
  }
  return 0;
}

export function Weather() {
  const skyRef = useRef<HTMLCanvasElement>(null);
  const glassRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const skyCanvas = skyRef.current!, glassCanvas = glassRef.current!;
    const opts = { antialias: false, alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" } as const;
    const g1 = skyCanvas.getContext("webgl2", { ...opts, alpha: false }) as WebGL2RenderingContext | null;
    const g2 = glassCanvas.getContext("webgl2", opts) as WebGL2RenderingContext | null;
    if (!g1 || !g2) return;
    let cloudProg, skyProg, glassProg;
    try {
      cloudProg = program(g1, clouds);
      skyProg = program(g1, sky);
      glassProg = program(g2, glass);
    } catch (e) {
      console.warn("Weather is off:", e);
      return;
    }
    const root = document.documentElement;
    root.classList.add("glass-on");
    const still = matchMedia("(prefers-reduced-motion: reduce)");

    // Clouds render at a fraction of the screen into their own texture; they are soft, so it upsamples cleanly.
    const cloudTex = texture2d(g1);
    const cloudFbo = g1.createFramebuffer()!;
    const noise = g1.createTexture()!;
    let cloudsAt = 0; // when the noise arrived, for the fade-in
    const worker = new Worker(new URL("./cloudNoise.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<{ size: number; data: Uint8Array }>) => {
      const { size, data } = e.data;
      g1.bindTexture(g1.TEXTURE_3D, noise);
      g1.pixelStorei(g1.UNPACK_ALIGNMENT, 1);
      g1.texImage3D(g1.TEXTURE_3D, 0, g1.RG8, size, size, size, 0, g1.RG, g1.UNSIGNED_BYTE, data);
      for (const k of [g1.TEXTURE_WRAP_S, g1.TEXTURE_WRAP_T, g1.TEXTURE_WRAP_R]) g1.texParameteri(g1.TEXTURE_3D, k, g1.REPEAT);
      g1.texParameteri(g1.TEXTURE_3D, g1.TEXTURE_MIN_FILTER, g1.LINEAR);
      g1.texParameteri(g1.TEXTURE_3D, g1.TEXTURE_MAG_FILTER, g1.LINEAR);
      cloudsAt = performance.now() / 1000;
      worker.terminate();
      wake();
    };

    const sceneTex = texture2d(g2);

    let W = 0, H = 0, skyScale = 1, glassScale = 1, cloudScale = 1;
    const resize = () => {
      W = skyCanvas.clientWidth;
      H = skyCanvas.clientHeight;
      skyScale = Math.min(devicePixelRatio, 1.5, Math.sqrt(2.4e6 / Math.max(1, W * H)));
      cloudScale = W < 700 ? 0.25 : 0.34;
      glassScale = Math.min(devicePixelRatio, 2);
      skyCanvas.width = Math.round(W * skyScale);
      skyCanvas.height = Math.round(H * skyScale);
      glassCanvas.width = Math.round(W * glassScale);
      glassCanvas.height = Math.round(GLASS_H * glassScale);
      g1.bindTexture(g1.TEXTURE_2D, cloudTex);
      g1.texImage2D(g1.TEXTURE_2D, 0, g1.RGBA, Math.round(W * cloudScale), Math.round(H * cloudScale), 0, g1.RGBA, g1.UNSIGNED_BYTE, null);
      g1.bindFramebuffer(g1.FRAMEBUFFER, cloudFbo);
      g1.framebufferTexture2D(g1.FRAMEBUFFER, g1.COLOR_ATTACHMENT0, g1.TEXTURE_2D, cloudTex, 0);
      g1.bindFramebuffer(g1.FRAMEBUFFER, null);
      wake();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(skyCanvas);

    // The lens answers a press: local 0–1 UV with y up, one-based capsule index, press weight.
    // It does not follow a hovering pointer.
    const contact = { u: 0, v: 0, index: 0, press: 0, target: 0 };
    const down = (e: PointerEvent) => {
      const els = [...document.querySelectorAll<HTMLElement>("[data-glass]")].slice(0, 4);
      for (let i = 0; i < els.length; i++) {
        const r = els[i].getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          Object.assign(contact, { index: i + 1, u: (e.clientX - r.left) / r.width, v: 1 - (e.clientY - r.top) / r.height, target: 1 });
          return wake();
        }
      }
    };
    const up = () => { contact.target = 0; wake(); };
    addEventListener("pointerdown", down);
    addEventListener("pointerup", up);
    addEventListener("pointercancel", up);
    addEventListener("blur", up);

    const rects = new Float32Array(16);
    const offsets = [0, 0, 0];
    const layers = [[380, 260], [700, 430], [1250, 720]];
    let strike: Strike | null = null;
    let next = performance.now() / 1000 + 3 + Math.random() * 3;
    const born = performance.now() / 1000;
    let last = born, raf = 0, cloudClock = 0;
    let day = currentTheme() === "light" ? 1 : 0;

    const frame = () => {
      raf = 0;
      const now = performance.now() / 1000;
      const dt = Math.min(0.1, now - last);
      last = now;
      const moving = !still.matches;
      const dayTarget = currentTheme() === "light" ? 1 : 0;
      day += (dayTarget - day) * (moving ? Math.min(1, dt * 5) : 1);
      if (Math.abs(dayTarget - day) < 0.002) day = dayTarget;
      if (moving) {
        layers.forEach(([speed, period], i) => { offsets[i] = (offsets[i] + speed * dt) % period; });
        cloudClock = (cloudClock + dt) % 2000;
      }

      let flash = 0, boltA = 0;
      if (moving && now >= next) {
        strike = makeStrike(W, H, now);
        next = now + 6 + Math.random() * 7;
      }
      if (strike) {
        const t = now - strike.at;
        const e = envelope(t / 0.95);
        flash = e * (strike.sheet ? 0.6 : 0.9);
        boltA = strike.sheet ? 0 : Math.pow(e, 0.7) * (t < 0.55 ? 1 : Math.max(0, 1 - (t - 0.55) / 0.4));
        if (t > 1) strike = null;
      }
      const top = strike?.top ?? [W / 2, H];

      // Clouds.
      g1.bindFramebuffer(g1.FRAMEBUFFER, cloudFbo);
      g1.viewport(0, 0, Math.round(W * cloudScale), Math.round(H * cloudScale));
      g1.useProgram(cloudProg.p);
      let u = cloudProg.u;
      g1.activeTexture(g1.TEXTURE0);
      g1.bindTexture(g1.TEXTURE_3D, noise);
      g1.uniform1i(u.noiseTex, 0);
      g1.uniform2f(u.screen, W, H);
      g1.uniform1f(u.scale, cloudScale);
      g1.uniform1f(u.time, cloudClock);
      g1.uniform1f(u.flash, flash);
      g1.uniform3f(u.boltPos, ...boltPosition(top[0], W, H));
      g1.uniform1f(u.ready, cloudsAt ? Math.min(1, (now - cloudsAt) / 1.5) : 0);
      g1.drawArrays(g1.TRIANGLES, 0, 3);
      g1.bindFramebuffer(g1.FRAMEBUFFER, null);

      // Sky, bolt, clouds and rain at full resolution.
      g1.viewport(0, 0, skyCanvas.width, skyCanvas.height);
      g1.useProgram(skyProg.p);
      u = skyProg.u;
      g1.bindTexture(g1.TEXTURE_2D, cloudTex);
      g1.uniform1i(u.cloudTex, 0);
      g1.uniform2f(u.screen, W, H);
      g1.uniform1f(u.scale, skyScale);
      g1.uniform3f(u.rainOff, offsets[0], offsets[1], offsets[2]);
      g1.uniform1f(u.wet, moving ? Math.min(1, (now - born) / 2.5) : 0);
      g1.uniform1f(u.flash, flash);
      g1.uniform1f(u.boltA, boltA);
      g1.uniform2f(u.boltTop, top[0], top[1]);
      g1.uniform1i(u.boltN, strike?.count ?? 0);
      if (strike) g1.uniform4fv(u.bolt, strike.segments);
      g1.uniform1f(u.day, day);
      g1.drawArrays(g1.TRIANGLES, 0, 3);

      // A clean copy of the finished scene for the glass to bend.
      g2.bindTexture(g2.TEXTURE_2D, sceneTex);
      g2.pixelStorei(g2.UNPACK_FLIP_Y_WEBGL, true);
      g2.texImage2D(g2.TEXTURE_2D, 0, g2.RGBA, g2.RGBA, g2.UNSIGNED_BYTE, skyCanvas);

      // Measure the capsules every frame so the lens follows layout, fonts and transforms.
      rects.fill(0);
      document.querySelectorAll<HTMLElement>("[data-glass]").forEach((el, i) => {
        if (i > 3) return;
        const r = el.getBoundingClientRect();
        if (r.width && r.height) rects.set([r.left + r.width / 2, GLASS_H - (r.top + r.height / 2), r.width / 2, r.height / 2], i * 4);
      });
      contact.press += (contact.target - contact.press) * Math.min(1, dt * 14);
      if (contact.press < 0.01 && !contact.target) contact.index = 0;

      u = glassProg.u;
      g2.viewport(0, 0, glassCanvas.width, glassCanvas.height);
      g2.useProgram(glassProg.p);
      g2.clearColor(0, 0, 0, 0);
      g2.clear(g2.COLOR_BUFFER_BIT);
      g2.activeTexture(g2.TEXTURE0);
      g2.uniform1i(u.sceneTex, 0);
      g2.uniform2f(u.screen, W, H);
      g2.uniform1f(u.offY, H - GLASS_H);
      g2.uniform1f(u.scale, glassScale);
      g2.uniform2f(u.glassViewport, W, GLASS_H);
      g2.uniform4fv(u.glassRects, rects);
      g2.uniform4f(u.glassContact, contact.u, contact.v, contact.index, contact.press);
      g2.uniform4f(u.pickerRect, 0, 0, 0, 0);
      g2.uniform1f(u.pickerReveal, 1);
      g2.uniform1f(u.clock, now % 3600);
      g2.uniform4f(u.seasonMix, moving ? Math.min(1, (now - born) / 3) : 0, 0, 0, 0);
      g2.uniform1f(u.day, day);
      g2.drawArrays(g2.TRIANGLES, 0, 3);

      const fading = cloudsAt > 0 && now - cloudsAt < 1.6;
      const turning = day !== (currentTheme() === "light" ? 1 : 0);
      if (!document.hidden && (moving || fading || turning || contact.press > 0.01 || contact.target)) raf = requestAnimationFrame(frame);
    };
    function wake() { if (!raf && !document.hidden && W) raf = requestAnimationFrame(frame); }
    // With reduced motion the scene stands still; redraw only when something moves it.
    document.addEventListener("visibilitychange", wake);
    addEventListener("scroll", wake, { passive: true });
    still.addEventListener("change", wake);
    const offTheme = onTheme(wake);
    resize();

    return () => {
      cancelAnimationFrame(raf);
      worker.terminate();
      ro.disconnect();
      root.classList.remove("glass-on");
      removeEventListener("pointerdown", down);
      removeEventListener("pointerup", up);
      removeEventListener("pointercancel", up);
      removeEventListener("blur", up);
      document.removeEventListener("visibilitychange", wake);
      removeEventListener("scroll", wake);
      still.removeEventListener("change", wake);
      offTheme();
    };
  }, []);

  return (
    <>
      <canvas ref={skyRef} aria-hidden className="pointer-events-none fixed inset-0 -z-10 h-full w-full" />
      <canvas ref={glassRef} aria-hidden style={{ height: GLASS_H }} className="pointer-events-none fixed inset-x-0 top-0 z-[39] w-full" />
    </>
  );
}
