/**
 * A field of charged tokens that holds a shape, breaks apart, and re-forms as the next one.
 *
 * `progress` is a position in the shape list: 0 is the first shape fully formed, 1 the second,
 * and anything in between is the breakdown from one to the other. It is read every frame, so
 * scrolling scrubs the animation in both directions.
 */
import { useEffect, useRef } from "react";
import { currentTheme, onTheme } from "../lib/theme";

type Tone = 0 | 1 | 2; // grape, lilac, orchid: three shades of purple

/** Where the page reserves room for a shape, in CSS pixels relative to the canvas. */
export interface Box { x: number; y: number; w: number; h: number }

export interface Shape {
  tone: Tone;
  /** How far the shape turns around its vertical axis while held, in radians. */
  spin: number;
  /** Depth of the extrusion, as a fraction of the shorter viewport side. */
  depth: number;
  /**
   * `data-shape` value of an element whose box the shape fills, so the page's own layout
   * places it next to its copy. Without one (or before layout) the shape uses a default spot.
   */
  anchor?: string;
  /** Paint the silhouette in white on a transparent canvas of w x h CSS pixels. */
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number, box: Box | null) => void;
}

/** Ink width over ink height of a word in the display face at weight 800, for sizing its anchor. */
export const WORD_RATIO = 5.67;

const darkPalettes = [
  ["#9150ec", "#ad74f7", "#d4abff", "#f5ebff"],
  ["#9d5ef2", "#b987fa", "#e3c8ff", "#fbf8ff"],
  ["#a645d2", "#c46ae8", "#efb9ff", "#fdf0ff"],
];
// On a light sky the highlight is the deepest shade, not the palest.
const lightPalettes = [
  ["#a983e8", "#8a4fe0", "#6d21c9", "#45108a"],
  ["#b38cef", "#9558ea", "#7a2ee0", "#4f1396"],
  ["#c487e2", "#a650d0", "#8a2bb8", "#5c0e80"],
];
const palette = () => (currentTheme() === "light" ? lightPalettes : darkPalettes).flat();

const wide = (w: number) => w >= 900;

export function word(text: string, anchor?: string): Shape {
  return {
    tone: 0,
    spin: 0.05,
    depth: 0.025,
    anchor,
    draw(ctx, w, h, box) {
      const face = (px: number) => `800 ${px}px "Bricolage Grotesque Variable", system-ui, sans-serif`;
      const b = box ?? { x: w * 0.05, y: h * 0.3, w: w * 0.9, h: h * 0.3 };
      ctx.font = face(100);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      const m = ctx.measureText(text);
      const inkW = m.actualBoundingBoxLeft + m.actualBoundingBoxRight || 300;
      const inkH = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent || 66;
      const size = 100 * Math.min(b.w / inkW, b.h / inkH);
      ctx.font = face(size);
      const k = ctx.measureText(text);
      // Ink flush with the box's left edge, centred vertically in it.
      const ink = k.actualBoundingBoxAscent + k.actualBoundingBoxDescent;
      ctx.fillText(text, b.x + k.actualBoundingBoxLeft, b.y + (b.h - ink) / 2 + k.actualBoundingBoxAscent);
    },
  };
}

/** Map a unit square onto the part of the screen reserved for an object. */
function stage(w: number, h: number, side: "left" | "right") {
  if (wide(w)) {
    // As tall as the screen allows, beside a copy column of about half the width.
    const s = Math.min(w * 0.52, h * 0.8);
    return { s, x: (side === "right" ? w * 0.73 : w * 0.27) - s / 2, y: h * 0.53 - s / 2 };
  }
  const s = Math.min(w * 0.6, h * 0.28);
  return { s, x: (w - s) / 2, y: h * 0.305 - s / 2 };
}

