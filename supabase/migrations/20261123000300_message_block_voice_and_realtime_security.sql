-- Deep-Signal Lite: server-side blocks, direct-message integrity, private voice
-- notes, and participant-bound Realtime authorization.
-- Draft only; this SQL has not been run against staging or production.

BEGIN;

DO $preflight$
DECLARE
  unexpected_message_policies text;
  unexpected_block_policies text;
  unexpected_report_policies text;
  unexpected_voice_policies text;
  unexpected_realtime_policies text;
  unexpected_block_triggers text;
  audio_column_count integer;
BEGIN
  IF to_regclass('public.messages') IS NULL OR to_regclass('public.profiles') IS NULL
     OR to_regclass('storage.objects') IS NULL OR to_regclass('storage.buckets') IS NULL
     OR to_regclass('realtime.messages') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: expected messages, profiles, Storage, and Realtime';
  END IF;
  IF to_regclass('public.user_blocks') IS NOT NULL AND EXISTS (
    SELECT required.column_name
    FROM (VALUES ('blocker_id'), ('blocked_id'), ('blocked_username'),
                 ('blocked_full_name'), ('blocked_avatar_url'), ('created_at')) AS required(column_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS column_info
      WHERE column_info.table_schema = 'public'
        AND column_info.table_name = 'user_blocks'
        AND column_info.column_name = required.column_name
    )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: existing user_blocks schema differs; reconcile before continuing';
  END IF;
  IF to_regclass('public.content_reports') IS NOT NULL AND EXISTS (
    SELECT required.column_name
    FROM (VALUES ('reporter_id'), ('reported_user_id'), ('post_id'), ('reason'),
                 ('details'), ('status'), ('created_at')) AS required(column_name)
    WHERE NOT EXISTS (
      SELECT 1 FROM information_schema.columns AS column_info
      WHERE column_info.table_schema = 'public'
        AND column_info.table_name = 'content_reports'
        AND column_info.column_name = required.column_name
    )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: existing content_reports schema differs; reconcile before continuing';
  END IF;

  SELECT count(*) INTO audio_column_count
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'messages'
    AND column_name IN ('message_type', 'audio_url', 'audio_duration_ms');
  IF audio_column_count NOT IN (0, 3) THEN
    RAISE EXCEPTION 'Preflight failed: messages has a partial voice-note column set';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages'
      AND column_name = 'message_type' AND data_type <> 'text'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: messages.message_type is not text';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id = 'voice-notes' AND public = false
      AND file_size_limit <= 5242880
      AND allowed_mime_types @> ARRAY['audio/webm']::text[]
      AND allowed_mime_types @> ARRAY['audio/mp4']::text[]
      AND allowed_mime_types @> ARRAY['audio/ogg']::text[]
  ) THEN
    RAISE EXCEPTION 'Preflight failed: voice-notes bucket is missing or settings differ';
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_message_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'messages'
    AND cmd IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL')
    AND policyname NOT IN (
      'messages_select', 'messages_read_own', 'messages_insert', 'messages_insert_own',
      'messages_update_own', 'messages_receiver_update_read', 'messages_delete',
      'messages_delete_own',
      'Users can delete own messages', 'Users can send messages',
      'Users can view own messages',
      'messages_select_participants', 'messages_select_participants_unblocked',
      'messages_insert_sender_unblocked'
    );
  IF unexpected_message_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized message SELECT/INSERT policies: %', unexpected_message_policies;
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_block_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'user_blocks'
    AND policyname NOT IN (
      'user_blocks_read_own', 'user_blocks_select_own', 'user_blocks_insert_own',
      'user_blocks_delete_own'
    );
  IF unexpected_block_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized user_blocks policies: %', unexpected_block_policies;
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_report_policies
  FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'content_reports'
    AND policyname NOT IN (
      'content_reports_insert_own', 'content_reports_read_own',
      'content_reports_read_own_or_moderator', 'content_reports_moderator_update'
    );
  IF unexpected_report_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized content_reports policies: %', unexpected_report_policies;
  END IF;

  SELECT string_agg(trigger_name, ', ' ORDER BY trigger_name)
  INTO unexpected_block_triggers
  FROM information_schema.triggers
  WHERE event_object_schema = 'public' AND event_object_table = 'user_blocks'
    AND trigger_name NOT IN (
      'user_blocks_capture_profile', 'user_blocks_remove_follows'
    );
  IF unexpected_block_triggers IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized user_blocks triggers: %', unexpected_block_triggers;
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_voice_policies
  FROM pg_policies
  WHERE schemaname = 'storage' AND tablename = 'objects'
    AND (coalesce(qual, '') || ' ' || coalesce(with_check, '')) ILIKE '%voice-notes%'
    AND policyname NOT IN (
      'voice_notes_insert_sender', 'voice_notes_read_participant', 'voice_notes_delete_sender'
    );
  IF unexpected_voice_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized voice-note Storage policies: %', unexpected_voice_policies;
  END IF;

  SELECT string_agg(policyname, ', ' ORDER BY policyname)
  INTO unexpected_realtime_policies
  FROM pg_policies
  WHERE schemaname = 'realtime' AND tablename = 'messages'
    AND cmd IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'ALL')
    AND policyname NOT IN (
      'deep_signal_private_realtime_select', 'deep_signal_private_realtime_insert',
      'deep_signal_online_presence_select', 'deep_signal_online_presence_insert',
      'Authenticated users can read online-users',
      'Authenticated users can write online-users'
    );
  IF unexpected_realtime_policies IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: review unrecognized Realtime authorization policies: %', unexpected_realtime_policies;
  END IF;

  IF to_regprocedure('public.is_voice_card_clash_member(text)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: Voice Card Clash authorization helper is missing; reconcile before continuing';
  END IF;
  IF to_regprocedure('public.list_public_rooms()') IS NULL
     OR to_regprocedure('public.get_room_details(uuid,text)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: room discovery RPCs are missing; apply and validate the room privacy patch first';
  END IF;
END;
$preflight$;

CREATE TABLE IF NOT EXISTS public.user_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  blocker_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  blocked_username text,
  blocked_full_name text,
  blocked_avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_blocks_not_self CHECK (blocker_id <> blocked_id),
  CONSTRAINT user_blocks_unique_pair UNIQUE (blocker_id, blocked_id)
);

CREATE INDEX IF NOT EXISTS user_blocks_blocked_lookup
  ON public.user_blocks (blocked_id, blocker_id);

ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_blocks FROM PUBLIC, anon, authenticated;
DO $block_column_grants$
DECLARE
  column_record record;
BEGIN
  FOR column_record IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'user_blocks'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I) ON TABLE public.user_blocks FROM PUBLIC, anon, authenticated',
      column_record.column_name
    );
  END LOOP;
