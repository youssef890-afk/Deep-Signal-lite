# Send push notification

This Edge Function sends Firebase Cloud Messaging HTTP v1 notifications to all
registered devices belonging to the recipient of a verified direct message.

## Required Edge Function secrets

Configure these names in Supabase Edge Function secrets:

- `FIREBASE_PROJECT_ID`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`
- `ALLOWED_ORIGINS` must include the web app origins that invoke this function.

Supabase also provides `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY` to deployed Edge Functions. Do not put Firebase
credentials or the service-role key in the frontend.

Deploy with:

```sh
supabase functions deploy send-push-notification
```

## Request

The authenticated sender invokes the function with:

```json
{
  "user_id": "recipient UUID",
  "title": "Deep Signal",
  "body": "Message preview",
  "message_id": "inserted message UUID"
}
```

The function verifies that the message exists, is addressed to `user_id`, and
was sent by the authenticated caller. The body must match the stored text
message preview or be `Voice message` for an audio message. The service-role
authorization path is intended only for the database trigger below.

## Optional database trigger

Enable the `pg_net` and Vault extensions first. Store the project URL and the
Supabase service-role key in Vault as secrets named `project_url` and
`service_role_key`; do not paste secret values into SQL or migrations.

Choose **either** this trigger or the frontend invocation. Enabling both sends
duplicate notifications for each message.

```sql
CREATE OR REPLACE FUNCTION public.notify_message_receiver_push()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, vault, net
AS $$
DECLARE
  project_url text;
  service_role_key text;
  notification_body text;
BEGIN
  SELECT decrypted_secret
    INTO project_url
    FROM vault.decrypted_secrets
    WHERE name = 'project_url'
    LIMIT 1;

  SELECT decrypted_secret
    INTO service_role_key
    FROM vault.decrypted_secrets
    WHERE name = 'service_role_key'
    LIMIT 1;

  IF project_url IS NULL OR service_role_key IS NULL THEN
    RAISE WARNING 'Push notification Vault secrets are not configured';
    RETURN NEW;
  END IF;

  notification_body := CASE
    WHEN NEW.message_type = 'audio' THEN 'Voice message'
    ELSE left(
      btrim(regexp_replace(coalesce(NEW.content, ''), '[[:cntrl:]]', ' ', 'g')),
      160
    )
  END;

  IF notification_body = '' THEN
    RETURN NEW;
  END IF;

  BEGIN
    PERFORM net.http_post(
      url := rtrim(project_url, '/') || '/functions/v1/send-push-notification',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || service_role_key,
        'apikey', service_role_key
      ),
      body := jsonb_build_object(
        'user_id', NEW.receiver_id,
        'title', 'Deep Signal',
        'body', notification_body,
        'message_id', NEW.id
      )
    );
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'Unable to queue push notification for message %', NEW.id;
  END;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS messages_send_push_notification ON public.messages;
CREATE TRIGGER messages_send_push_notification
  AFTER INSERT ON public.messages
  FOR EACH ROW
  EXECUTE FUNCTION public.notify_message_receiver_push();
```

The Edge Function can only deliver to tokens already stored in `user_devices`.
Android token registration still requires the real Firebase-generated
`android/app/google-services.json` for `com.deep_signal.lite` and a frontend
build with `VITE_ENABLE_PUSH_NOTIFICATIONS=true`.
