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

# The video to upload is the optional first argument. The default, test_data/test.mp4, is
# git-ignored and has to be provided locally.
VIDEO="${1:-test_data/test.mp4}"

if [ ! -f "$VIDEO" ]; then
  echo "Error: Video file '$VIDEO' not found."
  echo "Pass an MP4 video as the first argument (bash test.sh path/to/video.mp4) or save one as"
  echo "test_data/test.mp4, which is git-ignored and therefore not part of the repository."
  exit 1
fi

BASE_URL="${BASE_URL:-http://localhost:3000}"

echo "Testing /api/analyze route with $VIDEO..."
echo "Please make sure your Next.js server is running on $BASE_URL in another terminal."
echo "This endpoint analyzes the video with Vertex AI Gemini in a single call."

# Provide a sample prompt similar to what the UI might send
PROMPT="Analyze this video and identify distinct scenes. For each scene, describe the visual content, any text visible on screen, and the spoken words."
MODEL="gemini-4-hydrogen"

HTTP_STATUS=$(curl -sS -w '%{http_code}' -X POST "${BASE_URL}/api/analyze" \
  -F "file=@\"${VIDEO}\";type=video/mp4" \
  -F "prompt=$PROMPT" \
  -F "model=$MODEL" \
  -o analyze_result_tmp.json) || {
  echo "Error: curl request to ${BASE_URL}/api/analyze failed."
  rm -f analyze_result_tmp.json
  exit 1
}

echo ""
if [ -s analyze_result_tmp.json ]; then
  # Use python to format the JSON to avoid any shell interpretation bugs
  if python3 -c 'import sys, json; print(json.dumps(json.load(sys.stdin), indent=4))' < analyze_result_tmp.json > analyze_result.json; then
    rm -f analyze_result_tmp.json
    if [[ "$HTTP_STATUS" =~ ^2[0-9]{2}$ ]]; then
      echo "Done! Result saved to analyze_result.json (HTTP ${HTTP_STATUS})."
      echo "Here is a preview of the final analysis output:"
      head -n 50 analyze_result.json
    else
      echo "Error: /api/analyze returned HTTP ${HTTP_STATUS}. Response saved to analyze_result.json:"
      cat analyze_result.json
      exit 1
    fi
  else
    echo "Error formatting JSON (HTTP ${HTTP_STATUS}). The raw response was:"
    cat analyze_result_tmp.json
    mv analyze_result_tmp.json analyze_result.json
    exit 1
  fi
else
  echo "Error: analyze_result_tmp.json is empty or was not created (HTTP ${HTTP_STATUS})."
  echo "Check your Next.js server logs for any errors."
  rm -f analyze_result_tmp.json
  exit 1
fi
