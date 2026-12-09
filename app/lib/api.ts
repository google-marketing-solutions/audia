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

import {isValidAnalysisPayload, type ValidatedAnalysisPayload} from './validation';

/**
 * Error reported by a backend endpoint, with the optional developer details of its payload.
 */
export class ApiError extends Error {
  details?: string;

  /**
   * @param message - The error message to show to the user.
   * @param details - The developer details sent by the server, if any.
   */
  constructor(message: string, details?: string) {
    super(message);
    this.name = 'ApiError';
    this.details = details;
  }
}

/**
 * Builds the error for a failed response.
 *
 * The API routes answer with a JSON payload `{error, details}`. A response that never reached
 * them is not JSON (Cloud Run answers 413 and 504 with an HTML page), so it is reported with
 * its HTTP status instead.
 *
 * @param response - The response with an error status.
 * @param fallbackMessage - Names the failed operation if the server sent no error message.
 * @return The error to throw.
 */
async function toApiError(response: Response, fallbackMessage: string): Promise<ApiError> {
  const body = await response.text();
  let payload: {error?: unknown; details?: unknown} | null = null;
  try {
    payload = JSON.parse(body);
  } catch {
    // Not JSON: report the HTTP status below.
  }
  if (typeof payload?.error === 'string' && payload.error) {
    return new ApiError(payload.error, typeof payload.details === 'string' ? payload.details : undefined);
  }
  return new ApiError(`${fallbackMessage} (HTTP ${response.status}).`);
}

/**
 * Response returned by the video analysis endpoint.
 */
export interface AnalyzeVideoResponse {
  analysis: ValidatedAnalysisPayload;
}

/**
 * Calls the /api/text-to-speech route to generate audio from text.
 *
 * @param text - The text to synthesize into speech.
 * @param voice - The name of the voice to use.
 * @param language - The language code (e.g., 'en-US').
 * @param speakingRate - The speed of the synthesized speech.
 * @param signal - Optional AbortSignal to cancel the fetch request.
 * @return A promise that resolves to a Blob containing the audio data.
 * @throws ApiError if the server answers with an error status.
 */
export async function generateSpeechApi(
  text: string,
  voice: string,
  language: string,
  speakingRate: number,
  signal?: AbortSignal
): Promise<Blob> {
  const response = await fetch('/api/text-to-speech', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voice, language, speakingRate }),
    signal,
  });

  if (!response.ok) {
    throw await toApiError(response, 'Error generating audio');
  }

  return response.blob();
}

/**
 * Optional audio summary settings forwarded to /api/analyze so the initial audio description
 * script is returned in the same Gemini call as the scene breakdown.
 */
export interface AnalyzeVideoOptions {
  audioSummaryPrompt?: string;
  language?: string;
  wordsPerMinute?: number;
  maxSyncOffset?: number;
  videoDurationSeconds?: number | null;
  summaryInstructions?: string;
}

/**
 * Calls the /api/analyze route.
 *
 * @param file - The video file to analyze, or null if using a YouTube URL.
 * @param youtubeUrl - The YouTube URL to analyze, or null if using a file.
 * @param prompt - The instruction prompt for the analysis.
 * @param model - The identifier of the AI model to use.
 * @param signal - Optional AbortSignal to cancel the fetch request.
 * @param options - Optional audio summary instructions, language, and pacing parameters.
 * @return A promise that resolves to an object containing the parsed analysis.
 * @throws ApiError if the server answers with an error status.
 */
export async function analyzeVideoApi(
  file: File | null,
  youtubeUrl: string | null,
  prompt: string,
  model: string,
  signal?: AbortSignal,
  options?: AnalyzeVideoOptions
): Promise<AnalyzeVideoResponse> {
  const formData = new FormData();
  if (file) formData.append("file", file);
  if (youtubeUrl) formData.append("youtubeUrl", youtubeUrl);
  formData.append("prompt", prompt);
  formData.append("model", model);
  if (options?.audioSummaryPrompt) {
    formData.append("audioSummaryPrompt", options.audioSummaryPrompt);
  }
  if (options?.language) {
    formData.append("language", options.language);
  }
  if (typeof options?.wordsPerMinute === 'number') {
    formData.append("wordsPerMinute", options.wordsPerMinute.toString());
  }
  if (typeof options?.maxSyncOffset === 'number') {
    formData.append("maxSyncOffset", options.maxSyncOffset.toString());
  }
  if (
    typeof options?.videoDurationSeconds === 'number' &&
    Number.isFinite(options.videoDurationSeconds) &&
    options.videoDurationSeconds > 0
  ) {
    formData.append("videoDurationSeconds", options.videoDurationSeconds.toString());
  }
  if (options?.summaryInstructions?.trim()) {
    formData.append("summaryInstructions", options.summaryInstructions.trim());
  }

  const response = await fetch("/api/analyze", {
    method: "POST",
    body: formData,
    signal,
  });

  if (!response.ok) {
    throw await toApiError(response, 'Error analyzing video');
  }

  let data: unknown = null;
  try {
    data = await response.json();
  } catch (error) {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      throw error;
    }
  }
  let rawAnalysis =
    data && typeof data === 'object' && 'analysis' in data
      ? (data as { analysis: unknown }).analysis
      : null;
  if (typeof rawAnalysis === 'string') {
    try {
      rawAnalysis = JSON.parse(rawAnalysis);
    } catch {
      throw new ApiError('The server returned an invalid analysis response. Please try again.');
    }
  }
  if (!isValidAnalysisPayload(rawAnalysis)) {
    throw new ApiError('The server returned an incomplete analysis response. Please try again.');
  }
  return {
    analysis: rawAnalysis,
  };
}
