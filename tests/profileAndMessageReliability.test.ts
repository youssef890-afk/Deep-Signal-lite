import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { mergeMessages } from '../src/lib/messageOrdering.ts';
import { getProtectedNavigationElements, mobileNavigationRoutes } from '../src/lib/messengerNavigation.ts';
import { getNativeBackAction } from '../src/lib/nativeBackNavigation.ts';
import {
  formatSafeMessengerError,
  getSafeMessengerErrorDiagnostics,
  insertMessengerRow,
  loadMessengerRows,
} from '../src/lib/messengerQuery.ts';
import { buildRecoveryUsername } from '../src/lib/profileRecovery.ts';
import { getMaximumBirthDate, getSignupAgeBand, getSignupAgeIssue } from '../src/lib/ageEligibility.ts';
import { getProfileAvatarValidationError } from '../src/lib/profileAvatarValidation.ts';

test('profile recovery usernames are normalized and scoped to the authenticated user id', () => {
  const userId = '6ebd083a-5f2c-48ac-a89e-1f3b9c54a771';
  assert.equal(buildRecoveryUsername('Nabil-D', userId), 'nabild_9c54a771');
  assert.equal(buildRecoveryUsername('x', userId), 'user_9c54a771');
  assert.match(buildRecoveryUsername('a'.repeat(40), userId), /^[a-z0-9_]{3,30}$/);
});

test('signup age check requires 13 with exact birthday boundaries', () => {
  const today = new Date(2026, 10, 24, 12);
  assert.equal(getSignupAgeIssue('', today), 'required');
  assert.equal(getSignupAgeIssue('2026-02-30', today), 'invalid');
  assert.equal(getSignupAgeIssue('2013-11-25', today), 'underage');
  assert.equal(getSignupAgeIssue('2008-11-24', today), null);
  assert.equal(getSignupAgeIssue('2013-11-24', today), null);
  assert.equal(getSignupAgeBand('2013-11-24', today), 'minor');
  assert.equal(getSignupAgeBand('2008-11-24', today), 'adult');
  assert.equal(getSignupAgeBand('2008-11-25', today), 'minor');
  assert.equal(getMaximumBirthDate(today), '2013-11-24');
});

test('signup age boundary handles leap day anniversaries safely', () => {
  const leapDay = new Date(2024, 1, 29, 12);
  assert.equal(getSignupAgeBand('2011-02-28', leapDay), 'minor');
  assert.equal(getSignupAgeBand('2011-03-01', leapDay), 'underage');
});

test('local age policy allows 13+ while preventing the age RPC from promoting accounts', () => {
  const migration = readFileSync(
    new URL('../supabase/migrations/20261214000100_set_minimum_age_13_and_preserve_age_groups.sql', import.meta.url),
    'utf8',
  );
  const edgeFunction = readFileSync(
    new URL('../supabase/functions/verify-age/index.ts', import.meta.url),
    'utf8',
  );

  assert.match(migration, /age_years < 13/);
  assert.match(migration, /CASE WHEN age_years < 18 THEN 'minor' ELSE 'adult' END/);
  assert.match(migration, /IF age_years < 18 OR current_band IS DISTINCT FROM 'adult' THEN\s+current_band := 'minor';/);
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.verify_my_age\(date\) TO authenticated;/);
  assert.match(edgeFunction, /if \(age < 13\) return 'underage';/);
  assert.match(edgeFunction, /ageBand === 'adult' && profile\.age_band === 'adult'/);
  assert.match(edgeFunction, /age_band: assignedBand/);
});

test('Android app data is excluded from automatic backup', () => {
  const manifest = readFileSync(
    new URL('../android/app/src/main/AndroidManifest.xml', import.meta.url),
    'utf8',
  );
  assert.match(manifest, /android:allowBackup="false"/);
  assert.doesNotMatch(manifest, /android:allowBackup="true"/);
});

test('avatar validation accepts supported image formats and rejects unsupported or oversized files', () => {
  assert.equal(getProfileAvatarValidationError({ type: 'image/gif', size: 1024 }), null);
  assert.equal(getProfileAvatarValidationError({ type: 'image/svg+xml', size: 1024 }), 'اختر صورة بصيغة JPEG أو PNG أو WebP أو GIF.');
  assert.equal(getProfileAvatarValidationError({ type: 'image/png', size: 10 * 1024 * 1024 + 1 }), 'يجب ألا يتجاوز حجم الصورة 10 ميغابايت.');
});

test('message pages and Realtime events merge once in chronological order', () => {
  const first = { id: 'b', created_at: '2026-01-01T10:00:00.000Z', content: 'first' };
  const second = { id: 'c', created_at: '2026-01-01T10:00:00.000Z', content: 'second' };
  const last = { id: 'd', created_at: '2026-01-01T10:01:00.000Z', content: 'last' };

  assert.deepEqual(mergeMessages([last], [second, first], [second]), [first, second, last]);
});

