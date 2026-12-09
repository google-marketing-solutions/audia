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

import {
  DEFAULT_AUDIO_SUMMARY_PROMPT,
  DEFAULT_LANGUAGE,
  DEFAULT_MAX_SYNC_OFFSET,
  DEFAULT_WORDS_PER_MINUTE,
  LANGUAGES,
} from './constants';

/** Parameters used to construct the audio description summary instructions. */
export interface AudioSummaryPromptOptions {
  audioSummaryPrompt?: string;
  language?: string;
  wordsPerMinute?: number;
  maxSyncOffset?: number;
  videoDurationSeconds?: number | null;
  summaryInstructions?: string;
}

/**
 * Builds the instruction block for generating the spoken audio description script.
 *
 * Shared between the initial single-call video analysis on the server and subsequent text-only
 * summary regenerations triggered from the UI.
 *
 * @param options - Prompt template, pacing constraints, target language, and custom instructions.
 * @return The formatted audio summary instruction prompt.
 */
export function buildAudioSummaryPrompt({
  audioSummaryPrompt = DEFAULT_AUDIO_SUMMARY_PROMPT,
  language = DEFAULT_LANGUAGE,
  wordsPerMinute = DEFAULT_WORDS_PER_MINUTE,
  maxSyncOffset = DEFAULT_MAX_SYNC_OFFSET,
  videoDurationSeconds,
  summaryInstructions,
}: AudioSummaryPromptOptions): string {
  const basePrompt = audioSummaryPrompt.trim() || DEFAULT_AUDIO_SUMMARY_PROMPT;
  let finalPrompt = basePrompt.replaceAll('{{MAX_SYNC_OFFSET}}', maxSyncOffset.toString());

  const roundedDuration =
    typeof videoDurationSeconds === 'number' &&
    Number.isFinite(videoDurationSeconds) &&
    videoDurationSeconds > 0
      ? Math.max(1, Math.round(videoDurationSeconds))
      : Number.NaN;
  const rawWordCount =
    typeof videoDurationSeconds === 'number' &&
    Number.isFinite(videoDurationSeconds) &&
    videoDurationSeconds > 0 &&
    Number.isFinite(wordsPerMinute) &&
    wordsPerMinute > 0
      ? videoDurationSeconds * (wordsPerMinute / 60)
      : Number.NaN;

  if (
    Number.isFinite(rawWordCount) &&
    rawWordCount <= Number.MAX_SAFE_INTEGER &&
    Number.isSafeInteger(roundedDuration)
  ) {
    const targetWordCount = Math.max(1, Math.floor(rawWordCount));
    const secondsLabel = roundedDuration === 1 ? 'second' : 'seconds';
    const wordsLabel = targetWordCount === 1 ? 'word' : 'words';
    finalPrompt += `\n\nIMPORTANT: The audio track summary must be approximately ${roundedDuration} ${secondsLabel} long to match the video length.\nKeep the summary under ${targetWordCount} ${wordsLabel}. Do NOT speak over existing dialogue; insert concise voiceover descriptions only during natural pauses in speech.`;
  } else {
    finalPrompt += `\n\nIMPORTANT: Match the audio track summary length to the video duration at roughly ${wordsPerMinute} words per minute. Do NOT speak over existing dialogue; insert concise voiceover descriptions only during natural pauses in speech.`;
  }

  const languageName = LANGUAGES.find(l => l.code === language)?.name || language;
  finalPrompt += `\n\nIMPORTANT: Write only the audio description script in ${languageName}.`;

  if (summaryInstructions?.trim()) {
    finalPrompt += `\n\nAdditional Instructions: ${summaryInstructions.trim()}`;
  }

  return finalPrompt;
}
