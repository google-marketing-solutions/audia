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

/**
 * Input validation shared by the API routes, the Server Actions and the page.
 *
 * Every value that ends up in a Google Cloud request (model name, endpoint location, media URI)
 * is checked against an allowlist here, so that callers cannot redirect requests or read
 * resources the service account has access to.
 *
 * The page imports `validateVideoUpload` to reject a video before it is uploaded. That makes this
 * file part of the browser bundle: it must stay free of server-only imports, and the server
 * still has to repeat every check.
 */

import {LANGUAGES, SUPPORTED_MODELS, VOICES, type ModelType} from './constants';

/**
 * Maximum accepted upload size. Cloud Run rejects HTTP/1.1 request bodies above 32 MiB including
 * multipart boundaries and form fields, so files are capped at 31 MiB to leave 1 MiB of headroom.
 * PROXY_MAX_BODY_BYTES in next.config.ts covers this size plus FORM_OVERHEAD_BYTES (32 MiB total).
 */
export const MAX_UPLOAD_BYTES = 31 * 1024 * 1024;

/** Hosts accepted for YouTube video links. */
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

/** Supported Vertex AI endpoint locations for Gemini 4 models. */
export const SUPPORTED_VERTEX_LOCATIONS = new Set(['global', 'us', 'eu']);

/** Default Vertex AI location used for Gemini models. */
const DEFAULT_VERTEX_LOCATION = 'global';

/**
 * Video MIME types supported by Vertex AI Gemini, mapped to the canonical MIME type sent to
 * Cloud Storage and Gemini.
 */
const VIDEO_MIME_TYPE_ALIASES = new Map<string, string>([
  ['video/x-flv', 'video/x-flv'],
  ['video/flv', 'video/x-flv'],
  ['video/quicktime', 'video/quicktime'],
  ['video/mov', 'video/mov'],
  ['video/mpeg', 'video/mpeg'],
  ['video/mpg', 'video/mpg'],
  ['video/mpegps', 'video/mpegps'],
  ['video/mpegs', 'video/mpegs'],
  ['video/mp4', 'video/mp4'],
  ['video/webm', 'video/webm'],
  ['video/wmv', 'video/wmv'],
  ['video/x-ms-wmv', 'video/wmv'],
  ['video/3gpp', 'video/3gpp'],
]);

/**
 * Fallback mapping from lowercased file extension to canonical Vertex AI video MIME type when
 * browsers or CLI clients leave `file.type` empty or report `application/octet-stream`.
 */
const VIDEO_EXTENSION_MIME_TYPES = new Map<string, string>([
  ['.flv', 'video/x-flv'],
  ['.mov', 'video/quicktime'],
  ['.mpeg', 'video/mpeg'],
  ['.mpg', 'video/mpeg'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.wmv', 'video/wmv'],
  ['.3gp', 'video/3gpp'],
  ['.3gpp', 'video/3gpp'],
]);

/** Value for the file input `accept` attribute matching the supported video formats. */
export const SUPPORTED_VIDEO_ACCEPT =
  'video/mp4,video/webm,video/quicktime,video/mpeg,video/x-flv,video/wmv,video/x-ms-wmv,video/3gpp,.mp4,.webm,.mov,.mpeg,.mpg,.flv,.wmv,.3gp,.3gpp';

/** Slowest speaking rate Cloud Text-to-Speech accepts. */
const MIN_SPEAKING_RATE = 0.25;

/** Fastest speaking rate Cloud Text-to-Speech accepts. */
const MAX_SPEAKING_RATE = 2.0;

/** Minimum target pacing supported in settings, in words per minute. */
const MIN_WORDS_PER_MINUTE = 50;

/** Maximum target pacing supported in settings, in words per minute. */
const MAX_WORDS_PER_MINUTE = 300;

/** Minimum allowed synchronization offset, in seconds. */
const MIN_SYNC_OFFSET_SECONDS = 0;

/** Maximum allowed synchronization offset, in seconds. */
const MAX_SYNC_OFFSET_SECONDS = 10;

/**
 * Checks that a value is one of the supported Gemini models.
 *
 * @param value - The untrusted model identifier.
 * @return True if the model is supported.
 */
export function isSupportedModel(value: unknown): value is ModelType {
  return typeof value === 'string' && SUPPORTED_MODELS.includes(value as ModelType);
}

/**
 * Checks that a value is one of the available Chirp 3 HD voice names.
 *
 * @param value - The untrusted voice name.
 * @return True if the voice is available.
 */
export function isSupportedVoice(value: unknown): value is string {
  return typeof value === 'string' && VOICES.some(voice => voice.name === value);
}

/**
 * Checks that a value is one of the supported BCP-47 language codes.
 *
 * @param value - The untrusted language code.
 * @return True if the language is supported.
 */
export function isSupportedLanguage(value: unknown): value is string {
  return typeof value === 'string' && LANGUAGES.some(language => language.code === value);
}

/**
 * Checks that a value is a speaking rate Cloud Text-to-Speech accepts. The API rejects any
 * rate outside this range.
 *
 * @param value - The untrusted speaking rate.
 * @return True if the value is a number within the accepted range.
 */
export function isSupportedSpeakingRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_SPEAKING_RATE &&
    value <= MAX_SPEAKING_RATE
  );
}

