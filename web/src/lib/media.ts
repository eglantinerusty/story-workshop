import { ApiError, BASE } from './api';

export const mediaUrl = (id: string, thumb = false) => `${BASE}/api/media/${id}${thumb ? '/thumb' : ''}`;

/** "media:<id>" → адрес картинки для браузера. */
export const resolveSrc = (src: string | null | undefined) =>
  src?.startsWith('media:') ? mediaUrl(src.slice(6)) : src ?? '';

const MAX_SIDE = 2400;
const THUMB_SIDE = 480;

function loadImage(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Не удалось прочитать картинку')); };
    img.src = url;
  });
}

function resize(img: HTMLImageElement, maxSide: number, quality: number): Promise<Blob> {
  const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k));
  const h = Math.max(1, Math.round(img.naturalHeight * k));
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сжать картинку'))), 'image/webp', quality));
}

/**
 * Загружает картинку в проект. Перед отправкой картинка уменьшается (до 2400 px по большей стороне)
 * и переводится в WebP — так сотни референсов занимают мало места. GIF отправляется как есть (анимация).
 */
export async function uploadImage(projectId: string, file: File): Promise<string> {
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) throw new Error('Поддерживаются только JPG, PNG, GIF и WebP');
  const img = await loadImage(file);
  const isGif = file.type === 'image/gif';
  let main: Blob = file;
  if (!isGif) {
    const compressed = await resize(img, MAX_SIDE, 0.88);
    // Если «сжатая» версия вдруг больше исходника (маленький PNG), отправляем исходник
    main = compressed.size < file.size ? compressed : file;
  }
  const thumb = await resize(img, THUMB_SIDE, 0.8);
  const k = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
  const fd = new FormData();
  fd.append('name', file.name);
  fd.append('width', String(Math.round(img.naturalWidth * (isGif ? 1 : k))));
  fd.append('height', String(Math.round(img.naturalHeight * (isGif ? 1 : k))));
  fd.append('file', main, file.name);
  fd.append('thumb', thumb, 'thumb.webp');
  const res = await fetch(`${BASE}/api/projects/${projectId}/media`, {
    method: 'POST',
    headers: { 'x-requested-with': 'story-workshop' },
    credentials: 'same-origin',
    body: fd,
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(data?.error ?? `Ошибка загрузки (${res.status})`, res.status, data);
  return data.id as string;
}
