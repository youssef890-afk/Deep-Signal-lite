-- Keep user-deleted content recoverable for 14 days before storage cleanup.
ALTER TABLE public.posts
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.stories
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.messenger_stories
  ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS deletion_requested_at timestamptz,
  ADD COLUMN IF NOT EXISTS deletion_scheduled_for timestamptz,
  ADD COLUMN IF NOT EXISTS account_deleted_at timestamptz;

CREATE INDEX IF NOT EXISTS posts_deleted_at_idx
  ON public.posts (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS stories_deleted_at_idx
  ON public.stories (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS messenger_stories_deleted_at_idx
  ON public.messenger_stories (deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS profiles_deletion_scheduled_for_idx
  ON public.profiles (deletion_scheduled_for) WHERE deletion_scheduled_for IS NOT NULL;

DROP POLICY IF EXISTS posts_retention_visibility ON public.posts;
CREATE POLICY posts_retention_visibility ON public.posts
AS RESTRICTIVE FOR SELECT TO authenticated
USING (deleted_at IS NULL);

DROP POLICY IF EXISTS stories_retention_visibility ON public.stories;
CREATE POLICY stories_retention_visibility ON public.stories
AS RESTRICTIVE FOR SELECT TO authenticated
USING (deleted_at IS NULL);

DROP POLICY IF EXISTS messenger_stories_retention_visibility ON public.messenger_stories;
CREATE POLICY messenger_stories_retention_visibility ON public.messenger_stories
AS RESTRICTIVE FOR SELECT TO authenticated
USING (deleted_at IS NULL);

CREATE OR REPLACE FUNCTION public.is_messenger_story_viewer(target_story_id uuid)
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
      AND story.deleted_at IS NULL
      AND story.expires_at > now()
      AND audience.viewer_id = auth.uid()
      AND audience.allowed
      AND NOT public.is_user_blocked(auth.uid(), story.owner_id)
  );
$function$;

CREATE OR REPLACE FUNCTION public.is_messenger_story_owner(target_story_id uuid)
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
      AND story.deleted_at IS NULL
      AND story.expires_at > now()
  );
$function$;

CREATE OR REPLACE FUNCTION public.soft_delete_my_post(p_post_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  affected integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  UPDATE public.posts
  SET deleted_at = now()
  WHERE id = p_post_id AND user_id = auth.uid() AND deleted_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN RAISE EXCEPTION 'Post not found or unavailable' USING ERRCODE = 'P0002'; END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.soft_delete_my_post(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_my_post(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.soft_delete_my_story(p_story_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  affected integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  UPDATE public.stories
  SET deleted_at = now()
  WHERE id = p_story_id AND user_id = auth.uid() AND deleted_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN RAISE EXCEPTION 'Story not found or unavailable' USING ERRCODE = 'P0002'; END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.soft_delete_my_story(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_my_story(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.soft_delete_my_messenger_story(p_story_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  affected integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  UPDATE public.messenger_stories
  SET deleted_at = now()
  WHERE id = p_story_id AND owner_id = auth.uid() AND deleted_at IS NULL;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN RAISE EXCEPTION 'Story not found or unavailable' USING ERRCODE = 'P0002'; END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.soft_delete_my_messenger_story(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_my_messenger_story(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_my_trash()
RETURNS TABLE (
  id uuid,
  item_type text,
  caption text,
  deleted_at timestamptz,
  expires_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT post.id, 'post'::text, post.caption, post.deleted_at, post.deleted_at + interval '14 days'
  FROM public.posts AS post
  WHERE post.user_id = auth.uid()
    AND post.deleted_at > now() - interval '14 days'
  UNION ALL
  SELECT story.id, 'story'::text, story.caption, story.deleted_at, story.deleted_at + interval '14 days'
  FROM public.stories AS story
  WHERE story.user_id = auth.uid()
    AND story.deleted_at > now() - interval '14 days'
    AND story.expires_at > now()
  UNION ALL
  SELECT story.id, 'messenger_story'::text, story.caption, story.deleted_at, story.deleted_at + interval '14 days'
  FROM public.messenger_stories AS story
  WHERE story.owner_id = auth.uid()
    AND story.deleted_at > now() - interval '14 days'
    AND story.expires_at > now()
  ORDER BY deleted_at DESC;
$function$;
REVOKE ALL ON FUNCTION public.get_my_trash() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_trash() TO authenticated;

CREATE OR REPLACE FUNCTION public.restore_my_content(p_item_type text, p_item_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  affected integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  IF p_item_type = 'post' THEN
    UPDATE public.posts SET deleted_at = NULL
    WHERE id = p_item_id AND user_id = auth.uid()
      AND deleted_at > now() - interval '14 days';
  ELSIF p_item_type = 'story' THEN
    UPDATE public.stories SET deleted_at = NULL
    WHERE id = p_item_id AND user_id = auth.uid()
      AND deleted_at > now() - interval '14 days'
      AND expires_at > now();
  ELSIF p_item_type = 'messenger_story' THEN
    UPDATE public.messenger_stories SET deleted_at = NULL
    WHERE id = p_item_id AND owner_id = auth.uid()
      AND deleted_at > now() - interval '14 days'
      AND expires_at > now();
  ELSE
    RAISE EXCEPTION 'Unsupported content type' USING ERRCODE = '22023';
  END IF;
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN RAISE EXCEPTION 'Content is unavailable for restoration' USING ERRCODE = 'P0002'; END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.restore_my_content(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.restore_my_content(text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.request_account_deletion()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  scheduled_for timestamptz;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  UPDATE public.profiles
  SET deletion_requested_at = COALESCE(deletion_requested_at, now()),
      deletion_scheduled_for = COALESCE(deletion_scheduled_for, now() + interval '14 days')
  WHERE id = auth.uid()
    AND account_deleted_at IS NULL
  RETURNING deletion_scheduled_for INTO scheduled_for;
  IF scheduled_for IS NULL THEN RAISE EXCEPTION 'Account deletion is unavailable' USING ERRCODE = '55000'; END IF;
  RETURN jsonb_build_object('requested_at', now(), 'delete_at', scheduled_for, 'can_cancel', true);
END;
$function$;
REVOKE ALL ON FUNCTION public.request_account_deletion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_account_deletion() TO authenticated;

CREATE OR REPLACE FUNCTION public.get_account_deletion_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT CASE
    WHEN profile.deletion_requested_at IS NULL THEN '{}'::jsonb
    ELSE jsonb_build_object(
      'requested_at', profile.deletion_requested_at,
      'delete_at', profile.deletion_scheduled_for,
      'can_cancel',
        profile.deletion_requested_at <= now() - interval '1 day'
        AND profile.deletion_scheduled_for > now()
    )
  END
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.get_account_deletion_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_account_deletion_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.cancel_account_deletion()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  affected integer;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501'; END IF;
  UPDATE public.profiles
  SET deletion_requested_at = NULL,
      deletion_scheduled_for = NULL
  WHERE id = auth.uid()
    AND account_deleted_at IS NULL
    AND deletion_requested_at <= now() - interval '1 day'
    AND deletion_scheduled_for > now();
  GET DIAGNOSTICS affected = ROW_COUNT;
  IF affected = 0 THEN RAISE EXCEPTION 'Account deletion can no longer be cancelled' USING ERRCODE = '55000'; END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.cancel_account_deletion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_account_deletion() TO authenticated;
