type SupabasePersistenceError = {
  code?: unknown;
  message?: unknown;
  details?: unknown;
};

export type JokalPersistenceErrorKind = 'conversation-schema' | 'media-schema' | 'other';

const MISSING_RELATION_CODES = new Set(['PGRST205', '42P01']);

function isMissingRelation(error: unknown, relation: string) {
  if (!isSupabasePersistenceError(error)) return false;

  if (typeof error.code !== 'string' || !MISSING_RELATION_CODES.has(error.code)) {
    return false;
  }

  return [error.message, error.details]
    .some((value) => typeof value === 'string' && value.includes(relation));
}

function isSupabasePersistenceError(error: unknown): error is SupabasePersistenceError {
  return typeof error === 'object' && error !== null;
}

export function classifyJokalPersistenceError(error: unknown): JokalPersistenceErrorKind {
  if (isMissingRelation(error, 'jokal_conversations') || isMissingRelation(error, 'jokal_messages')) {
    return 'conversation-schema';
  }
  if (isMissingRelation(error, 'jokal_message_media')) return 'media-schema';
  return 'other';
}
