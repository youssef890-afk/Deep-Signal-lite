-- Deep-Signal Lite: persist genuine social activity notifications.
-- Draft migration. Review target schema and test in staging before applying.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.notifications already exists and requires an explicit schema review';
  END IF;
  IF to_regclass('public.follows') IS NULL
     OR to_regclass('public.likes') IS NULL
     OR to_regclass('public.comments') IS NULL
     OR to_regclass('public.posts') IS NULL
     OR to_regclass('public.profile_views') IS NULL
     OR to_regclass('public.profiles') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: required social activity tables are missing';
  END IF;
  IF to_regprocedure('public.is_user_blocked(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: the symmetric block-check function is missing';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.profiles', 'username', 'SELECT') THEN
    RAISE EXCEPTION 'Preflight failed: authenticated users cannot read public actor usernames';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE NOT tgisinternal
      AND tgname IN (
        'notifications_from_follows', 'notifications_from_likes',
        'notifications_from_comments', 'notifications_from_profile_views'
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: a notification trigger name is already in use';
  END IF;
END;
$preflight$;

CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('follow', 'like', 'comment', 'profile_view')),
  source_id uuid NOT NULL,
  post_id uuid REFERENCES public.posts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  CONSTRAINT notifications_event_unique UNIQUE (recipient_id, kind, source_id)
);

CREATE INDEX notifications_recipient_created_idx
  ON public.notifications (recipient_id, created_at DESC, id DESC);
CREATE INDEX notifications_recipient_unread_idx
  ON public.notifications (recipient_id, created_at DESC)
  WHERE read_at IS NULL;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.notifications FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.notifications TO authenticated;
GRANT UPDATE (read_at) ON TABLE public.notifications TO authenticated;

CREATE POLICY notifications_select_recipient
ON public.notifications FOR SELECT TO authenticated
USING (
  recipient_id = (SELECT auth.uid())
  AND (actor_id IS NULL OR NOT public.is_user_blocked(actor_id, recipient_id))
);

CREATE POLICY notifications_update_read_recipient
ON public.notifications FOR UPDATE TO authenticated
USING (
  recipient_id = (SELECT auth.uid())
  AND (actor_id IS NULL OR NOT public.is_user_blocked(actor_id, recipient_id))
)
WITH CHECK (
  recipient_id = (SELECT auth.uid())
  AND read_at IS NOT NULL
  AND (actor_id IS NULL OR NOT public.is_user_blocked(actor_id, recipient_id))
);

CREATE FUNCTION public.capture_social_notification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  notification_kind text;
  notification_actor uuid;
  notification_recipient uuid;
  notification_source uuid;
  notification_post uuid;
BEGIN
  IF TG_TABLE_NAME = 'follows' THEN
    notification_kind := 'follow';
    notification_actor := NEW.follower_id;
    notification_recipient := NEW.following_id;
    notification_source := NEW.id;
  ELSIF TG_TABLE_NAME = 'likes' THEN
    notification_kind := 'like';
    notification_actor := NEW.user_id;
    notification_source := NEW.id;
    notification_post := NEW.post_id;
    SELECT post.user_id INTO notification_recipient
    FROM public.posts AS post
    WHERE post.id = NEW.post_id;
  ELSIF TG_TABLE_NAME = 'comments' THEN
    notification_kind := 'comment';
    notification_actor := NEW.user_id;
    notification_source := NEW.id;
    notification_post := NEW.post_id;
    SELECT post.user_id INTO notification_recipient
    FROM public.posts AS post
    WHERE post.id = NEW.post_id;
  ELSIF TG_TABLE_NAME = 'profile_views' THEN
    notification_kind := 'profile_view';
    notification_actor := NEW.viewer_id;
    notification_recipient := NEW.profile_id;
    notification_source := NEW.id;
  ELSE
    RETURN NEW;
  END IF;

  IF notification_actor IS NULL OR notification_recipient IS NULL
     OR notification_source IS NULL
     OR notification_actor = notification_recipient
     OR public.is_user_blocked(notification_actor, notification_recipient) THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.notifications (
    recipient_id, actor_id, kind, source_id, post_id, created_at
  ) VALUES (
    notification_recipient,
    notification_actor,
    notification_kind,
    notification_source,
    notification_post,
    COALESCE(NEW.created_at, now())
  )
  ON CONFLICT ON CONSTRAINT notifications_event_unique DO NOTHING;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.capture_social_notification() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER notifications_from_follows
AFTER INSERT ON public.follows
FOR EACH ROW EXECUTE FUNCTION public.capture_social_notification();

CREATE TRIGGER notifications_from_likes
AFTER INSERT ON public.likes
FOR EACH ROW EXECUTE FUNCTION public.capture_social_notification();

CREATE TRIGGER notifications_from_comments
AFTER INSERT ON public.comments
FOR EACH ROW EXECUTE FUNCTION public.capture_social_notification();

CREATE TRIGGER notifications_from_profile_views
AFTER INSERT ON public.profile_views
FOR EACH ROW EXECUTE FUNCTION public.capture_social_notification();

COMMIT;
