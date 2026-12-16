import { supabase } from './supabase';
import { getProfileAvatarExtension, getProfileAvatarValidationError } from './profileAvatarValidation';

export async function uploadProfileAvatar(userId: string, file: File): Promise<string> {
  const validationError = getProfileAvatarValidationError(file);
  if (validationError) throw new Error(validationError);

  const extension = getProfileAvatarExtension(file.type);
  if (!extension) throw new Error('Unsupported profile image type.');
  const path = `${userId}/${userId}_avatar.${extension}`;
  const { error: uploadError } = await supabase.storage.from('avatars').upload(path, file, {
    cacheControl: '0',
    contentType: file.type,
    upsert: true,
  });
  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from('avatars').getPublicUrl(path);
  const avatarUrl = `${data.publicUrl}?v=${Date.now()}`;
  const { error: updateError } = await supabase.from('profiles').update({
    avatar_url: avatarUrl,
    avatar_type: 'uploaded',
    avatar_emoji: null,
  }).eq('id', userId);
  if (updateError) throw updateError;

  return avatarUrl;
}
