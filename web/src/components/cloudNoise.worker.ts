/**
 * Builds the tileable 3D noise the clouds are made of, off the main thread.
 * Red: Perlin-Worley for the cloud body. Green: Worley fBm for eroding its edges.
 */
const N = 64;

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Periodic value noise with `p` lattice cells per tile, smoothly interpolated. */
function valueNoise(p: number, seed: number) {
  const r = rng(seed);
  const g = Float32Array.from({ length: p * p * p }, r);
  const at = (x: number, y: number, z: number) => g[((x % p) * p + (y % p)) * p + (z % p)]!;
  const s = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x: number, y: number, z: number) => {
    const fx = x * p, fy = y * p, fz = z * p;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    const u = s(fx - ix), v = s(fy - iy), w = s(fz - iz);
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    return l(
      l(l(at(ix, iy, iz), at(ix + 1, iy, iz), u), l(at(ix, iy + 1, iz), at(ix + 1, iy + 1, iz), u), v),
      l(l(at(ix, iy, iz + 1), at(ix + 1, iy, iz + 1), u), l(at(ix, iy + 1, iz + 1), at(ix + 1, iy + 1, iz + 1), u), v),
      w,
    );
  };
}

/** Periodic Worley noise with `c` cells per tile, inverted so cell centres are bright. */
function worley(c: number, seed: number) {
  const r = rng(seed);
  const pts = Float32Array.from({ length: c * c * c * 3 }, r);
  return (x: number, y: number, z: number) => {
    const fx = x * c, fy = y * c, fz = z * c;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let best = 9;
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      const cx = ix + dx, cy = iy + dy, cz = iz + dz;
      const k = ((((cx % c) + c) % c) * c + (((cy % c) + c) % c)) * c + (((cz % c) + c) % c);
      const ex = cx + pts[k * 3]! - fx, ey = cy + pts[k * 3 + 1]! - fy, ez = cz + pts[k * 3 + 2]! - fz;
      const d = ex * ex + ey * ey + ez * ez;
      if (d < best) best = d;
    }
    return 1 - Math.min(1, Math.sqrt(best));
  };
}

const v4 = valueNoise(4, 1), v8 = valueNoise(8, 2), v16 = valueNoise(16, 3);
const w4 = worley(4, 4), w8 = worley(8, 5), w16 = worley(16, 6), w32 = worley(32, 7);
const out = new Uint8Array(N * N * N * 2);
for (let z = 0, i = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++, i++) {
  const X = x / N, Y = y / N, Z = z / N;
  const value = (v4(X, Y, Z) * 0.57 + v8(X, Y, Z) * 0.29 + v16(X, Y, Z) * 0.14);
  const cells = w4(X, Y, Z) * 0.625 + w8(X, Y, Z) * 0.25 + w16(X, Y, Z) * 0.125;
  const body = (value + 1 - cells) / (2 - cells); // remap(value, cells - 1, 1, 0, 1)
  const detail = w8(X, Y, Z) * 0.625 + w16(X, Y, Z) * 0.25 + w32(X, Y, Z) * 0.125;
  // Texel order is x fastest, then y, then z, as texImage3D expects.
  out[i * 2] = Math.round(body * 255);
  out[i * 2 + 1] = Math.round(detail * 255);
}
postMessage({ size: N, data: out }, { transfer: [out.buffer] });
