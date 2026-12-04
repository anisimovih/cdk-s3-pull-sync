#!/usr/bin/env bash
# Manual end-to-end check. Deploys to the current AWS credentials' account, runs two syncs and verifies.
# Usage: integ/run.sh            (deploy + test)
#        integ/run.sh destroy    (tear down)
set -euo pipefail
cd "$(dirname "$0")/.."
STACK=S3PullSyncInteg
CDK=(npx --yes aws-cdk@2 --app 'npx ts-node --prefer-ts-exts integ/app.ts')

if [[ "${1:-}" == "destroy" ]]; then
  "${CDK[@]}" destroy --force "$STACK"
  exit 0
fi

"${CDK[@]}" deploy --require-approval never "$STACK"

output() {
  aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
SRC=$(output SourceBucket)
DST=$(output TargetBucket)
SM=$(output StateMachineArn)

run_sync() {
  local arn status
  arn=$(aws stepfunctions start-execution --state-machine-arn "$SM" --query executionArn --output text)
  local deadline=$((SECONDS + 1800))
  while true; do
    status=$(aws stepfunctions describe-execution --execution-arn "$arn" --query status --output text)
    [[ "$status" != "RUNNING" ]] && break
    if (( SECONDS > deadline )); then
      echo "FAIL: execution $arn still running after 30 minutes"
      exit 1
    fi
    sleep 5
  done
  echo "Execution $arn finished: $status"
  [[ "$status" == "SUCCEEDED" ]]
}

expect_target() {
  local actual
  actual=$(aws s3api list-objects-v2 --bucket "$DST" --prefix out/ --query 'Contents[].Key' --output text | tr '\t' '\n' | LC_ALL=C sort | tr '\n' ' ')
  if [[ "$actual" != "$1" ]]; then
    echo "FAIL: target keys '$actual' != expected '$1'"
    exit 1
  fi
  echo "OK: target keys $actual"
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo one > "$tmp/a.txt"; echo two > "$tmp/b.txt"; echo three > "$tmp/c.txt"
aws s3 cp "$tmp/a.txt" "s3://$SRC/in/a.txt" --content-type text/plain
aws s3 cp "$tmp/b.txt" "s3://$SRC/in/b.txt"
aws s3 cp "$tmp/c.txt" "s3://$SRC/in/nested/c.txt"
aws s3 cp "$tmp/a.txt" "s3://$SRC/elsewhere/ignored.txt"

run_sync
expect_target "out/a.txt out/b.txt out/nested/c.txt "

echo changed-content > "$tmp/b.txt"
aws s3 cp "$tmp/b.txt" "s3://$SRC/in/b.txt"
aws s3 rm "s3://$SRC/in/a.txt"

run_sync
expect_target "out/b.txt out/nested/c.txt "
if [[ "$(aws s3 cp "s3://$DST/out/b.txt" -)" == "changed-content" ]]; then
  echo "OK: overwrite synced"
else
  echo "FAIL: out/b.txt was not updated"
  exit 1
fi

echo "Integration test passed. Run 'integ/run.sh destroy' to clean up."
