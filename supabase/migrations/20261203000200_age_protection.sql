-- Isolate minors from adults and require a verified age band before social access.
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS age_band text,
  ADD COLUMN IF NOT EXISTS age_blocked boolean NOT NULL DEFAULT false;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_age_band_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_age_band_check
  CHECK (age_band IS NULL OR age_band IN ('minor', 'adult'));

CREATE OR REPLACE FUNCTION public.enforce_signup_age_metadata()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  birth_date date;
  age_years integer;
  computed_band text;
BEGIN
  BEGIN
    birth_date := (NEW.raw_user_meta_data ->> 'birth_date')::date;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'A valid birth date is required';
  END;

  IF birth_date IS NULL OR birth_date > CURRENT_DATE THEN
    RAISE EXCEPTION 'A valid birth date is required';
  END IF;

  age_years := date_part('year', age(CURRENT_DATE, birth_date));
  IF age_years < 13 THEN
    RAISE EXCEPTION 'You must be at least 13 years old to create an account';
  END IF;

  computed_band := CASE WHEN age_years < 18 THEN 'minor' ELSE 'adult' END;
  NEW.raw_app_meta_data := COALESCE(NEW.raw_app_meta_data, '{}'::jsonb)
    || jsonb_build_object('age_band', computed_band);
  NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb) - 'birth_date';
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_signup_age_metadata() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_signup_age_metadata ON auth.users;
CREATE TRIGGER enforce_signup_age_metadata
BEFORE INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.enforce_signup_age_metadata();

CREATE OR REPLACE FUNCTION public.sync_profile_age_band()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  UPDATE public.profiles
  SET age_band = CASE
    WHEN NEW.raw_app_meta_data ->> 'age_band' IN ('minor', 'adult')
      THEN NEW.raw_app_meta_data ->> 'age_band'
    ELSE NULL
  END
  WHERE id = NEW.id;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.sync_profile_age_band() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS sync_profile_age_band ON auth.users;
CREATE TRIGGER sync_profile_age_band
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.sync_profile_age_band();

CREATE OR REPLACE FUNCTION public.get_my_age_status()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT jsonb_build_object(
    'verified', COALESCE(profile.age_band IN ('minor', 'adult') AND NOT profile.age_blocked, false),
    'age_band', profile.age_band,
    'blocked', COALESCE(profile.age_blocked, false)
  )
  FROM public.profiles AS profile
  WHERE profile.id = auth.uid();
$function$;
REVOKE ALL ON FUNCTION public.get_my_age_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_age_status() TO authenticated;

CREATE OR REPLACE FUNCTION public.age_users_compatible(left_user_id uuid, right_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT left_user_id IS NOT NULL
    AND right_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles AS left_profile
      JOIN public.profiles AS right_profile ON right_profile.id = right_user_id
      WHERE left_profile.id = left_user_id
        AND left_profile.age_band IN ('minor', 'adult')
        AND left_profile.age_band = right_profile.age_band
        AND NOT left_profile.age_blocked
        AND NOT right_profile.age_blocked
    );
$function$;
REVOKE ALL ON FUNCTION public.age_users_compatible(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.age_users_compatible(uuid, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_age_compatible_with(target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
  SELECT auth.uid() = target_user_id
    OR public.age_users_compatible(auth.uid(), target_user_id);
$function$;
REVOKE ALL ON FUNCTION public.is_age_compatible_with(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_age_compatible_with(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.enforce_message_age_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.age_users_compatible(NEW.sender_id, NEW.receiver_id) THEN
    RAISE EXCEPTION 'Messaging is unavailable for this age group' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_message_age_compatibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_message_age_compatibility ON public.messages;
CREATE TRIGGER enforce_message_age_compatibility
BEFORE INSERT ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.enforce_message_age_compatibility();

CREATE OR REPLACE FUNCTION public.enforce_room_member_age_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  room_owner uuid;
BEGIN
  SELECT created_by INTO room_owner FROM public.rooms WHERE id = NEW.room_id;
  IF room_owner IS NULL OR NOT public.age_users_compatible(NEW.user_id, room_owner)
     OR EXISTS (
       SELECT 1
       FROM public.room_members AS member
       WHERE member.room_id = NEW.room_id
         AND member.user_id <> NEW.user_id
         AND NOT public.age_users_compatible(NEW.user_id, member.user_id)
     ) THEN
    RAISE EXCEPTION 'This room is unavailable for your age group' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_room_member_age_compatibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_room_member_age_compatibility ON public.room_members;
CREATE TRIGGER enforce_room_member_age_compatibility
BEFORE INSERT OR UPDATE OF room_id, user_id ON public.room_members
FOR EACH ROW EXECUTE FUNCTION public.enforce_room_member_age_compatibility();

CREATE OR REPLACE FUNCTION public.enforce_messenger_group_age_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM public.messenger_group_members AS member
    WHERE member.group_id = NEW.group_id
      AND member.user_id <> NEW.user_id
      AND NOT public.age_users_compatible(NEW.user_id, member.user_id)
  ) THEN
    RAISE EXCEPTION 'This group is unavailable for your age group' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_messenger_group_age_compatibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_messenger_group_age_compatibility ON public.messenger_group_members;
CREATE TRIGGER enforce_messenger_group_age_compatibility
BEFORE INSERT OR UPDATE OF group_id, user_id ON public.messenger_group_members
FOR EACH ROW EXECUTE FUNCTION public.enforce_messenger_group_age_compatibility();

CREATE OR REPLACE FUNCTION public.enforce_call_age_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.age_users_compatible(NEW.caller_id, NEW.recipient_id) THEN
    RAISE EXCEPTION 'Calling is unavailable for this age group' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_call_age_compatibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_call_age_compatibility ON public.messenger_calls;
CREATE TRIGGER enforce_call_age_compatibility
BEFORE INSERT ON public.messenger_calls
FOR EACH ROW EXECUTE FUNCTION public.enforce_call_age_compatibility();

DROP POLICY IF EXISTS profiles_age_isolation ON public.profiles;
CREATE POLICY profiles_age_isolation ON public.profiles
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(id));

DROP POLICY IF EXISTS posts_age_isolation ON public.posts;
CREATE POLICY posts_age_isolation ON public.posts
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(user_id));

DROP POLICY IF EXISTS stories_age_isolation ON public.stories;
CREATE POLICY stories_age_isolation ON public.stories
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(user_id));

DROP POLICY IF EXISTS messenger_stories_age_isolation ON public.messenger_stories;
CREATE POLICY messenger_stories_age_isolation ON public.messenger_stories
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(owner_id));