function object(side: "left" | "right", tone: Tone, paint: (ctx: CanvasRenderingContext2D) => void, spin = 0.75, depth = 0.09, anchor?: string): Shape {
  return {
    tone,
    spin,
    depth,
    anchor,
    draw(ctx, w, h, box) {
      let { s, x, y } = stage(w, h, side);
      if (box) {
        // The largest square that fits the reserved box, centred in it.
        s = Math.min(box.w, box.h) * 0.92;
        x = box.x + (box.w - s) / 2;
        y = box.y + (box.h - s) / 2;
      }
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(s, s);
      paint(ctx);
      ctx.restore();
    },
  };
}

function polygon(ctx: CanvasRenderingContext2D, pts: [number, number][]) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fill();
}

export const bolt = (side: "left" | "right", anchor?: string) =>
  object(side, 1, (ctx) => polygon(ctx, [[0.6, 0], [0.14, 0.59], [0.45, 0.59], [0.37, 1], [0.86, 0.38], [0.54, 0.38], [0.69, 0]]), 0.5, 0.08, anchor);

export const hourglass = (side: "left" | "right", anchor?: string) =>
  object(side, 0, (ctx) => {
    ctx.fillRect(0.14, 0, 0.72, 0.09);
    ctx.fillRect(0.14, 0.91, 0.72, 0.09);
    ctx.lineWidth = 0.05;
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(0.23, 0.11);
    ctx.bezierCurveTo(0.23, 0.36, 0.46, 0.4, 0.46, 0.5);
    ctx.bezierCurveTo(0.46, 0.6, 0.23, 0.64, 0.23, 0.89);
    ctx.moveTo(0.77, 0.11);
    ctx.bezierCurveTo(0.77, 0.36, 0.54, 0.4, 0.54, 0.5);
    ctx.bezierCurveTo(0.54, 0.6, 0.77, 0.64, 0.77, 0.89);
    ctx.strokeStyle = "#fff";
    ctx.stroke();
    polygon(ctx, [[0.31, 0.25], [0.69, 0.25], [0.5, 0.45]]);
    ctx.fillRect(0.485, 0.45, 0.03, 0.27);
    polygon(ctx, [[0.29, 0.88], [0.71, 0.88], [0.5, 0.68]]);
  }, 0.5, 0.08, anchor);

export const shield = (side: "left" | "right", anchor?: string) =>
  object(side, 2, (ctx) => {
    ctx.beginPath();
    ctx.moveTo(0.5, 0);
    ctx.lineTo(0.91, 0.15);
    ctx.lineTo(0.91, 0.5);
    ctx.bezierCurveTo(0.91, 0.76, 0.72, 0.92, 0.5, 1);
    ctx.bezierCurveTo(0.28, 0.92, 0.09, 0.76, 0.09, 0.5);
    ctx.lineTo(0.09, 0.15);
    ctx.closePath();
    ctx.fill();
    ctx.globalCompositeOperation = "destination-out";
    // A thin zig-zag crack, so it still reads as one shield.
    ctx.lineWidth = 0.055;
    ctx.lineJoin = "miter";
    ctx.strokeStyle = "#000";
    ctx.beginPath();
    ctx.moveTo(0.58, -0.02);
    ctx.lineTo(0.44, 0.3);
    ctx.lineTo(0.6, 0.48);
    ctx.lineTo(0.42, 0.72);
    ctx.lineTo(0.52, 1.02);
    ctx.stroke();
    ctx.globalCompositeOperation = "source-over";
  }, 0.32, 0.05, anchor);

/** Loose dust over the whole viewport, for a shape to condense out of. */
export const dust: Shape = {
  tone: 0,
  spin: 0,
  depth: 0.3,
  draw(ctx, w, h) {
    for (let i = 0; i < 4000; i++) ctx.fillRect(Math.random() * w, Math.random() * h, 3, 3);
  },
};

