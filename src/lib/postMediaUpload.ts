export type PostMediaKind = 'image' | 'video' | 'audio';

export const MAX_POST_MEDIA_BYTES = 25 * 1024 * 1024;

interface MediaFormat {
  kind: PostMediaKind;
  mimeType: string;
  extension: string;
}

export class MediaFileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaFileValidationError';
  }
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...bytes.slice(start, start + length));
}

function hasBytes(bytes: Uint8Array, expected: number[]): boolean {
  return expected.every((value, index) => bytes[index] === value);
}

function detectMediaFormat(bytes: Uint8Array, file: File, expectedKind: PostMediaKind): MediaFormat | null {
  const name = file.name.toLowerCase();
  const declaredType = file.type.toLowerCase();

  if (hasBytes(bytes, [0xff, 0xd8, 0xff])) return { kind: 'image', mimeType: 'image/jpeg', extension: 'jpg' };
  if (hasBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: 'image', mimeType: 'image/png', extension: 'png' };
  }
  if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WEBP') {
    return { kind: 'image', mimeType: 'image/webp', extension: 'webp' };
  }
  if (['GIF87a', 'GIF89a'].includes(readAscii(bytes, 0, 6))) {
    return { kind: 'image', mimeType: 'image/gif', extension: 'gif' };
  }

  const brand = bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp'
    ? readAscii(bytes, 8, 4)
    : '';
  if (brand) {
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis'].includes(brand)) {
      return { kind: 'image', mimeType: 'image/heic', extension: 'heic' };
    }
    if (['mif1', 'msf1'].includes(brand)) {
      return { kind: 'image', mimeType: 'image/heif', extension: 'heif' };
    }
    if (['avif', 'avis'].includes(brand)) {
      return { kind: 'image', mimeType: 'image/avif', extension: 'avif' };
    }
    if (brand === 'qt  ') return { kind: 'video', mimeType: 'video/quicktime', extension: 'mov' };
    if (brand.startsWith('3g')) return { kind: 'video', mimeType: 'video/3gpp', extension: '3gp' };
    if (expectedKind === 'audio' && (brand === 'M4A ' || name.endsWith('.m4a') || declaredType === 'audio/mp4' || declaredType === 'audio/x-m4a')) {
      return { kind: 'audio', mimeType: 'audio/mp4', extension: 'm4a' };
    }
    if (expectedKind === 'video') return { kind: 'video', mimeType: 'video/mp4', extension: 'mp4' };
  }

  if (hasBytes(bytes, [0x1a, 0x45, 0xdf, 0xa3])) {
    if (expectedKind === 'audio') return { kind: 'audio', mimeType: 'audio/webm', extension: 'webm' };
    if (name.endsWith('.mkv') || declaredType === 'video/x-matroska') {
      return { kind: 'video', mimeType: 'video/x-matroska', extension: 'mkv' };
    }
    return { kind: 'video', mimeType: 'video/webm', extension: 'webm' };
  }

  if (readAscii(bytes, 0, 4) === 'RIFF' && readAscii(bytes, 8, 4) === 'WAVE') {
    return { kind: 'audio', mimeType: 'audio/wav', extension: 'wav' };
  }
  if (readAscii(bytes, 0, 4) === 'OggS') return { kind: 'audio', mimeType: 'audio/ogg', extension: 'ogg' };
  if (readAscii(bytes, 0, 3) === 'ID3') return { kind: 'audio', mimeType: 'audio/mpeg', extension: 'mp3' };
  if (bytes[0] === 0xff && bytes[1] !== undefined && (bytes[1] & 0xf6) === 0xf0) {
    return { kind: 'audio', mimeType: 'audio/aac', extension: 'aac' };
  }
  if (bytes[0] === 0xff && bytes[1] !== undefined && (bytes[1] & 0xe0) === 0xe0) {
    return { kind: 'audio', mimeType: 'audio/mpeg', extension: 'mp3' };
  }

  return null;
}

