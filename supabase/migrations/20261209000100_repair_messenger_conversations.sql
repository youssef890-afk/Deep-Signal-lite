BEGIN;

ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS messages_select_participants ON public.messages;
DROP POLICY IF EXISTS messages_select_participants_unblocked ON public.messages;
CREATE POLICY messages_select_participants_unblocked
ON public.messages FOR SELECT TO authenticated
USING (
  (sender_id = (SELECT auth.uid()) OR receiver_id = (SELECT auth.uid()))
  AND NOT public.is_user_blocked(sender_id, receiver_id)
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
        AND NOT EXISTS (
          SELECT 1
          FROM public.messenger_message_reads AS read_state
          WHERE read_state.message_id = unread.id
            AND read_state.reader_id = caller_id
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

NOTIFY pgrst, 'reload schema';

COMMIT;
