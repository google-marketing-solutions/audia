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
import {describe, it} from 'node:test';
import {mergeWavAudio, splitTextForSpeech} from '../app/lib/speechChunks';

function makePcmWav(
  samples: Buffer,
  {
    channels = 1,
    sampleRate = 24000,
    bitsPerSample = 16,
    formatTag = 1,
    extraChunk,
  }: {
    channels?: number;
    sampleRate?: number;
    bitsPerSample?: number;
    formatTag?: number;
    extraChunk?: { tag: string; payload: Buffer };
  } = {}
): Buffer {
  const fmtPayload = Buffer.alloc(16);
  const blockAlign = channels * Math.ceil(bitsPerSample / 8);
  fmtPayload.writeUInt16LE(formatTag, 0);
  fmtPayload.writeUInt16LE(channels, 2);
  fmtPayload.writeUInt32LE(sampleRate, 4);
  fmtPayload.writeUInt32LE(sampleRate * blockAlign, 8);
  fmtPayload.writeUInt16LE(blockAlign, 12);
  fmtPayload.writeUInt16LE(bitsPerSample, 14);

  const chunks: Buffer[] = [];
  const pushChunk = (tag: string, payload: Buffer) => {
    const header = Buffer.alloc(8);
    header.write(tag, 0, 'latin1');
    header.writeUInt32LE(payload.length, 4);
    chunks.push(header, payload);
    if (payload.length % 2 === 1) chunks.push(Buffer.alloc(1));
  };

  pushChunk('fmt ', fmtPayload);
  if (extraChunk) pushChunk(extraChunk.tag, extraChunk.payload);
  pushChunk('data', samples);

  const body = Buffer.concat(chunks);
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(4 + body.length, 4);
  riff.write('WAVE', 8, 'latin1');
  return Buffer.concat([riff, body]);
}

describe('splitTextForSpeech', () => {
  it('returns text unchanged when within the byte limit', () => {
    assert.deepEqual(splitTextForSpeech('Hello world.', 50), ['Hello world.']);
  });

  it('throws RangeError when maxBytes cannot hold a 4-byte UTF-8 character', () => {
    assert.throws(() => splitTextForSpeech('Hello', 3), RangeError);
  });

  it('returns an empty array for whitespace-only input above the byte limit', () => {
    assert.deepEqual(splitTextForSpeech(' '.repeat(6000), 5000), []);
  });

  it('prefers sentence boundaries over word boundaries', () => {
    const text = 'First sentence. Second sentence! Third part here.';
    const chunks = splitTextForSpeech(text, 34);
    assert.deepEqual(chunks, ['First sentence. Second sentence!', 'Third part here.']);
  });

  it('recognizes closing quotes and brackets after sentence punctuation', () => {
    const text = 'She said "Hello!" (Wait…) Next line.';
    const chunks = splitTextForSpeech(text, 27);
    assert.deepEqual(chunks, ['She said "Hello!" (Wait…)', 'Next line.']);
  });

  it('falls back to word boundaries when no sentence end fits', () => {
    const text = 'alpha beta gamma delta epsilon';
    const chunks = splitTextForSpeech(text, 12);
    assert.deepEqual(chunks, ['alpha beta', 'gamma delta', 'epsilon']);
  });

  it('splits overlong words without breaking multi-byte UTF-8 characters or surrogate pairs', () => {
    // Each emoji is 4 UTF-8 bytes and 2 UTF-16 code units.
    const text = '🚀🎯✅🎉🔥';
    const chunks = splitTextForSpeech(text, 8);
    assert.deepEqual(chunks, ['🚀🎯', '✅🎉', '🔥']);
    for (const chunk of chunks) {
      assert.ok(Buffer.byteLength(chunk) <= 8);
    }
  });
});