/**
 * Checks that a target words-per-minute value is within the supported settings range.
 *
 * @param value - The untrusted words-per-minute value.
 * @return True if the value is a finite number within the accepted range.
 */
export function isSupportedWordsPerMinute(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_WORDS_PER_MINUTE &&
    value <= MAX_WORDS_PER_MINUTE
  );
}

/**
 * Checks that a maximum synchronization offset (in seconds) is within the supported range.
 *
 * @param value - The untrusted synchronization offset.
 * @return True if the value is a finite number within the accepted range.
 */
export function isSupportedMaxSyncOffset(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= MIN_SYNC_OFFSET_SECONDS &&
    value <= MAX_SYNC_OFFSET_SECONDS
  );
}

/**
 * Checks that a value is an https YouTube link. Anything else (for example `gs://` URIs) is
 * rejected, because Gemini would otherwise read it with the service account's permissions.
 *
 * @param value - The untrusted URL.
 * @return True if the URL points to YouTube over https.
 */
export function isYoutubeUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && YOUTUBE_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/**
 * Parses an optional numeric form field.
 *
 * Omitted or blank values return `undefined` so callers can apply a default. Provided non-numeric
 * or non-string entries return `NaN` so downstream range validators reject them consistently with
 * HTTP 400 rather than silently falling back to defaults.
 *
 * @param entry - The raw FormDataEntryValue.
 * @return A finite number if numeric, `undefined` if omitted/blank, or `NaN` if malformed.
 */
