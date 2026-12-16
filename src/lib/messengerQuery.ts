export type MessengerLoadState<T> =
  | { status: 'loading' }
  | { status: 'success'; rows: T[] }
  | { status: 'error'; error: unknown };

export interface SafeMessengerErrorDiagnostics {
  code: string | null;
  status: number | null;
  typeMismatch?: {
    returnedType: string;
    expectedType: string;
    column: number;
  };
}

type MessengerQueryResponse<T> = {
  data: T[] | null;
  error: unknown | null;
};

type MessengerInsertResponse<T> = {
  data: T | null;
  error: unknown | null;
};

export async function loadMessengerRows<T>(
  query: () => PromiseLike<MessengerQueryResponse<T>>,
  onState?: (state: MessengerLoadState<T>) => void,
): Promise<Exclude<MessengerLoadState<T>, { status: 'loading' }>> {
  onState?.({ status: 'loading' });

  let result: Exclude<MessengerLoadState<T>, { status: 'loading' }>;
  try {
    const { data, error } = await query();
    result = error
      ? { status: 'error', error }
      : Array.isArray(data)
        ? { status: 'success', rows: data }
        : { status: 'error', error: new Error('Messenger query returned no row set') };
  } catch (error) {
    result = { status: 'error', error };
  }

  onState?.(result);
  return result;
}

export async function insertMessengerRow<TPayload, TResult>(
  payload: TPayload,
  insert: (payload: TPayload) => PromiseLike<MessengerInsertResponse<TResult>>,
): Promise<TResult> {
  const { data, error } = await insert(payload);
  if (error) throw error;
  if (data == null) throw new Error('Messenger insert returned no saved row');
  return data;
}

export function getSafeMessengerErrorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;

  const record = error as { code?: unknown; status?: unknown; name?: unknown };
  if (typeof record.code === 'string' && /^[A-Z0-9]{5,8}$/.test(record.code)) {
    return record.code;
  }
  if (typeof record.status === 'number' && Number.isInteger(record.status) && record.status >= 100 && record.status <= 599) {
    return `HTTP_${record.status}`;
  }
  if (record.name === 'AbortError') return 'REQUEST_TIMEOUT';
  if (record.name === 'TypeError') return 'NETWORK_ERROR';
  return null;
}

export function getSafeMessengerErrorDiagnostics(error: unknown): SafeMessengerErrorDiagnostics {
  const code = getSafeMessengerErrorCode(error);
  const record = typeof error === 'object' && error !== null
    ? error as { status?: unknown; details?: unknown }
    : null;
  const status = typeof record?.status === 'number'
    && Number.isInteger(record.status)
    && record.status >= 100
    && record.status <= 599
    ? record.status
    : null;
  const diagnostics: SafeMessengerErrorDiagnostics = { code, status };

  if (code !== '42804' || typeof record?.details !== 'string') return diagnostics;
  const safeType = '(?:smallint|integer|bigint|numeric|real|double precision|boolean|text|character varying|character|uuid|date|timestamp without time zone|timestamp with time zone|jsonb|json|bytea)';
  const mismatch = record.details.match(new RegExp(
    `^Returned type (${safeType}) does not match expected type (${safeType}) in column (\\d+)\\.$`,
    'i',
  ));
  if (!mismatch) return diagnostics;

  diagnostics.typeMismatch = {
    returnedType: mismatch[1].toLowerCase(),
    expectedType: mismatch[2].toLowerCase(),
    column: Number(mismatch[3]),
  };
  return diagnostics;
}

export function formatSafeMessengerError(error: unknown, fallback: string): string {
  const diagnostics = getSafeMessengerErrorDiagnostics(error);
  if (diagnostics.typeMismatch) {
    const { returnedType, expectedType, column } = diagnostics.typeMismatch;
    return `${fallback} [42804: ${returnedType} -> ${expectedType}, column ${column}]`;
  }
  return diagnostics.code ? `${fallback} [${diagnostics.code}]` : fallback;
}
