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

import {Storage, type File as GcsFile} from '@google-cloud/storage';
import {FinishReason, GoogleGenAI, MediaResolution, ThinkingLevel, Type} from '@google/genai';
import {randomUUID} from 'crypto';
import {NextRequest, NextResponse} from 'next/server';
import {
  DEFAULT_AUDIO_SUMMARY_PROMPT,
  DEFAULT_LANGUAGE,
  DEFAULT_MAX_SYNC_OFFSET,
  DEFAULT_MODEL,
  DEFAULT_PROMPT,
  DEFAULT_WORDS_PER_MINUTE,
} from '@/app/lib/constants';
import {buildAudioSummaryPrompt} from '@/app/lib/prompts';
import {
  getVertexLocation,
  isSupportedLanguage,
  isSupportedMaxSyncOffset,
  isSupportedModel,
  isSupportedWordsPerMinute,
  isValidAnalysisPayload,
  isYoutubeUrl,
  MAX_UPLOAD_BYTES,
  parseOptionalNumber,
  resolveVideoMimeType,
  toClientErrorDetails,
  validateVideoUpload,
} from '@/app/lib/validation';

/** Allowance for multipart boundaries and the text fields sent alongside the video. */
const FORM_OVERHEAD_BYTES = 1024 * 1024;

/** Status of a request whose client disconnected before the response was ready. */
const CLIENT_CLOSED_REQUEST = 499;

/** Folder in the bucket that temporarily stages uploaded videos for Vertex AI Gemini. */
const UPLOAD_FOLDER = 'uploads';

const storage = new Storage();

/**
 * Builds the response for a request whose client has disconnected. Nobody receives it; it keeps
 * the stopped analysis from being logged and answered as a server error.
 *
 * @return An empty response.
 */
function clientClosedResponse() {
  console.log('Client disconnected, analysis stopped.');
  return new NextResponse(null, { status: CLIENT_CLOSED_REQUEST });
}

/**
 * Handles POST requests to analyze an uploaded video or YouTube URL in a single Vertex AI Gemini
 * call that returns both the chronological scene breakdown and an initial audio description script.
 *
 * Uploaded files are staged temporarily in Cloud Storage so Vertex AI can read videos up to the
 * 31 MiB upload limit (leaving 1 MiB of multipart headroom under Cloud Run's 32 MiB HTTP/1.1 cap)
 * without inline base64 payload restrictions, and are always deleted again in `finally`. The bucket
 * lifecycle rule created by setup.sh acts as a backstop if the process is killed mid-request.
 *
 * The analysis stops when the server learns that the client has disconnected: the running Gemini
 * request is abandoned and any staged upload is cleaned up. The server learns of a disconnect when
 * it is reached directly, as with run_local.sh. Cloud Run does not pass client disconnects on to
 * the container for HTTP/1.1 requests, so the service deployed by deploy.sh is expected to run an
 * analysis to the end:
 * https://docs.cloud.google.com/run/docs/troubleshooting#client-disconnect
 *
 * @param req - The incoming NextRequest containing the form data.
 * @return A NextResponse containing the parsed scenes and initial audio_track.
 */