function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Layout position of an element, ignoring transforms (the story's copy layers slide in and out). */
function offsetOf(el: HTMLElement) {
  let x = 0, y = 0;
  for (let e: HTMLElement | null = el; e; e = e.offsetParent as HTMLElement | null) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  return { x, y };
}

function boxFor(shape: Shape, canvas: HTMLCanvasElement): Box | null {
  if (!shape.anchor) return null;
  const el = document.querySelector<HTMLElement>(`[data-shape="${shape.anchor}"]`);
  if (!el || !el.offsetWidth || !el.offsetHeight) return null;
  const a = offsetOf(el), c = offsetOf(canvas);
  return { x: a.x - c.x, y: a.y - c.y, w: el.offsetWidth, h: el.offsetHeight };
}

/** Sample `n` points from a shape's silhouette, ordered left to right so morphs stay coherent. */
function sample(shape: Shape, w: number, h: number, n: number, rand: () => number, box: Box | null) {
  const scale = 0.5;
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * scale));
  c.height = Math.max(1, Math.round(h * scale));
  const ctx = c.getContext("2d", { willReadFrequently: true });
  const out = new Float32Array(n * 2);
  if (!ctx) return out;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#fff";
  shape.draw(ctx, w, h, box);
  const data = ctx.getImageData(0, 0, c.width, c.height).data;
  const lit: number[] = [];
  for (let i = 3, p = 0; i < data.length; i += 4, p++) if (data[i]! > 120) lit.push(p);
  if (!lit.length) lit.push(Math.floor((c.width * c.height) / 2));
  const picks: [number, number][] = [];
  const stride = lit.length / n;
  for (let i = 0; i < n; i++) {
    const p = lit[Math.min(lit.length - 1, Math.floor((i + rand()) * stride))]!;
    picks.push([((p % c.width) + rand()) / scale, (Math.floor(p / c.width) + rand()) / scale]);
  }
  picks.sort((a, b) => a[0] + a[1] * 0.25 - (b[0] + b[1] * 0.25));
  picks.forEach(([x, y], i) => {
    out[i * 2] = x;
    out[i * 2 + 1] = y;
  });
  return out;
}

/** Draws every token in one call: x, y, size and palette slot per token, in CSS pixels. */
interface Painter {
  resize(w: number, h: number, dpr: number): void;
  setPalette(colours: string[]): void;
  draw(data: Float32Array, n: number): void;
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);

let fastGL: boolean | undefined;
/**
 * Whether WebGL runs on a GPU. A software rasteriser is slower than the 2D canvas at this many
 * points. Probed on a scratch canvas, because a canvas keeps the first kind of context it gets.
 */
function hasFastGL() {
  if (fastGL !== undefined) return fastGL;
  const gl = document.createElement("canvas").getContext("webgl", { failIfMajorPerformanceCaveat: true });
  const info = gl?.getExtension("WEBGL_debug_renderer_info");
  const renderer = gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  fastGL = !!gl && !/swiftshader|llvmpipe|software|basic render/i.test(renderer);
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return fastGL;
}

function glPainter(canvas: HTMLCanvasElement): Painter | null {
  if (!hasFastGL()) return null;
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
  if (!gl) return null;
  const shader = (type: number, src: string) => {
    const sh = gl.createShader(type)!;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, `
    attribute vec4 a;
    uniform vec2 res;
    uniform float dpr;
    uniform vec3 pal[12];
    varying vec3 col;
    void main() {
      vec2 p = (a.xy + a.z * .5) / res * 2. - 1.;
      gl_Position = vec4(p.x, -p.y, 0., 1.);
      gl_PointSize = a.z * dpr;
      col = pal[int(a.w + .5)];
    }`));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, `
    precision mediump float;
    varying vec3 col;
    void main() { gl_FragColor = vec4(col, 1.); }`));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const uPal = gl.getUniformLocation(prog, "pal");
  gl.uniform3fv(uPal, new Float32Array(palette().flatMap(hex)));
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  const loc = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, 0, 0);
  const uRes = gl.getUniformLocation(prog, "res"), uDpr = gl.getUniformLocation(prog, "dpr");
  let cap = 0;
  return {
    setPalette(colours) {
      gl.uniform3fv(uPal, new Float32Array(colours.flatMap(hex)));
    },
    resize(w, h, dpr) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uDpr, dpr);
    },
    draw(data, n) {
      if (data.length !== cap) {
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
        cap = data.length;
      } else gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.POINTS, 0, n);
    },
  };
}

