-- Deep-Signal Lite: retain a trusted host heartbeat and restrict stale-room
-- cleanup to a server maintenance identity. Draft only; never applied here.

BEGIN;

DO $preflight$
BEGIN
  IF to_regclass('public.rooms') IS NULL THEN
    RAISE EXCEPTION 'Preflight failed: public.rooms is missing';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name IN ('host_last_seen_at', 'host_last_seen')
      AND data_type IN ('timestamp with time zone', 'timestamp without time zone')
      AND is_generated = 'NEVER'
  ) THEN
    RAISE EXCEPTION 'Preflight failed: no compatible host heartbeat timestamp column exists';
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name IN ('host_last_seen_at', 'host_last_seen')
      AND (data_type NOT IN ('timestamp with time zone', 'timestamp without time zone')
           OR is_generated <> 'NEVER')
  ) THEN
    RAISE EXCEPTION 'Preflight failed: a host heartbeat column has an incompatible type or is generated';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    RAISE EXCEPTION 'Preflight failed: Supabase service_role is unavailable';
  END IF;
  IF to_regprocedure('public.host_heartbeat(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Preflight failed: room-scoped host_heartbeat already exists; inspect before replacement';
  END IF;
  IF to_regprocedure('public.host_heartbeat()') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_proc
       WHERE oid = to_regprocedure('public.host_heartbeat()')::oid
         AND prorettype = 'boolean'::regtype
     ) THEN
    RAISE EXCEPTION 'Preflight failed: existing host_heartbeat return type differs';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_proc AS routine
    JOIN pg_namespace AS namespace ON namespace.oid = routine.pronamespace
    WHERE namespace.nspname = 'public'
      AND routine.proname = 'close_stale_rooms'
      AND routine.oid NOT IN (
        COALESCE(to_regprocedure('public.close_stale_rooms()')::oid, 0),
        COALESCE(to_regprocedure('public.close_stale_rooms(interval)')::oid, 0)
      )
  ) THEN
    RAISE EXCEPTION 'Preflight failed: an unrecognized close_stale_rooms overload exists';
  END IF;
  IF to_regprocedure('public.close_stale_rooms(interval)') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM pg_proc AS routine
       JOIN pg_namespace AS namespace ON namespace.oid = routine.pronamespace
       WHERE namespace.nspname = 'public'
         AND routine.oid = to_regprocedure('public.close_stale_rooms(interval)')::oid
         AND COALESCE(routine.proargnames[1], '') = 'grace'
     ) THEN
    RAISE EXCEPTION 'Preflight failed: interval cleanup argument name differs; inspect before replacement';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.host_heartbeat()
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  -- Do not allow an old client to refresh every owned room from any page.
  RETURN false;
END;
$function$;

CREATE FUNCTION public.host_heartbeat(p_room_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  caller_id uuid := auth.uid();
  heartbeat_assignments text[] := ARRAY[]::text[];
  affected_rows integer;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_room_id IS NULL THEN
    RAISE EXCEPTION 'Room id is required' USING ERRCODE = '22004';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms' AND column_name = 'host_last_seen_at'
  ) THEN
    heartbeat_assignments := array_append(heartbeat_assignments, 'host_last_seen_at = now()');
  END IF;
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms' AND column_name = 'host_last_seen'
  ) THEN
    heartbeat_assignments := array_append(heartbeat_assignments, 'host_last_seen = now()');
  END IF;
  IF cardinality(heartbeat_assignments) = 0 THEN
    RAISE EXCEPTION 'No compatible host heartbeat timestamp exists';
  END IF;

  EXECUTE 'UPDATE public.rooms SET '
    || array_to_string(heartbeat_assignments, ', ')
    || ' WHERE id = $1 AND created_by = $2 AND is_active'
  USING p_room_id, caller_id;
  GET DIAGNOSTICS affected_rows = ROW_COUNT;
  RETURN affected_rows > 0;
END;
$function$;

CREATE OR REPLACE FUNCTION public.close_stale_rooms()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
DECLARE
  heartbeat_expression text;
  closed_count integer;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Maintenance authorization required' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'host_last_seen_at'
  ) AND EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'host_last_seen'
  ) THEN
    heartbeat_expression :=
      'GREATEST(COALESCE(room.host_last_seen_at::timestamptz, ''-infinity''::timestamptz), '
      || 'COALESCE(room.host_last_seen::timestamptz, ''-infinity''::timestamptz))';
  ELSIF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'rooms'
      AND column_name = 'host_last_seen_at'
  ) THEN
    heartbeat_expression :=
      'COALESCE(room.host_last_seen_at::timestamptz, ''-infinity''::timestamptz)';
  ELSE
    heartbeat_expression :=
      'COALESCE(room.host_last_seen::timestamptz, ''-infinity''::timestamptz)';
  END IF;

  EXECUTE 'UPDATE public.rooms AS room '
    || 'SET is_active = false WHERE room.is_active '
    || 'AND ' || heartbeat_expression || ' < now() - interval ''75 seconds''';
  GET DIAGNOSTICS closed_count = ROW_COUNT;
  RETURN closed_count;
END;
$function$;

REVOKE ALL ON FUNCTION public.host_heartbeat() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.host_heartbeat() FROM authenticated, service_role;
REVOKE ALL ON FUNCTION public.host_heartbeat(uuid) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.host_heartbeat(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.close_stale_rooms() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_stale_rooms() TO service_role;

-- A previous local draft exposed an interval overload with a default value.
-- Keep the signature for explicit trusted callers, remove its default so it
-- cannot collide with the zero-argument RPC, and ignore the supplied interval.
CREATE OR REPLACE FUNCTION public.close_stale_rooms(grace interval)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
SET row_security = off
AS $function$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Maintenance authorization required' USING ERRCODE = '42501';
  END IF;
  PERFORM public.close_stale_rooms();
END;
$function$;

REVOKE ALL ON FUNCTION public.close_stale_rooms(interval) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.close_stale_rooms(interval) TO service_role;

COMMIT;
