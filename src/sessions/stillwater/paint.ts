import type { SceneSettings } from "./settings.js";
// A shared, deterministic still. WebGL animates these exact layers rather than
// substituting a different composition on devices which support it.
export const rgb = (hex: string) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
export const seed = (n: number) => () => (n = (Math.imul(1664525, n) + 1013904223) >>> 0) / 4294967296;
const mix = (a: number[], b: number[], k: number) => a.map((n, i) => n * (1 - k) + b[i] * k);
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const tone = (color: number[], opacity: number) => `rgba(${color.map(Math.round)},${clamp(opacity)})`;
function surface(w: number, h: number) {
  const e = document.createElement("canvas");
  e.width = w;
  e.height = h;
  const context = e.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  return context;
}
function glow(c: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, col: number[], p: number) {
  c.save();
  c.translate(x, y);
  c.scale(rx, ry);
  const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
  for (const [r, m] of [
    [0, 1],
    [0.2, 0.68],
    [0.44, 0.29],
    [0.71, 0.072],
    [1, 0],
  ])
    g.addColorStop(r, tone(col, p * m));
  c.fillStyle = g;
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}
function oval(
  c: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  color: number[],
  opacity: number,
) {
  c.fillStyle = tone(color, opacity);
  c.beginPath();
  c.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
  c.fill();
}
const white = [255, 249, 235];
function stardust(c: CanvasRenderingContext2D, s: SceneSettings, w: number, h: number) {
  const next = seed(194874),
    intensity = s.stars / 100;
  if (!intensity) return;
  c.save();
  c.globalCompositeOperation = "screen";
  const gold = mix(rgb(s.horizon), white, 0.45),
    frost = mix(rgb(s.haze), [215, 235, 255], 0.72);
  // A faint, curved trail, interrupted by the ridgeline rather than covering it.
  for (let i = 0; i < 1250 * intensity; i++) {
    const u = next(),
      v = 0.012 + next() * 0.37;
    const ceiling = 0.212 + 0.18 * (1 - Math.abs(2 * u - 1)) - 0.035 * Math.cos(13 * u);
    if (v > ceiling) continue;
    const x = u * w,
      y = v * h,
      k = next() ** 4,
      rad = 0.38 + 1.13 * k,
      b = 0.39 + next() * 0.6;
    const col = next() < 0.29 ? gold : frost;
    const power = b * Math.min(1, 2 * intensity) * (0.47 + 0.61 * k) * clamp((ceiling - v) * 17);
    oval(c, x, y, rad, rad, col, power);
    if (k > 0.31) glow(c, x, y, 8 * k, 8 * k, col, power * 0.43);
    if (k > 0.9) {
      glow(c, x, y, 11, 0.84, col, power * 0.44);
      glow(c, x, y, 0.75, 12, col, power * 0.46);
    }
  }
  for (let i = 0; i < 3800 * intensity; i++) {
    const u = 0.14 + 0.68 * next(),
      v = 0.119 + 0.101 * Math.sin(5.6 * u - 0.77) + (next() + next() + next() - 1.5) * 0.054;
    const x = u * w,
      y = v * h,
      k = next();
    if (k < 0.15) glow(c, x, y, 9 + next() * 48, 5 + next() * 27, frost, 0.016 * intensity);
    else oval(c, x, y, 0.24 + 0.62 * next(), 0.24 + 0.45 * next(), frost, 0.18 * next());
  }
  c.restore();
}
export function landscape(image: HTMLImageElement, s: SceneSettings) {
  const w = image.naturalWidth,
    h = image.naturalHeight,
    c = surface(w, h);
  c.drawImage(image, 0, 0);
  const pixels = c.getImageData(0, 0, w, h),
    p = pixels.data;
  const night = rgb(s.night),
    hill = rgb(s.mountains),
    violet = rgb(s.haze),
    dawn = rgb(s.horizon);
  // Preserve high-frequency snow detail even where the hue is shifted.
  const stops: [number, number[]][] = [
    [0, [1, 3, 8]],
    [21, night],
    [61, hill],
    [100, mix(hill, violet, 0.47)],
    [129, violet],
    [173, dawn],
    [255, white],
  ];
  const lut = new Float32Array(256 * 3);
  for (let i = 0, j = 1; i < 256; i++) {
    if (i > stops[j][0]) j++;
    const [x, a] = stops[j - 1],
      [y, b] = stops[j];
    lut.set(mix(a, b, (i - x) / (y - x)), i * 3);
  }
  const xlight = new Float32Array(w),
    scatter = new Float32Array(w);
  for (let i = 0; i < w; i++) {
    const x = i / w - 0.5;
    xlight[i] = Math.exp(-x * x * 23);
    scatter[i] = Math.exp(-x * x * 105);
  }
  const mist = s.mist * 0.01;
  let grain = 14207;
  for (let y = 0, o = 0; y < h; y++) {
    const t = y / h,
      air = Math.exp(-(((t - 0.408) / 0.1) ** 2)),
      valley = Math.exp(-(((t - 0.48) / 0.076) ** 2)),
      lake = Math.exp(-(((t - 0.67) / 0.19) ** 2));
    const veil = Math.exp(-(((t - 0.56) / 0.05) ** 2)),
      sky = Math.exp(-(((t - 0.27) / 0.116) ** 2));
    for (let x = 0; x < w; x++, o += 4) {
      const r = p[o],
        g = p[o + 1],
        b = p[o + 2],
        value = r * 0.41 + g * 0.52 + b * 0.07;
      const j = 3 * (value | 0),
        k = value - (value | 0);
      const warmth = clamp((r - b + 30) * 0.018) * clamp((value - 62) * 0.012);
      const direct = (0.168 * air * xlight[x] + 0.14 * lake * scatter[x] + 0.28 * warmth) * Math.min(1, value * 0.009);
      const diffusion = mist * (veil * (0.014 + 0.078 * xlight[x]) + 0.054 * sky);
      const shade = 0.936 - 0.411 * scatter[x] * valley - 0.113 * lake + 0.071 * warmth - 0.084 * scatter[x] * air;
      grain = (Math.imul(grain, 1664525) + 1013904223) >>> 0;
      const dither = (grain / 4294967296 - 0.5) * 3.3;
      for (let i = 0; i < 3; i++) {
        const base = lut[j + i] + (lut[Math.min(j + 3, 765) + i] - lut[j + i]) * k;
        p[o + i] = base * shade + direct * (dawn[i] - 0.53 * base) + diffusion * violet[i] + dither;
      }
    }
  }
  c.putImageData(pixels, 0, 0);
  stardust(c, s, w, h);
  return c.canvas;
}
// Two physical units per logical pixel. The map is four character widths across.
export function lightMap(still: HTMLImageElement | null, s: SceneSettings) {
  const c = surface(1024, 768);
  c.translate(512, 384);
  c.scale(2.56, 2.56);
  if (!s.mascot || !still?.naturalWidth) return c.canvas;
  const ember = rgb(s.firelight),
    hot = mix(ember, white, 0.57),
    mist = mix(ember, white, 0.26);
  const prng = seed(95313),
    rnd = (a: number, b: number) => a + prng() * (b - a),
    side = () => rnd(-1, 1);
  const contact = 59,
    reflection = s.reflection / 100;
  c.globalCompositeOperation = "screen";
  glow(c, 0, 1, 133, 110, ember, 0.172);
  glow(c, 0, -18, 68, 66, ember, 0.32);
  glow(c, 0, -26, 36, 40, hot, 0.26);
  glow(c, 0, 10, 62, 37, ember, 0.203);
  glow(c, 0, 38, 30, 16, ember, 0.19);
  if (reflection) {
    c.save();
    c.globalAlpha = reflection;
    glow(c, 0, contact, 164, 28, ember, 0.241);
    glow(c, 0, contact, 67, 10, ember, 0.72);
    glow(c, 0, contact, 15, 3.1, hot, 0.89);
    glow(c, 0, contact - 4, 39, 30, ember, 0.27);
    glow(c, 0, 90, 35, 76, ember, 0.16);
    // Fold the real local silhouette into tiny displaced strips. Never reflect a
    // second pair of sharp eyes: the reflected face is deliberately defocused.
    if (still?.naturalWidth) {
      const m = surface(276, 276);
      m.filter = "blur(5px)";
      m.drawImage(still, 10, 10, 256, 256);
      for (let i = 0; i < 118; i++) {
        const a = i / 118,
          k = 2.1 + 11 * a;
        c.globalAlpha = reflection * (1 - a * 0.9) * rnd(0.66, 1);
        const ox = side() * k + 2.3 * Math.sin(i * 0.523);
        c.drawImage(m.canvas, 0, 267 - i * 2.17, 276, 2.6, ox - 52, contact + 0.655 * i, 104, 0.95);
      }
      c.globalAlpha = reflection;
    }
    glow(c, 0, contact + 24, 12, 47, ember, 0.36);
    for (let i = 0; i < 410; i++) {
      const a = prng() ** 1.5,
        x = side() * rnd(1, 24 + 34 * a),
        y = contact - 2 + 86 * a;
      oval(c, x, y, rnd(0.24, 4.4), rnd(0.05, 0.42), i % 3 ? hot : ember, (1 - a) * rnd(0.04, 0.76));
    }
    for (const r of [16, 28, 44, 68, 96]) {
      for (let i = 0; i < 13; i++) {
        const t = rnd(0, 6.28);
        c.strokeStyle = tone(i % 2 ? hot : mist, (rnd(0.07, 0.47) * (1 - r * 0.008) * s.ripples) / 48);
        c.beginPath();
        c.ellipse(0, contact, r + rnd(-0.9, 0.7), r * 0.18, 0, t, t + rnd(0.07, 0.83));
        c.lineWidth = rnd(0.21, 0.63);
        c.stroke();
      }
    }
    c.restore();
  }
  return c.canvas;
}
export function specks(s: SceneSettings) {
  const c = surface(1024, 768),
    next = seed(9032),
    warm = rgb(s.firelight);
  c.translate(512, 384);
  c.scale(2.56, 2.56);
  for (let i = 0; i < s.embers * 1.45; i++) {
    const x = (2 * next() - 1) * 172,
      y = 52 - next() * 181,
      k = next();
    if (x * x + y * y < 2200) continue;
    const b = 0.25 + next() * 0.54,
      r = 0.18 + 0.73 * k;
    glow(c, x, y, 7 * r, 7 * r, warm, b * 0.44);
    oval(c, x, y, r, r, mix(warm, white, 0.38), b);
  }
  return c.canvas;
}
