BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.profiles') IS NULL
     OR to_regclass('public.messages') IS NULL
     OR to_regclass('public.user_blocks') IS NULL
     OR to_regprocedure('public.is_user_blocked(uuid,uuid)') IS NULL
     OR to_regprocedure('public.can_access_deep_signal_realtime_topic(text)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: Messenger requires profiles, messages, user_blocks, block checks, and Realtime authorization';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class AS relation
    JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public'
      AND relation.relname IN (
        'messenger_conversation_pairs', 'messenger_message_reads',
        'messenger_favorites', 'messenger_groups', 'messenger_group_members',
        'messenger_group_messages', 'messenger_group_notifications',
        'messenger_calls', 'messenger_stories', 'messenger_story_audience',
        'messenger_turn_credential_usage'
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: one or more Messenger relations already exist and need review';
  END IF;
  IF EXISTS (
    SELECT 1 FROM storage.buckets
    WHERE id IN ('messenger-media', 'messenger-stories')
  ) THEN
    RAISE EXCEPTION 'Preflight failed: a Messenger Storage bucket already exists and needs review';
  END IF;
END;
$preflight$;

CREATE TABLE public.messenger_conversation_pairs (
  user_low uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  user_high uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  first_message_at timestamptz NOT NULL,
  last_message_at timestamptz NOT NULL,
  PRIMARY KEY (user_low, user_high),
  CONSTRAINT messenger_conversation_pair_order CHECK (user_low < user_high)
);

INSERT INTO public.messenger_conversation_pairs (user_low, user_high, first_message_at, last_message_at)
SELECT
  LEAST(sender_id, receiver_id),
  GREATEST(sender_id, receiver_id),
  COALESCE(MIN(created_at), now()),
  COALESCE(MAX(created_at), now())
FROM public.messages
WHERE sender_id <> receiver_id
GROUP BY LEAST(sender_id, receiver_id), GREATEST(sender_id, receiver_id);

ALTER TABLE public.messenger_conversation_pairs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_conversation_pairs FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messenger_conversation_pairs TO authenticated;

CREATE POLICY messenger_conversation_pairs_select_participant
ON public.messenger_conversation_pairs FOR SELECT TO authenticated
USING ((SELECT auth.uid()) IN (user_low, user_high));

CREATE FUNCTION public.capture_messenger_conversation_pair()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF NEW.sender_id = NEW.receiver_id THEN RETURN NEW; END IF;
  INSERT INTO public.messenger_conversation_pairs (user_low, user_high, first_message_at, last_message_at)
  VALUES (LEAST(NEW.sender_id, NEW.receiver_id), GREATEST(NEW.sender_id, NEW.receiver_id), NEW.created_at, NEW.created_at)
  ON CONFLICT (user_low, user_high) DO UPDATE
    SET first_message_at = LEAST(public.messenger_conversation_pairs.first_message_at, EXCLUDED.first_message_at),
        last_message_at = GREATEST(public.messenger_conversation_pairs.last_message_at, EXCLUDED.last_message_at);
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.capture_messenger_conversation_pair() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER messenger_conversation_pair_from_message
AFTER INSERT ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.capture_messenger_conversation_pair();

CREATE TABLE public.messenger_message_reads (
  message_id uuid NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  reader_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, reader_id)
);
CREATE INDEX messenger_message_reads_reader_idx
  ON public.messenger_message_reads (reader_id, read_at DESC);
ALTER TABLE public.messenger_message_reads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_message_reads FROM PUBLIC, anon, authenticated;
INSERT INTO public.messenger_message_reads (message_id, reader_id, read_at)
SELECT id, receiver_id, read_at
FROM public.messages
WHERE read_at IS NOT NULL
ON CONFLICT (message_id, reader_id) DO NOTHING;

CREATE FUNCTION public.mark_messenger_messages_read(p_message_ids uuid[], p_send_receipt boolean DEFAULT false)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  inserted_count integer := 0;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(p_message_ids), 0) > 500 THEN
    RAISE EXCEPTION 'Too many message IDs' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.messenger_message_reads (message_id, reader_id)
  SELECT DISTINCT message.id, caller_id
  FROM public.messages AS message
  WHERE message.receiver_id = caller_id
    AND message.id = ANY(COALESCE(p_message_ids, ARRAY[]::uuid[]))
    AND NOT public.is_user_blocked(message.sender_id, message.receiver_id)
  ON CONFLICT (message_id, reader_id) DO NOTHING;
  GET DIAGNOSTICS inserted_count = ROW_COUNT;

  IF COALESCE(p_send_receipt, false) THEN
    UPDATE public.messages
    SET read_at = COALESCE(read_at, now())
    WHERE receiver_id = caller_id
      AND id = ANY(COALESCE(p_message_ids, ARRAY[]::uuid[]))
      AND NOT public.is_user_blocked(sender_id, receiver_id);
  END IF;
  RETURN inserted_count;
