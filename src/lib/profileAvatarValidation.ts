const PROFILE_AVATAR_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

export const PROFILE_AVATAR_MAX_SIZE_BYTES = 10 * 1024 * 1024;

export function getProfileAvatarExtension(contentType: string): string | null {
  return PROFILE_AVATAR_EXTENSIONS[contentType] ?? null;
}

export function getProfileAvatarValidationError(file: { type: string; size: number }): string | null {
  if (!getProfileAvatarExtension(file.type)) return 'اختر صورة بصيغة JPEG أو PNG أو WebP أو GIF.';
  if (file.size <= 0) return 'يجب أن يكون حجم الصورة أكبر من 0 بايت.';
  if (file.size > PROFILE_AVATAR_MAX_SIZE_BYTES) return 'يجب ألا يتجاوز حجم الصورة 10 ميغابايت.';
  return null;
}
