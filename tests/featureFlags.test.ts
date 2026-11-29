import assert from 'node:assert/strict';
import test from 'node:test';
import { getAppFeatureFlags, isFeatureRouteEnabled } from '../src/lib/featureFlags.ts';

test('Lite includes Jokal AI and voice but keeps other Max features unavailable', () => {
  const expected = {
    games: false,
    lite: true,
    voiceRooms: true,
    jokalAI: true,
    avatarStudio: false,
    creatorTools: false,
    productivityTools: false,
    gameCreationStudio: false,
    aiVoiceGeneration: true,
    aiVideoGeneration: false,
    liteSettings: true,
  };
  assert.deepEqual(getAppFeatureFlags(undefined), expected);
  assert.deepEqual(getAppFeatureFlags('lite'), expected);
});

test('the Max flavor enables advanced features', () => {
  assert.deepEqual(getAppFeatureFlags('max'), {
    games: true,
    lite: false,
    voiceRooms: true,
    jokalAI: true,
    avatarStudio: true,
    creatorTools: true,
    productivityTools: false,
    gameCreationStudio: false,
    aiVoiceGeneration: true,
    aiVideoGeneration: false,
    liteSettings: true,
  });
});

test('Lite keeps Jokal available but denies other Max routes', () => {
  const lite = getAppFeatureFlags('lite');
  const max = getAppFeatureFlags('max');

  assert.equal(isFeatureRouteEnabled('/jokal', lite), true);
  assert.equal(isFeatureRouteEnabled('/jokal', max), true);
  for (const path of ['/avatar-studio', '/games', '/games/voice-card-clash']) {
    assert.equal(isFeatureRouteEnabled(path, lite), false, `${path} should be Max-only in Lite`);
    assert.equal(isFeatureRouteEnabled(path, max), true, `${path} should be available in Max`);
  }
});

test('shared social routes remain available in both flavors', () => {
  for (const flavor of ['lite', 'max']) {
    const features = getAppFeatureFlags(flavor);
    for (const path of ['/feed', '/chat', '/rooms', '/reels', '/settings']) {
      assert.equal(isFeatureRouteEnabled(path, features), true, `${path} should be shared`);
    }
  }
});

test('unsupported flavors fail instead of silently selecting a variant', () => {
  assert.throws(() => getAppFeatureFlags('maxx'), /Unsupported VITE_APP_FLAVOR/);
});