describe('mergeWavAudio', () => {
  it('merges multiple WAV files and skips intermediate metadata chunks', () => {
    const part1Samples = Buffer.from([1, 2, 3, 4]);
    const part2Samples = Buffer.from([5, 6, 7, 8, 9, 10]);
    const part1 = makePcmWav(part1Samples, {
      extraChunk: { tag: 'JUNK', payload: Buffer.from('abc') }, // odd size tests pad handling
    });
    const part2 = makePcmWav(part2Samples);

    const merged = mergeWavAudio([part1, part2]);
    assert.equal(merged.toString('latin1', 0, 4), 'RIFF');
    assert.equal(merged.toString('latin1', 8, 12), 'WAVE');
    assert.equal(merged.toString('latin1', 12, 16), 'fmt ');
    assert.equal(merged.readUInt32LE(16), 16);
    assert.equal(merged.readUInt16LE(20), 1);
    assert.equal(merged.readUInt16LE(22), 1);
    assert.equal(merged.readUInt32LE(24), 24000);
    assert.equal(merged.readUInt32LE(28), 48000);
    assert.equal(merged.readUInt16LE(32), 2);
    assert.equal(merged.readUInt16LE(34), 16);
    assert.equal(merged.toString('latin1', 36, 40), 'data');
    assert.equal(merged.readUInt32LE(40), 10);
    assert.equal(merged.readUInt32LE(4), 36 + 10);
    assert.deepEqual(merged.subarray(44, 54), Buffer.concat([part1Samples, part2Samples]));
  });

  it('writes accurate PCM fmt header fields for non-default channel counts and bit depths', () => {
    // Stereo 24-bit @ 48 kHz => blockAlign = 2 * 3 = 6, byteRate = 48000 * 6 = 288000.
    const part1 = makePcmWav(Buffer.from([1, 2, 3, 4, 5, 6]), {
      channels: 2,
      sampleRate: 48000,
      bitsPerSample: 24,
    });
    const part2 = makePcmWav(Buffer.from([7, 8, 9, 10, 11, 12]), {
      channels: 2,
      sampleRate: 48000,
      bitsPerSample: 24,
    });

    const merged = mergeWavAudio([part1, part2]);
    assert.equal(merged.toString('latin1', 12, 16), 'fmt ');
    assert.equal(merged.readUInt32LE(16), 16);
    assert.equal(merged.readUInt16LE(20), 1);
    assert.equal(merged.readUInt16LE(22), 2);
    assert.equal(merged.readUInt32LE(24), 48000);
    assert.equal(merged.readUInt32LE(28), 288000);
    assert.equal(merged.readUInt16LE(32), 6);
    assert.equal(merged.readUInt16LE(34), 24);
    assert.equal(merged.readUInt32LE(40), 12);
  });

  it('truncates partial trailing frames so subsequent parts stay aligned', () => {
    // 16-bit mono = 2 bytes/frame; 5 bytes should trim down to 4 bytes.
    const part1 = makePcmWav(Buffer.from([1, 2, 3, 4, 99]));
    const part2 = makePcmWav(Buffer.from([5, 6]));

    const merged = mergeWavAudio([part1, part2]);
    assert.equal(merged.readUInt32LE(40), 6);
    assert.deepEqual(merged.subarray(44, 50), Buffer.from([1, 2, 3, 4, 5, 6]));
  });

  it('pads odd merged sample byte lengths for RIFF chunk alignment', () => {
    // 8-bit mono = 1 byte/frame; 3 bytes total requires 1 trailing pad byte.
    const part1 = makePcmWav(Buffer.from([10, 20]), { bitsPerSample: 8 });
    const part2 = makePcmWav(Buffer.from([30]), { bitsPerSample: 8 });

    const merged = mergeWavAudio([part1, part2]);
    assert.equal(merged.readUInt32LE(40), 3);
    assert.equal(merged.length, 44 + 3 + 1);
    assert.equal(merged.readUInt32LE(4), 36 + 4);
  });

  it('throws on empty input, non-WAV buffers, non-PCM format, or mismatched formats', () => {
    assert.throws(() => mergeWavAudio([]), /no audio to merge/i);
    assert.throws(() => mergeWavAudio([Buffer.from('not a wav')]), /not a WAV/i);
    assert.throws(
      () => mergeWavAudio([makePcmWav(Buffer.from([1, 2]), { formatTag: 3 })]),
      /not uncompressed PCM/i
    );
    assert.throws(
      () =>
        mergeWavAudio([
          makePcmWav(Buffer.from([1, 2]), { sampleRate: 24000 }),
          makePcmWav(Buffer.from([3, 4]), { sampleRate: 16000 }),
        ]),
      /different sample formats/i
    );
  });
});
