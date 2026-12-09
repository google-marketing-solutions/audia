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

import {TextToSpeechClient} from '@google-cloud/text-to-speech';
import {NextRequest, NextResponse} from 'next/server';
import {DEFAULT_LANGUAGE, DEFAULT_SPEAKING_RATE, DEFAULT_VOICE} from '@/app/lib/constants';
import {mergeWavAudio, splitTextForSpeech} from '@/app/lib/speechChunks';
import {
  getTextToSpeechApiEndpoint,
  isSupportedLanguage,
  isSupportedSpeakingRate,
  isSupportedVoice,
  toClientErrorDetails,
} from '@/app/lib/validation';

const clientsByEndpoint = new Map<string, TextToSpeechClient>();

/**
 * Returns a cached TextToSpeechClient configured for the regional endpoint matching `REGION`
 * (`us-texttospeech.googleapis.com`, `eu-texttospeech.googleapis.com`, or default global).
 *
 * @return A configured TextToSpeechClient instance.
 */
function getTextToSpeechClient(): TextToSpeechClient {
  const apiEndpoint = getTextToSpeechApiEndpoint();
  const cacheKey = apiEndpoint ?? 'default';
  let cachedClient = clientsByEndpoint.get(cacheKey);
  if (!cachedClient) {
    cachedClient = apiEndpoint
      ? new TextToSpeechClient({ apiEndpoint })
      : new TextToSpeechClient();
    clientsByEndpoint.set(cacheKey, cachedClient);
  }
  return cachedClient;
}

/**
 * Longest text accepted for synthesis, in UTF-8 bytes.
 *
 * A text is synthesized in chunks of at most 5,000 bytes, and every chunk is a billed Cloud
 * Text-to-Speech request. The requests run one after the other within a single HTTP request,
 * and their uncompressed audio is merged in memory, so the length needs an upper bound. This
 * one comes to about five requests for ordinary prose and covers the script of a 15-minute
 * video at the default pace of 200 words per minute in German (3,000 words, about 22,500
 * bytes), the supported language whose words take the most bytes.
 */
const MAX_TEXT_BYTES = 25000;

/** Size of each chunk written to the streaming WAV response. */
const STREAM_CHUNK_BYTES = 64 * 1024;

/** Status of a request whose client disconnected before the response was ready. */
const CLIENT_CLOSED_REQUEST = 499;

/**
 * Builds the response for a request whose client has disconnected so cancelled synthesis calls
 * are not logged or returned as server errors.
 *
 * @return An empty 499 response.
 */
function clientClosedResponse() {
  console.log('Client disconnected, speech synthesis stopped.');
  return new NextResponse(null, { status: CLIENT_CLOSED_REQUEST });
}

/**
 * Streams a WAV buffer in chunks without setting `Content-Length`, enabling HTTP/1.1 chunked
 * transfer encoding so long synthesized tracks can exceed Cloud Run's 32 MiB unchunked response
 * limit.
 *
 * @param buffer - Complete WAV audio bytes to stream.
 * @return A ReadableStream yielding views of `buffer`.
 */
function createAudioStream(buffer: Buffer): ReadableStream<Uint8Array> {
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + STREAM_CHUNK_BYTES, bytes.byteLength);
      controller.enqueue(bytes.subarray(offset, end));
      offset = end;
    },
  });
}

/**
 * Handles POST requests to synthesize speech from text using the Google Cloud Text-to-Speech API.
 *
 * @param req - The incoming NextRequest containing the JSON body with text and voice params.
 * @return A NextResponse containing the generated audio buffer or an error message.
 */
export async function synthesizeSpeechHandler(req: NextRequest) {
  try {
    // A body that is not JSON at all is rejected like any other value that is not a JSON object.
    const parsedBody: unknown = await req.json().catch(() => null);
    if (typeof parsedBody !== 'object' || parsedBody === null || Array.isArray(parsedBody)) {
      return NextResponse.json({ error: 'The request body must be a JSON object.' }, { status: 400 });
    }
    const body = parsedBody as Record<string, unknown>;
    const text: unknown = body.text;
    const voiceName: unknown = body.voice || DEFAULT_VOICE; // e.g., "Algenib"
    const language: unknown = body.language || DEFAULT_LANGUAGE;
    const speakingRate: unknown = body.speakingRate ?? DEFAULT_SPEAKING_RATE;

    const trimmedText = typeof text === 'string' ? text.trim() : '';
    if (typeof text !== 'string' || !trimmedText) {
      return NextResponse.json({ error: 'Text is required.' }, { status: 400 });
    }
    if (Buffer.byteLength(text) > MAX_TEXT_BYTES) {
      return NextResponse.json(
        { error: `The text exceeds the maximum length of ${MAX_TEXT_BYTES} bytes.` },
        { status: 400 }
      );
    }
    if (!isSupportedVoice(voiceName)) {
      return NextResponse.json({ error: 'Unsupported voice.' }, { status: 400 });
    }
    if (!isSupportedLanguage(language)) {
      return NextResponse.json({ error: 'Unsupported language.' }, { status: 400 });
    }
    if (!isSupportedSpeakingRate(speakingRate)) {
      return NextResponse.json({ error: 'Unsupported speaking rate.' }, { status: 400 });
    }

    const request = {
      voice: {
        languageCode: language,
        name: `${language}-Chirp3-HD-${voiceName}`, // Map short name to full Vertex AI voice name with language
      },
      audioConfig: {
        audioEncoding: 'LINEAR16' as const,
        speakingRate,
      },
    };

    const client = getTextToSpeechClient();

    // The API limits the text of a single request, so a long script is synthesized chunk by
    // chunk. A text that fits takes one request, and its audio is returned as it was received.
    const audioParts: Buffer[] = [];
    for (const chunk of splitTextForSpeech(trimmedText)) {
      if (req.signal.aborted) return clientClosedResponse();
      const [response] = await client.synthesizeSpeech({ ...request, input: { text: chunk } });
      if (req.signal.aborted) return clientClosedResponse();
      const audioContent = response.audioContent;

      if (!audioContent) {
        throw new Error('No audio content received from Vertex AI TTS.');
      }

      // audioContent can be a string (base64) or Uint8Array
      if (typeof audioContent === 'string') {
        audioParts.push(Buffer.from(audioContent, 'base64'));
      } else {
        audioParts.push(Buffer.from(audioContent));
      }
    }
    if (req.signal.aborted) return clientClosedResponse();
    const audioBuffer = audioParts.length === 1 ? audioParts[0] : mergeWavAudio(audioParts);

    // Omitting Content-Length lets Node stream the response with chunked transfer encoding,
    // avoiding Cloud Run's 32 MiB limit on unchunked HTTP/1.1 responses.
    return new NextResponse(createAudioStream(audioBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'audio/wav',
        'Cache-Control': 'no-store',
      },
    });

  } catch (error) {
    if (req.signal.aborted) return clientClosedResponse();
    return NextResponse.json(
      {
        error: 'Error generating audio.',
        details: toClientErrorDetails('Error generating audio', error),
      },
      { status: 500 }
    );
  }
}

export { synthesizeSpeechHandler as POST };
