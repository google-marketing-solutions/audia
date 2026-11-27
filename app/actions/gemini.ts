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

"use server";

import {GoogleGenAI} from '@google/genai';
import {getVertexLocation, isSupportedModel, toClientErrorDetails} from '@/app/lib/validation';

/**
 * Generates content using Vertex AI Gemini and returns the generated text.
 *
 * Failures are returned instead of thrown: Next.js withholds the message of an error thrown by
 * a Server Action in production builds, so it would never reach the user.
 *
 * @param prompt - The prompt to send to the model.
 * @param model - The identifier of the Gemini model to use.
 * @param schema - Optional JSON schema the response has to follow.
 * @return The generated text, or an error message that is safe to show to the user.
 */
export async function generateContentAction(
  prompt: string,
  model: string,
  schema?: Record<string, unknown>
): Promise<{text?: string; error?: string}> {
  if (!isSupportedModel(model)) {
    return { error: 'Unsupported model.' };
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    return { error: 'A prompt is required.' };
  }

  try {
    const project = process.env.GCP_PROJECT_ID;
    if (!project || project === 'undefined') {
      throw new Error(
        'GCP_PROJECT_ID is not configured. Please set GCP_PROJECT_ID in configuration.env or environment variables.'
      );
    }
    const ai = new GoogleGenAI({
      vertexai: true,
      project,
      location: getVertexLocation(),
    });

    const config: Record<string, unknown> = {};
    if (schema) {
      config.responseMimeType = "application/json";
      config.responseSchema = schema;
    }

    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      ...(Object.keys(config).length > 0 && { config }),
    });

    return {
      text: response.text,
    };
  } catch (error) {
    const details = toClientErrorDetails('Error in generateContentAction', error);
    return { error: details ?? 'Error generating content. Please check the server logs.' };
  }
}