export async function preparePostMediaFile(
  file: File,
  expectedKind: PostMediaKind,
  options: { maxBytes?: number | null } = {},
): Promise<File> {
  if (file.size <= 0) throw new MediaFileValidationError('الملف المختار فارغ أو غير مكتمل.');

  const maxBytes = options.maxBytes === undefined ? MAX_POST_MEDIA_BYTES : options.maxBytes;
  if (maxBytes !== null && file.size > maxBytes) {
    throw new MediaFileValidationError('حجم الملف يتجاوز الحد الحالي للتخزين (25 MiB). اختر ملفاً أصغر.');
  }

  const header = new Uint8Array(await file.slice(0, 16).arrayBuffer());
  const format = detectMediaFormat(header, file, expectedKind);
  if (!format) {
    const supportedFormats = expectedKind === 'image'
      ? 'JPEG أو PNG أو WebP أو GIF أو AVIF أو HEIC/HEIF'
      : expectedKind === 'video'
        ? 'MP4 أو MOV أو WebM أو 3GP أو MKV'
        : 'MP3 أو M4A أو AAC أو WAV أو OGG أو WebM';
    throw new MediaFileValidationError(`تعذر التعرّف على صيغة الملف من محتواه. الصيغ المدعومة هنا: ${supportedFormats}.`);
  }
  if (format.kind !== expectedKind) {
    throw new MediaFileValidationError('محتوى الملف لا يطابق نوع المنشور المختار.');
  }

  const lastDot = file.name.lastIndexOf('.');
  const baseName = (lastDot > 0 ? file.name.slice(0, lastDot) : file.name).trim() || 'media';
  const normalizedName = `${baseName}.${format.extension}`;
  if (file.type === format.mimeType && file.name.toLowerCase() === normalizedName.toLowerCase()) return file;

  return new File([file], normalizedName, {
    type: format.mimeType,
    lastModified: file.lastModified,
  });
}

function getErrorStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  const candidate = error as { status?: unknown; statusCode?: unknown };
  const status = Number(candidate.statusCode ?? candidate.status);
  return Number.isFinite(status) ? status : null;
}

export function isRetryablePostStorageError(error: unknown): boolean {
  const status = getErrorStatus(error);
  if (status === null) return true;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

export async function retryPostStorageUpload<T>(
  upload: () => Promise<T>,
  onRetry: () => void,
  delay: (milliseconds: number) => Promise<void> = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
): Promise<T> {
  try {
    return await upload();
  } catch (error) {
    if (!isRetryablePostStorageError(error)) throw error;
    onRetry();
    await delay(500);
    return upload();
  }
}

export function getPostMediaUploadErrorMessage(error: unknown): string {
  if (error instanceof MediaFileValidationError) return error.message;

  const status = getErrorStatus(error);
  if (status === 401 || status === 403) {
    return 'رفض التخزين رفع الملف. تحقق من تسجيل الدخول وصلاحية حسابك ثم أعد المحاولة.';
  }
  if (status === 413) return 'حجم الملف أكبر من الحد المسموح به في التخزين.';
  if (status === 408 || status === 429 || (status !== null && status >= 500)) {
    return 'خدمة التخزين لم تكمل الرفع حالياً. بقي الملف المختار محفوظاً؛ أعد المحاولة بعد لحظات.';
  }
  if (error instanceof TypeError || (error instanceof Error && error.name === 'AbortError')) {
    return 'انقطع الاتصال أو انتهت مهلة رفع الملف. بقي الملف المختار محفوظاً؛ تحقق من الشبكة وأعد المحاولة.';
  }
  if (status !== null) return `تعذر رفع الملف إلى التخزين (HTTP ${status}). بقي الملف المختار محفوظاً.`;
  return 'تعذر رفع الملف إلى التخزين. بقي الملف المختار محفوظاً؛ أعد المحاولة.';
}
