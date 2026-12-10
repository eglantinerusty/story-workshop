// Потоковая запись ZIP: в памяти держится только один файл за раз (важно при ограничении памяти сервиса).
import fs from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

export type ZipEntry = { name: string; data?: Buffer | string; file?: string; mtime?: Date };

const STORE_EXT = /\.(webp|jpe?g|png|gif|zip)$/i; // уже сжатые форматы не сжимаем повторно

function dosTime(d: Date) {
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

export function zipStream(entries: Iterable<ZipEntry>): Readable {
  async function* gen() {
    const central: Buffer[] = [];
    let offset = 0;
    let count = 0;
    for (const e of entries) {
      let raw: Buffer;
      try {
        raw = e.file ? fs.readFileSync(e.file) : Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data ?? '', 'utf8');
      } catch {
        continue; // файл пропал — пропускаем
      }
      const store = STORE_EXT.test(e.name) || raw.length < 64;
      const body = store ? raw : zlib.deflateRawSync(raw, { level: 6 });
      const crc = zlib.crc32(raw);
      const name = Buffer.from(e.name.replace(/\\/g, '/'), 'utf8');
      const { time, date } = dosTime(e.mtime ?? new Date());
      const method = store ? 0 : 8;

      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(20, 4);
      local.writeUInt16LE(0x0800, 6); // имена в UTF-8
      local.writeUInt16LE(method, 8);
      local.writeUInt16LE(time, 10);
      local.writeUInt16LE(date, 12);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(body.length, 18);
      local.writeUInt32LE(raw.length, 22);
      local.writeUInt16LE(name.length, 26);
      local.writeUInt16LE(0, 28);

      const cen = Buffer.alloc(46);
      cen.writeUInt32LE(0x02014b50, 0);
      cen.writeUInt16LE(20, 4);
      cen.writeUInt16LE(20, 6);
      cen.writeUInt16LE(0x0800, 8);
      cen.writeUInt16LE(method, 10);
      cen.writeUInt16LE(time, 12);
      cen.writeUInt16LE(date, 14);
      cen.writeUInt32LE(crc, 16);
      cen.writeUInt32LE(body.length, 20);
      cen.writeUInt32LE(raw.length, 24);
      cen.writeUInt16LE(name.length, 28);
      cen.writeUInt32LE(offset, 42);
      central.push(cen, name);

      yield local;
      yield name;
      yield body;
      offset += local.length + name.length + body.length;
      count++;
    }
    const cdSize = central.reduce((s, b) => s + b.length, 0);
    for (const b of central) yield b;
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(count, 8);
    end.writeUInt16LE(count, 10);
    end.writeUInt32LE(cdSize, 12);
    end.writeUInt32LE(offset, 16);
    yield end;
  }
  return Readable.from(gen());
}