function canvasPainter(canvas: HTMLCanvasElement): Painter | null {
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  let w = 0, h = 0;
  let colours = palette();
  return {
    setPalette(c) {
      colours = c;
    },
    resize(cw, ch, dpr) {
      w = cw;
      h = ch;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    },
    draw(data, n) {
      ctx.clearRect(0, 0, w, h);
      for (let c = 0; c < 12; c++) {
        ctx.fillStyle = colours[c]!;
        for (let i = 0; i < n; i++) if (data[i * 4 + 3] === c) ctx.fillRect(data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!, data[i * 4 + 2]!);
      }
    },
  };
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

export function TokenField({ shapes, progress, intro = false, className = "" }: {
  shapes: Shape[];
  progress: () => number;
  /** Assemble the first shape out of scattered tokens on mount. */
  intro?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const read = useRef(progress);
  read.current = progress;

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const gpu = glPainter(canvas);
    const painter = gpu ?? canvasPainter(canvas);
    if (!painter) return;

    let w = 0, h = 0, n = 0, raf = 0, alive = true, visible = true, started = 0, ready = false;
    let targets: Float32Array[] = [];
    let centres: { x: number; y: number }[] = [];
    let delay = new Float32Array(), dirX = new Float32Array(), dirY = new Float32Array();
    let z = new Float32Array(), size = new Float32Array(), phase = new Float32Array();
    let out = new Float32Array();
    const offTheme = onTheme(() => painter.setPalette(palette()));

    const build = () => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      w = rect.width;
      h = rect.height;
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      painter.resize(w, h, dpr);
      // Enough tokens for the shapes to read as solid at any size (fewer when drawing without the GPU).
      n = Math.round(Math.min(gpu ? 20000 : 5000, Math.max(3000, (w * h) / 100)));
      const rand = mulberry32(20261216);
      targets = shapes.map((s) => sample(s, w, h, n, rand, boxFor(s, canvas)));
      centres = targets.map((arr) => {
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let i = 0; i < n; i++) {
          const x = arr[i * 2]!, y = arr[i * 2 + 1]!;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
        return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
      });
      const f = () => new Float32Array(n);
      [delay, dirX, dirY, z, size, phase] = [f(), f(), f(), f(), f(), f()];
      out = new Float32Array(n * 4);
      const reach = Math.min(w, h);
      for (let i = 0; i < n; i++) {
        delay[i] = (i / n) * 0.62 + rand() * 0.38;
        const a = rand() * Math.PI * 2;
        const r = (0.08 + Math.pow(rand(), 1.6) * 0.46) * reach;
        dirX[i] = Math.cos(a) * r;
        dirY[i] = Math.sin(a) * r * 0.6;
        z[i] = rand() * 2 - 1;
        size[i] = (wide(w) ? 1.8 : 1.5) + Math.pow(rand(), 3) * 1.8;
        phase[i] = rand() * Math.PI * 2;
      }
    };

    const frame = (now: number) => {
      raf = 0;
      if (!alive || !visible || !ready) return;
      if (!started) started = now;
      const t = now / 1000;
      const last = targets.length - 1;
      const p = Math.min(last, Math.max(0, read.current()));
      const k = Math.min(Math.floor(p), Math.max(0, last - 1));
      const local = p - k;
      const m = clamp01((local - 0.14) / 0.72);
      const A = targets[k]!, B = targets[Math.min(k + 1, last)]!;
      const sa = shapes[k]!, sb = shapes[Math.min(k + 1, last)]!;
      const introT = intro ? clamp01((now - started) / 2600) : 1;
      const reach = Math.min(w, h);
      const angA = Math.sin(t * 0.55) * sa.spin, angB = Math.sin(t * 0.55) * sb.spin;
      const cosA = Math.cos(angA), sinA = Math.sin(angA), cosB = Math.cos(angB), sinB = Math.sin(angB);
      const ca = centres[k]!, cb = centres[Math.min(k + 1, last)]!;
      const cxA = ca.x, cxB = cb.x, cyA = ca.y, cyB = cb.y;
      const focal = reach * 1.6;
      // A band of current that crosses the shape every few seconds.
      const sweep = ((t % 4.2) / 1.5) * (w + 500) - 250;

      for (let i = 0; i < n; i++) {
        const d = delay[i]!;
        const q = clamp01(m * 1.9 - d * 0.9);
        const e = ease(q);
        const zi = z[i]!;
        const ax = A[i * 2]!, ay = A[i * 2 + 1]!, bx = B[i * 2]!, by = B[i * 2 + 1]!;
        const zA = zi * sa.depth * reach, zB = zi * sb.depth * reach;
        const rxA = (ax - cxA) * cosA + zA * sinA, rzA = -(ax - cxA) * sinA + zA * cosA;
        const rxB = (bx - cxB) * cosB + zB * sinB, rzB = -(bx - cxB) * sinB + zB * cosB;
        const kA = focal / (focal + rzA), kB = focal / (focal + rzB);
        const Ax = cxA + rxA * kA, Ay = cyA + (ay - cyA) * kA;
        const Bx = cxB + rxB * kB, By = cyB + (by - cyB) * kB;
        const burst = Math.sin(Math.PI * q);
        const swirl = phase[i]! + t * 0.6;
        let x = Ax + (Bx - Ax) * e + (dirX[i]! + Math.cos(swirl) * 30) * burst;
        let y = Ay + (By - Ay) * e + (dirY[i]! + Math.sin(swirl) * 30) * burst;
        x += Math.sin(t * 1.3 + phase[i]!) * 1.1;
        y += Math.cos(t * 1.1 + phase[i]! * 1.7) * 1.1;

        if (introT < 1) {
          const qi = ease(clamp01(introT * 1.9 - d * 0.9));
          x += (dirX[i]! * 1.7) * (1 - qi);
          y += dirY[i]! * 1.4 * (1 - qi);
        }


        const rz = e < 0.5 ? rzA : rzB;
        const lit = 0.5 - rz / (reach * 0.22);
        let shade = lit < 0.3 ? 0 : lit < 0.55 ? 1 : 2;
        const near = Math.abs(x - sweep);
        if (near < 70 || burst > 0.93) shade = 3;
        else if (near < 170 && shade < 3) shade++;
        if (introT < 1 && d > introT * 1.6) shade = 0;
        const o = i * 4;
        out[o] = x;
        out[o + 1] = y;
        out[o + 2] = size[i]!;
        out[o + 3] = (e < 0.5 ? sa.tone : sb.tone) * 4 + shade;
      }

      painter.draw(out, n);
      raf = requestAnimationFrame(frame);
    };

    const wake = () => {
      if (!raf && alive && visible && ready) raf = requestAnimationFrame(frame);
    };

    const io = new IntersectionObserver(([entry]) => {
      visible = !!entry?.isIntersecting;
      wake();
    });
    io.observe(canvas);
    let resizeTimer = 0;
    const ro = new ResizeObserver(() => {
      if (!ready) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        const rect = canvas.getBoundingClientRect();
        // Mobile browser chrome changes the height while scrolling; only rebuild for real resizes.
        if (Math.abs(rect.width - w) > 1 || Math.abs(rect.height - h) > 120) build();
      }, 150);
    });
    ro.observe(canvas);

    // The wordmark is sampled from rendered text and the anchors sit in laid-out copy,
    // so wait for the fonts before measuring either.
    const font = Promise.all([document.fonts.load('800 100px "Bricolage Grotesque Variable"'), document.fonts.ready]).catch(() => null);
    void font.then(() => {
      if (!alive) return;
      build();
      ready = true;
      wake();
    });

    return () => {
      alive = false;
      offTheme();
      cancelAnimationFrame(raf);
      window.clearTimeout(resizeTimer);
      io.disconnect();
      ro.disconnect();
    };
  }, [shapes, intro]);

  return <canvas ref={ref} aria-hidden className={`block h-full w-full ${className}`} />;
}
