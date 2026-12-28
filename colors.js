// Picks a few strong colours from the album cover, dark enough for white text.
export const FALLBACK = ['hsl(9 58% 36%)', 'hsl(312 38% 22%)', 'hsl(338 45% 28%)', 'hsl(327 35% 12%)'];

export async function coverColors(url) {
  if (!url) return FALLBACK;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = url;
    await img.decode();
    const c = document.createElement('canvas');
    c.width = c.height = 40;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, 40, 40);
    return palette(ctx.getImageData(0, 0, 40, 40).data);
  } catch { return FALLBACK; }
}

export function palette(px) {
  const bins = new Map();
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i] / 255, g = px[i + 1] / 255, b = px[i + 2] / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
    const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
    let h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
    const key = d < 0.08 ? `g${l > 0.5}` : `${Math.floor(h / 24)}`;
    const bin = bins.get(key) || { n: 0, x: 0, y: 0, s: 0, l: 0 };
    bin.n += 0.25 + d; // vivid pixels count for more
    bin.w = (bin.w || 0) + 1;
    bin.x += Math.cos(h * Math.PI / 180); bin.y += Math.sin(h * Math.PI / 180);
    bin.s += d < 0.08 ? 0 : Math.min(s, 1); bin.l += l;
    bins.set(key, bin);
  }
  const top = [...bins.values()].sort((a, b) => b.n - a.n).slice(0, 4).map(b => ({
    h: (Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360, s: b.s / b.w, l: b.l / b.w,
  }));
  while (top.length < 4) { const t = top[top.length % Math.max(1, top.length - 1)] || top[0]; top.push({ ...t, l: t.l * 0.7 }); }
  return top.map(({ h, s, l }) => {
    const light = 0.12 + Math.min(l, 0.75) * 0.3; // yellows and greens look brighter, so go darker
    const cap = h > 40 && h < 190 ? 0.26 : 0.36;
    return `hsl(${h.toFixed(0)} ${(Math.min(s, 0.8) * 100).toFixed(0)}% ${(Math.min(light, cap) * 100).toFixed(0)}%)`;
  });
}
