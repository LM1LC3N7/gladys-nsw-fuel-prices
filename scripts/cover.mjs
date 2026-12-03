// Generates cover.png (800x534) for gladys-nsw-fuel-prices: plain Node, no dependency.
// A fuel pump and a price board in front of a coastal city at sunset, a map pin
// (no logo, no brand, no real price).
// Usage: node scripts/cover.mjs cover.png
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const W = 800;
const H = 534;
const px = Buffer.alloc(W * H * 3);
const set = (x, y, [r, g, b], a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 3;
  px[i] = px[i] * (1 - a) + r * a;
  px[i + 1] = px[i + 1] * (1 - a) + g * a;
  px[i + 2] = px[i + 2] * (1 - a) + b * a;
};
for (let y = 0; y < H; y += 1) {
  for (let x = 0; x < W; x += 1) {
    const t = y / H;
    set(x, y, [250 - 120 * t, 150 - 40 * t, 90 + 80 * t]);
  }
}
const white = [255, 255, 255];
const dark = [40, 46, 58];
const red = [220, 50, 50];
const yellow = [255, 210, 60];
const disc = (cx, cy, r, color, alpha = 1) => {
  for (let y = Math.floor(cy - r - 1); y <= cy + r + 1; y += 1) {
    for (let x = Math.floor(cx - r - 1); x <= cx + r + 1; x += 1) {
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const box = (x0, y0, x1, y1, r, color, alpha = 1) => {
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const cx = Math.min(Math.max(x, x0 + r), x1 - r);
      const cy = Math.min(Math.max(y, y0 + r), y1 - r);
      const a = Math.max(0, Math.min(1, r - Math.hypot(x - cx, y - cy) + 0.5));
      if (a > 0) set(x, y, color, a * alpha);
    }
  }
};
const line = (x0, y0, x1, y1, width, color) => {
  const minX = Math.floor(Math.min(x0, x1) - width);
  const maxX = Math.ceil(Math.max(x0, x1) + width);
  const minY = Math.floor(Math.min(y0, y1) - width);
  const maxY = Math.ceil(Math.max(y0, y1) + width);
  const len2 = (x1 - x0) ** 2 + (y1 - y0) ** 2 || 1;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = Math.max(0, Math.min(1, ((x - x0) * (x1 - x0) + (y - y0) * (y1 - y0)) / len2));
      const d = Math.hypot(x - (x0 + t * (x1 - x0)), y - (y0 + t * (y1 - y0)));
      const a = Math.max(0, Math.min(1, width / 2 - d + 0.5));
      if (a > 0) set(x, y, color, a);
    }
  }
};
const triangle = (ax, ay, bx, by, cx, cy, color, alpha = 1) => {
  const minX = Math.floor(Math.min(ax, bx, cx));
  const maxX = Math.ceil(Math.max(ax, bx, cx));
  const minY = Math.floor(Math.min(ay, by, cy));
  const maxY = Math.ceil(Math.max(ay, by, cy));
  const edge = (x0, y0, x1, y1, x, y) => (x1 - x0) * (y - y0) - (y1 - y0) * (x - x0);
  const area = edge(ax, ay, bx, by, cx, cy);
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const w0 = edge(bx, by, cx, cy, x, y) / area;
      const w1 = edge(cx, cy, ax, ay, x, y) / area;
      const w2 = edge(ax, ay, bx, by, x, y) / area;
      if (w0 >= 0 && w1 >= 0 && w2 >= 0) set(x, y, color, alpha);
    }
  }
};

// The sun, the sea and a city skyline.
disc(620, 250, 70, yellow, 0.9);
box(0, 300, W, 360, 0, [40, 90, 150]);
for (let k = 0; k < 14; k += 1) {
  const x0 = 20 + k * 56;
  const h = 60 + ((k * 37) % 90);
  box(x0, 300 - h, x0 + 44, 300, 2, [60, 50, 80]);
}
// An arch bridge over the water.
for (let x = 380; x <= 760; x += 4) {
  const t = (x - 570) / 190;
  line(x, 300 - 70 * (1 - t * t), x + 4, 300 - 70 * (1 - ((x + 4 - 570) / 190) ** 2), 5, dark);
}
line(380, 300, 760, 300, 6, dark);
// The forecourt.
box(0, 360, W, H, 0, [70, 74, 84]);
for (let x = 0; x < W; x += 60) line(x, 450, x + 30, 450, 4, white);
// The fuel pump: body, screen, hose and nozzle.
box(130, 230, 270, 500, 14, red);
box(150, 255, 250, 330, 8, [20, 30, 40]);
box(160, 268, 240, 318, 4, [120, 230, 140]);
box(115, 495, 285, 515, 4, dark);
line(270, 300, 320, 300, 10, dark);
line(320, 300, 330, 420, 10, dark);
box(312, 400, 352, 430, 6, dark);
// The price board: three rows of digits shapes.
box(420, 380, 700, 520, 10, white);
for (let r = 0; r < 3; r += 1) {
  const y = 400 + r * 40;
  box(440, y, 520, y + 28, 4, [r === 0 ? 60 : 200, r === 0 ? 140 : 80, 80]);
  for (let d = 0; d < 4; d += 1) box(540 + d * 36, y, 568 + d * 36, y + 28, 4, dark);
}
// A map pin: the circle of the cheapest nearby.
disc(330, 150, 70, white, 0.25);
disc(330, 140, 34, red);
triangle(302, 160, 358, 160, 330, 215, red);
disc(330, 140, 13, white);
// PNG encoding.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4);
  c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8;
ihdr[9] = 2;
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y += 1) {
  raw[y * (W * 3 + 1)] = 0;
  px.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3);
}
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);
writeFileSync(process.argv[2] ?? 'cover.png', png);
console.log('cover', png.length, 'bytes');
