import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeMessages } from '../src/lib/messageOrdering.ts';
import { buildRecoveryUsername } from '../src/lib/profileRecovery.ts';
import { getAdultSignupIssue } from '../src/lib/ageEligibility.ts';

test('profile recovery usernames are normalized and scoped to the authenticated user id', () => {
  const userId = '6ebd083a-5f2c-48ac-a89e-1f3b9c54a771';
  assert.equal(buildRecoveryUsername('Nabil-D', userId), 'nabild_9c54a771');
  assert.equal(buildRecoveryUsername('x', userId), 'user_9c54a771');
  assert.match(buildRecoveryUsername('a'.repeat(40), userId), /^[a-z0-9_]{3,30}$/);
});

test('18+ signup check handles missing, invalid, underage, and exact birthday boundaries', () => {
  const today = new Date(2026, 10, 24, 12);
  assert.equal(getAdultSignupIssue('', today), 'required');
  assert.equal(getAdultSignupIssue('2026-02-30', today), 'invalid');
  assert.equal(getAdultSignupIssue('2008-11-25', today), 'underage');
  assert.equal(getAdultSignupIssue('2008-11-24', today), null);
});

test('18+ signup cutoff handles leap day anniversaries safely', () => {
  const leapDay = new Date(2024, 1, 29, 12);
  assert.equal(getAdultSignupIssue('2006-02-28', leapDay), null);
  assert.equal(getAdultSignupIssue('2006-03-01', leapDay), 'underage');
});

test('message pages and Realtime events merge once in chronological order', () => {
  const first = { id: 'b', created_at: '2026-01-01T10:00:00.000Z', content: 'first' };
  const second = { id: 'c', created_at: '2026-01-01T10:00:00.000Z', content: 'second' };
  const last = { id: 'd', created_at: '2026-01-01T10:01:00.000Z', content: 'last' };

  assert.deepEqual(mergeMessages([last], [second, first], [second]), [first, second, last]);
});
