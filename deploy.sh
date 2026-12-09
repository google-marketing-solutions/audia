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

# Exit on error, unset variables, and pipeline failures
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# Load configuration and export it to the helper scripts
if [[ ! -f configuration.env ]]; then
  echo "Error: configuration.env not found. Copy configuration.env.template and fill it in."
  exit 1
fi
set -a
# shellcheck source=/dev/null
source configuration.env
set +a

# Check if variables are set
if [[ -z "${GCP_PROJECT_ID:-}" ]]; then
  echo "Error: Please set your GCP_PROJECT_ID in configuration.env"
  exit 1
fi

if [[ -z "${GCS_BUCKET_NAME:-}" ]]; then
  echo "Error: Please set your GCS_BUCKET_NAME in configuration.env"
  exit 1
fi

if [[ -z "${REGION:-}" ]]; then
  echo "Error: Please set your REGION in configuration.env"
  exit 1
fi

if [[ "$REGION" != "global" && "$REGION" != "us" && "$REGION" != "eu" ]]; then
  echo "Error: REGION must be one of: global, us, or eu (got '$REGION'). Please check configuration.env."
  exit 1
fi

if [[ -z "${CLOUD_RUN_REGION:-}" ]]; then
  echo "Error: Please set your CLOUD_RUN_REGION in configuration.env"
  exit 1
fi

if [[ -z "${SERVICE_NAME:-}" ]]; then
  echo "Error: Please set your SERVICE_NAME in configuration.env"
  exit 1
fi

# Fail fast: Run local clean install, tests, lint, and build before uploading to Cloud Build
echo "Starting local pre-flight checks..."
npm ci
npm test
npm run lint
npm run build
echo "Local test, lint, and build checks passed! Proceeding to Cloud Build..."

# Run setup script to enable APIs, create Artifact Registry and GCS resources, and bind IAM roles
echo "Running setup script..."
bash ./setup.sh

# Define the Artifact Registry image path
IMAGE_NAME="${CLOUD_RUN_REGION}-docker.pkg.dev/${GCP_PROJECT_ID}/${SERVICE_NAME}/${SERVICE_NAME}"

# Build and push the Docker image using Google Cloud Build
gcloud builds submit --tag "$IMAGE_NAME" --project="$GCP_PROJECT_ID"

# Construct the service account email
SERVICE_ACCOUNT_EMAIL="${SERVICE_NAME}@${GCP_PROJECT_ID}.iam.gserviceaccount.com"

# Deploy the image to Google Cloud Run.
# Only pass the runtime variables read by the server; increased memory and timeout cover
# up to 31 MiB video upload buffering (within Cloud Run's 32 MiB limit) and Gemini analysis calls.
gcloud run deploy "$SERVICE_NAME" \
  --project="$GCP_PROJECT_ID" \
  --image="$IMAGE_NAME" \
  --region="$CLOUD_RUN_REGION" \
  --set-env-vars="GCP_PROJECT_ID=${GCP_PROJECT_ID},GCS_BUCKET_NAME=${GCS_BUCKET_NAME},REGION=${REGION}" \
  --service-account="$SERVICE_ACCOUNT_EMAIL" \
  --memory=1Gi \
  --timeout=900 \
  --no-allow-unauthenticated \
  --iap

# Grant the deploying principal access now that the IAP resource exists
bash ./grant_access.sh