test('Messenger routes render exactly one Messenger nav shell while other routes use main navigation', () => {
  for (const pathname of ['/chat', '/chat/partner-id', '/messenger', '/messenger/calls', '/messenger/groups/group-id']) {
    assert.deepEqual(getProtectedNavigationElements(pathname), ['messenger-nav'], pathname);
  }
  for (const pathname of ['/feed', '/profile', '/search', '/rooms']) {
    assert.deepEqual(getProtectedNavigationElements(pathname), ['navbar', 'mobile-nav'], pathname);
  }
});

test('the global mobile bottom navigation keeps Home and other routes but has no Messenger item', () => {
  assert.deepEqual(Object.values(mobileNavigationRoutes), ['/feed', '/reels', '/rooms', '/search', '/jokal']);
  const mobileNavSource = readFileSync(new URL('../src/components/MobileNav.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(mobileNavSource, /MessageCircle|MessagesSquare|aria-label="الرسائل"/);
  assert.doesNotMatch(mobileNavSource, /<Plus|إنشاء منشور/);
  assert.match(mobileNavSource, /aria-label="الرئيسية"/);
  assert.match(mobileNavSource, /navigate\(mobileNavigationRoutes\.ai\)/);
  assert.match(mobileNavSource, /Sparkles/);
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(appSource, /appFeatures\.jokalAI && <Route path="\/jokal"/);
  const feedSource = readFileSync(new URL('../src/pages/FeedPage.tsx', import.meta.url), 'utf8');
  assert.match(feedSource, /إنشاء منشور/);
  assert.match(feedSource, /onClick=\{\(\) => setComposerOpen\(true\)\}/);
});

test('Android back dismisses modal first and never navigates past the app entry route', () => {
  const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.equal(getNativeBackAction('/jokal', true, 4), 'dismiss-modal');
  assert.equal(getNativeBackAction('/jokal', false, 2), 'navigate-back');
  assert.equal(getNativeBackAction('/jokal', false, 0), 'navigate-feed');
  assert.equal(getNativeBackAction('/feed', false, 0), 'exit');
  assert.equal(getNativeBackAction('/login', false, 0), 'exit');
  assert.match(appSource, /dismissTopmostModal\(\)/);
  assert.match(appSource, /topmostDialog\.querySelector/);
  const composerSource = readFileSync(new URL('../src/components/CreatePostModal.tsx', import.meta.url), 'utf8');
  assert.match(composerSource, /التخلص من المسودة/);
});

test('conversation and message queries expose loading then successful rows', async () => {
  const states: string[] = [];
  const rows = [{ id: 'conversation-1' }];
  const result = await loadMessengerRows(
    async () => ({ data: rows, error: null }),
    (state) => states.push(state.status),
  );

  assert.deepEqual(states, ['loading', 'success']);
  assert.deepEqual(result, { status: 'success', rows });
});

test('opening a conversation returns real message rows in chronological order', async () => {
  const older = { id: 'm1', created_at: '2026-12-11T12:00:00.000Z', sender_id: 'user-a' };
  const newer = { id: 'm2', created_at: '2026-12-11T12:01:00.000Z', sender_id: 'user-b' };
  const result = await loadMessengerRows(async () => ({ data: [newer, older], error: null }));

  assert.equal(result.status, 'success');
  if (result.status === 'success') {
    assert.deepEqual(mergeMessages([...result.rows].reverse()), [older, newer]);
  }
});

test('an empty conversation result is a successful empty state, not an error', async () => {
  const result = await loadMessengerRows(async () => ({ data: [], error: null }));
  assert.deepEqual(result, { status: 'success', rows: [] });
});

test('RPC errors stay errors and expose only a safe database error code', async () => {
  const states: string[] = [];
  const result = await loadMessengerRows(
    async () => ({ data: null, error: { code: 'PGRST202', details: 'private row content' } }),
    (state) => states.push(state.status),
  );

  assert.deepEqual(states, ['loading', 'error']);
  assert.equal(result.status, 'error');
  assert.equal(formatSafeMessengerError(
    result.status === 'error' ? result.error : null,
    'تعذر تحميل المحادثات',
  ), 'تعذر تحميل المحادثات [PGRST202]');
  assert.doesNotMatch(formatSafeMessengerError(
    result.status === 'error' ? result.error : null,
    'تعذر تحميل المحادثات',
  ), /private row content/);
});

test('rejected message requests become visible errors instead of false empty conversations', async () => {
  const result = await loadMessengerRows(async () => {
    throw new TypeError('network URL or payload must not be shown');
  });

  assert.equal(result.status, 'error');
  assert.equal(formatSafeMessengerError(
    result.status === 'error' ? result.error : null,
    'تعذر تحميل الرسائل',
  ), 'تعذر تحميل الرسائل [NETWORK_ERROR]');
});

test('the same conversation loader can retry a failed RPC and recover', async () => {
  let attempts = 0;
  const states: string[] = [];
  const query = () => loadMessengerRows(
    async () => {
      attempts += 1;
      return attempts === 1
        ? { data: null, error: { code: '42501' } }
        : { data: [{ id: 'conversation-1' }], error: null };
    },
    (state) => states.push(state.status),
  );

  const firstAttempt = await query();
  const retry = await query();

  assert.equal(firstAttempt.status, 'error');
  assert.deepEqual(retry, { status: 'success', rows: [{ id: 'conversation-1' }] });
  assert.equal(attempts, 2);
  assert.deepEqual(states, ['loading', 'error', 'loading', 'success']);
});

test('Messenger RPC migration casts each RETURN QUERY expression to its declared PostgreSQL type', () => {
  const migration = readFileSync(
    new URL('../supabase/migrations/20261212000100_fix_messenger_rpc_return_types.sql', import.meta.url),
    'utf8',
  );
  const returnTable = migration.match(/RETURNS TABLE\s*\(([\s\S]*?)\)\s*LANGUAGE plpgsql/i);
  const expectedColumns = [
    'partner_id uuid',
    'partner_username text',
    'partner_full_name text',
    'partner_avatar_url text',
    'partner_created_at timestamptz',
    'last_message_id uuid',
    'last_message_sender_id uuid',
    'last_message_receiver_id uuid',
    'last_message_content text',
    'last_message_created_at timestamptz',
    'last_message_read_at timestamptz',
    'last_message_type text',
    'last_message_audio_url text',
    'last_message_audio_duration_ms integer',
    'unread_count bigint',
  ];

  assert.deepEqual(
    returnTable?.[1].split(',').map((column) => column.trim().replace(/\s+/g, ' ')),
    expectedColumns,
  );
  for (const expression of [
    'message.sender_id::uuid',
    'message.receiver_id::uuid',
    'message.id::uuid',
    'message.content::text',
    'message.created_at::timestamptz',
    'message.read_at::timestamptz',
    'message.message_type::text',
    'message.audio_url::text',
    'message.audio_duration_ms::integer',
    'profile.id::uuid',
    'profile.username::text',
    'profile.full_name::text',
    'profile.avatar_url::text',
    'profile.created_at::timestamptz',
    'page.id::uuid',
    'page.sender_id::uuid',
    'page.receiver_id::uuid',
    'page.content::text',
    'page.created_at::timestamptz',
    'page.read_at::timestamptz',
    'page.message_type::text',
    'page.audio_url::text',
    'page.audio_duration_ms::integer',
    'count(*)::bigint',
  ]) {
    assert.ok(migration.includes(expression), `missing RPC cast: ${expression}`);
  }
  assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.list_my_conversations\(integer, timestamptz, uuid\) TO authenticated;/);
  for (const expression of [
    'public.age_users_compatible(message.sender_id::uuid, message.receiver_id::uuid)',
    'public.is_age_compatible_with(message.sender_id::uuid)',
    'public.is_age_compatible_with(message.receiver_id::uuid)',
    'public.age_users_compatible(unread.sender_id::uuid, unread.receiver_id::uuid)',
    'public.is_age_compatible_with(unread.sender_id::uuid)',
    'public.is_age_compatible_with(unread.receiver_id::uuid)',
  ]) {
    assert.ok(migration.includes(expression), `missing Messenger age-isolation predicate: ${expression}`);
  }
  assert.doesNotMatch(migration, /CREATE TABLE|ALTER TABLE|DROP TABLE|DELETE FROM/i);
});

test('message insertion returns only a server-confirmed saved row', async () => {
  const payload = { sender_id: 'sender-id', receiver_id: 'receiver-id', content: 'hello' };
  let insertedPayload: typeof payload | null = null;
  const savedRow = await insertMessengerRow(payload, async (row) => {
    insertedPayload = row;
    return { data: { ...row, id: 'database-row-id' }, error: null };
  });

  assert.deepEqual(insertedPayload, payload);
  assert.equal(savedRow.id, 'database-row-id');
  assert.equal(savedRow.receiver_id, 'receiver-id');
});

test('message insertion errors and missing RETURNING rows cannot be treated as saved', async () => {
  const databaseError = { code: '42501' };
  const payload = { sender_id: 'sender-id', receiver_id: 'receiver-id', content: 'hello' };

  await assert.rejects(
    insertMessengerRow(payload, async () => ({ data: null, error: databaseError })),
    (error) => error === databaseError,
  );
  await assert.rejects(
    insertMessengerRow(payload, async () => ({ data: null, error: null })),
    /no saved row/,
  );
});

test('42804 diagnostics reveal only PostgreSQL type names and the result column', () => {
  const error = {
    code: '42804',
    message: 'structure of query does not match function result type',
    details: 'Returned type timestamp without time zone does not match expected type timestamp with time zone in column 5.',
    hint: 'private value must not be surfaced',
  };
  const diagnostics = getSafeMessengerErrorDiagnostics(error);

  assert.deepEqual(diagnostics, {
    code: '42804',
    status: null,
    typeMismatch: {
      returnedType: 'timestamp without time zone',
      expectedType: 'timestamp with time zone',
      column: 5,
    },
  });
  assert.equal(
    formatSafeMessengerError(error, 'تعذر تحميل المحادثات'),
    'تعذر تحميل المحادثات [42804: timestamp without time zone -> timestamp with time zone, column 5]',
  );
  assert.doesNotMatch(formatSafeMessengerError(error, 'تعذر تحميل المحادثات'), /private value/);
});
