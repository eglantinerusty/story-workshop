// Картинки: загрузка (уже сжатые в браузере), выдача оригинала и миниатюры.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { HttpError } from '../auth.js';
import { get, now, run } from '../db.js';
import { projectDir, writeAtomic } from '../storage.js';
import { getProject } from './projects.js';

type MediaRow = { id: string; project_id: string; file: string; thumb: string | null; mime: string; size: number; width: number | null; height: number | null; original_name: string | null };

export const MAX_IMAGE = 20 * 1024 * 1024;

/** Тип картинки по первым байтам. SVG не принимаем — в нём может быть скрипт. */
function sniff(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: 'png' };
  if (buf.subarray(0, 4).toString('ascii') === 'GIF8') return { mime: 'image/gif', ext: 'gif' };
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

const mediaDir = (projectId: string) => path.join(projectDir(projectId), '_media');

export function mediaRoutes(app: FastifyInstance) {
  app.post<{ Params: { pid: string } }>('/api/projects/:pid/media', async (req) => {
    const project = getProject(req.params.pid);
    let file: Buffer | null = null;
    let thumb: Buffer | null = null;
    let originalName = '';
    const meta: Record<string, string> = {};
    for await (const part of req.parts({ limits: { fileSize: MAX_IMAGE, files: 2 } })) {
      if (part.type === 'file') {
        const buf = await part.toBuffer();
        if (part.file.truncated) throw new HttpError(413, 'Картинка больше 20 МБ');
        if (part.fieldname === 'file') { file = buf; originalName = part.filename; } else if (part.fieldname === 'thumb') thumb = buf;
      } else meta[part.fieldname] = String(part.value).slice(0, 200);
    }
    if (!file) throw new HttpError(400, 'Файл не получен');
    const kind = sniff(file);
    if (!kind) throw new HttpError(415, 'Поддерживаются только JPG, PNG, GIF и WebP');
    const thumbKind = thumb ? sniff(thumb) : null;

    const id = crypto.randomUUID();
    const name = `${id}.${kind.ext}`;
    const thumbName = thumbKind ? `${id}.thumb.${thumbKind.ext}` : null;
    writeAtomic(path.join(mediaDir(project.id), name), file);
    if (thumb && thumbName) writeAtomic(path.join(mediaDir(project.id), thumbName), thumb);
    const int = (v: string | undefined) => (v && /^\d{1,6}$/.test(v) ? Number(v) : null);
    run(`INSERT INTO media (id, project_id, file, thumb, mime, size, width, height, original_name, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, project.id, name, thumbName, kind.mime, file.length, int(meta.width), int(meta.height), (meta.name || originalName).slice(0, 200), now(), req.user.id);
    return { id, width: int(meta.width), height: int(meta.height), size: file.length };
  });

  const send = (thumbWanted: boolean) => async (req: { params: { id: string } }, reply: any) => {
    const m = get<MediaRow>('SELECT * FROM media WHERE id = ?', req.params.id);
    if (!m) throw new HttpError(404, 'Картинка не найдена');
    const name = thumbWanted && m.thumb ? m.thumb : m.file;
    const file = path.join(mediaDir(m.project_id), name);
    if (!fs.existsSync(file)) throw new HttpError(404, 'Файл картинки не найден');
    const mime = name.endsWith('.webp') ? 'image/webp' : name.endsWith('.png') ? 'image/png' : name.endsWith('.gif') ? 'image/gif' : 'image/jpeg';
    return reply
      .header('Content-Type', mime)
      .header('Cache-Control', 'private, max-age=31536000, immutable')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Disposition', 'inline')
      .send(fs.createReadStream(file));
  };
  app.get<{ Params: { id: string } }>('/api/media/:id', send(false));
  app.get<{ Params: { id: string } }>('/api/media/:id/thumb', send(true));
}
