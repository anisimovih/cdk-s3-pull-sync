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
  if [[ "$status" != "SUCCEEDED" ]]; then
    echo "FAIL: execution $arn ended with $status"
    exit 1
  fi
  LAST_OUTPUT=$(aws stepfunctions describe-execution --execution-arn "$arn" --query output --output text)
  echo "Summary: $LAST_OUTPUT"
}

# Confirms Report parsed the Distributed Map result files: expect_summary <copied> <failed> <deleted> <deleteFailed>
expect_summary() {
  local actual
  actual=$(python3 -c 'import json, sys; s = json.loads(sys.argv[1]); print(s["copied"], s["failed"], s["deleted"], s["deleteFailed"])' "$LAST_OUTPUT")
  if [[ "$actual" == "$1 $2 $3 $4" ]]; then
    echo "OK: summary copied/failed/deleted/deleteFailed = $actual"
  else
    echo "FAIL: summary copied/failed/deleted/deleteFailed = '$actual', expected '$1 $2 $3 $4'"
    exit 1
  fi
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

expect_content() {
  local actual
  actual=$(aws s3 cp "s3://$DST/$1" -)
  if [[ "$actual" == "$2" ]]; then
    echo "OK: $1 has content '$2'"
  else
    echo "FAIL: $1 has content '$actual', expected '$2'"
    exit 1
  fi
}

expect_head() {
  local actual
  actual=$(aws s3api head-object --bucket "$DST" --key "$1" --query "$2" --output text)
  if [[ "$actual" == "$3" ]]; then
    echo "OK: $1 $2 = $actual"
  else
    echo "FAIL: $1 $2 = '$actual', expected '$3'"
    exit 1
  fi
}

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
echo one > "$tmp/a.txt"; echo two > "$tmp/b.txt"; echo three > "$tmp/c.txt"; echo '{"m": 1}' > "$tmp/meta.json"
aws s3 cp "$tmp/a.txt" "s3://$SRC/in/a.txt" --content-type text/plain
aws s3 cp "$tmp/b.txt" "s3://$SRC/in/b.txt"
aws s3 cp "$tmp/c.txt" "s3://$SRC/in/nested/c.txt"
aws s3 cp "$tmp/meta.json" "s3://$SRC/in/meta.json" --content-type application/json --metadata origin=vendor,batch=7
aws s3 cp "$tmp/a.txt" "s3://$SRC/elsewhere/ignored.txt"

run_sync
expect_summary 4 0 0 0
expect_target "out/a.txt out/b.txt out/meta.json out/nested/c.txt "
expect_content out/b.txt two
expect_head out/meta.json ContentType application/json
expect_head out/meta.json Metadata.origin vendor
expect_head out/meta.json Metadata.batch 7

# LastModified has one-second precision: wait so the same-size overwrite gets a newer timestamp.
sleep 2
echo TWO > "$tmp/b.txt"
aws s3 cp "$tmp/b.txt" "s3://$SRC/in/b.txt"
echo changed-content > "$tmp/c.txt"
aws s3 cp "$tmp/c.txt" "s3://$SRC/in/nested/c.txt"
aws s3 rm "s3://$SRC/in/a.txt"

run_sync
expect_summary 2 0 1 0
expect_target "out/b.txt out/meta.json out/nested/c.txt "
expect_content out/b.txt TWO
expect_content out/nested/c.txt changed-content

echo "Integration test passed. Run 'integ/run.sh destroy' to clean up."
