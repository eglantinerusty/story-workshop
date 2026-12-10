// Генератор иконки приложения: та же «страница на коричневой плашке», что и в favicon.
// Без зависимостей: растр с суперсэмплингом + свой кодировщик PNG, ICO оборачивает тот же PNG.
// Запуск: node make-icon.mjs  →  build/icon.png, build/icon.ico
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SIZE = 512;
const SS = 4; // суперсэмплинг: 4×4 точки на пиксель для сглаживания краёв

const BG = [0x8a, 0x5a, 0x2b];   // плашка (как в favicon)
const PAGE = [0xf4, 0xec, 0xd8]; // пергамент

// Скруглённый квадрат со всех сторон
function inPlate(x, y) {
  const r = 96;
  if (x < 0 || x > SIZE || y < 0 || y > SIZE) return false;
  const cx = Math.min(Math.max(x, r), SIZE - r);
  const cy = Math.min(Math.max(y, r), SIZE - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

// Страница: путь из favicon «M9 8h11a3 3 0 0 1 3 3v13H12a3 3 0 0 1-3-3z» × 16
// Скруглены верхний правый и нижний левый углы
function inPage(x, y) {
  if (x < 144 || x > 368 || y < 128 || y > 384) return false;
  const r = 48;
  if (x > 320 && y < 176) {
    const dx = x - 320, dy = y - 176;
    if (dx * dx + dy * dy > r * r) return false;
  }
  if (x < 192 && y > 336) {
    const dx = x - 192, dy = y - 336;
    if (dx * dx + dy * dy > r * r) return false;
  }
  return true;
}

const rgba = Buffer.alloc(SIZE * SIZE * 4);
let p = 0;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    let hits = 0, pageHits = 0;
    for (let sy = 0; sy < SS; sy++) {
      for (let sx = 0; sx < SS; sx++) {
        const px = x + (sx + 0.5) / SS, py = y + (sy + 0.5) / SS;
        if (inPlate(px, py)) {
          hits++;
          if (inPage(px, py)) pageHits++;
        }
      }
    }
    const cov = hits / (SS * SS);
    const pg = hits > 0 ? pageHits / hits : 0;
    rgba[p++] = Math.round(PAGE[0] * pg + BG[0] * (1 - pg));
    rgba[p++] = Math.round(PAGE[1] * pg + BG[1] * (1 - pg));
    rgba[p++] = Math.round(PAGE[2] * pg + BG[2] * (1 - pg));
    rgba[p++] = Math.round(cov * 255);
  }
}

// ---------- Кодировщик PNG ----------
const crcTable = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
};

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8;  // бит на канал
ihdr[9] = 6;  // RGBA
const raw = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let row = 0; row < SIZE; row++) {
  raw[row * (SIZE * 4 + 1)] = 0; // фильтр None
  rgba.copy(raw, row * (SIZE * 4 + 1) + 1, row * SIZE * 4, (row + 1) * SIZE * 4);
}
const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', ihdr),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

// ---------- ICO (одна 256px-запись с PNG внутри) ----------
const ico = Buffer.concat([
  (() => { const h = Buffer.alloc(6); h.writeUInt16LE(1, 2); h.writeUInt16LE(1, 4); return h; })(),
  (() => {
    const e = Buffer.alloc(16);
    e[0] = 0; e[1] = 0;              // 256×256 (0 = 256)
    e.writeUInt16LE(1, 4);           // planes
    e.writeUInt16LE(32, 6);          // бит на пиксель
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(22, 12);         // смещение данных PNG
    return e;
  })(),
  png,
]);

const buildDir = path.join(here, 'build');
mkdirSync(buildDir, { recursive: true });
writeFileSync(path.join(buildDir, 'icon.png'), png);
writeFileSync(path.join(buildDir, 'icon.ico'), ico);
console.log('Иконки готовы: build/icon.png, build/icon.ico');
