#!/bin/bash
# Copyright 2026 Google LLC.
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# Exports all configuration.env variables so the Next.js dev server can read them.
if [[ -f configuration.env ]]; then
  set -a
  # shellcheck source=/dev/null
  source configuration.env
  set +a
fi

# Bill local ADC calls (Vertex AI, Text-to-Speech, Cloud Storage) to GCP_PROJECT_ID
# without modifying the user's global ADC file.
if [[ -n "${GCP_PROJECT_ID:-}" && -z "${GOOGLE_CLOUD_QUOTA_PROJECT:-}" && -z "${GOOGLE_APPLICATION_CREDENTIALS:-}" ]]; then
  export GOOGLE_CLOUD_QUOTA_PROJECT="$GCP_PROJECT_ID"
fi

# Bind to loopback so the local dev server is not exposed on the network and Next.js detects
# port conflicts on localhost (falling back to the next free port automatically).
if [[ $# -gt 0 ]]; then
  npm run dev -- -H localhost "$@"
else
  npm run dev -- -H localhost
fi
