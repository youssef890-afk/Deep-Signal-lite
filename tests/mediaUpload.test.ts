import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_POST_MEDIA_BYTES,
  MediaFileValidationError,
  getPostMediaUploadErrorMessage,
  preparePostMediaFile,
  retryPostStorageUpload,
} from '../src/lib/postMediaUpload.ts';

function mediaFile(name: string, type: string, bytes: number[]): File {
  return new File([Uint8Array.from(bytes)], name, { type, lastModified: 1 });
}

function ftyp(brand: string): number[] {
  return [0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, ...Array.from(brand).map((character) => character.charCodeAt(0)), 0, 0, 0, 0, 0, 0, 0, 0];
}

test('recognizes JPEG, PNG, WebP, HEIC, and HEIF signatures while preserving bytes', async () => {
  const cases = [
    { file: mediaFile('phone.data', 'application/octet-stream', [0xff, 0xd8, 0xff, 0xe0]), mime: 'image/jpeg', extension: '.jpg' },
    { file: mediaFile('photo.jpg', '', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), mime: 'image/png', extension: '.png' },
    { file: mediaFile('photo.bin', 'application/octet-stream', [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]), mime: 'image/webp', extension: '.webp' },
    { file: mediaFile('camera.heic', 'application/octet-stream', ftyp('heic')), mime: 'image/heic', extension: '.heic' },
    { file: mediaFile('camera.bin', '', ftyp('mif1')), mime: 'image/heif', extension: '.heif' },
  ];

  for (const { file, mime, extension } of cases) {
    const prepared = await preparePostMediaFile(file, 'image', { maxBytes: null });
    assert.equal(prepared.type, mime);
    assert.ok(prepared.name.endsWith(extension));
    assert.deepEqual(new Uint8Array(await prepared.arrayBuffer()), new Uint8Array(await file.arrayBuffer()));
  }
});

test('recognizes MP4 and MOV ftyp brands without changing their bytes', async () => {
  const mp4 = mediaFile('clip.unknown', 'application/octet-stream', ftyp('isom'));
  const mov = mediaFile('clip.mp4', '', ftyp('qt  '));

  const preparedMp4 = await preparePostMediaFile(mp4, 'video');
  const preparedMov = await preparePostMediaFile(mov, 'video');
  assert.equal(preparedMp4.type, 'video/mp4');
  assert.equal(preparedMp4.name, 'clip.mp4');
  assert.equal(preparedMov.type, 'video/quicktime');
  assert.equal(preparedMov.name, 'clip.mov');
  assert.deepEqual(new Uint8Array(await preparedMov.arrayBuffer()), new Uint8Array(await mov.arrayBuffer()));
});

test('rejects empty, corrupt, mismatched, and over-limit media before upload', async () => {
  await assert.rejects(
    preparePostMediaFile(new File([], 'empty.jpg', { type: 'image/jpeg' }), 'image'),
    MediaFileValidationError,
  );
  await assert.rejects(
    preparePostMediaFile(mediaFile('broken.jpg', 'image/jpeg', [1, 2, 3, 4]), 'image'),
    /تعذر التعرّف/,
  );
  await assert.rejects(
    preparePostMediaFile(mediaFile('video.mp4', 'video/mp4', [0xff, 0xd8, 0xff]), 'video'),
    /لا يطابق/,
  );
  await assert.rejects(
    preparePostMediaFile(
      new File([
        Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]),
        new Uint8Array(MAX_POST_MEDIA_BYTES),
      ], 'large.jpg', { type: 'image/jpeg' }),
      'image',
    ),
    /25 MiB/,
  );
  assert.equal(MAX_POST_MEDIA_BYTES, 25 * 1024 * 1024);
});

test('retries transient storage/network failures once and stops on permanent storage errors', async () => {
  let attempts = 0;
  let retries = 0;
  const result = await retryPostStorageUpload(
    async () => {
      attempts += 1;
      if (attempts === 1) throw new TypeError('Network unavailable');
      return 'uploaded';
    },
    () => { retries += 1; },
    async () => {},
  );
  assert.equal(result, 'uploaded');
  assert.equal(attempts, 2);
  assert.equal(retries, 1);

  attempts = 0;
  await assert.rejects(
    retryPostStorageUpload(async () => {
      attempts += 1;
      throw Object.assign(new Error('Permission denied'), { statusCode: '403' });
    }, () => { retries += 1; }, async () => {}),
    /Permission denied/,
  );
  assert.equal(attempts, 1);
});

test('retries a transient Supabase Storage response and describes storage failures safely', async () => {
  let attempts = 0;
  const result = await retryPostStorageUpload(
    async () => {
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('Temporary service failure'), { statusCode: '503' });
      return 'uploaded';
    },
    () => {},
    async () => {},
  );
  assert.equal(result, 'uploaded');
  assert.equal(attempts, 2);
  assert.match(getPostMediaUploadErrorMessage(Object.assign(new Error('Too large'), { statusCode: '413' })), /أكبر من الحد/);
  assert.match(getPostMediaUploadErrorMessage(new TypeError('Failed to fetch')), /انقطع الاتصال/);
});
