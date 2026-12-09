/**
 * @license
 * Copyright 2026 Google LLC.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import assert from 'node:assert/strict';
import {afterEach, describe, it} from 'node:test';
import {
  getTextToSpeechApiEndpoint,
  getVertexLocation,
  isSupportedLanguage,
  isSupportedMaxSyncOffset,
  isSupportedModel,
  isSupportedSpeakingRate,
  isSupportedVoice,
  isSupportedWordsPerMinute,
  isValidAnalysisPayload,
  isYoutubeUrl,
  MAX_UPLOAD_BYTES,
  normalizeVideoMimeType,
  parseOptionalNumber,
  resolveVideoMimeType,
  validateVideoUpload,
} from '../app/lib/validation';

function fakeFile(size: number, type: string, name = ''): File {
  return { size, type, name } as File;
}

describe('getVertexLocation', () => {
  const env = process.env as Record<string, string | undefined>;
  const originalRegion = env.REGION;

  afterEach(() => {
    if (originalRegion === undefined) {
      delete env.REGION;
    } else {
      env.REGION = originalRegion;
    }
  });

  it('defaults to global when unset or "undefined"', () => {
    delete env.REGION;
    assert.equal(getVertexLocation(), 'global');

    env.REGION = 'undefined';
    assert.equal(getVertexLocation(), 'global');
  });

  it('accepts global, us, and eu', () => {
    for (const region of ['global', 'us', 'eu']) {
      env.REGION = region;
      assert.equal(getVertexLocation(), region);
    }
  });

  it('rejects single-region and malformed locations', () => {
    for (const invalid of ['us-central1', 'europe-west4', 'us-east1', 'global/foo']) {
      env.REGION = invalid;
      assert.throws(() => getVertexLocation(), /global, us, or eu/);
    }
  });

  it('maps REGION to matching regional Cloud Text-to-Speech endpoints', () => {
    delete env.REGION;
    assert.equal(getTextToSpeechApiEndpoint(), undefined);

    env.REGION = 'global';
    assert.equal(getTextToSpeechApiEndpoint(), undefined);

    env.REGION = 'us';
    assert.equal(getTextToSpeechApiEndpoint(), 'us-texttospeech.googleapis.com');

    env.REGION = 'eu';
    assert.equal(getTextToSpeechApiEndpoint(), 'eu-texttospeech.googleapis.com');

    env.REGION = 'us-central1';
    assert.throws(() => getTextToSpeechApiEndpoint(), /global, us, or eu/);
  });
});

describe('validateVideoUpload and normalizeVideoMimeType', () => {
  it('caps upload size at 31 MiB to leave headroom under Cloud Run 32 MiB limit', () => {
    assert.equal(MAX_UPLOAD_BYTES, 31 * 1024 * 1024);
    assert.equal(validateVideoUpload(fakeFile(MAX_UPLOAD_BYTES, 'video/mp4')), null);
    assert.match(
      validateVideoUpload(fakeFile(MAX_UPLOAD_BYTES + 1, 'video/mp4')) ?? '',
      /31 MB/
    );
  });

  it('accepts documented Gemini video MIME types and normalizes aliases/parameters', () => {
    assert.equal(normalizeVideoMimeType('video/mp4'), 'video/mp4');
    assert.equal(normalizeVideoMimeType('VIDEO/MP4; codecs="avc1.42E01E"'), 'video/mp4');
    assert.equal(normalizeVideoMimeType('video/quicktime'), 'video/quicktime');
    assert.equal(normalizeVideoMimeType('video/mov'), 'video/mov');
    assert.equal(normalizeVideoMimeType('video/webm'), 'video/webm');
    assert.equal(normalizeVideoMimeType('video/mpeg'), 'video/mpeg');
    assert.equal(normalizeVideoMimeType('video/mpg'), 'video/mpg');
    assert.equal(normalizeVideoMimeType('video/mpegps'), 'video/mpegps');
    assert.equal(normalizeVideoMimeType('video/mpegs'), 'video/mpegs');
    assert.equal(normalizeVideoMimeType('video/x-flv'), 'video/x-flv');
    assert.equal(normalizeVideoMimeType('video/flv'), 'video/x-flv');
    assert.equal(normalizeVideoMimeType('video/wmv'), 'video/wmv');
    assert.equal(normalizeVideoMimeType('video/x-ms-wmv'), 'video/wmv');
    assert.equal(normalizeVideoMimeType('video/3gpp'), 'video/3gpp');
    for (const accepted of ['video/flv', 'video/mov', 'video/mpg']) {
      assert.equal(validateVideoUpload(fakeFile(1024, accepted)), null);
    }
  });

  it('rejects unsupported containers such as AVI, MKV, and Object prototype keys', () => {
    for (const unsupported of [
      'video/x-msvideo',
      'video/x-matroska',
      'video/ogg',
      'image/png',
      '',
      'constructor',
      'CONSTRUCTOR; codecs="x"',
      '__proto__',
      'toString',
      'valueOf',
      'hasOwnProperty',
    ]) {
      assert.equal(normalizeVideoMimeType(unsupported), null);
      assert.match(validateVideoUpload(fakeFile(1024, unsupported)) ?? '', /Unsupported video format/);
    }
  });

  it('falls back to filename extension when file.type is empty or application/octet-stream', () => {
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'clip.flv')), 'video/x-flv');
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'CLIP.WMV')), 'video/wmv');
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'mobile.3gp')), 'video/3gpp');
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'movie.mov')), 'video/quicktime');
    assert.equal(resolveVideoMimeType(fakeFile(1024, 'application/octet-stream', 'clip.mp4')), 'video/mp4');
    assert.equal(validateVideoUpload(fakeFile(1024, '', 'clip.flv')), null);
    assert.equal(validateVideoUpload(fakeFile(1024, 'application/octet-stream', 'clip.mp4')), null);

    // Unsupported extensions remain rejected even with empty/octet-stream MIME type.
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'clip.avi')), null);
    assert.equal(resolveVideoMimeType(fakeFile(1024, 'application/octet-stream', 'clip.mkv')), null);
    assert.equal(resolveVideoMimeType(fakeFile(1024, '', 'constructor')), null);

    // Explicit unsupported MIME types are NOT rescued by a .mp4 extension.
    assert.equal(resolveVideoMimeType(fakeFile(1024, 'video/x-msvideo', 'disguised.mp4')), null);
    assert.equal(resolveVideoMimeType(fakeFile(1024, 'image/png', 'photo.mp4')), null);
    assert.match(
      validateVideoUpload(fakeFile(1024, 'video/x-msvideo', 'disguised.mp4')) ?? '',
      /Unsupported video format/
    );
  });
});

describe('parseOptionalNumber', () => {
  it('returns undefined for null or blank strings', () => {
    assert.equal(parseOptionalNumber(null), undefined);
    assert.equal(parseOptionalNumber(''), undefined);
    assert.equal(parseOptionalNumber('   '), undefined);
  });

  it('parses valid numeric strings', () => {
    assert.equal(parseOptionalNumber('200'), 200);
    assert.equal(parseOptionalNumber(' 2.5 '), 2.5);
    assert.equal(parseOptionalNumber('0'), 0);
  });

  it('returns NaN for malformed non-numeric values so validators reject them', () => {
    for (const invalid of ['abc', 'NaN', 'Infinity', '-Infinity']) {
      const parsed = parseOptionalNumber(invalid);
      assert.ok(Number.isNaN(parsed));
      assert.equal(isSupportedWordsPerMinute(parsed ?? 200), false);
      assert.equal(isSupportedMaxSyncOffset(parsed ?? 2), false);
    }
    const fileEntry = fakeFile(10, 'text/plain');
    assert.ok(Number.isNaN(parseOptionalNumber(fileEntry)));
  });
});

describe('isValidAnalysisPayload', () => {
  it('accepts well-formed analysis payloads including empty scenes arrays', () => {
    assert.equal(
      isValidAnalysisPayload({
        scenes: [
          {
            start: 0,
            end: 3.5,
            description: 'A street scene.',
            visibleText: 'None',
            spokenText: 'None',
          },
        ],
        audio_track: { description: 'A quiet street.' },
      }),
      true
    );
    assert.equal(
      isValidAnalysisPayload({
        scenes: [],
        audio_track: { description: 'A silent blank clip.' },
      }),
      true
    );
  });

  it('rejects malformed or incomplete payloads', () => {
    assert.equal(isValidAnalysisPayload(null), false);
    assert.equal(isValidAnalysisPayload('raw string'), false);
    assert.equal(isValidAnalysisPayload([]), false);
    assert.equal(isValidAnalysisPayload({ audio_track: { description: 'ok' } }), false);
    assert.equal(isValidAnalysisPayload({ scenes: [] }), false);
    assert.equal(isValidAnalysisPayload({ scenes: [], audio_track: null }), false);
    assert.equal(isValidAnalysisPayload({ scenes: [], audio_track: [] }), false);
    assert.equal(isValidAnalysisPayload({ scenes: [null], audio_track: { description: 'ok' } }), false);
    assert.equal(isValidAnalysisPayload({ scenes: [[]], audio_track: { description: 'ok' } }), false);
    assert.equal(
      isValidAnalysisPayload({
        scenes: [{ start: '0', end: 1, description: 'bad', visibleText: 'None', spokenText: 'None' }],
        audio_track: { description: 'ok' },
      }),
      false
    );
    for (const badTime of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(
        isValidAnalysisPayload({
          scenes: [{ start: badTime, end: 1, description: 'bad', visibleText: 'None', spokenText: 'None' }],
          audio_track: { description: 'ok' },
        }),
        false
      );
      assert.equal(
        isValidAnalysisPayload({
          scenes: [{ start: 0, end: badTime, description: 'bad', visibleText: 'None', spokenText: 'None' }],
          audio_track: { description: 'ok' },
        }),
        false
      );
    }
    assert.equal(
      isValidAnalysisPayload({
        scenes: [{ start: 0, end: 1, description: 'ok', visibleText: 'None', spokenText: 'None' }],
        audio_track: { description: 123 },
      }),
      false
    );
  });
});

describe('allowlist and range validators', () => {
  it('validates YouTube URLs strictly over https', () => {
    assert.equal(isYoutubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), true);
    assert.equal(isYoutubeUrl('https://youtu.be/dQw4w9WgXcQ'), true);
    assert.equal(isYoutubeUrl('http://www.youtube.com/watch?v=dQw4w9WgXcQ'), false);
    assert.equal(isYoutubeUrl('https://example.com/video.mp4'), false);
    assert.equal(isYoutubeUrl('gs://bucket/video.mp4'), false);
  });

  it('validates models, voices, languages, and numeric ranges', () => {
    assert.equal(isSupportedModel('gemini-4-hydrogen'), true);
    assert.equal(isSupportedModel('gemini-3-pro'), false);
    assert.equal(isSupportedVoice('Algenib'), true);
    assert.equal(isSupportedVoice('UnknownVoice'), false);
    assert.equal(isSupportedLanguage('de-DE'), true);
    assert.equal(isSupportedLanguage('xx-XX'), false);
    assert.equal(isSupportedSpeakingRate(1.0), true);
    assert.equal(isSupportedSpeakingRate(Number.NaN), false);
    assert.equal(isSupportedSpeakingRate(0.1), false);
    assert.equal(isSupportedWordsPerMinute(200), true);
    assert.equal(isSupportedWordsPerMinute(999), false);
    assert.equal(isSupportedMaxSyncOffset(2.0), true);
    assert.equal(isSupportedMaxSyncOffset(15), false);
  });
});