export async function analyzeVideoHandler(req: NextRequest) {
  console.log('Received request to /api/analyze');

  const contentLength = Number(req.headers.get('content-length') || '0');
  if (contentLength > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) {
    return NextResponse.json(
      { error: 'The request exceeds the maximum upload size.' },
      { status: 413 }
    );
  }

  let uploadedFile: GcsFile | null = null;
  let gcsDestination: string | null = null;

  try {
    const data = await req.formData();
    const fileEntry = data.get('file');
    const file = fileEntry instanceof File ? fileEntry : null;
    const youtubeUrlEntry = data.get('youtubeUrl');
    const youtubeUrl = typeof youtubeUrlEntry === 'string' ? youtubeUrlEntry.trim() : '';
    const promptEntry = data.get('prompt');
    const prompt = typeof promptEntry === 'string' && promptEntry.trim() ? promptEntry : DEFAULT_PROMPT;
    const audioSummaryPromptEntry = data.get('audioSummaryPrompt');
    const audioSummaryPrompt =
      typeof audioSummaryPromptEntry === 'string' && audioSummaryPromptEntry.trim()
        ? audioSummaryPromptEntry
        : DEFAULT_AUDIO_SUMMARY_PROMPT;
    const summaryInstructionsEntry = data.get('summaryInstructions');
    const summaryInstructions =
      typeof summaryInstructionsEntry === 'string' ? summaryInstructionsEntry.trim() : '';
    const model = data.get('model') || DEFAULT_MODEL;
    const languageEntry = data.get('language');
    const language =
      typeof languageEntry === 'string' && languageEntry.trim() ? languageEntry.trim() : DEFAULT_LANGUAGE;
    const wordsPerMinute = parseOptionalNumber(data.get('wordsPerMinute')) ?? DEFAULT_WORDS_PER_MINUTE;
    const maxSyncOffset = parseOptionalNumber(data.get('maxSyncOffset')) ?? DEFAULT_MAX_SYNC_OFFSET;
    const videoDurationSeconds = parseOptionalNumber(data.get('videoDurationSeconds'));

    if (!isSupportedModel(model)) {
      return NextResponse.json({ error: 'Unsupported model.' }, { status: 400 });
    }
    if (!isSupportedLanguage(language)) {
      return NextResponse.json({ error: 'Unsupported language.' }, { status: 400 });
    }
    if (!isSupportedWordsPerMinute(wordsPerMinute)) {
      return NextResponse.json({ error: 'Unsupported words per minute.' }, { status: 400 });
    }
    if (!isSupportedMaxSyncOffset(maxSyncOffset)) {
      return NextResponse.json({ error: 'Unsupported max sync offset.' }, { status: 400 });
    }
    if (
      videoDurationSeconds !== undefined &&
      (!Number.isFinite(videoDurationSeconds) || videoDurationSeconds <= 0)
    ) {
      return NextResponse.json({ error: 'Unsupported video duration.' }, { status: 400 });
    }

    console.log(
      `Request details: hasFile=${Boolean(file)}, fileSize=${file?.size ?? 0}, hasYoutubeUrl=${Boolean(youtubeUrl)}, model=${model}, language=${language}`
    );

    const uploadedVideo = !youtubeUrl ? file : null;
    let uploadedMimeType: string | null = null;
    if (youtubeUrl) {
      if (!isYoutubeUrl(youtubeUrl)) {
        return NextResponse.json(
          { error: 'Only https YouTube links are supported.' },
          { status: 400 }
        );
      }
    } else if (uploadedVideo) {
      const uploadError = validateVideoUpload(uploadedVideo);
      if (uploadError) {
        return NextResponse.json({ error: uploadError }, { status: 400 });
      }
      uploadedMimeType = resolveVideoMimeType(uploadedVideo);
    } else {
      console.error('Validation failed: No file or YouTube URL provided.');
      return NextResponse.json(
        { error: 'A file or YouTube URL is required.' },
        { status: 400 }
      );
    }

    const gcpProjectId = process.env.GCP_PROJECT_ID;
    if (!gcpProjectId || gcpProjectId === 'undefined') {
      throw new Error(
        'GCP_PROJECT_ID is not configured. Please set GCP_PROJECT_ID in configuration.env or environment variables.'
      );
    }
    const vertexLocation = getVertexLocation();

    let videoPart: {fileData: {fileUri: string; mimeType: string}};
    let mediaResolution: MediaResolution;

    if (youtubeUrl) {
      console.log('Processing YouTube URL with Gemini...');
      videoPart = {
        fileData: {
          fileUri: youtubeUrl,
          mimeType: 'video/mp4',
        },
      };
      // YouTube videos can be much longer, so LOW keeps their token usage bounded.
      mediaResolution = MediaResolution.MEDIA_RESOLUTION_LOW;
    } else {
      if (!uploadedVideo || !uploadedMimeType) {
        throw new Error('Validated video upload is missing required metadata.');
      }
      const bucketName = process.env.GCS_BUCKET_NAME;
      if (!bucketName || bucketName === 'undefined') {
        throw new Error(
          'GCS_BUCKET_NAME is not configured. Please set GCS_BUCKET_NAME in configuration.env or environment variables.'
        );
      }
      try {
        req.signal.throwIfAborted();
        const bytes = await uploadedVideo.arrayBuffer();
        const videoBuffer = Buffer.from(bytes);
        const destinationPath = `${UPLOAD_FOLDER}/${randomUUID()}`;
        gcsDestination = `gs://${bucketName}/${destinationPath}`;
        uploadedFile = storage.bucket(bucketName).file(destinationPath);

        console.log(`Staging uploaded video to ${gcsDestination}...`);
        await uploadedFile.save(videoBuffer, {
          resumable: false,
          contentType: uploadedMimeType,
        });
        req.signal.throwIfAborted();

        videoPart = {
          fileData: {
            fileUri: gcsDestination,
            mimeType: uploadedMimeType,
          },
        };
        // Uploaded clips are capped at 31 MiB so MEDIUM keeps small on-screen text readable.
        mediaResolution = MediaResolution.MEDIA_RESOLUTION_MEDIUM;
      } catch (error) {
        if (req.signal.aborted) return clientClosedResponse();
        return NextResponse.json(
          {
            error: 'Error staging uploaded file.',
            details: toClientErrorDetails('Error staging uploaded file in Cloud Storage', error),
          },
          { status: 500 }
        );
      }
    }

    const audioSummaryInstructions = buildAudioSummaryPrompt({
      audioSummaryPrompt,
      language,
      wordsPerMinute,
      maxSyncOffset,
      videoDurationSeconds,
      summaryInstructions,
    });

    const combinedPrompt = [
      'Analyze this video and return both a chronological scene breakdown (`scenes`) and a complete audio description script (`audio_track.description`) in a single JSON response.',
      '',
      '## Part 1: Scene Breakdown (`scenes`)',
      prompt,
      'Ensure every scene has accurate numeric `start` and `end` times in seconds, an objective visual `description` in English, exact `visibleText` (or the literal untranslated string "None" if no on-screen text is visible), and exact `spokenText` (or the literal untranslated string "None" if nobody speaks during that scene).',
      'Keep `visibleText` and `spokenText` verbatim in their original language, never translate the literal "None" sentinel, and apply the target output language in Part 2 only to `audio_track.description`.',
      '',
      '## Part 2: Audio Description Script (`audio_track.description`)',
      audioSummaryInstructions,
    ].join('\n');

    try {
      console.log('Calling Vertex AI Gemini for single-pass video analysis and audio summary...');
      const ai = new GoogleGenAI({
        vertexai: true,
        project: gcpProjectId,
        location: vertexLocation,
      });

      // The SDK only reacts to a signal that aborts later, not to one that has already aborted.
      req.signal.throwIfAborted();
      const response = await ai.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [videoPart, { text: combinedPrompt }] }],
        config: {
          abortSignal: req.signal,
          thinkingConfig: {
            includeThoughts: false,
            thinkingLevel: ThinkingLevel.MEDIUM,
          },
          mediaResolution,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scenes: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    start: {
                      type: Type.NUMBER,
                      description: 'The start time of the scene in seconds.',
                    },
                    end: {
                      type: Type.NUMBER,
                      description: 'The end time of the scene in seconds.',
                    },
                    description: {
                      type: Type.STRING,
                      description:
                        'A detailed description of the visual events in the scene.',
                    },
                    visibleText: {
                      type: Type.STRING,
                      description:
                        'Any text visible on the screen during this scene (e.g., logos, subtitles), or "None" if none.',
                    },
                    spokenText: {
                      type: Type.STRING,
                      description:
                        'A transcript of the spoken words in this scene, or "None" if nobody speaks.',
                    },
                  },
                  required: [
                    'start',
                    'end',
                    'description',
                    'visibleText',
                    'spokenText',
                  ],
                },
              },
              audio_track: {
                type: Type.OBJECT,
                description: 'The complete spoken audio description script for the video.',
                properties: {
                  description: {
                    type: Type.STRING,
                    description: 'The spoken text of the audio description summary.',
                  },
                },
                required: ['description'],
              },
            },
            required: ['scenes', 'audio_track'],
          },
        },
      });

      const finishReason = response.candidates?.[0]?.finishReason;
      const blockReason = response.promptFeedback?.blockReason;
      if (finishReason === FinishReason.MAX_TOKENS) {
        console.error(
          `Gemini analysis response truncated (finishReason=${finishReason}, blockReason=${blockReason ?? 'NONE'}).`
        );
        return NextResponse.json(
          {
            error:
              'The video analysis response was truncated because it exceeded the model output limit. Try a shorter video or a less detailed scene prompt.',
          },
          { status: 502 }
        );
      }

      let parsedAnalysis: unknown;
      try {
        parsedAnalysis = JSON.parse(response.text || '');
      } catch (parseError) {
        return NextResponse.json(
          {
            error: 'The model returned an invalid analysis response. Please try again.',
            details: toClientErrorDetails(
              `Invalid JSON returned by Gemini (finishReason=${finishReason ?? 'UNKNOWN'}, blockReason=${blockReason ?? 'NONE'})`,
              parseError
            ),
          },
          { status: 502 }
        );
      }

      if (!isValidAnalysisPayload(parsedAnalysis)) {
        return NextResponse.json(
          {
            error: 'The model returned an incomplete analysis response. Please try again.',
            details: toClientErrorDetails(
              `Invalid analysis structure returned by Gemini (finishReason=${finishReason ?? 'UNKNOWN'}, blockReason=${blockReason ?? 'NONE'})`,
              new Error('Expected a JSON object with a valid scenes array and audio_track.')
            ),
          },
          { status: 502 }
        );
      }

      console.log('Gemini API call successful.');

      parsedAnalysis.audio_track.language = language;

      return NextResponse.json({
        analysis: parsedAnalysis,
      });
    } catch (error) {
      if (req.signal.aborted) return clientClosedResponse();
      return NextResponse.json(
        {
          error: 'Error during Gemini API call.',
          details: toClientErrorDetails('Error during Gemini API call', error),
        },
        { status: 500 }
      );
    }
  } catch (error) {
    if (req.signal.aborted) return clientClosedResponse();
    return NextResponse.json(
      {
        error: 'An unexpected error occurred.',
        details: toClientErrorDetails('An unexpected error occurred', error),
      },
      { status: 500 }
    );
  } finally {
    if (uploadedFile) {
      try {
        await uploadedFile.delete({ ignoreNotFound: true });
      } catch (e) {
        console.warn(`Failed to delete temporary upload ${gcsDestination}`, e);
      }
    }
  }
}

export { analyzeVideoHandler as POST };