END;
$function$;
REVOKE ALL ON FUNCTION public.mark_messenger_messages_read(uuid[], boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_messenger_messages_read(uuid[], boolean) TO authenticated;

CREATE FUNCTION public.count_my_unread_messages()
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT count(*)
  FROM public.messages AS message
  WHERE message.receiver_id = auth.uid()
    AND NOT public.is_user_blocked(message.sender_id, message.receiver_id)
    AND NOT EXISTS (
      SELECT 1 FROM public.messenger_message_reads AS read_state
      WHERE read_state.message_id = message.id
        AND read_state.reader_id = auth.uid()
    );
$function$;
REVOKE ALL ON FUNCTION public.count_my_unread_messages() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.count_my_unread_messages() TO authenticated;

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
      message.id, message.sender_id, message.receiver_id, message.content, message.created_at,
      message.read_at, message.message_type, message.audio_url, message.audio_duration_ms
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
    profile.id, profile.username, profile.full_name, profile.avatar_url, profile.created_at,
    page.id, page.sender_id, page.receiver_id, page.content, page.created_at, page.read_at,
    page.message_type, page.audio_url, page.audio_duration_ms,
    (
      SELECT count(*)
      FROM public.messages AS unread
      WHERE unread.sender_id = page.other_id
        AND unread.receiver_id = caller_id
        AND NOT EXISTS (
          SELECT 1 FROM public.messenger_message_reads AS read_state
          WHERE read_state.message_id = unread.id AND read_state.reader_id = caller_id
        )
        AND NOT public.is_user_blocked(unread.sender_id, unread.receiver_id)
    )
  FROM page
  JOIN public.profiles AS profile ON profile.id = page.other_id
  ORDER BY page.created_at DESC, page.id DESC;
END;
$function$;
REVOKE ALL ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) TO authenticated;

CREATE TABLE public.messenger_favorites (
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  partner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_id, partner_id),
  CONSTRAINT messenger_favorites_not_self CHECK (owner_id <> partner_id)
);
ALTER TABLE public.messenger_favorites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_favorites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.messenger_favorites TO authenticated;
CREATE POLICY messenger_favorites_select_owner
ON public.messenger_favorites FOR SELECT TO authenticated
USING (owner_id = (SELECT auth.uid()));
CREATE POLICY messenger_favorites_insert_owner
ON public.messenger_favorites FOR INSERT TO authenticated
WITH CHECK (
  owner_id = (SELECT auth.uid())
  AND EXISTS (SELECT 1 FROM public.profiles WHERE id = partner_id)
);
CREATE POLICY messenger_favorites_delete_owner
ON public.messenger_favorites FOR DELETE TO authenticated
USING (owner_id = (SELECT auth.uid()));

CREATE TABLE public.messenger_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  avatar_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT messenger_group_avatar_path CHECK (
    avatar_path IS NULL OR avatar_path LIKE 'groups/' || id::text || '/%'
  )
);
CREATE TABLE public.messenger_group_members (
  group_id uuid NOT NULL REFERENCES public.messenger_groups(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, user_id)
);
CREATE INDEX messenger_group_members_user_idx
  ON public.messenger_group_members (user_id, joined_at DESC);

CREATE FUNCTION public.is_messenger_group_member(target_group_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.messenger_group_members AS member
    WHERE member.group_id = target_group_id AND member.user_id = auth.uid()
  );