END;
$block_column_grants$;
GRANT SELECT, DELETE ON TABLE public.user_blocks TO authenticated;
GRANT INSERT (blocker_id, blocked_id) ON TABLE public.user_blocks TO authenticated;

DROP POLICY IF EXISTS user_blocks_read_own ON public.user_blocks;
DROP POLICY IF EXISTS user_blocks_select_own ON public.user_blocks;
CREATE POLICY user_blocks_select_own
ON public.user_blocks FOR SELECT TO authenticated
USING (blocker_id = (SELECT auth.uid()));

CREATE POLICY user_blocks_insert_own
ON public.user_blocks FOR INSERT TO authenticated
WITH CHECK (blocker_id = (SELECT auth.uid()) AND blocker_id <> blocked_id);

CREATE POLICY user_blocks_delete_own
ON public.user_blocks FOR DELETE TO authenticated
USING (blocker_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.capture_blocked_user_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  SELECT profile.username, profile.full_name, profile.avatar_url
  INTO NEW.blocked_username, NEW.blocked_full_name, NEW.blocked_avatar_url
  FROM public.profiles AS profile
  WHERE profile.id = NEW.blocked_id;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.capture_blocked_user_snapshot() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS user_blocks_capture_profile ON public.user_blocks;
CREATE TRIGGER user_blocks_capture_profile
BEFORE INSERT ON public.user_blocks
FOR EACH ROW EXECUTE FUNCTION public.capture_blocked_user_snapshot();

CREATE OR REPLACE FUNCTION public.remove_blocked_user_follows()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  DELETE FROM public.follows
  WHERE (follower_id = NEW.blocker_id AND following_id = NEW.blocked_id)
     OR (follower_id = NEW.blocked_id AND following_id = NEW.blocker_id);

  DELETE FROM public.room_members AS member
  USING public.room_members AS counterpart
  WHERE member.room_id = counterpart.room_id
    AND member.user_id IN (NEW.blocker_id, NEW.blocked_id)
    AND counterpart.user_id IN (NEW.blocker_id, NEW.blocked_id)
    AND member.user_id <> counterpart.user_id;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.remove_blocked_user_follows() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS user_blocks_remove_follows ON public.user_blocks;
CREATE TRIGGER user_blocks_remove_follows
AFTER INSERT ON public.user_blocks
FOR EACH ROW EXECUTE FUNCTION public.remove_blocked_user_follows();

CREATE OR REPLACE FUNCTION public.is_user_blocked(p_user_a uuid, p_user_b uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT auth.uid() IS NOT NULL
     AND auth.uid() IN (p_user_a, p_user_b)
     AND EXISTS (
       SELECT 1 FROM public.user_blocks AS block
       WHERE (block.blocker_id = p_user_a AND block.blocked_id = p_user_b)
          OR (block.blocker_id = p_user_b AND block.blocked_id = p_user_a)
     );
$function$;

REVOKE ALL ON FUNCTION public.is_user_blocked(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_blocked(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_user_blocked(target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT target_user_id IS NOT NULL
    AND target_user_id <> auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.user_blocks AS block
      WHERE (block.blocker_id = auth.uid() AND block.blocked_id = target_user_id)
         OR (block.blocked_id = auth.uid() AND block.blocker_id = target_user_id)
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_user_blocked(target_user_id text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT target_user_id IS NOT NULL
    AND target_user_id <> auth.uid()::text
    AND EXISTS (
      SELECT 1 FROM public.user_blocks AS block
      WHERE (block.blocker_id = auth.uid() AND block.blocked_id::text = target_user_id)
         OR (block.blocked_id = auth.uid() AND block.blocker_id::text = target_user_id)
    );
$function$;

REVOKE ALL ON FUNCTION public.is_user_blocked(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_user_blocked(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_user_blocked(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_user_blocked(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.room_has_blocked_member(target_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.room_members AS member
    JOIN public.user_blocks AS block
      ON (block.blocker_id = auth.uid() AND block.blocked_id = member.user_id)
      OR (block.blocked_id = auth.uid() AND block.blocker_id = member.user_id)
    WHERE member.room_id = target_room_id
  );
$function$;

REVOKE ALL ON FUNCTION public.room_has_blocked_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.room_has_blocked_member(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.list_public_rooms()
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  created_by uuid,
  created_at timestamptz,
  capacity integer,
  profiles jsonb,
  member_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT room.id, room.name, room.description, room.created_by, room.created_at,
         room.capacity::integer,
         CASE WHEN profile.id IS NULL THEN NULL ELSE
           jsonb_build_object('username', profile.username, 'avatar_url', profile.avatar_url)
         END,
         (SELECT count(*) FROM public.room_members AS member WHERE member.room_id = room.id)
  FROM public.rooms AS room
  LEFT JOIN public.profiles AS profile ON profile.id = room.created_by
  WHERE room.is_active AND room.is_public
    AND NOT public.is_user_blocked(auth.uid(), room.created_by)
    AND NOT EXISTS (
      SELECT 1 FROM public.room_members AS member
      WHERE member.room_id = room.id
        AND public.is_user_blocked(auth.uid(), member.user_id)
    )
  ORDER BY room.created_at DESC
  LIMIT 50;
$function$;

CREATE OR REPLACE FUNCTION public.get_room_details(p_room_id uuid, p_invite_code text DEFAULT NULL)
RETURNS TABLE (
  id uuid,
  name text,
  description text,
  created_by uuid,
  created_at timestamptz,
  is_active boolean,
  capacity integer,
  invite_code text,
  profiles jsonb,
  member_count bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT room.id, room.name, room.description, room.created_by, room.created_at,
         room.is_active, room.capacity::integer,
         CASE WHEN room.created_by = auth.uid() THEN room.invite_code ELSE NULL END,
         CASE WHEN profile.id IS NULL THEN NULL ELSE
           jsonb_build_object('username', profile.username, 'avatar_url', profile.avatar_url)
         END,
         (SELECT count(*) FROM public.room_members AS member WHERE member.room_id = room.id)
  FROM public.rooms AS room
  LEFT JOIN public.profiles AS profile ON profile.id = room.created_by
  WHERE room.id = p_room_id
    AND NOT public.is_user_blocked(auth.uid(), room.created_by)
    AND NOT EXISTS (
      SELECT 1 FROM public.room_members AS member
      WHERE member.room_id = room.id
        AND public.is_user_blocked(auth.uid(), member.user_id)
    )
    AND (
      (room.is_active AND room.is_public)
      OR room.created_by = auth.uid()
      OR public.is_room_member(room.id)
      OR (p_invite_code IS NOT NULL AND upper(room.invite_code) = upper(p_invite_code))
    );
$function$;

CREATE OR REPLACE FUNCTION public.is_room_member(target_room_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT auth.uid() IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM public.rooms AS room
        WHERE room.id = target_room_id AND room.created_by = auth.uid()
      )
      OR EXISTS (
        SELECT 1 FROM public.room_members AS member
        WHERE member.room_id = target_room_id AND member.user_id = auth.uid()
      )
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.user_blocks AS block
      WHERE (
        block.blocker_id = auth.uid()
        AND block.blocked_id IN (
          SELECT room.created_by FROM public.rooms AS room WHERE room.id = target_room_id
          UNION
          SELECT member.user_id FROM public.room_members AS member WHERE member.room_id = target_room_id
        )
      ) OR (
        block.blocked_id = auth.uid()
        AND block.blocker_id IN (
          SELECT room.created_by FROM public.rooms AS room WHERE room.id = target_room_id
          UNION
          SELECT member.user_id FROM public.room_members AS member WHERE member.room_id = target_room_id
        )
      )
    );
$function$;

CREATE OR REPLACE FUNCTION public.reject_blocked_room_member()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  room_creator uuid;
BEGIN
  SELECT room.created_by INTO room_creator
  FROM public.rooms AS room
  WHERE room.id = NEW.room_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Room not found' USING ERRCODE = 'P0002';
  END IF;

  IF public.is_user_blocked(NEW.user_id, room_creator)
     OR EXISTS (
       SELECT 1
       FROM public.room_members AS member
       JOIN public.user_blocks AS block
         ON (block.blocker_id = NEW.user_id AND block.blocked_id = member.user_id)
         OR (block.blocked_id = NEW.user_id AND block.blocker_id = member.user_id)
       WHERE member.room_id = NEW.room_id
     ) THEN
    RAISE EXCEPTION 'Room membership is unavailable because of a block' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.reject_blocked_room_member() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS room_members_reject_blocked_members ON public.room_members;
CREATE TRIGGER room_members_reject_blocked_members
BEFORE INSERT ON public.room_members
FOR EACH ROW EXECUTE FUNCTION public.reject_blocked_room_member();

CREATE TABLE IF NOT EXISTS public.content_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  reported_user_id uuid,
  post_id uuid,
  reason text NOT NULL CHECK (reason IN ('spam', 'harassment', 'hate', 'inappropriate', 'other')),
  details text CHECK (details IS NULL OR char_length(details) <= 1000),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT content_reports_has_target CHECK (reported_user_id IS NOT NULL OR post_id IS NOT NULL),
  CONSTRAINT content_reports_not_self CHECK (reported_user_id IS NULL OR reporter_id <> reported_user_id)
);

CREATE INDEX IF NOT EXISTS idx_content_reports_open_created
  ON public.content_reports (created_at DESC) WHERE status = 'open';

ALTER TABLE public.content_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.content_reports FROM PUBLIC, anon, authenticated;
DO $report_column_grants$
DECLARE
  column_record record;
BEGIN
  FOR column_record IN
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'content_reports'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I) ON TABLE public.content_reports FROM PUBLIC, anon, authenticated',
      column_record.column_name
    );
  END LOOP;
END;
$report_column_grants$;
GRANT SELECT ON TABLE public.content_reports TO authenticated;
GRANT INSERT (reporter_id, reported_user_id, post_id, reason, details)
  ON TABLE public.content_reports TO authenticated;
GRANT UPDATE (status) ON TABLE public.content_reports TO authenticated;

DROP POLICY IF EXISTS content_reports_insert_own ON public.content_reports;
CREATE POLICY content_reports_insert_own
ON public.content_reports FOR INSERT TO authenticated
WITH CHECK (
  reporter_id = (SELECT auth.uid())
  AND (reported_user_id IS NOT NULL OR post_id IS NOT NULL)
  AND (reported_user_id IS NULL OR reporter_id <> reported_user_id)
);

DROP POLICY IF EXISTS content_reports_read_own ON public.content_reports;
DROP POLICY IF EXISTS content_reports_read_own_or_moderator ON public.content_reports;
CREATE POLICY content_reports_read_own_or_moderator
ON public.content_reports FOR SELECT TO authenticated
USING (
  reporter_id = (SELECT auth.uid())
  OR COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'moderator', false)
);

DROP POLICY IF EXISTS content_reports_moderator_update ON public.content_reports;
CREATE POLICY content_reports_moderator_update
ON public.content_reports FOR UPDATE TO authenticated
USING (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'moderator', false))
WITH CHECK (COALESCE((SELECT auth.jwt() -> 'app_metadata' ->> 'role') = 'moderator', false));

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS message_type text NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS audio_url text,
  ADD COLUMN IF NOT EXISTS audio_duration_ms integer;

ALTER TABLE public.messages ALTER COLUMN message_type SET DEFAULT 'text';
ALTER TABLE public.messages ALTER COLUMN message_type SET NOT NULL;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS content_length;
-- Replace the legacy text-only constraint (named differently in existing
-- installations) so audio rows with an empty content string can be stored.
DO $drop_legacy_message_content_checks$
DECLARE
  legacy_check record;
BEGIN
  FOR legacy_check IN
    SELECT constraint_row.conname
    FROM pg_constraint AS constraint_row
    WHERE constraint_row.conrelid = 'public.messages'::regclass
      AND constraint_row.contype = 'c'
      AND pg_get_constraintdef(constraint_row.oid) ILIKE '%length(content)%'
      AND pg_get_constraintdef(constraint_row.oid) NOT ILIKE '%message_type%'
      AND pg_get_constraintdef(constraint_row.oid) NOT ILIKE '%audio_url%'
      AND pg_get_constraintdef(constraint_row.oid) NOT ILIKE '%audio_duration_ms%'
  LOOP
    EXECUTE format(
      'ALTER TABLE public.messages DROP CONSTRAINT %I',
      legacy_check.conname
    );
  END LOOP;
END;
$drop_legacy_message_content_checks$;
ALTER TABLE public.messages DROP CONSTRAINT IF EXISTS messages_content_and_audio_valid;
ALTER TABLE public.messages
  ADD CONSTRAINT messages_content_and_audio_valid
  CHECK (
    (
      message_type = 'text'
      AND content IS NOT NULL
      AND char_length(content) BETWEEN 1 AND 2000
      AND audio_url IS NULL
      AND audio_duration_ms IS NULL
    )
    OR
    (
      message_type = 'audio'
      AND content = ''
      AND audio_url IS NOT NULL
      AND audio_duration_ms IS NOT NULL
      AND audio_duration_ms BETWEEN 1000 AND 120000
      AND audio_url ~ (
        '^' || sender_id::text || '/' || receiver_id::text
        || '/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](webm|m4a|ogg)$'
      )
    )
  ) NOT VALID;
ALTER TABLE public.messages
  VALIDATE CONSTRAINT messages_content_and_audio_valid;

CREATE INDEX IF NOT EXISTS messages_sender_receiver_created_idx
  ON public.messages (sender_id, receiver_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_receiver_sender_created_idx
  ON public.messages (receiver_id, sender_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS messages_receiver_unread_created_idx
  ON public.messages (receiver_id, created_at DESC, id DESC)
  WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS messages_audio_url_idx
  ON public.messages (audio_url) WHERE message_type = 'audio';

DROP POLICY IF EXISTS messages_select ON public.messages;
DROP POLICY IF EXISTS messages_read_own ON public.messages;
DROP POLICY IF EXISTS messages_insert ON public.messages;
DROP POLICY IF EXISTS messages_insert_own ON public.messages;
DROP POLICY IF EXISTS messages_update_own ON public.messages;
DROP POLICY IF EXISTS messages_receiver_update_read ON public.messages;
DROP POLICY IF EXISTS messages_select_participants_unblocked ON public.messages;
DROP POLICY IF EXISTS messages_select_participants ON public.messages;
DROP POLICY IF EXISTS messages_insert_sender_unblocked ON public.messages;
DROP POLICY IF EXISTS messages_delete ON public.messages;
DROP POLICY IF EXISTS "Users can delete own messages" ON public.messages;
DROP POLICY IF EXISTS "Users can send messages" ON public.messages;
DROP POLICY IF EXISTS "Users can view own messages" ON public.messages;

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.messages FROM PUBLIC, anon, authenticated;
DO $column_grants$
DECLARE
  column_record record;
BEGIN
  FOR column_record IN
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'messages'
  LOOP
    EXECUTE format(
      'REVOKE SELECT (%1$I), INSERT (%1$I), UPDATE (%1$I) ON TABLE public.messages FROM PUBLIC, anon, authenticated',
      column_record.column_name
    );
  END LOOP;
END;
$column_grants$;

GRANT SELECT, DELETE ON TABLE public.messages TO authenticated;
GRANT INSERT (sender_id, receiver_id, content, message_type, audio_url, audio_duration_ms)
  ON TABLE public.messages TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.messages TO authenticated;

CREATE POLICY messages_select_participants_unblocked
ON public.messages FOR SELECT TO authenticated
USING (
  (sender_id = (SELECT auth.uid()) OR receiver_id = (SELECT auth.uid()))
  AND NOT public.is_user_blocked(sender_id, receiver_id)
);

CREATE POLICY messages_insert_sender_unblocked
ON public.messages FOR INSERT TO authenticated
WITH CHECK (
  sender_id = (SELECT auth.uid())
  AND receiver_id IS NOT NULL
  AND sender_id <> receiver_id
  AND NOT public.is_user_blocked(sender_id, receiver_id)
);

CREATE POLICY messages_receiver_update_read
ON public.messages FOR UPDATE TO authenticated
USING (
  receiver_id = (SELECT auth.uid())
  AND read_at IS NULL
  AND NOT public.is_user_blocked(sender_id, receiver_id)
)
WITH CHECK (
  receiver_id = (SELECT auth.uid())
  AND read_at IS NOT NULL
  AND NOT public.is_user_blocked(sender_id, receiver_id)
);

DROP POLICY IF EXISTS messages_delete_own ON public.messages;
CREATE POLICY messages_delete_own
ON public.messages FOR DELETE TO authenticated
USING (sender_id = (SELECT auth.uid()));

-- The bucket is already private and capped. Files are unreadable until a
-- matching message row exists, and sender/receiver authorization is checked
-- against that row for every signed-URL read.
DROP POLICY IF EXISTS voice_notes_insert_sender ON storage.objects;
DROP POLICY IF EXISTS voice_notes_read_participant ON storage.objects;
DROP POLICY IF EXISTS voice_notes_delete_sender ON storage.objects;

CREATE POLICY voice_notes_insert_sender
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'voice-notes'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  AND (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  AND storage.filename(name) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}[.](webm|m4a|ogg)$'
  AND CASE
    WHEN (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    THEN NOT public.is_user_blocked((SELECT auth.uid()), (storage.foldername(name))[2]::uuid)
    ELSE false
  END
);

CREATE POLICY voice_notes_read_participant
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'voice-notes'
  AND EXISTS (
    SELECT 1 FROM public.messages AS message
    WHERE message.audio_url = storage.objects.name
      AND (message.sender_id = (SELECT auth.uid()) OR message.receiver_id = (SELECT auth.uid()))
      AND NOT public.is_user_blocked(message.sender_id, message.receiver_id)
  )
);

CREATE POLICY voice_notes_delete_sender
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'voice-notes'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);

-- Restrictive policies fence this private bucket even when an older generic
-- Storage policy permits access to all objects. Other buckets are unaffected.
CREATE POLICY voice_notes_isolation_select
ON storage.objects AS RESTRICTIVE FOR SELECT TO PUBLIC
USING (
  bucket_id <> 'voice-notes'
  OR (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.messages AS message
      WHERE message.audio_url = storage.objects.name
        AND (message.sender_id = (SELECT auth.uid()) OR message.receiver_id = (SELECT auth.uid()))
        AND NOT public.is_user_blocked(message.sender_id, message.receiver_id)
    )
  )
);

CREATE POLICY voice_notes_isolation_insert
ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC
WITH CHECK (
  bucket_id <> 'voice-notes'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND CASE
      WHEN (storage.foldername(name))[2] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      THEN NOT public.is_user_blocked((SELECT auth.uid()), (storage.foldername(name))[2]::uuid)
      ELSE false
    END
  )
);

CREATE POLICY voice_notes_isolation_update
ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC
USING (bucket_id <> 'voice-notes')
WITH CHECK (bucket_id <> 'voice-notes');

CREATE POLICY voice_notes_isolation_delete
ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC
USING (
  bucket_id <> 'voice-notes'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  )
);

CREATE OR REPLACE FUNCTION public.list_my_conversations(
  p_limit integer DEFAULT 50,
  p_before_created_at timestamptz DEFAULT NULL,
  p_before_id uuid DEFAULT NULL
)
RETURNS TABLE (
  partner_id uuid,
  partner_username text,
  partner_full_name text,
  partner_avatar_url text,
  partner_created_at timestamptz,
  last_message_id uuid,
  last_message_sender_id uuid,
  last_message_receiver_id uuid,
  last_message_content text,
  last_message_created_at timestamptz,
  last_message_read_at timestamptz,
  last_message_type text,
  last_message_audio_url text,
  last_message_audio_duration_ms integer,
  unread_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF (p_before_created_at IS NULL) <> (p_before_id IS NULL) THEN
    RAISE EXCEPTION 'Both conversation cursor values are required' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  WITH relevant AS (
    SELECT
      CASE WHEN message.sender_id = caller_id THEN message.receiver_id ELSE message.sender_id END AS other_id,
      message.id,
      message.sender_id,
      message.receiver_id,
      message.content,
      message.created_at,
      message.read_at,
      message.message_type,
      message.audio_url,
      message.audio_duration_ms
    FROM public.messages AS message
    WHERE (message.sender_id = caller_id OR message.receiver_id = caller_id)
      AND NOT public.is_user_blocked(message.sender_id, message.receiver_id)
  ),
  latest AS (
    SELECT DISTINCT ON (relevant.other_id) relevant.*
    FROM relevant
    ORDER BY relevant.other_id, relevant.created_at DESC, relevant.id DESC
  ),
  page AS (
    SELECT latest.*
    FROM latest
    WHERE p_before_created_at IS NULL
       OR (latest.created_at, latest.id) < (p_before_created_at, p_before_id)
    ORDER BY latest.created_at DESC, latest.id DESC
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 50), 100))
  )
  SELECT
    profile.id,
    profile.username,
    profile.full_name,
    profile.avatar_url,
    profile.created_at,
    page.id,
    page.sender_id,
    page.receiver_id,
    page.content,
    page.created_at,
    page.read_at,
    page.message_type,
    page.audio_url,
    page.audio_duration_ms,
    (
      SELECT count(*)
      FROM public.messages AS unread
      WHERE unread.sender_id = page.other_id
        AND unread.receiver_id = caller_id
        AND unread.read_at IS NULL
        AND NOT public.is_user_blocked(unread.sender_id, unread.receiver_id)
    )
  FROM page
  JOIN public.profiles AS profile ON profile.id = page.other_id
  ORDER BY page.created_at DESC, page.id DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_access_deep_signal_realtime_topic(target_topic text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  topic_parts text[];
  room_text text;
  room_id uuid;
  user_a uuid;
  user_b uuid;
  target_user_id uuid;
BEGIN
  IF caller_id IS NULL OR target_topic IS NULL THEN RETURN false; END IF;
  IF target_topic IN ('online-users', 'active-rooms-list') THEN RETURN true; END IF;
  IF target_topic LIKE 'unread:%' THEN
    RETURN substring(target_topic FROM 8) = caller_id::text;
  END IF;

  IF target_topic LIKE 'direct-call:%' THEN
    topic_parts := regexp_match(target_topic,
      '^direct-call:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$');
    IF topic_parts IS NULL THEN RETURN false; END IF;
    user_a := topic_parts[1]::uuid;
    user_b := topic_parts[2]::uuid;
    RETURN caller_id IN (user_a, user_b)
      AND NOT public.is_user_blocked(user_a, user_b);
  END IF;

  IF target_topic LIKE 'chat-%' THEN
    topic_parts := regexp_match(target_topic,
      '^chat-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-[0-9]+$');
    IF topic_parts IS NULL THEN RETURN false; END IF;
    user_a := topic_parts[1]::uuid;
    user_b := topic_parts[2]::uuid;
    RETURN caller_id IN (user_a, user_b)
      AND NOT public.is_user_blocked(user_a, user_b);
  END IF;

  -- Tic-Tac-Toe has no server-verifiable room-membership relation in this
  -- Lite schema. Reject these topics until one exists; an invite-shaped topic
  -- is not proof of membership and must never grant read or broadcast access.
  IF target_topic LIKE 'ttt:%' THEN RETURN false; END IF;

  IF target_topic LIKE 'voice-card-clash:%' THEN
    RETURN public.is_voice_card_clash_member(substring(target_topic FROM 18));
  END IF;

  IF target_topic LIKE 'room-audio:%' THEN
    topic_parts := regexp_match(
      target_topic,
      '^room-audio:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$'
    );
    IF topic_parts IS NULL THEN RETURN false; END IF;
    room_id := topic_parts[1]::uuid;
    target_user_id := topic_parts[2]::uuid;
    RETURN public.is_room_member(room_id)
      AND NOT public.is_user_blocked(caller_id, target_user_id)
      AND (
        EXISTS (SELECT 1 FROM public.rooms WHERE id = room_id AND created_by = target_user_id)
        OR EXISTS (
          SELECT 1 FROM public.room_members AS member
          WHERE member.room_id = room_id AND member.user_id = target_user_id
        )
      );
  ELSIF target_topic LIKE 'room-status-%' THEN
    room_text := substring(target_topic FROM 13);
  ELSIF target_topic LIKE 'room:%' THEN
    room_text := substring(target_topic FROM 6);
  ELSE
    RETURN false;
  END IF;

  BEGIN
    room_id := room_text::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  RETURN public.is_room_member(room_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.can_access_deep_signal_realtime_topic(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_deep_signal_realtime_topic(text) TO authenticated;

CREATE OR REPLACE FUNCTION public.can_send_deep_signal_realtime_topic(target_topic text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  topic_parts text[];
  room_id uuid;
  sender_id uuid;
BEGIN
  IF caller_id IS NULL OR target_topic IS NULL THEN RETURN false; END IF;

  IF target_topic LIKE 'room-audio:%' THEN
    topic_parts := regexp_match(
      target_topic,
      '^room-audio:([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}):([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$'
    );
    IF topic_parts IS NULL THEN RETURN false; END IF;
    room_id := topic_parts[1]::uuid;
    sender_id := topic_parts[2]::uuid;
    RETURN sender_id = caller_id AND public.is_room_member(room_id);
  END IF;

  RETURN public.can_access_deep_signal_realtime_topic(target_topic);
END;
$function$;

REVOKE ALL ON FUNCTION public.can_send_deep_signal_realtime_topic(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_send_deep_signal_realtime_topic(text) TO authenticated;

DROP POLICY IF EXISTS deep_signal_private_realtime_select ON realtime.messages;
DROP POLICY IF EXISTS deep_signal_private_realtime_insert ON realtime.messages;
DROP POLICY IF EXISTS deep_signal_online_presence_select ON realtime.messages;
DROP POLICY IF EXISTS deep_signal_online_presence_insert ON realtime.messages;
DROP POLICY IF EXISTS "Authenticated users can read online-users" ON realtime.messages;
DROP POLICY IF EXISTS "Authenticated users can write online-users" ON realtime.messages;

CREATE POLICY deep_signal_private_realtime_select
ON realtime.messages FOR SELECT TO authenticated
USING (public.can_access_deep_signal_realtime_topic(realtime.topic()));

CREATE POLICY deep_signal_private_realtime_insert
ON realtime.messages FOR INSERT TO authenticated
WITH CHECK (public.can_send_deep_signal_realtime_topic(realtime.topic()));

COMMIT;
