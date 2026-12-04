#!/usr/bin/env bash
# Package and publish the SAR application. See sar/PUBLISHING.md.
set -euo pipefail

bucket=${1:?usage: sar/publish.sh <artifact-bucket> [region]}
region=${2:-us-east-1}

cd "$(dirname "$0")/.."
npx projen sar:synth
sam package \
  --template-file sar/build/template.json \
  --s3-bucket "$bucket" \
  --region "$region" \
  --output-template-file sar/build/packaged.yaml
sam publish --template sar/build/packaged.yaml --region "$region"
