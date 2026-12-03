import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyJokalPersistenceError } from '../src/lib/jokal/persistenceErrors.ts';

test('reports the missing conversation schema separately from media storage', () => {
  const error = {
    code: 'PGRST205',
    message: "Could not find the table 'public.jokal_conversations' in the schema cache",
  };

  assert.equal(classifyJokalPersistenceError(error), 'conversation-schema');
});

test('classifies a missing messages table as an unavailable conversation schema', () => {
  assert.equal(classifyJokalPersistenceError({
    code: '42P01',
    message: 'relation public.jokal_messages does not exist',
  }), 'conversation-schema');
});

test('classifies only Jokal media relation errors as media storage failures', () => {
  assert.equal(classifyJokalPersistenceError({
    code: 'PGRST205',
    message: "Could not find the table 'public.jokal_message_media' in the schema cache",
  }), 'media-schema');
});

test('does not reinterpret permission or unrelated missing-table errors as Jokal schema failures', () => {
  assert.equal(classifyJokalPersistenceError({
    code: 'PGRST205',
    message: "Could not find the table 'public.notifications' in the schema cache",
  }), 'other');
  assert.equal(classifyJokalPersistenceError({
    code: '42501',
    message: 'permission denied for table jokal_conversations',
  }), 'other');
});
