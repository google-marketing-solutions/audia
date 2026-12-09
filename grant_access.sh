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

# Grants the deploying principal access to the IAP protected Cloud Run service.
#
# The binding is scoped to the service itself instead of the project, so the principal does
# not gain access to the other IAP protected services running in the same project.
# Additional principals can be granted access afterwards with
# `gcloud iap web add-iam-policy-binding`.
# IAP only exposes its IAM resource once the service exists, therefore this script has to
# run after the Cloud Run deployment.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

# --- Configuration ---
if [[ -f configuration.env ]]; then
  set -a
  # shellcheck source=/dev/null
  source configuration.env
  set +a
fi

if [[ -n "${IAP_MEMBERS:-}" ]]; then
  echo "Warning: IAP_MEMBERS in configuration.env is no longer used and was ignored."
  echo "         Existing IAP bindings are unchanged. Grant access to additional principals with"
  echo "         'gcloud iap web add-iam-policy-binding' (see README.md)."
fi

if [[ -z "${GCP_PROJECT_ID:-}" ]] || [[ -z "${SERVICE_NAME:-}" ]] || [[ -z "${CLOUD_RUN_REGION:-}" ]]; then
  echo "Error: Please set GCP_PROJECT_ID, SERVICE_NAME and CLOUD_RUN_REGION in configuration.env"
  exit 1
fi

IAP_ROLE="roles/iap.httpsResourceAccessor"

# Only the deploying principal is granted access so that a fresh deployment stays reachable.
CURRENT_USER=$(gcloud config get-value account 2>/dev/null || true)
if [[ -z "$CURRENT_USER" ]]; then
  echo "Error: No active gcloud account. Run 'gcloud auth login' first."
  exit 1
fi
if [[ "$CURRENT_USER" == *.gserviceaccount.com ]]; then
  MEMBER="serviceAccount:${CURRENT_USER}"
else
  MEMBER="user:${CURRENT_USER}"
fi

echo "Granting IAP access on '$SERVICE_NAME' in '$CLOUD_RUN_REGION' to $MEMBER..."
gcloud iap web add-iam-policy-binding \
  --resource-type=cloud-run \
  --service="$SERVICE_NAME" \
  --region="$CLOUD_RUN_REGION" \
  --project="$GCP_PROJECT_ID" \
  --member="$MEMBER" \
  --role="$IAP_ROLE" \
  --quiet > /dev/null
echo "IAP access granted."

# Only the IAP service agent should be able to invoke the service. Anything else could reach
# the container without passing the IAP login, so it is reported instead of silently ignored.
PROJECT_NUMBER=$(gcloud projects describe "$GCP_PROJECT_ID" --format="value(projectNumber)")
IAP_SERVICE_AGENT="service-${PROJECT_NUMBER}@gcp-sa-iap.iam.gserviceaccount.com"

echo "Ensuring IAP service agent can invoke '$SERVICE_NAME'..."
gcloud run services add-iam-policy-binding "$SERVICE_NAME" \
  --region="$CLOUD_RUN_REGION" \
  --project="$GCP_PROJECT_ID" \
  --member="serviceAccount:${IAP_SERVICE_AGENT}" \
  --role="roles/run.invoker" \
  --quiet > /dev/null

echo "Checking who can invoke '$SERVICE_NAME'..."

SERVICE_INVOKERS=$(gcloud run services get-iam-policy "$SERVICE_NAME" \
  --region="$CLOUD_RUN_REGION" \
  --project="$GCP_PROJECT_ID" \
  --flatten="bindings[].members" \
  --filter="bindings.role=roles/run.invoker AND NOT bindings.members:${IAP_SERVICE_AGENT}" \
  --format="value(bindings.members)")

if [[ -n "$SERVICE_INVOKERS" ]]; then
  echo "Warning: these principals can invoke the service directly:"
  echo "$SERVICE_INVOKERS" | sed 's/^/     /'
  echo "     Remove them so that only IAP can reach the container."
fi

PROJECT_INVOKERS=$(gcloud projects get-iam-policy "$GCP_PROJECT_ID" \
  --flatten="bindings[].members" \
  --filter="bindings.role=roles/run.invoker AND NOT bindings.members:${IAP_SERVICE_AGENT}" \
  --format="value(bindings.members)")

if [[ -n "$PROJECT_INVOKERS" ]]; then
  echo "Warning: these principals hold 'roles/run.invoker' on the whole project:"
  echo "$PROJECT_INVOKERS" | sed 's/^/     /'
  echo "     IAP still blocks them at the ingress, but the role should be scoped to the"
  echo "     services that actually need it. Other services in the project may rely on"
  echo "     the role, so review before removing."
fi

echo "Access configuration complete."
