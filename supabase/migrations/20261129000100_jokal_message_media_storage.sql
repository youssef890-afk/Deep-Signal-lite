-- Private storage for image and speech media attached to Jokal transcripts.
-- Apply only after validating this migration on a non-production project.

DO $$
DECLARE
  existing_bucket storage.buckets%ROWTYPE;
BEGIN
  IF to_regclass('public.jokal_conversations') IS NULL
     OR to_regclass('public.jokal_messages') IS NULL
     OR to_regclass('storage.objects') IS NULL
     OR to_regclass('storage.buckets') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: Jokal transcript tables and Supabase Storage must exist first';
  END IF;

  SELECT * INTO existing_bucket
  FROM storage.buckets
  WHERE id = 'jokal-media';

  IF FOUND AND (
    existing_bucket.public
    OR (existing_bucket.file_size_limit IS NOT NULL AND existing_bucket.file_size_limit > 20971520)
    OR (
      existing_bucket.allowed_mime_types IS NOT NULL
      AND NOT existing_bucket.allowed_mime_types @> ARRAY['image/jpeg', 'image/png', 'image/webp', 'audio/mpeg', 'audio/wav']::text[]
    )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: existing jokal-media bucket has incompatible access or upload limits';
  END IF;
END;
$$;

CREATE TABLE IF NOT EXISTS public.jokal_message_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid NOT NULL REFERENCES public.jokal_messages(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  media_type text NOT NULL CHECK (media_type IN ('image', 'audio')),
  mime_type text NOT NULL CHECK (
    (media_type = 'image' AND mime_type IN ('image/jpeg', 'image/png', 'image/webp'))
    OR (media_type = 'audio' AND mime_type IN ('audio/mpeg', 'audio/wav'))
  ),
  storage_path text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_jokal_message_media_message
  ON public.jokal_message_media (message_id, created_at);

ALTER TABLE public.jokal_message_media ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.jokal_message_media FROM anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.jokal_message_media TO authenticated;

DROP POLICY IF EXISTS jokal_message_media_read_own ON public.jokal_message_media;
CREATE POLICY jokal_message_media_read_own
  ON public.jokal_message_media FOR SELECT TO authenticated
  USING (
    owner_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.jokal_messages AS message
      JOIN public.jokal_conversations AS conversation
        ON conversation.id = message.conversation_id
      WHERE message.id = jokal_message_media.message_id
        AND conversation.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS jokal_message_media_insert_own ON public.jokal_message_media;
CREATE POLICY jokal_message_media_insert_own
  ON public.jokal_message_media FOR INSERT TO authenticated
  WITH CHECK (
    owner_id = (SELECT auth.uid())
    AND split_part(storage_path, '/', 1) = (SELECT auth.uid())::text
    AND EXISTS (
      SELECT 1
      FROM public.jokal_messages AS message
      JOIN public.jokal_conversations AS conversation
        ON conversation.id = message.conversation_id
      WHERE message.id = jokal_message_media.message_id
        AND conversation.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS jokal_message_media_delete_own ON public.jokal_message_media;
CREATE POLICY jokal_message_media_delete_own
  ON public.jokal_message_media FOR DELETE TO authenticated
  USING (
    owner_id = (SELECT auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.jokal_messages AS message
      JOIN public.jokal_conversations AS conversation
        ON conversation.id = message.conversation_id
      WHERE message.id = jokal_message_media.message_id
        AND conversation.user_id = (SELECT auth.uid())
    )
  );

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'jokal-media',
  'jokal-media',
  false,
  20971520,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'audio/mpeg', 'audio/wav']::text[]
)
ON CONFLICT (id) DO NOTHING;

DROP POLICY IF EXISTS jokal_media_read_own ON storage.objects;
CREATE POLICY jokal_media_read_own
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'jokal-media'
    AND EXISTS (
      SELECT 1
      FROM public.jokal_message_media AS media
      JOIN public.jokal_messages AS message ON message.id = media.message_id
      JOIN public.jokal_conversations AS conversation ON conversation.id = message.conversation_id
      WHERE media.storage_path = storage.objects.name
        AND media.owner_id = (SELECT auth.uid())
        AND conversation.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS jokal_media_insert_own ON storage.objects;
CREATE POLICY jokal_media_insert_own
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'jokal-media'
    AND split_part(name, '/', 1) = (SELECT auth.uid())::text
    AND (metadata->>'mimetype') IN ('image/jpeg', 'image/png', 'image/webp', 'audio/mpeg', 'audio/wav')
  );

DROP POLICY IF EXISTS jokal_media_delete_own ON storage.objects;
CREATE POLICY jokal_media_delete_own
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'jokal-media'
    AND split_part(name, '/', 1) = (SELECT auth.uid())::text
  );
