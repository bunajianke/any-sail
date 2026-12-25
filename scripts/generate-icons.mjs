import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const outDir = path.resolve(process.cwd(), 'src/public/icons');
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const body = Buffer.concat([t, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectSDF(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function pointInTriangle(px, py, ax, ay, bx, by, cx, cy) {
  const v0x = cx - ax;
  const v0y = cy - ay;
  const v1x = bx - ax;
  const v1y = by - ay;
  const v2x = px - ax;
  const v2y = py - ay;
  const dot00 = v0x * v0x + v0y * v0y;
  const dot01 = v0x * v1x + v0y * v1y;
  const dot02 = v0x * v2x + v0y * v2y;
  const dot11 = v1x * v1x + v1y * v1y;
  const dot12 = v1x * v2x + v1y * v2y;
  const invDenom = 1 / (dot00 * dot11 - dot01 * dot01);
  const u = (dot11 * dot02 - dot01 * dot12) * invDenom;
  const v = (dot00 * dot12 - dot01 * dot02) * invDenom;
  return u >= 0 && v >= 0 && u + v <= 1;
}

function renderIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const samples = 4; // 4x4 supersampling for crisp edges
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let rAcc = 0;
      let gAcc = 0;
      let bAcc = 0;
      let aAcc = 0;

      for (let sy = 0; sy < samples; sy++) {
        for (let sx = 0; sx < samples; sx++) {
          const u = (x + (sx + 0.5) / samples) / size;
          const v = (y + (sy + 0.5) / samples) / size;

          const bgDist = roundedRectSDF(u, v, 0.5, 0.5, 0.46, 0.46, 0.22);
          if (bgDist > 0) continue;

          // Deep ocean blue -> vibrant sky indigo gradient
          let r = Math.round(17 + (37 - 17) * (1 - v) + (14 - 17) * u);
          let g = Math.round(94 + (145 - 94) * (1 - v) + (165 - 94) * u * 0.4);
          let b = Math.round(235 + (255 - 235) * (1 - v * 0.5));
          let a = 255;

          // Main right sail (bright crisp white)
          const mainSail = pointInTriangle(u, v, 0.49, 0.19, 0.77, 0.67, 0.49, 0.67);
          // Secondary left jib sail (translucent ice-blue)
          const jibSail = pointInTriangle(u, v, 0.43, 0.30, 0.24, 0.67, 0.43, 0.67);
          // Hull / wave arc at bottom
          const hull =
            v >= 0.72 &&
            v <= 0.79 &&
            u >= 0.22 + (v - 0.72) * 1.1 &&
            u <= 0.78 - (v - 0.72) * 1.1;

          if (mainSail) {
            r = 255;
            g = 255;
            b = 255;
          } else if (jibSail) {
            r = Math.round(r * 0.28 + 224 * 0.72);
            g = Math.round(g * 0.28 + 242 * 0.72);
            b = Math.round(b * 0.28 + 255 * 0.72);
          } else if (hull) {
            r = 240;
            g = 249;
            b = 255;
          }

          rAcc += r;
          gAcc += g;
          bAcc += b;
          aAcc += a;
        }
      }

      const n = samples * samples;
      const idx = (y * size + x) * 4;
      buf[idx] = Math.round(rAcc / n);
      buf[idx + 1] = Math.round(gAcc / n);
      buf[idx + 2] = Math.round(bAcc / n);
      buf[idx + 3] = Math.round(aAcc / n);
    }
  }
  return encodePNG(size, size, buf);
}

for (const size of [16, 32, 48, 128]) {
  const png = renderIcon(size);
  fs.writeFileSync(path.join(outDir, `icon-${size}.png`), png);
}
console.log('Generated AnySail icons in', outDir);
