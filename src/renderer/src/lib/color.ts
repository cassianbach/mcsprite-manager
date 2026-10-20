export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export function rgbaToHex({ r, g, b, a }: RGBA): string {
  const to2 = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return '#' + to2(r) + to2(g) + to2(b) + (a < 255 ? to2(a) : '');
}

export function hexToRgba(hex: string): RGBA {
  let s = hex.trim().replace(/^#/, '');
  if (s.length === 3) s = s.split('').map((c) => c + c).join('');
  if (s.length === 6) s += 'ff';
  if (s.length !== 8) return { r: 0, g: 0, b: 0, a: 255 };
  return {
    r: parseInt(s.slice(0, 2), 16),
    g: parseInt(s.slice(2, 4), 16),
    b: parseInt(s.slice(4, 6), 16),
    a: parseInt(s.slice(6, 8), 16),
  };
}

export function isTransparent(pixels: Uint8ClampedArray, x: number, y: number, w: number): boolean {
  return pixels[(y * w + x) * 4 + 3] === 0;
}

export function packRGBA({ r, g, b, a }: RGBA): [number, number, number, number] {
  return [r, g, b, a];
}

// -------- HSL conversion (used for vibrant gradient interpolation) --------

interface HSL { h: number; s: number; l: number; }

/** Standard RGB (0-255) → HSL (h: 0-360, s/l: 0-1). */
export function rgbToHsl(r: number, g: number, b: number): HSL {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn: h = (gn - bn) / d + (gn < bn ? 6 : 0); break;
      case gn: h = (bn - rn) / d + 2; break;
      case bn: h = (rn - gn) / d + 4; break;
    }
    h *= 60;
  }
  return { h, s, l };
}

/** HSL (h: 0-360, s/l: 0-1) → RGB (0-255). */
export function hslToRgb({ h, s, l }: HSL): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((h % 360) + 360) % 360 / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (hp < 1) { r1 = c; g1 = x; b1 = 0; }
  else if (hp < 2) { r1 = x; g1 = c; b1 = 0; }
  else if (hp < 3) { r1 = 0; g1 = c; b1 = x; }
  else if (hp < 4) { r1 = 0; g1 = x; b1 = c; }
  else if (hp < 5) { r1 = x; g1 = 0; b1 = c; }
  else { r1 = c; g1 = 0; b1 = x; }
  const m = l - c / 2;
  return [
    Math.round((r1 + m) * 255),
    Math.round((g1 + m) * 255),
    Math.round((b1 + m) * 255),
  ];
}

/** Linearly interpolate two RGBA colors through HSL so hue is preserved. This
 *  avoids the "muddy grey" mid-tone you get from straight RGB lerp when the two
 *  colors are complementary (e.g. blue → green desaturates in RGB but blends as
 *  cyan in HSL). Alpha is interpolated linearly. */
export function interpolateHsl(
  a: [number, number, number, number],
  b: [number, number, number, number],
  t: number,
): [number, number, number, number] {
  const ha = rgbToHsl(a[0], a[1], a[2]);
  const hb = rgbToHsl(b[0], b[1], b[2]);
  // Pick the shorter arc on the colour wheel so blue → red goes through
  // magenta (180°) rather than the long way round through yellow/cyan/green
  // (also 180° but the wrong direction visually).
  let dH = hb.h - ha.h;
  if (dH > 180) dH -= 360;
  else if (dH < -180) dH += 360;
  const h = (ha.h + dH * t + 360) % 360;
  const s = ha.s + (hb.s - ha.s) * t;
  const l = ha.l + (hb.l - ha.l) * t;
  const a0 = a[3] + (b[3] - a[3]) * t;
  const [r, g, b2] = hslToRgb({ h, s, l });
  return [r, g, b2, Math.round(a0)];
}