export function parseOptionalNumber(entry: FormDataEntryValue | null): number | undefined {
  if (entry === null) return undefined;
  if (typeof entry !== 'string') return Number.NaN;
  const trimmed = entry.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/**
 * Returns the canonical Vertex AI video MIME type for a browser-supplied type string, or null if
 * the format is not supported by Gemini video understanding.
 *
 * @param mimeType - Raw MIME type string (optionally with parameters such as codecs).
 * @return The canonical supported MIME type, or null if unsupported.
 */
export function normalizeVideoMimeType(mimeType: string): string | null {
  const normalized = mimeType.split(';', 1)[0].trim().toLowerCase();
  return VIDEO_MIME_TYPE_ALIASES.get(normalized) ?? null;
}

/**
 * Resolves the canonical Vertex AI video MIME type for an uploaded file.
 *
 * Uses `file.type` when present and specific. When a browser or CLI client leaves `file.type`
 * empty or sets the generic `application/octet-stream` type, falls back to the lowercased
 * filename extension so supported containers like `.flv`, `.wmv`, and `.3gp` are accepted.
 * Non-generic unsupported MIME types (such as `video/x-msvideo` or `image/png`) are rejected even
 * if the filename ends in a supported video extension.
 *
 * @param file - The uploaded file metadata (`type` and optional `name`).
 * @return The canonical supported MIME type, or null if unsupported.
 */
export function resolveVideoMimeType(file: Pick<File, 'type'> & { name?: string }): string | null {
  const rawType = typeof file.type === 'string' ? file.type.split(';', 1)[0].trim().toLowerCase() : '';
  if (rawType && rawType !== 'application/octet-stream') {
    return VIDEO_MIME_TYPE_ALIASES.get(rawType) ?? null;
  }
  const fileName = typeof file.name === 'string' ? file.name.trim().toLowerCase() : '';
  const dotIndex = fileName.lastIndexOf('.');
  if (dotIndex < 0) return null;
  return VIDEO_EXTENSION_MIME_TYPES.get(fileName.slice(dotIndex)) ?? null;
}

/**
 * Returns the Vertex AI location from the server configuration.
 *
 * The location becomes part of the API hostname, so it is never taken from a request and is
 * validated against the locations serving Gemini 4 models (`global`, `us`, `eu`).
 *
 * @return The configured location, or `global` if it is unset.
 * @throws Error if the configured location is unsupported.
 */
export function getVertexLocation(): string {
  const configured = process.env.REGION;
  if (!configured || configured === 'undefined') return DEFAULT_VERTEX_LOCATION;
  if (!SUPPORTED_VERTEX_LOCATIONS.has(configured)) {
    throw new Error(
      'REGION must be one of: global, us, or eu. Please check configuration.env.'
    );
  }
  return configured;
}

/**
 * Returns the regional Cloud Text-to-Speech API endpoint matching `REGION`, or undefined to use
 * the default global endpoint.
 *
 * Routing `us` and `eu` deployments through `us-texttospeech.googleapis.com` and
 * `eu-texttospeech.googleapis.com` keeps Text-to-Speech synthesis aligned with Vertex AI data
 * residency.
 *
 * @return The regional TTS API hostname, or undefined when `REGION` is `global`.
 * @throws Error if the configured `REGION` is unsupported.
 */
export function getTextToSpeechApiEndpoint(): string | undefined {
  const location = getVertexLocation();
  if (location === 'us' || location === 'eu') {
    return `${location}-texttospeech.googleapis.com`;
  }
  return undefined;
}

/**
 * Validates an uploaded video before it is buffered and sent to Google Cloud.
 *
 * @param file - The uploaded file.
 * @return An error message, or null if the file is acceptable.
 */
export function validateVideoUpload(file: File): string | null {
  if (!resolveVideoMimeType(file)) {
    return 'Unsupported video format. Supported formats are MP4, WebM, QuickTime (MOV), MPEG, FLV, WMV, and 3GPP.';
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return `The video exceeds the maximum upload size of ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB.`;
  }
  return null;
}

/** Validated shape of a single scene returned by the video analysis endpoint. */
export interface ValidatedScene {
  start: number;
  end: number;
  description: string;
  visibleText: string;
  spokenText: string;
}

/** Validated shape of the parsed analysis object returned by Gemini. */
export interface ValidatedAnalysisPayload {
  scenes: ValidatedScene[];
  audio_track: {
    description: string;
    language?: string;
    voice?: string;
    speakingRate?: number;
    [key: string]: unknown;
  };
}

/**
 * Checks that a parsed Gemini response has the expected scene breakdown and audio track structure
 * before it is returned to the client.
 *
 * @param value - The parsed JSON value.
 * @return True if `value` contains a valid `scenes` array and `audio_track.description` string.
 */
export function isValidAnalysisPayload(value: unknown): value is ValidatedAnalysisPayload {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.scenes)) return false;
  for (const scene of candidate.scenes) {
    if (typeof scene !== 'object' || scene === null || Array.isArray(scene)) return false;
    const s = scene as Record<string, unknown>;
    if (
      typeof s.start !== 'number' ||
      !Number.isFinite(s.start) ||
      typeof s.end !== 'number' ||
      !Number.isFinite(s.end) ||
      typeof s.description !== 'string' ||
      typeof s.visibleText !== 'string' ||
      typeof s.spokenText !== 'string'
    ) {
      return false;
    }
  }
  const audioTrack = candidate.audio_track;
  if (typeof audioTrack !== 'object' || audioTrack === null || Array.isArray(audioTrack)) {
    return false;
  }
  return typeof (audioTrack as Record<string, unknown>).description === 'string';
}

/**
 * Logs an error on the server and returns details that are safe to send to the browser.
 *
 * Full error messages from the Google Cloud SDKs can contain project, bucket or account
 * details, so they are only returned during local development.
 *
 * @param context - Short description of the failed operation, used for the server log.
 * @param error - The caught error.
 * @return The error details for the response body, or undefined outside development.
 */
export function toClientErrorDetails(context: string, error: unknown): string | undefined {
  console.error(`${context}:`, error);
  if (process.env.NODE_ENV !== 'development') return undefined;
  return error instanceof Error ? error.message : String(error);
}
