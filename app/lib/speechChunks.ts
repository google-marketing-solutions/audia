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
 * Splits long scripts for Cloud Text-to-Speech and merges the audio of the parts.
 *
 * The API limits the text of a single request, so a long script is synthesized in several
 * requests. The functions in this module are pure and never call the API themselves.
 */

/** Largest input text, in UTF-8 bytes, that Cloud Text-to-Speech accepts in a single request. */
const MAX_INPUT_BYTES = 5000;

/** Largest UTF-8 encoding of a single character, in bytes. */
const MAX_CHARACTER_BYTES = 4;

/**
 * Matches the longest prefix of a text that ends with a sentence: `.`, `!`, `?` or `…`,
 * optionally followed by closing quotes or brackets, and whitespace after it.
 */
const SENTENCE_END_PATTERN =
  /^[\s\S]*[.!?\u2026]["'\u201c\u201d\u2018\u2019\u00ab\u00bb)\]]*(?=\s)/;

/** Matches the longest prefix of a text that ends with a word, that is, with whitespace after it. */
const WORD_END_PATTERN = /^[\s\S]*\S(?=\s)/;

/** Size of the RIFF header: the `RIFF` tag, the file size and the `WAVE` tag. */
const RIFF_HEADER_BYTES = 12;

/** Size of a chunk header: the chunk tag and the chunk size. */
const CHUNK_HEADER_BYTES = 8;

/** Size of the `fmt ` chunk that describes uncompressed PCM audio. */
const PCM_FORMAT_CHUNK_BYTES = 16;

/** Format tag of uncompressed PCM audio. */
const PCM_FORMAT_TAG = 1;

/** Sample format of a WAV file. */
interface WavFormat {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
}

/** Sample format and samples of a WAV file. */
interface WavAudio {
  format: WavFormat;
  samples: Buffer;
}

/**
 * Measures the longest prefix of a text that fits into a number of UTF-8 bytes.
 *
 * @param text - The text to measure.
 * @param maxBytes - The number of UTF-8 bytes the prefix may take.
 * @return The length of the prefix in UTF-16 code units. It never ends inside a surrogate pair.
 */
function fittingPrefixLength(text: string, maxBytes: number): number {
  let bytes = 0;
  let length = 0;
  // Iterating a string yields whole code points, so a surrogate pair is never torn apart.
  for (const character of text) {
    bytes += Buffer.byteLength(character);
    if (bytes > maxBytes) break;
    length += character.length;
  }
  return length;
}

/**
 * Splits a text into chunks that each fit into one Cloud Text-to-Speech request.
 *
 * A text that fits is returned unchanged as the only chunk. A longer text is broken at the last
 * sentence end that fits, otherwise at the last whitespace that fits, and only inside a word
 * longer than the limit between two characters. The whitespace at a break is dropped.
 *
 * @param text - The text to split.
 * @param maxBytes - The largest size of a chunk in UTF-8 bytes.
 * @return The chunks in reading order. Empty if a text above the limit is all whitespace.
 * @throws RangeError if the limit is too small to hold every character.
 */
export function splitTextForSpeech(text: string, maxBytes: number = MAX_INPUT_BYTES): string[] {
  if (maxBytes < MAX_CHARACTER_BYTES) {
    throw new RangeError(`A chunk has to hold at least ${MAX_CHARACTER_BYTES} bytes.`);
  }
  if (Buffer.byteLength(text) <= maxBytes) return [text];

  const chunks: string[] = [];
  let rest = text.trim();
  while (rest) {
    const fitting = fittingPrefixLength(rest, maxBytes);
    if (fitting === rest.length) {
      chunks.push(rest);
      break;
    }
    // One character more than fits, so that a break right at the limit is found as well.
    const candidate = rest.slice(0, fitting + 1);
    const breakIndex =
      SENTENCE_END_PATTERN.exec(candidate)?.[0].length ??
      WORD_END_PATTERN.exec(candidate)?.[0].length ??
      fitting;
    chunks.push(rest.slice(0, breakIndex));
    rest = rest.slice(breakIndex).trimStart();
  }
  return chunks;
}

/**
 * Reads the `fmt ` chunk of a WAV file.
 *
 * @param chunk - The content of the chunk.
 * @return The sample format.
 * @throws Error if the chunk does not describe uncompressed PCM audio.
 */
function readPcmFormat(chunk: Buffer): WavFormat {
  if (chunk.length < PCM_FORMAT_CHUNK_BYTES || chunk.readUInt16LE(0) !== PCM_FORMAT_TAG) {
    throw new Error('The WAV audio is not uncompressed PCM.');
  }
  const format = {
    channels: chunk.readUInt16LE(2),
    sampleRate: chunk.readUInt32LE(4),
    bitsPerSample: chunk.readUInt16LE(14),
  };
  if (!format.channels || !format.sampleRate || !format.bitsPerSample) {
    throw new Error('The WAV audio has an invalid sample format.');
  }
  return format;
}

/**
 * Returns the size of one sample frame, which holds one sample for every channel.
 *
 * @param format - The sample format.
 * @return The size of a frame in bytes.
 */
function frameBytes(format: WavFormat): number {
  return format.channels * Math.ceil(format.bitsPerSample / 8);
}

/**
 * Reads the sample format and the samples of a WAV file.
 *
 * The chunks of the file are walked one by one instead of assuming a header of 44 bytes, so
 * additional chunks in front of the samples are skipped.
 *
 * @param wav - The complete WAV file.
 * @return The sample format and the samples, cut to whole frames.
 * @throws Error if the file is not a WAV file with uncompressed PCM audio.
 */
function parseWav(wav: Buffer): WavAudio {
  const isWav =
    wav.length >= RIFF_HEADER_BYTES &&
    wav.toString('latin1', 0, 4) === 'RIFF' &&
    wav.toString('latin1', 8, 12) === 'WAVE';
  if (!isWav) throw new Error('The audio is not a WAV file.');

  let format: WavFormat | undefined;
  let offset = RIFF_HEADER_BYTES;
  while (offset + CHUNK_HEADER_BYTES <= wav.length) {
    const tag = wav.toString('latin1', offset, offset + 4);
    const start = offset + CHUNK_HEADER_BYTES;
    // A chunk cannot be longer than the rest of the file, whatever its header claims.
    const size = Math.min(wav.readUInt32LE(offset + 4), wav.length - start);

    if (tag === 'fmt ') {
      format = readPcmFormat(wav.subarray(start, start + size));
    } else if (tag === 'data') {
      if (!format) throw new Error('The WAV audio does not describe its sample format.');
      // A partial frame at the end would shift the samples of every part that follows.
      const wholeFrames = size - (size % frameBytes(format));
      return { format, samples: wav.subarray(start, start + wholeFrames) };
    }
    // Chunks are padded to an even number of bytes.
    offset = start + size + (size % 2);
  }
  throw new Error('The WAV audio contains no samples.');
}

/**
 * Creates the header of a WAV file with uncompressed PCM audio.
 *
 * @param format - The sample format.
 * @param sampleBytes - The size of the samples that follow the header.
 * @return The header, up to and including the size of the samples.
 */
function createWavHeader(format: WavFormat, sampleBytes: number): Buffer {
  const header = Buffer.alloc(
    RIFF_HEADER_BYTES + CHUNK_HEADER_BYTES + PCM_FORMAT_CHUNK_BYTES + CHUNK_HEADER_BYTES
  );
  header.write('RIFF', 0, 'latin1');
  // The file size counts everything after this field, including the padding of the samples.
  header.writeUInt32LE(header.length - 8 + sampleBytes + (sampleBytes % 2), 4);
  header.write('WAVE', 8, 'latin1');
  header.write('fmt ', 12, 'latin1');
  header.writeUInt32LE(PCM_FORMAT_CHUNK_BYTES, 16);
  header.writeUInt16LE(PCM_FORMAT_TAG, 20);
  header.writeUInt16LE(format.channels, 22);
  header.writeUInt32LE(format.sampleRate, 24);
  header.writeUInt32LE(format.sampleRate * frameBytes(format), 28);
  header.writeUInt16LE(frameBytes(format), 32);
  header.writeUInt16LE(format.bitsPerSample, 34);
  header.write('data', 36, 'latin1');
  header.writeUInt32LE(sampleBytes, 40);
  return header;
}

/**
 * Merges WAV files into a single WAV file that plays them one after the other.
 *
 * @param parts - The complete WAV files, in playing order.
 * @return One WAV file with a single header and the samples of all parts.
 * @throws Error if there are no parts, if a part is not a WAV file with uncompressed PCM audio,
 *     or if the parts differ in sample rate, channels or bit depth.
 */
export function mergeWavAudio(parts: Buffer[]): Buffer {
  if (parts.length === 0) throw new Error('There is no audio to merge.');

  const audios = parts.map(parseWav);
  const { format } = audios[0];
  const haveSameFormat = audios.every(
    audio =>
      audio.format.channels === format.channels &&
      audio.format.sampleRate === format.sampleRate &&
      audio.format.bitsPerSample === format.bitsPerSample
  );
  if (!haveSameFormat) throw new Error('The audio parts have different sample formats.');

  const samples = audios.map(audio => audio.samples);
  const sampleBytes = samples.reduce((total, part) => total + part.length, 0);
  // Chunks are padded to an even number of bytes.
  const padding = Buffer.alloc(sampleBytes % 2);
  return Buffer.concat([createWavHeader(format, sampleBytes), ...samples, padding]);
}
