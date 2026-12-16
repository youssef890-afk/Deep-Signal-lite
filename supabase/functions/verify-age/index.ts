import { createClient } from 'npm:@supabase/supabase-js@2';

const requiredOrigins = [
  'capacitor://localhost',
  'http://localhost',
  'https://deep-signal3o.vercel.app',
];

function corsHeaders(request: Request) {
  const origin = request.headers.get('origin') ?? '';
  const configured = (Deno.env.get('ALLOWED_ORIGINS') ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const allowedOrigins = new Set([...requiredOrigins, ...configured]);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info, x-supabase-api-version',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  if (allowedOrigins.has(origin)) headers['Access-Control-Allow-Origin'] = origin;
  return headers;
}

function response(body: unknown, headers: Record<string, string>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

function getAgeBand(value: unknown): 'adult' | 'minor' | 'underage' | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split('-').map(Number);
  const birth = new Date(Date.UTC(year, month - 1, day));
  if (
    birth.getUTCFullYear() !== year
    || birth.getUTCMonth() !== month - 1
    || birth.getUTCDate() !== day
    || birth > new Date()
  ) return null;

  const today = new Date();
  let age = today.getUTCFullYear() - year;
  if (today.getUTCMonth() < month - 1 || (today.getUTCMonth() === month - 1 && today.getUTCDate() < day)) age -= 1;
  if (age < 13) return 'underage';
  return age < 18 ? 'minor' : 'adult';
}

Deno.serve(async (request) => {
  const headers = corsHeaders(request);
  const origin = request.headers.get('origin');
  if (origin !== null && !headers['Access-Control-Allow-Origin']) return response({ error: 'Origin not allowed' }, headers, 403);
  if (request.method === 'OPTIONS') return new Response('ok', { headers });
  if (request.method !== 'POST') return response({ error: 'Method not allowed' }, headers, 405);

  const authorization = request.headers.get('Authorization');
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!authorization) return response({ error: 'Authentication required.' }, headers, 401);
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error('Age verification is missing required Supabase configuration.');
    return response({ error: 'Age verification is not configured.' }, headers, 500);
  }

  try {
    const userClient = createClient(supabaseUrl, anonKey, {
      global: { headers: { Authorization: authorization } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: { user }, error: authError } = await userClient.auth.getUser();
    if (authError || !user) return response({ error: 'Authentication required.' }, headers, 401);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return response({ error: 'Request body must be valid JSON.' }, headers, 400);
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      return response({ error: 'Enter a valid birth date.' }, headers, 400);
    }
    const ageBand = getAgeBand((body as { birth_date?: unknown }).birth_date);
    if (!ageBand) return response({ error: 'Enter a valid birth date.' }, headers, 400);

    const admin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    if (ageBand === 'underage') {
      const { error: updateError } = await admin.from('profiles')
        .update({ age_blocked: true })
        .eq('id', user.id);
      if (updateError) throw updateError;
      return response({ verified: false, blocked: true }, headers, 403);
    }

    const { data: profile, error: profileLoadError } = await admin.from('profiles')
      .select('age_band')
      .eq('id', user.id)
      .single();
    if (profileLoadError) throw profileLoadError;

    const assignedBand = ageBand === 'adult' && profile.age_band === 'adult'
      ? 'adult'
      : 'minor';
    const { error: profileError } = await admin.from('profiles')
      .update({ age_band: assignedBand, age_blocked: false })
      .eq('id', user.id);
    if (profileError) throw profileError;

    const { error: metadataError } = await admin.auth.admin.updateUserById(user.id, {
      app_metadata: { age_band: assignedBand },
    });
    if (metadataError) throw metadataError;
    return response({ verified: true, age_band: assignedBand, blocked: false }, headers);
  } catch (error) {
    console.error('Age verification request failed:', error);
    return response({ error: 'Age verification could not be completed.' }, headers, 500);
  }
});
