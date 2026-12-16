import { createClient } from 'npm:@supabase/supabase-js@2';

type PostMedia = {
  id: string;
  image_url: string | null;
  video_url: string | null;
  media_urls: string[] | null;
};

type StoryMedia = {
  id: string;
  media_path: string;
};

type MessengerStoryMedia = {
  id: string;
  media_path: string;
};

type DeletionProfile = {
  id: string;
};

function getStorageObjectPath(value: string, bucket: string, expectedOrigin: string): string | null {
  try {
    const url = new URL(value);
    if (url.origin !== expectedOrigin) return null;
    const segments = url.pathname.split('/').filter(Boolean);
    const objectIndex = segments.findIndex((segment, index) => (
      segment === 'object' && ['public', 'sign', 'authenticated'].includes(segments[index + 1])
    ));
    if (objectIndex < 0 || segments[objectIndex + 2] !== bucket) return null;
    const pathSegments = segments.slice(objectIndex + 3).map((part) => decodeURIComponent(part));
    if (pathSegments.some((part) => part === '.' || part === '..' || part.includes('/'))) return null;
    return pathSegments.join('/') || null;
  } catch {
    return null;
  }
}

async function removeObjects(
  admin: ReturnType<typeof createClient>,
  bucket: string,
  paths: string[],
): Promise<void> {
  const uniquePaths = [...new Set(paths.filter(Boolean))];
  if (uniquePaths.length === 0) return;
  const { error } = await admin.storage.from(bucket).remove(uniquePaths);
  if (error) throw new Error(`Could not remove expired ${bucket} media: ${error.message}`);
}