DROP POLICY IF EXISTS messenger_story_audience_age_isolation ON public.messenger_story_audience;
CREATE POLICY messenger_story_audience_age_isolation ON public.messenger_story_audience
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_age_compatible_with(viewer_id)
  AND EXISTS (
    SELECT 1
    FROM public.messenger_stories AS story
    WHERE story.id = messenger_story_audience.story_id
      AND public.is_age_compatible_with(story.owner_id)
  )
);

DROP POLICY IF EXISTS messages_age_isolation ON public.messages;
CREATE POLICY messages_age_isolation ON public.messages
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.age_users_compatible(sender_id, receiver_id)
  AND public.is_age_compatible_with(sender_id)
  AND public.is_age_compatible_with(receiver_id)
);

CREATE OR REPLACE FUNCTION public.enforce_follow_age_compatibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT public.age_users_compatible(NEW.follower_id, NEW.following_id) THEN
    RAISE EXCEPTION 'This profile is unavailable for your age group' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_follow_age_compatibility() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS enforce_follow_age_compatibility ON public.follows;
CREATE TRIGGER enforce_follow_age_compatibility
BEFORE INSERT OR UPDATE OF follower_id, following_id ON public.follows
FOR EACH ROW EXECUTE FUNCTION public.enforce_follow_age_compatibility();

DROP POLICY IF EXISTS follows_age_isolation ON public.follows;
CREATE POLICY follows_age_isolation ON public.follows
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_age_compatible_with(follower_id)
  AND public.is_age_compatible_with(following_id)
);

DROP POLICY IF EXISTS rooms_age_isolation ON public.rooms;
CREATE POLICY rooms_age_isolation ON public.rooms
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(created_by));

DROP POLICY IF EXISTS room_members_age_isolation ON public.room_members;
CREATE POLICY room_members_age_isolation ON public.room_members
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(user_id));

DROP POLICY IF EXISTS messenger_groups_age_isolation ON public.messenger_groups;
CREATE POLICY messenger_groups_age_isolation ON public.messenger_groups
AS RESTRICTIVE FOR SELECT TO authenticated
USING (public.is_age_compatible_with(created_by));

DROP POLICY IF EXISTS messenger_group_messages_age_isolation ON public.messenger_group_messages;
CREATE POLICY messenger_group_messages_age_isolation ON public.messenger_group_messages
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_age_compatible_with(sender_id)
  AND NOT EXISTS (
    SELECT 1
    FROM public.messenger_group_members AS member
    WHERE member.group_id = messenger_group_messages.group_id
      AND NOT public.is_age_compatible_with(member.user_id)
  )
);

DROP POLICY IF EXISTS messenger_group_members_age_isolation ON public.messenger_group_members;
CREATE POLICY messenger_group_members_age_isolation ON public.messenger_group_members
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_age_compatible_with(user_id)
  AND NOT EXISTS (
    SELECT 1
    FROM public.messenger_group_members AS member
    WHERE member.group_id = messenger_group_members.group_id
      AND NOT public.is_age_compatible_with(member.user_id)
  )
);

DROP POLICY IF EXISTS messenger_calls_age_isolation ON public.messenger_calls;
CREATE POLICY messenger_calls_age_isolation ON public.messenger_calls
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  public.is_age_compatible_with(caller_id)
  AND public.is_age_compatible_with(recipient_id)
);

UPDATE storage.buckets
SET public = false
WHERE id IN ('avatars', 'posts', 'stories', 'messenger-stories');

DROP POLICY IF EXISTS private_media_age_isolation ON storage.objects;
CREATE POLICY private_media_age_isolation ON storage.objects
AS RESTRICTIVE FOR SELECT TO authenticated
USING (
  bucket_id NOT IN ('avatars', 'posts', 'stories', 'messenger-stories')
  OR (
    CASE
      WHEN (storage.foldername(name))[1] ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN public.is_age_compatible_with(((storage.foldername(name))[1])::uuid)
      ELSE false
    END
  )
);

DROP POLICY IF EXISTS private_media_age_insert ON storage.objects;
CREATE POLICY private_media_age_insert ON storage.objects
AS RESTRICTIVE FOR INSERT TO authenticated
WITH CHECK (
  bucket_id NOT IN ('avatars', 'posts', 'stories', 'messenger-stories')
  OR (
    (storage.foldername(name))[1] = (SELECT auth.uid())::text
    AND public.get_my_age_status() ->> 'verified' = 'true'
  )
);
