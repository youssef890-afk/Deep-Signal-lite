-- Deep-Signal Lite: follower-only stories that stop being visible after 24h.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.stories') IS NOT NULL
     OR to_regclass('public.story_views') IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: a stories relation already exists and needs explicit schema review';
  END IF;
  IF to_regclass('public.profiles') IS NULL
     OR to_regclass('public.follows') IS NULL
     OR to_regprocedure('public.is_user_blocked(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: required profile, follow, or block objects are missing';
  END IF;
  IF EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id = 'stories'
      AND (
        public IS DISTINCT FROM false
        OR file_size_limit IS DISTINCT FROM 20971520::bigint
        OR allowed_mime_types IS DISTINCT FROM ARRAY[
          'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm'
        ]::text[]
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: existing stories bucket settings differ from the private upload contract';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE policyname IN (
      'stories_select_follower', 'stories_insert_owner', 'stories_delete_owner',
      'story_views_select_viewer', 'story_views_insert_viewer',
      'stories_media_select_follower', 'stories_media_isolation_select',
      'stories_media_insert_owner', 'stories_media_isolation_insert',
      'stories_media_isolation_update', 'stories_media_isolation_delete'
    )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: a story policy name is already in use';
  END IF;
END;
$preflight$;

CREATE TABLE public.stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  media_path text NOT NULL UNIQUE,
  media_type text NOT NULL CHECK (media_type IN ('image', 'video')),
  caption text CHECK (caption IS NULL OR char_length(caption) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  CONSTRAINT stories_expiry_max_24h CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '24 hours'
  ),
  CONSTRAINT stories_owner_media_path CHECK (
    left(media_path, char_length(user_id::text) + 1) = user_id::text || '/'
  )
);

CREATE INDEX stories_expiry_idx ON public.stories (expires_at DESC, created_at DESC);
CREATE INDEX stories_user_created_idx ON public.stories (user_id, created_at DESC);

ALTER TABLE public.stories ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.stories FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.stories TO authenticated;
GRANT INSERT (user_id, media_path, media_type, caption, expires_at) ON TABLE public.stories TO authenticated;
GRANT DELETE ON TABLE public.stories TO authenticated;

CREATE POLICY stories_select_follower
ON public.stories FOR SELECT TO authenticated
USING (
  NOT public.is_user_blocked((SELECT auth.uid()), user_id)
  AND (
    user_id = (SELECT auth.uid())
    OR (
      expires_at > now()
      AND EXISTS (
        SELECT 1 FROM public.follows AS follow
        WHERE follow.follower_id = (SELECT auth.uid())
          AND follow.following_id = stories.user_id
      )
    )
  )
);

CREATE POLICY stories_insert_owner
ON public.stories FOR INSERT TO authenticated
WITH CHECK (
  user_id = (SELECT auth.uid())
  AND left(media_path, char_length((SELECT auth.uid())::text) + 1) = (SELECT auth.uid())::text || '/'
);

CREATE POLICY stories_delete_owner
ON public.stories FOR DELETE TO authenticated
USING (user_id = (SELECT auth.uid()));

CREATE TABLE public.story_views (
  story_id uuid NOT NULL REFERENCES public.stories(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  viewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_id, viewer_id)
);

CREATE INDEX story_views_viewer_idx ON public.story_views (viewer_id, viewed_at DESC);
ALTER TABLE public.story_views ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.story_views FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.story_views TO authenticated;
GRANT INSERT (story_id, viewer_id) ON TABLE public.story_views TO authenticated;

CREATE POLICY story_views_select_viewer
ON public.story_views FOR SELECT TO authenticated
USING (viewer_id = (SELECT auth.uid()));

CREATE POLICY story_views_insert_viewer
ON public.story_views FOR INSERT TO authenticated
WITH CHECK (
  viewer_id = (SELECT auth.uid())
  AND EXISTS (
    SELECT 1 FROM public.stories AS story
    WHERE story.id = story_views.story_id
      AND story.user_id <> (SELECT auth.uid())
      AND story.expires_at > now()
      AND EXISTS (
        SELECT 1 FROM public.follows AS follow
        WHERE follow.follower_id = (SELECT auth.uid())
          AND follow.following_id = story.user_id
      )
      AND NOT public.is_user_blocked((SELECT auth.uid()), story.user_id)
  )
);

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'stories', 'stories', false, 20971520,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']::text[]
)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY stories_media_select_follower
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'stories'
  AND EXISTS (
    SELECT 1 FROM public.stories AS story
    WHERE story.media_path = storage.objects.name
      AND NOT public.is_user_blocked((SELECT auth.uid()), story.user_id)
      AND (
        story.user_id = (SELECT auth.uid())
        OR (
          story.expires_at > now()
          AND EXISTS (
            SELECT 1 FROM public.follows AS follow
            WHERE follow.follower_id = (SELECT auth.uid())
              AND follow.following_id = story.user_id
          )
        )
      )
  )
);

CREATE POLICY stories_media_isolation_select
ON storage.objects AS RESTRICTIVE FOR SELECT TO PUBLIC
USING (
  bucket_id <> 'stories'
  OR (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.stories AS story
      WHERE story.media_path = storage.objects.name
        AND NOT public.is_user_blocked(auth.uid(), story.user_id)
        AND (
          story.user_id = auth.uid()
          OR (
            story.expires_at > now()
            AND EXISTS (
              SELECT 1 FROM public.follows AS follow
              WHERE follow.follower_id = auth.uid()
                AND follow.following_id = story.user_id
            )
          )
        )
    )
  )
);

CREATE POLICY stories_media_insert_owner
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'stories'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
);

CREATE POLICY stories_media_isolation_insert
ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC
WITH CHECK (
  bucket_id <> 'stories'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
  )
);

CREATE POLICY stories_media_isolation_update
ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC
USING (bucket_id <> 'stories')
WITH CHECK (bucket_id <> 'stories');

CREATE POLICY stories_media_isolation_delete
ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC
USING (
  bucket_id <> 'stories'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
);

COMMIT;
