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

import type {NextConfig} from "next";
import {version} from "./package.json";

/** Baseline security headers sent with every response. */
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
];

/**
 * Largest request body that reaches the API routes intact.
 *
 * proxy.ts runs for every API request, and Next.js keeps only the first 10 MB of a request body
 * that passes a proxy unless this limit is raised. Larger video uploads would arrive truncated
 * and fail to parse. The value covers MAX_UPLOAD_BYTES (31 MiB) from app/lib/validation.ts plus
 * the FORM_OVERHEAD_BYTES (1 MiB) allowance of app/api/analyze/route.ts, fitting within Cloud
 * Run's 32 MiB HTTP/1.1 request body limit.
 */
const PROXY_MAX_BODY_BYTES = 32 * 1024 * 1024;

const nextConfig: NextConfig = {
  // Values listed here are inlined into the client and server bundles at build time. Server-side
  // settings such as GCP_PROJECT_ID, GCS_BUCKET_NAME and REGION are read from the runtime
  // environment instead, so they never reach the browser.
  env: {
    APP_VERSION: version,
  },
  poweredByHeader: false,
  experimental: {
    proxyClientMaxBodySize: PROXY_MAX_BODY_BYTES,
  },
  async headers() {
    return [{ source: '/:path*', headers: SECURITY_HEADERS }];
  },
};

// Next.js requires the configuration to be the default export.
// tslint:disable-next-line:no-default-export
export default nextConfig;