$function$;
REVOKE ALL ON FUNCTION public.is_messenger_group_member(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_messenger_group_member(uuid) TO authenticated;

CREATE FUNCTION public.my_messenger_group_role(target_group_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT member.role
  FROM public.messenger_group_members AS member
  WHERE member.group_id = target_group_id AND member.user_id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.my_messenger_group_role(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_messenger_group_role(uuid) TO authenticated;

ALTER TABLE public.messenger_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messenger_group_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_groups, public.messenger_group_members FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messenger_groups TO authenticated;
GRANT UPDATE (name, avatar_path) ON public.messenger_groups TO authenticated;
GRANT SELECT ON public.messenger_group_members TO authenticated;
CREATE POLICY messenger_groups_select_member
ON public.messenger_groups FOR SELECT TO authenticated
USING (public.is_messenger_group_member(id));
CREATE POLICY messenger_groups_update_admin
ON public.messenger_groups FOR UPDATE TO authenticated
USING (public.my_messenger_group_role(id) IN ('owner', 'admin'))
WITH CHECK (public.my_messenger_group_role(id) IN ('owner', 'admin'));
CREATE POLICY messenger_group_members_select_member
ON public.messenger_group_members FOR SELECT TO authenticated
USING (public.is_messenger_group_member(group_id));

CREATE FUNCTION public.create_messenger_group(p_name text, p_member_ids uuid[] DEFAULT ARRAY[]::uuid[])
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  new_group_id uuid;
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_name IS NULL OR char_length(btrim(p_name)) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'Group name must contain 1 to 80 characters' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(p_member_ids), 0) > 99 THEN
    RAISE EXCEPTION 'A group can contain at most 100 members' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) AS requested(user_id)
    LEFT JOIN public.profiles AS profile ON profile.id = requested.user_id
    WHERE requested.user_id = caller_id
       OR profile.id IS NULL
       OR public.is_user_blocked(caller_id, requested.user_id)
       OR NOT EXISTS (
         SELECT 1 FROM public.messenger_conversation_pairs AS pair
         WHERE caller_id IN (pair.user_low, pair.user_high)
           AND requested.user_id = CASE
             WHEN pair.user_low = caller_id THEN pair.user_high
             ELSE pair.user_low
           END
       )
  ) THEN
    RAISE EXCEPTION 'One or more selected users are unavailable for this group' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.messenger_groups (created_by, name)
  VALUES (caller_id, btrim(p_name))
  RETURNING id INTO new_group_id;
  INSERT INTO public.messenger_group_members (group_id, user_id, role)
  VALUES (new_group_id, caller_id, 'owner');
  INSERT INTO public.messenger_group_members (group_id, user_id, role)
  SELECT new_group_id, requested.user_id, 'member'
  FROM (SELECT DISTINCT user_id FROM unnest(COALESCE(p_member_ids, ARRAY[]::uuid[])) AS selected(user_id)) AS requested;
  RETURN new_group_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.create_messenger_group(text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_messenger_group(text, uuid[]) TO authenticated;

CREATE FUNCTION public.add_messenger_group_member(p_group_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF COALESCE(public.my_messenger_group_role(p_group_id), '') NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'Group administrator permission required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id)
     OR NOT EXISTS (
       SELECT 1 FROM public.messenger_conversation_pairs AS pair
       WHERE caller_id IN (pair.user_low, pair.user_high)
         AND p_user_id = CASE WHEN pair.user_low = caller_id THEN pair.user_high ELSE pair.user_low END
     )
     OR EXISTS (
       SELECT 1 FROM public.messenger_group_members AS member
       WHERE member.group_id = p_group_id
         AND member.user_id <> p_user_id
         AND public.is_user_blocked(member.user_id, p_user_id)
     ) THEN
    RAISE EXCEPTION 'This user cannot be added to the group' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.messenger_group_members (group_id, user_id, role)
  VALUES (p_group_id, p_user_id, 'member')
  ON CONFLICT (group_id, user_id) DO NOTHING;
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.add_messenger_group_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_messenger_group_member(uuid, uuid) TO authenticated;

CREATE FUNCTION public.remove_messenger_group_member(p_group_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  caller_role text;
  target_role text;
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  caller_role := public.my_messenger_group_role(p_group_id);
  IF caller_role IS NULL THEN
    RAISE EXCEPTION 'Group membership required' USING ERRCODE = '42501';
  END IF;
  SELECT member.role INTO target_role
  FROM public.messenger_group_members AS member
  WHERE member.group_id = p_group_id AND member.user_id = p_user_id;
  IF p_user_id = caller_id AND target_role <> 'owner' THEN
    DELETE FROM public.messenger_group_members WHERE group_id = p_group_id AND user_id = caller_id;
  ELSIF caller_role = 'owner' AND target_role <> 'owner' THEN
    DELETE FROM public.messenger_group_members WHERE group_id = p_group_id AND user_id = p_user_id;
  ELSIF caller_role = 'admin' AND target_role = 'member' AND p_user_id <> caller_id THEN
    DELETE FROM public.messenger_group_members WHERE group_id = p_group_id AND user_id = p_user_id;
  ELSE
    RAISE EXCEPTION 'Group member cannot be removed by this user' USING ERRCODE = '42501';
  END IF;
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.remove_messenger_group_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_messenger_group_member(uuid, uuid) TO authenticated;

CREATE FUNCTION public.set_messenger_group_member_role(p_group_id uuid, p_user_id uuid, p_role text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF auth.uid() IS NULL OR public.my_messenger_group_role(p_group_id) IS DISTINCT FROM 'owner' THEN
    RAISE EXCEPTION 'Only the group owner can change member roles' USING ERRCODE = '42501';
  END IF;
  IF p_role NOT IN ('admin', 'member') THEN
    RAISE EXCEPTION 'Invalid group member role' USING ERRCODE = '22023';
  END IF;
  UPDATE public.messenger_group_members
  SET role = p_role
  WHERE group_id = p_group_id AND user_id = p_user_id AND role <> 'owner';
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_messenger_group_member_role(uuid, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_messenger_group_member_role(uuid, uuid, text) TO authenticated;

CREATE TABLE public.messenger_group_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.messenger_groups(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messenger_group_messages_created_idx
  ON public.messenger_group_messages (group_id, created_at DESC, id DESC);
ALTER TABLE public.messenger_group_messages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_group_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.messenger_group_messages TO authenticated;
CREATE POLICY messenger_group_messages_select_member
ON public.messenger_group_messages FOR SELECT TO authenticated
USING (public.is_messenger_group_member(group_id));
CREATE POLICY messenger_group_messages_insert_member
ON public.messenger_group_messages FOR INSERT TO authenticated
WITH CHECK (
  sender_id = (SELECT auth.uid())
  AND public.is_messenger_group_member(group_id)
  AND NOT EXISTS (
    SELECT 1
    FROM public.messenger_group_members AS member
    WHERE member.group_id = messenger_group_messages.group_id
      AND member.user_id <> (SELECT auth.uid())
      AND public.is_user_blocked((SELECT auth.uid()), member.user_id)
  )
);

CREATE TABLE public.messenger_group_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.messenger_groups(id) ON DELETE CASCADE,
  message_id uuid NOT NULL REFERENCES public.messenger_group_messages(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (recipient_id, message_id)
);
CREATE INDEX messenger_group_notifications_unread_idx
  ON public.messenger_group_notifications (recipient_id, created_at DESC)
  WHERE read_at IS NULL;
ALTER TABLE public.messenger_group_notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_group_notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messenger_group_notifications TO authenticated;
GRANT UPDATE (read_at) ON public.messenger_group_notifications TO authenticated;
CREATE POLICY messenger_group_notifications_read_own
ON public.messenger_group_notifications FOR SELECT TO authenticated
USING (recipient_id = (SELECT auth.uid()) AND public.is_messenger_group_member(group_id));
CREATE POLICY messenger_group_notifications_update_own
ON public.messenger_group_notifications FOR UPDATE TO authenticated
USING (recipient_id = (SELECT auth.uid()) AND public.is_messenger_group_member(group_id))
WITH CHECK (recipient_id = (SELECT auth.uid()) AND read_at IS NOT NULL);

CREATE FUNCTION public.notify_messenger_group_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  INSERT INTO public.messenger_group_notifications (recipient_id, group_id, message_id, created_at)
  SELECT member.user_id, NEW.group_id, NEW.id, NEW.created_at
  FROM public.messenger_group_members AS member
  WHERE member.group_id = NEW.group_id
    AND member.user_id <> NEW.sender_id
    AND NOT public.is_user_blocked(NEW.sender_id, member.user_id)
  ON CONFLICT (recipient_id, message_id) DO NOTHING;
  UPDATE public.messenger_groups SET updated_at = NEW.created_at WHERE id = NEW.group_id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.notify_messenger_group_message() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER messenger_group_message_notify
AFTER INSERT ON public.messenger_group_messages
FOR EACH ROW EXECUTE FUNCTION public.notify_messenger_group_message();

CREATE TABLE public.messenger_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  caller_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  call_type text NOT NULL CHECK (call_type IN ('audio', 'video')),
  status text NOT NULL DEFAULT 'ringing'
    CHECK (status IN ('ringing', 'answered', 'declined', 'missed', 'cancelled', 'ended', 'failed')),
  offer_description jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT messenger_calls_not_self CHECK (caller_id <> recipient_id)
);
CREATE INDEX messenger_calls_caller_created_idx ON public.messenger_calls (caller_id, created_at DESC);
CREATE INDEX messenger_calls_recipient_created_idx ON public.messenger_calls (recipient_id, created_at DESC);
ALTER TABLE public.messenger_calls ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_calls FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.messenger_calls TO authenticated;
CREATE POLICY messenger_calls_select_participant
ON public.messenger_calls FOR SELECT TO authenticated
USING (
  (caller_id = (SELECT auth.uid()) OR recipient_id = (SELECT auth.uid()))
  AND NOT public.is_user_blocked(caller_id, recipient_id)
);

CREATE FUNCTION public.start_messenger_call(p_recipient_id uuid, p_call_type text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  new_call_id uuid;
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_call_type NOT IN ('audio', 'video') OR p_recipient_id = caller_id
     OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_recipient_id)
     OR public.is_user_blocked(caller_id, p_recipient_id) THEN
    RAISE EXCEPTION 'Call target is unavailable' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.messenger_calls AS active_call
    WHERE active_call.caller_id = caller_id
      AND active_call.status = 'ringing'
      AND active_call.created_at > now() - interval '45 seconds'
  ) THEN
    RAISE EXCEPTION 'A call is already ringing' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.messenger_calls (caller_id, recipient_id, call_type)
  VALUES (caller_id, p_recipient_id, p_call_type)
  RETURNING id INTO new_call_id;
  RETURN new_call_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.start_messenger_call(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_messenger_call(uuid, text) TO authenticated;

CREATE FUNCTION public.save_messenger_call_offer(p_call_id uuid, p_offer jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF auth.uid() IS NULL
     OR jsonb_typeof(p_offer) IS DISTINCT FROM 'object'
     OR p_offer->>'type' IS DISTINCT FROM 'offer'
     OR jsonb_typeof(p_offer->'sdp') IS DISTINCT FROM 'string'
     OR length(p_offer::text) > 40000 THEN
    RAISE EXCEPTION 'Invalid call offer' USING ERRCODE = '22023';
  END IF;
  UPDATE public.messenger_calls
  SET offer_description = p_offer
  WHERE id = p_call_id AND caller_id = auth.uid() AND status = 'ringing'
    AND NOT public.is_user_blocked(caller_id, recipient_id);
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.save_messenger_call_offer(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_messenger_call_offer(uuid, jsonb) TO authenticated;

CREATE FUNCTION public.get_pending_messenger_call(p_peer_id uuid DEFAULT NULL)
RETURNS TABLE (
  call_id uuid, caller_id uuid, call_type text, offer_description jsonb, created_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT call.id, call.caller_id, call.call_type, call.offer_description, call.created_at
  FROM public.messenger_calls AS call
  WHERE call.recipient_id = auth.uid()
    AND call.status = 'ringing'
    AND call.created_at > now() - interval '45 seconds'
    AND call.offer_description IS NOT NULL
    AND (p_peer_id IS NULL OR call.caller_id = p_peer_id)
    AND NOT public.is_user_blocked(call.caller_id, call.recipient_id)
  ORDER BY call.created_at DESC
  LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION public.get_pending_messenger_call(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_messenger_call(uuid) TO authenticated;

CREATE FUNCTION public.set_messenger_call_state(p_call_id uuid, p_state text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  call_row public.messenger_calls%ROWTYPE;
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  SELECT * INTO call_row FROM public.messenger_calls WHERE id = p_call_id FOR UPDATE;
  IF NOT FOUND OR caller_id NOT IN (call_row.caller_id, call_row.recipient_id) THEN
    RAISE EXCEPTION 'Call not found' USING ERRCODE = '42501';
  END IF;

  IF p_state = 'answered' AND caller_id = call_row.recipient_id AND call_row.status = 'ringing' THEN
    UPDATE public.messenger_calls SET status = 'answered', answered_at = now() WHERE id = p_call_id;
  ELSIF p_state IN ('declined', 'missed') AND caller_id = call_row.recipient_id AND call_row.status = 'ringing' THEN
    UPDATE public.messenger_calls SET status = p_state, ended_at = now() WHERE id = p_call_id;
  ELSIF p_state IN ('cancelled', 'missed') AND caller_id = call_row.caller_id AND call_row.status = 'ringing' THEN
    UPDATE public.messenger_calls SET status = p_state, ended_at = now() WHERE id = p_call_id;
  ELSIF p_state = 'ended' AND call_row.status = 'answered' THEN
    UPDATE public.messenger_calls SET status = 'ended', ended_at = now() WHERE id = p_call_id;
  ELSIF p_state = 'failed' AND call_row.status IN ('ringing', 'answered') THEN
    UPDATE public.messenger_calls SET status = 'failed', ended_at = now() WHERE id = p_call_id;
  ELSE
    RETURN false;
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_messenger_call_state(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_messenger_call_state(uuid, text) TO authenticated;

CREATE FUNCTION public.list_my_messenger_calls(p_limit integer DEFAULT 100)
RETURNS TABLE (
  id uuid, peer_id uuid, peer_username text, peer_full_name text, peer_avatar_url text,
  direction text, call_type text, status text, created_at timestamptz, answered_at timestamptz, ended_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT call.id,
    CASE WHEN call.caller_id = auth.uid() THEN call.recipient_id ELSE call.caller_id END,
    profile.username, profile.full_name, profile.avatar_url,
    CASE WHEN call.caller_id = auth.uid() THEN 'outgoing' ELSE 'incoming' END,
    call.call_type, call.status, call.created_at, call.answered_at, call.ended_at
  FROM public.messenger_calls AS call
  JOIN public.profiles AS profile
    ON profile.id = CASE WHEN call.caller_id = auth.uid() THEN call.recipient_id ELSE call.caller_id END
  WHERE auth.uid() IN (call.caller_id, call.recipient_id)
    AND NOT public.is_user_blocked(call.caller_id, call.recipient_id)
  ORDER BY call.created_at DESC
  LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 100), 200));
$function$;
REVOKE ALL ON FUNCTION public.list_my_messenger_calls(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_messenger_calls(integer) TO authenticated;

CREATE TABLE public.messenger_turn_credential_usage (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  request_count integer NOT NULL CHECK (request_count > 0)
);
ALTER TABLE public.messenger_turn_credential_usage ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_turn_credential_usage FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.consume_messenger_turn_credential_quota()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  current_window timestamptz := date_trunc('minute', now());
  allowed boolean;
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  INSERT INTO public.messenger_turn_credential_usage AS turn_usage (user_id, window_start, request_count)
  VALUES (caller_id, current_window, 1)
  ON CONFLICT (user_id) DO UPDATE
    SET window_start = CASE
          WHEN turn_usage.window_start < current_window THEN current_window
          ELSE turn_usage.window_start
        END,
        request_count = CASE
          WHEN turn_usage.window_start < current_window THEN 1
          ELSE turn_usage.request_count + 1
        END
    WHERE turn_usage.window_start < current_window OR turn_usage.request_count < 10
  RETURNING true INTO allowed;
  RETURN COALESCE(allowed, false);
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_messenger_turn_credential_quota() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_messenger_turn_credential_quota() TO authenticated;

CREATE TABLE public.messenger_stories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  media_path text NOT NULL UNIQUE,
  media_type text NOT NULL CHECK (media_type IN ('image', 'video')),
  caption text CHECK (caption IS NULL OR char_length(caption) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  CONSTRAINT messenger_story_expiry CHECK (
    expires_at > created_at AND expires_at <= created_at + interval '24 hours'
  ),
  CONSTRAINT messenger_story_media_path CHECK (
    media_path LIKE owner_id::text || '/' || id::text || '/%'
  )
);
CREATE INDEX messenger_stories_owner_created_idx ON public.messenger_stories (owner_id, created_at DESC);
CREATE INDEX messenger_stories_expiry_idx ON public.messenger_stories (expires_at);

CREATE TABLE public.messenger_story_audience (
  story_id uuid NOT NULL REFERENCES public.messenger_stories(id) ON DELETE CASCADE,
  viewer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  allowed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (story_id, viewer_id)
);
CREATE INDEX messenger_story_audience_viewer_idx
  ON public.messenger_story_audience (viewer_id, story_id) WHERE allowed;

CREATE FUNCTION public.is_messenger_story_viewer(target_story_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.messenger_stories AS story
    JOIN public.messenger_story_audience AS audience ON audience.story_id = story.id
    WHERE story.id = target_story_id
      AND story.expires_at > now()
      AND audience.viewer_id = auth.uid()
      AND audience.allowed
      AND NOT public.is_user_blocked(auth.uid(), story.owner_id)
  );
$function$;
REVOKE ALL ON FUNCTION public.is_messenger_story_viewer(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_messenger_story_viewer(uuid) TO authenticated;

CREATE FUNCTION public.is_messenger_story_owner(target_story_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.messenger_stories AS story
    WHERE story.id = target_story_id
      AND story.owner_id = auth.uid()
      AND story.expires_at > now()
  );
$function$;
REVOKE ALL ON FUNCTION public.is_messenger_story_owner(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_messenger_story_owner(uuid) TO authenticated;

ALTER TABLE public.messenger_stories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messenger_story_audience ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.messenger_stories, public.messenger_story_audience FROM PUBLIC, anon, authenticated;
GRANT SELECT, DELETE ON public.messenger_stories TO authenticated;
GRANT SELECT ON public.messenger_story_audience TO authenticated;
CREATE POLICY messenger_stories_select_authorized
ON public.messenger_stories FOR SELECT TO authenticated
USING (
  NOT public.is_user_blocked((SELECT auth.uid()), owner_id)
  AND (
    owner_id = (SELECT auth.uid())
    OR public.is_messenger_story_viewer(id)
  )
);
CREATE POLICY messenger_stories_delete_owner
ON public.messenger_stories FOR DELETE TO authenticated
USING (owner_id = (SELECT auth.uid()));
CREATE POLICY messenger_story_audience_select_owner_or_allowed_viewer
ON public.messenger_story_audience FOR SELECT TO authenticated
USING (
  public.is_messenger_story_owner(story_id)
  OR (
    viewer_id = (SELECT auth.uid())
    AND allowed
    AND public.is_messenger_story_viewer(story_id)
  )
);

CREATE FUNCTION public.list_messenger_story_contacts()
RETURNS TABLE (user_id uuid, username text, full_name text, avatar_url text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT profile.id, profile.username, profile.full_name, profile.avatar_url
  FROM public.messenger_conversation_pairs AS pair
  JOIN public.profiles AS profile
    ON profile.id = CASE
      WHEN pair.user_low = auth.uid() THEN pair.user_high
      ELSE pair.user_low
    END
  WHERE auth.uid() IN (pair.user_low, pair.user_high)
    AND NOT public.is_user_blocked(auth.uid(), profile.id)
  ORDER BY profile.username;
$function$;
REVOKE ALL ON FUNCTION public.list_messenger_story_contacts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_messenger_story_contacts() TO authenticated;

CREATE FUNCTION public.create_messenger_story(
  p_story_id uuid,
  p_media_path text,
  p_media_type text,
  p_caption text DEFAULT NULL,
  p_allowed_viewer_ids uuid[] DEFAULT ARRAY[]::uuid[]
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_story_id IS NULL
     OR p_media_type NOT IN ('image', 'video')
     OR p_caption IS NOT NULL AND char_length(p_caption) > 500
     OR p_media_path NOT LIKE caller_id::text || '/' || p_story_id::text || '/%'
     OR NOT EXISTS (
       SELECT 1 FROM storage.objects AS object
       WHERE object.bucket_id = 'messenger-stories'
         AND object.name = p_media_path
         AND (
           (p_media_type = 'image' AND object.metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp'))
           OR (p_media_type = 'video' AND object.metadata->>'mimetype' IN ('video/mp4', 'video/webm'))
         )
     ) THEN
    RAISE EXCEPTION 'Story media or metadata is invalid' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(cardinality(p_allowed_viewer_ids), 0) > 500 THEN
    RAISE EXCEPTION 'Too many story viewers' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM unnest(COALESCE(p_allowed_viewer_ids, ARRAY[]::uuid[])) AS selected(viewer_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.messenger_conversation_pairs AS pair
      WHERE auth.uid() IN (pair.user_low, pair.user_high)
        AND selected.viewer_id = CASE
          WHEN pair.user_low = auth.uid() THEN pair.user_high
          ELSE pair.user_low
        END
    )
      OR public.is_user_blocked(auth.uid(), selected.viewer_id)
  ) THEN
    RAISE EXCEPTION 'Every selected viewer must have a previous conversation with the owner' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.messenger_stories (id, owner_id, media_path, media_type, caption)
  VALUES (p_story_id, caller_id, p_media_path, p_media_type, NULLIF(btrim(p_caption), ''));

  INSERT INTO public.messenger_story_audience (story_id, viewer_id, allowed)
  SELECT p_story_id, contact.user_id, contact.user_id = ANY(COALESCE(p_allowed_viewer_ids, ARRAY[]::uuid[]))
  FROM (
    SELECT DISTINCT CASE WHEN pair.user_low = caller_id THEN pair.user_high ELSE pair.user_low END AS user_id
    FROM public.messenger_conversation_pairs AS pair
    WHERE caller_id IN (pair.user_low, pair.user_high)
  ) AS contact;
  RETURN p_story_id;
END;
$function$;
REVOKE ALL ON FUNCTION public.create_messenger_story(uuid, text, text, text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_messenger_story(uuid, text, text, text, uuid[]) TO authenticated;

CREATE FUNCTION public.set_messenger_story_audience(p_story_id uuid, p_viewer_id uuid, p_allowed boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
BEGIN
  IF caller_id IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.messenger_stories AS story
    WHERE story.id = p_story_id AND story.owner_id = caller_id AND story.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'Story is unavailable' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.messenger_conversation_pairs AS pair
    WHERE caller_id IN (pair.user_low, pair.user_high)
      AND p_viewer_id = CASE WHEN pair.user_low = caller_id THEN pair.user_high ELSE pair.user_low END
  ) OR public.is_user_blocked(caller_id, p_viewer_id) THEN
    RAISE EXCEPTION 'A previous conversation is required for story eligibility' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.messenger_story_audience (story_id, viewer_id, allowed, updated_at)
  VALUES (p_story_id, p_viewer_id, COALESCE(p_allowed, false), now())
  ON CONFLICT (story_id, viewer_id) DO UPDATE
    SET allowed = EXCLUDED.allowed, updated_at = now();
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.set_messenger_story_audience(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_messenger_story_audience(uuid, uuid, boolean) TO authenticated;

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'messenger-media', 'messenger-media', false, 5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']::text[]
);
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'messenger-stories', 'messenger-stories', false, 20971520,
  ARRAY['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm']::text[]
);

CREATE POLICY messenger_media_select_group_members
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'messenger-media'
  AND (storage.foldername(name))[1] = 'groups'
  AND public.is_messenger_group_member(((storage.foldername(name))[2])::uuid)
);
CREATE POLICY messenger_media_insert_group_admins
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'messenger-media'
  AND (storage.foldername(name))[1] = 'groups'
  AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp')
  AND public.my_messenger_group_role(((storage.foldername(name))[2])::uuid) IN ('owner', 'admin')
);
CREATE POLICY messenger_media_delete_group_admins
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'messenger-media'
  AND (storage.foldername(name))[1] = 'groups'
  AND public.my_messenger_group_role(((storage.foldername(name))[2])::uuid) IN ('owner', 'admin')
);
CREATE POLICY messenger_media_isolation_select
ON storage.objects AS RESTRICTIVE FOR SELECT TO PUBLIC
USING (
  bucket_id <> 'messenger-media'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = 'groups'
    AND public.is_messenger_group_member(((storage.foldername(name))[2])::uuid)
  )
);
CREATE POLICY messenger_media_isolation_insert
ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC
WITH CHECK (
  bucket_id <> 'messenger-media'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = 'groups'
    AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp')
    AND public.my_messenger_group_role(((storage.foldername(name))[2])::uuid) IN ('owner', 'admin')
  )
);
CREATE POLICY messenger_media_isolation_update
ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC
USING (bucket_id <> 'messenger-media')
WITH CHECK (bucket_id <> 'messenger-media');
CREATE POLICY messenger_media_isolation_delete
ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC
USING (
  bucket_id <> 'messenger-media'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = 'groups'
    AND public.my_messenger_group_role(((storage.foldername(name))[2])::uuid) IN ('owner', 'admin')
  )
);

CREATE POLICY messenger_stories_media_select
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'messenger-stories'
  AND EXISTS (
    SELECT 1 FROM public.messenger_stories AS story
    WHERE story.media_path = storage.objects.name
      AND NOT public.is_user_blocked((SELECT auth.uid()), story.owner_id)
      AND (
        story.owner_id = (SELECT auth.uid())
        OR public.is_messenger_story_viewer(story.id)
      )
  )
);
CREATE POLICY messenger_stories_media_insert_owner
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'messenger-stories'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
  AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
);
CREATE POLICY messenger_stories_media_delete_owner
ON storage.objects FOR DELETE TO authenticated
USING (
  bucket_id = 'messenger-stories'
  AND (storage.foldername(name))[1] = (SELECT auth.uid())::text
);
CREATE POLICY messenger_stories_media_isolation_select
ON storage.objects AS RESTRICTIVE FOR SELECT TO PUBLIC
USING (
  bucket_id <> 'messenger-stories'
  OR (
    auth.uid() IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.messenger_stories AS story
      WHERE story.media_path = storage.objects.name
        AND NOT public.is_user_blocked(auth.uid(), story.owner_id)
        AND (
          story.owner_id = auth.uid()
            OR public.is_messenger_story_viewer(story.id)
        )
    )
  )
);
CREATE POLICY messenger_stories_media_isolation_insert
ON storage.objects AS RESTRICTIVE FOR INSERT TO PUBLIC
WITH CHECK (
  bucket_id <> 'messenger-stories'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
    AND metadata->>'mimetype' IN ('image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/webm')
  )
);
CREATE POLICY messenger_stories_media_isolation_update
ON storage.objects AS RESTRICTIVE FOR UPDATE TO PUBLIC
USING (bucket_id <> 'messenger-stories')
WITH CHECK (bucket_id <> 'messenger-stories');
CREATE POLICY messenger_stories_media_isolation_delete
ON storage.objects AS RESTRICTIVE FOR DELETE TO PUBLIC
USING (
  bucket_id <> 'messenger-stories'
  OR (
    auth.uid() IS NOT NULL
    AND (storage.foldername(name))[1] = auth.uid()::text
  )
);

ALTER TABLE public.jokal_ai_daily_usage
  ADD COLUMN messenger_requests integer NOT NULL DEFAULT 0 CHECK (messenger_requests >= 0);

CREATE OR REPLACE FUNCTION public.consume_jokal_ai_quota(p_mode text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_allowed boolean;
  v_today date := (now() AT TIME ZONE 'utc')::date;
BEGIN
  IF v_user_id IS NULL OR p_mode IS NULL
     OR p_mode NOT IN ('signal', 'image', 'speech', 'messenger') THEN
    RETURN false;
  END IF;

  IF p_mode = 'signal' THEN
    INSERT INTO public.jokal_ai_daily_usage AS usage (user_id, usage_date, chat_requests, image_requests, speech_requests, messenger_requests)
    VALUES (v_user_id, v_today, 1, 0, 0, 0)
    ON CONFLICT (user_id, usage_date) DO UPDATE SET chat_requests = usage.chat_requests + 1
      WHERE usage.chat_requests < 20
    RETURNING true INTO v_allowed;
  ELSIF p_mode = 'speech' THEN
    INSERT INTO public.jokal_ai_daily_usage AS usage (user_id, usage_date, chat_requests, image_requests, speech_requests, messenger_requests)
    VALUES (v_user_id, v_today, 0, 0, 1, 0)
    ON CONFLICT (user_id, usage_date) DO UPDATE SET speech_requests = usage.speech_requests + 1
      WHERE usage.speech_requests < 20
    RETURNING true INTO v_allowed;
  ELSIF p_mode = 'messenger' THEN
    INSERT INTO public.jokal_ai_daily_usage AS usage (user_id, usage_date, chat_requests, image_requests, speech_requests, messenger_requests)
    VALUES (v_user_id, v_today, 0, 0, 0, 1)
    ON CONFLICT (user_id, usage_date) DO UPDATE SET messenger_requests = usage.messenger_requests + 1
      WHERE usage.messenger_requests < 20
    RETURNING true INTO v_allowed;
  ELSE
    INSERT INTO public.jokal_ai_daily_usage AS usage (user_id, usage_date, chat_requests, image_requests, speech_requests, messenger_requests)
    VALUES (v_user_id, v_today, 0, 1, 0, 0)
    ON CONFLICT (user_id, usage_date) DO UPDATE SET image_requests = usage.image_requests + 1
      WHERE usage.image_requests < 5
    RETURNING true INTO v_allowed;
  END IF;
  RETURN COALESCE(v_allowed, false);
END;
$function$;
REVOKE ALL ON FUNCTION public.consume_jokal_ai_quota(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_jokal_ai_quota(text) TO authenticated;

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
  parsed_room_id uuid;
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
    RETURN caller_id IN (user_a, user_b) AND NOT public.is_user_blocked(user_a, user_b);
  END IF;
  IF target_topic LIKE 'chat-%' THEN
    topic_parts := regexp_match(target_topic,
      '^chat-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})-[0-9]+$');
    IF topic_parts IS NULL THEN RETURN false; END IF;
    user_a := topic_parts[1]::uuid;
    user_b := topic_parts[2]::uuid;
    RETURN caller_id IN (user_a, user_b) AND NOT public.is_user_blocked(user_a, user_b);
  END IF;
  IF target_topic LIKE 'messenger-group:%' THEN
    BEGIN
      parsed_room_id := substring(target_topic FROM 17)::uuid;
    EXCEPTION WHEN invalid_text_representation THEN
      RETURN false;
    END;
    RETURN public.is_messenger_group_member(parsed_room_id);
  END IF;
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
    parsed_room_id := topic_parts[1]::uuid;
    target_user_id := topic_parts[2]::uuid;
    RETURN public.is_room_member(parsed_room_id)
      AND NOT public.is_user_blocked(caller_id, target_user_id)
      AND (
        EXISTS (SELECT 1 FROM public.rooms AS room WHERE room.id = parsed_room_id AND room.created_by = target_user_id)
        OR EXISTS (SELECT 1 FROM public.room_members AS room_member WHERE room_member.room_id = parsed_room_id AND room_member.user_id = target_user_id)
      );
  ELSIF target_topic LIKE 'room-status-%' THEN
    room_text := substring(target_topic FROM 13);
  ELSIF target_topic LIKE 'room:%' THEN
    room_text := substring(target_topic FROM 6);
  ELSE
    RETURN false;
  END IF;
  BEGIN
    parsed_room_id := room_text::uuid;
  EXCEPTION WHEN invalid_text_representation THEN
    RETURN false;
  END;
  RETURN public.is_room_member(parsed_room_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.can_access_deep_signal_realtime_topic(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_access_deep_signal_realtime_topic(text) TO authenticated;

DO $realtime$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messenger_group_messages;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messenger_group_notifications;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messenger_group_members;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
    BEGIN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.messenger_calls;
    EXCEPTION WHEN duplicate_object THEN NULL;
    END;
  END IF;
END;
$realtime$;

NOTIFY pgrst, 'reload schema';
COMMIT;
