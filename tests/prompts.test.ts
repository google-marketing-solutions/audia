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
import {buildAudioSummaryPrompt} from '../app/lib/prompts';

describe('buildAudioSummaryPrompt', () => {
  it('substitutes all MAX_SYNC_OFFSET placeholders and computes word budget when duration is known', () => {
    const prompt = buildAudioSummaryPrompt({
      audioSummaryPrompt:
        'Sync within {{MAX_SYNC_OFFSET}} seconds (never exceed {{MAX_SYNC_OFFSET}}s).',
      language: 'en-US',
      wordsPerMinute: 180,
      maxSyncOffset: 1.5,
      videoDurationSeconds: 30,
    });

    assert.match(prompt, /Sync within 1\.5 seconds \(never exceed 1\.5s\)\./);
    assert.doesNotMatch(prompt, /\{\{MAX_SYNC_OFFSET\}\}/);
    assert.match(prompt, /approximately 30 seconds long/);
    assert.match(prompt, /under 90 words/);
  });

  it('clamps sub-second durations and word counts to at least 1 second and 1 word', () => {
    const prompt = buildAudioSummaryPrompt({
      wordsPerMinute: 120,
      videoDurationSeconds: 0.2,
    });

    assert.match(prompt, /approximately 1 second long/);
    assert.match(prompt, /under 1 word\./);
  });

  it('falls back to WPM pacing guidance when duration is missing, non-positive, non-finite, or extreme', () => {
    for (const duration of [
      undefined,
      null,
      0,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1e308,
      Number.MAX_VALUE,
    ]) {
      const prompt = buildAudioSummaryPrompt({
        wordsPerMinute: 150,
        videoDurationSeconds: duration,
      });

      assert.match(prompt, /roughly 150 words per minute/);
      assert.doesNotMatch(prompt, /approximately .* seconds? long/);
      assert.doesNotMatch(prompt, /Infinity|NaN/);
    }
  });

  it('scopes the language instruction to the audio description script', () => {
    const prompt = buildAudioSummaryPrompt({ language: 'de-DE' });
    assert.match(prompt, /Write only the audio description script in German \(Germany\)\./);
    assert.doesNotMatch(prompt, /provide the response in/i);
  });

  it('appends trimmed custom instructions and omits blank ones', () => {
    const withCustom = buildAudioSummaryPrompt({
      summaryInstructions: '  Focus on product logos.  ',
    });
    assert.match(withCustom, /Additional Instructions: Focus on product logos\.$/);

    const withoutCustom = buildAudioSummaryPrompt({
      summaryInstructions: '   ',
    });
    assert.doesNotMatch(withoutCustom, /Additional Instructions:/);
  });
});
