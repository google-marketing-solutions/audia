# Audia

Audia is a web application prototype that uses AI to generate audio descriptions for videos, enhancing accessibility for visually impaired users. It leverages Google's Gemini models to analyze video content and generate descriptive text, which is then converted to speech using advanced Text-to-Speech (TTS) models.

## European Accessibility Act (EAA)

This solution can assist organizations in complying with the [European Accessibility Act (EAA)](https://eur-lex.europa.eu/eli/dir/2019/882/oj). The EAA requires certain products and services, including audiovisual media services, to be accessible to persons with disabilities. By automatically generating audio descriptions, this tool helps meet the requirement for making video content perceivable to visually impaired users.

## Getting Started

### Prerequisites

- **Node.js >= 22** and **npm >= 11** (required to enforce `allowScripts` in `package.json`)
- **[Google Cloud CLI (`gcloud`)](https://cloud.google.com/sdk/docs/install)**
- A billing-enabled **Google Cloud project**

### Configuration

Copy `configuration.env.template` to `configuration.env` and fill in your settings:

- `GCP_PROJECT_ID`: Your Google Cloud project ID.
- `GCS_BUCKET_NAME`: Cloud Storage bucket used to temporarily stage uploaded videos during analysis.
- `REGION`: Vertex AI endpoint location. Keep the default `global`. It is the only supported value, because the Gemini models the app offers are not served on regional endpoints such as `us-central1`.
- `CLOUD_RUN_REGION`: Region for Cloud Run, Artifact Registry, and `GCS_BUCKET_NAME` (for example `us-central1`).
- `SERVICE_NAME`: Name for the Cloud Run service, Artifact Registry repository, and runtime service account (6–30 lowercase letters, digits, or hyphens, starting with a letter).

### Run locally

1. Authenticate with Google Cloud, set Application Default Credentials (ADC), and provision the required APIs and upload bucket:

   ```bash
   gcloud auth login
   gcloud auth application-default login
   bash setup.sh
   ```

2. Install dependencies and start the development server (`run_local.sh` loads `configuration.env` and automatically sets `GOOGLE_CLOUD_QUOTA_PROJECT` to `GCP_PROJECT_ID` for local ADC calls):

   ```bash
   npm ci
   bash run_local.sh
   ```

3. Open [http://localhost:3000](http://localhost:3000) in your browser.

### Deploy

```bash
bash deploy.sh
```

The deployment script:

- Runs local pre-flight checks (`npm ci`, `npm run lint`, and `npm run build`) before submitting the build.
- Enables required Google Cloud APIs, builds the container image in Cloud Build, and pushes it to a dedicated regional Artifact Registry repository, with write access scoped to that repository for the project's default Cloud Build service account.
- Deploys to Cloud Run with `--no-allow-unauthenticated` behind Identity-Aware Proxy (IAP), grants `roles/run.invoker` to the IAP service agent, and grants IAP access only to the deploying principal.
- Runs the service as a dedicated service account with `Vertex AI User` and `Logs Writer` on the project and `Storage Object Admin` only on `GCS_BUCKET_NAME`.
- Creates `GCS_BUCKET_NAME` if needed, with uniform bucket-level access, public access prevention, and a lifecycle rule that deletes leftover objects under `video-intelligence/` after one day (existing bucket lifecycle rules are left unchanged). Uploaded videos are deleted right after analysis.

**Projects outside an organization:** if the project is not inside a Google Cloud organization, the `gcloud run deploy --iap` call in `deploy.sh` warns that IAP may require initial setup via the Cloud Console. In that case, use the Cloud Run UI to enable IAP for the first time in the project (see the [Cloud Run documentation](https://cloud.google.com/run/docs/securing/identity-aware-proxy-cloud-run#custom-oauth-client)).

**Granting access to other people:** `deploy.sh` grants IAP access only to the deploying principal. To let further principals open the app, run the following command with the values from `configuration.env` and a principal such as `user:jane@example.com` or `group:team@example.com` as `<MEMBER>`:

```bash
gcloud iap web add-iam-policy-binding \
  --resource-type=cloud-run \
  --service=<SERVICE_NAME> \
  --region=<CLOUD_RUN_REGION> \
  --project=<GCP_PROJECT_ID> \
  --member=<MEMBER> \
  --role=roles/iap.httpsResourceAccessor
```

**Upgrading an existing deployment:** earlier internal versions granted `Storage Object Admin` on the whole project. `setup.sh` prints the command to remove that binding if it still exists.

## Known limitations

Uploaded video files are analyzed with the Video Intelligence API, which Google has deprecated and will shut down on September 14, 2027 (see the [Video Intelligence API deprecations page](https://docs.cloud.google.com/video-intelligence/docs/deprecations)). The upload analysis has to be moved to Gemini before that date, otherwise uploads stop working. YouTube links are analyzed with Gemini only and are not affected.

## Security

Use a dedicated Google Cloud project or bucket for this solution, and only upload videos you have the rights to process. See [SECURITY.md](SECURITY.md) for how to report vulnerabilities.

## AI Labeling

> **Note:** This solution uses AI to edit or generate assets for your ads. Whether your content requires labeling depends on the nature of your assets, where your ads serve, and specific legal obligations that apply to you. In some circumstances Google may automatically apply a label. Please consult with your legal team to determine if/when a label is required for your ads. You can add labels in Google's Ads products using the [AI label setting](https://support.google.com/google-ads/answer/17140115).

## Disclaimer

Copyright Google LLC. Supported by Google LLC and/or its affiliate(s). This solution, including any related sample code or data, is made available on an "as is," "as available," and "with all faults" basis, solely for illustrative purposes, and without warranty or representation of any kind. This solution is experimental, unsupported and provided solely for your convenience. Your use of it is subject to your agreements with Google, as applicable, and may constitute a beta feature as defined under those agreements. To the extent that you make any data available to Google in connection with your use of the solution, you represent and warrant that you have all necessary and appropriate rights, consents and permissions to permit Google to use and process that data. By using any portion of this solution, you acknowledge, assume and accept all risks, known and unknown, associated with its usage and any processing of data by Google, including with respect to your deployment of any portion of this solution in your systems, or usage in connection with your business, if at all. In connection with this solution, you will not provide to Google any personally identifiable information, personal information or personal data.

This is not an official Google product.
