BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.messages') IS NULL
     OR to_regclass('public.profiles') IS NULL
     OR to_regclass('public.messenger_message_reads') IS NULL
     OR to_regprocedure('public.is_user_blocked(uuid,uuid)') IS NULL
     OR to_regprocedure('public.age_users_compatible(uuid,uuid)') IS NULL
     OR to_regprocedure('public.is_age_compatible_with(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: apply the existing Messenger and age-protection migrations first';
  END IF;
END;
$preflight$;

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
      CASE
        WHEN message.sender_id::uuid = caller_id THEN message.receiver_id::uuid
        ELSE message.sender_id::uuid
      END AS other_id,
      message.id::uuid AS id,
      message.sender_id::uuid AS sender_id,
      message.receiver_id::uuid AS receiver_id,
      message.content::text AS content,
      message.created_at::timestamptz AS created_at,
      message.read_at::timestamptz AS read_at,
      message.message_type::text AS message_type,
      message.audio_url::text AS audio_url,
      message.audio_duration_ms::integer AS audio_duration_ms
    FROM public.messages AS message
    WHERE (message.sender_id::uuid = caller_id OR message.receiver_id::uuid = caller_id)
      AND NOT public.is_user_blocked(message.sender_id::uuid, message.receiver_id::uuid)
      AND public.age_users_compatible(message.sender_id::uuid, message.receiver_id::uuid)
      AND public.is_age_compatible_with(message.sender_id::uuid)
      AND public.is_age_compatible_with(message.receiver_id::uuid)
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
    profile.id::uuid,
    profile.username::text,
    profile.full_name::text,
    profile.avatar_url::text,
    profile.created_at::timestamptz,
    page.id::uuid,
    page.sender_id::uuid,
    page.receiver_id::uuid,
    page.content::text,
    page.created_at::timestamptz,
    page.read_at::timestamptz,
    page.message_type::text,
    page.audio_url::text,
    page.audio_duration_ms::integer,
    (
      SELECT count(*)::bigint
      FROM public.messages AS unread
      WHERE unread.sender_id::uuid = page.other_id
        AND unread.receiver_id::uuid = caller_id
        AND NOT EXISTS (
          SELECT 1
          FROM public.messenger_message_reads AS read_state
          WHERE read_state.message_id::uuid = unread.id::uuid
            AND read_state.reader_id::uuid = caller_id
        )
        AND NOT public.is_user_blocked(unread.sender_id::uuid, unread.receiver_id::uuid)
        AND public.age_users_compatible(unread.sender_id::uuid, unread.receiver_id::uuid)
        AND public.is_age_compatible_with(unread.sender_id::uuid)
        AND public.is_age_compatible_with(unread.receiver_id::uuid)
    )::bigint
  FROM page
  JOIN public.profiles AS profile ON profile.id::uuid = page.other_id
  ORDER BY page.created_at DESC, page.id DESC;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_conversations(integer, timestamptz, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