Deno.serve(async (request) => {
  if (request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const expectedSecret = Deno.env.get('RETENTION_PURGE_SECRET');
  if (!expectedSecret) {
    console.error('Retention purge secret is not configured.');
    return new Response('Retention purge is not configured', { status: 500 });
  }
  if (request.headers.get('x-retention-secret') !== expectedSecret) {
    return new Response('Unauthorized', { status: 401 });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('Retention purge Supabase configuration is incomplete.');
    return new Response('Retention purge is not configured', { status: 500 });
  }

  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const cutoff = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString();

  try {
    const supabaseOrigin = new URL(supabaseUrl).origin;
    const { data: expiredPosts, error: postsError } = await admin
      .from('posts')
      .select('id, image_url, video_url, media_urls')
      .lt('deleted_at', cutoff)
      .limit(500);
    if (postsError) throw postsError;

    const posts = (expiredPosts ?? []) as PostMedia[];
    const postPaths = posts.flatMap((post) => [
      post.image_url,
      post.video_url,
      ...(post.media_urls ?? []),
    ].flatMap((url) => url ? [getStorageObjectPath(url, 'posts', supabaseOrigin)].filter((path): path is string => Boolean(path)) : []));
    await removeObjects(admin, 'posts', postPaths);
    if (posts.length > 0) {
      const { error } = await admin.from('posts').delete().in('id', posts.map((post) => post.id));
      if (error) throw error;
    }

    const { data: expiredStories, error: storiesError } = await admin
      .from('stories')
      .select('id, media_path')
      .lt('deleted_at', cutoff)
      .limit(500);
    if (storiesError) throw storiesError;
    const stories = (expiredStories ?? []) as StoryMedia[];
    await removeObjects(admin, 'stories', stories.map((story) => story.media_path));
    if (stories.length > 0) {
      const { error } = await admin.from('stories').delete().in('id', stories.map((story) => story.id));
      if (error) throw error;
    }

    const { data: expiredMessengerStories, error: messengerStoriesError } = await admin
      .from('messenger_stories')
      .select('id, media_path')
      .lt('deleted_at', cutoff)
      .limit(500);
    if (messengerStoriesError) throw messengerStoriesError;
    const oldMessengerStories = (expiredMessengerStories ?? []) as MessengerStoryMedia[];
    await removeObjects(admin, 'messenger-stories', oldMessengerStories.map((story) => story.media_path));
    if (oldMessengerStories.length > 0) {
      const { error } = await admin.from('messenger_stories').delete().in('id', oldMessengerStories.map((story) => story.id));
      if (error) throw error;
    }

    const { data: expiredAccounts, error: accountsError } = await admin
      .from('profiles')
      .select('id')
      .not('deletion_scheduled_for', 'is', null)
      .lte('deletion_scheduled_for', new Date().toISOString())
      .is('account_deleted_at', null)
      .limit(100);
    if (accountsError) throw accountsError;

    const accounts = (expiredAccounts ?? []) as DeletionProfile[];
    for (const account of accounts) {
      const { data: accountPosts, error: accountPostsError } = await admin.from('posts')
        .select('id, image_url, video_url, media_urls')
        .eq('user_id', account.id)
        .limit(1000);
      if (accountPostsError) throw accountPostsError;
      const ownedPosts = (accountPosts ?? []) as PostMedia[];
      const ownedPostPaths = ownedPosts.flatMap((post) => [
        post.image_url,
        post.video_url,
        ...(post.media_urls ?? []),
      ].flatMap((url) => url ? [getStorageObjectPath(url, 'posts', supabaseOrigin)].filter((path): path is string => Boolean(path)) : []));
      await removeObjects(admin, 'posts', ownedPostPaths);
      if (ownedPosts.length > 0) {
        const { error } = await admin.from('posts').delete().in('id', ownedPosts.map((post) => post.id));
        if (error) throw error;
      }

      const { data: accountStories, error: accountStoriesError } = await admin.from('stories')
        .select('id, media_path')
        .eq('user_id', account.id)
        .limit(1000);
      if (accountStoriesError) throw accountStoriesError;
      const ownedStories = (accountStories ?? []) as StoryMedia[];
      await removeObjects(admin, 'stories', ownedStories.map((story) => story.media_path));
      if (ownedStories.length > 0) {
        const { error } = await admin.from('stories').delete().in('id', ownedStories.map((story) => story.id));
        if (error) throw error;
      }

      const { data: messengerStories, error: messengerStoriesError } = await admin.from('messenger_stories')
        .select('id, media_path')
        .eq('owner_id', account.id)
        .limit(1000);
      if (messengerStoriesError) throw messengerStoriesError;
      const ownedMessengerStories = (messengerStories ?? []) as MessengerStoryMedia[];
      await removeObjects(admin, 'messenger-stories', ownedMessengerStories.map((story) => story.media_path));
      if (ownedMessengerStories.length > 0) {
        const { error } = await admin.from('messenger_stories').delete().in('id', ownedMessengerStories.map((story) => story.id));
        if (error) throw error;
      }

      const { data: avatarFiles, error: listError } = await admin.storage
        .from('avatars')
        .list(account.id, { limit: 1000 });
      if (listError) throw listError;
      await removeObjects(admin, 'avatars', (avatarFiles ?? []).map((file) => `${account.id}/${file.name}`));

      const deletedAt = new Date().toISOString();
      const { error: authError } = await admin.auth.admin.updateUserById(account.id, {
        ban_duration: '876000h',
      });
      if (authError) throw authError;

      const { error: profileError } = await admin.from('profiles').update({
        username: `deleted_${account.id.slice(0, 12)}`,
        full_name: 'حساب محذوف',
        avatar_url: null,
        cover_url: null,
        bio: null,
        account_deleted_at: deletedAt,
      }).eq('id', account.id);
      if (profileError) throw profileError;
    }

    return new Response(JSON.stringify({
      removedPosts: posts.length,
      removedStories: stories.length,
      removedMessengerStories: oldMessengerStories.length,
      anonymizedAccounts: accounts.length,
    }), { headers: { 'Content-Type': 'application/json' } });
  } catch (error) {
    console.error('Expired retention cleanup failed:', error);
    return new Response('Retention cleanup failed', { status: 500 });
  }
});
