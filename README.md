# cdk-s3-pull-sync

Scheduled serverless incremental **pull** of objects from an S3 bucket you can only read with access keys into a bucket in your own AWS account.

Typical case: a vendor gives you a bucket name plus read-only IAM user keys. You cannot ask them to set up replication, roles, event notifications or inventory.

## When NOT to use this

| You have | Use instead |
|---|---|
| Control of the source bucket (or its owner will configure it) | [S3 Replication](https://docs.aws.amazon.com/AmazonS3/latest/userguide/replication.html), cross-account supported |
| A one-time copy of existing objects with replication configured | S3 Batch Replication |
| Large migrations, on-prem or other clouds with an agent | AWS DataSync |
| A long-running host and no need for serverless | `rclone sync` or `aws s3 sync` |

## Usage

```ts
import { S3PullSync } from 'cdk-s3-pull-sync';

const vendorSecret = secretsmanager.Secret.fromSecretNameV2(this, 'VendorKeys', 'vendor/s3-read');
// secret JSON: {"accessKeyId": "...", "secretAccessKey": "..."}

const sync = new S3PullSync(this, 'VendorSync', {
  source: { bucket: 'vendor-exports', prefix: 'daily/', credentials: vendorSecret, region: 'eu-west-1' },
  target: { bucket: myBucket, prefix: 'vendor/' },
  schedule: events.Schedule.rate(Duration.hours(1)), // default
});

sync.alertTopic.addSubscription(new subs.EmailSubscription('data-team@example.com'));
```

Python:

```python
from cdk_s3_pull_sync import S3PullSync, PullSyncSource, PullSyncTarget

S3PullSync(self, "VendorSync",
    source=PullSyncSource(bucket="vendor-exports", prefix="daily/", credentials=vendor_secret),
    target=PullSyncTarget(bucket=my_bucket, prefix="vendor/"),
)
```

Set `scheduleEnabled: false` to create no schedule and start executions yourself. Passing `schedule` together with `scheduleEnabled: false` throws an error.

S3-compatible sources (Cloudflare R2, Wasabi, MinIO, Backblaze B2) work through `endpointUrl`. This is best effort: it is tested on AWS S3 only.

Tip: end prefixes with `/`. A prefix `daily` also matches `daily2/`.

## Deploy without CDK

A Serverless Application Repository (SAR) app with the same resources is built from this construct (`sar/`). It is not published yet. See [sar/README.md](sar/README.md) for its parameters.

## Requirements

- The vendor keys need `s3:ListBucket` on the source bucket (for the source prefix) plus `s3:GetObject` on the objects under it.
- Set `region` when the source bucket is in a different region than your stack.
- If you pass an imported secret or alert topic encrypted with a customer-managed KMS key, grant the construct's functions (or the topic's publishers) use of that key yourself.
- Add an `AbortIncompleteMultipartUpload` lifecycle rule to the target bucket. Large objects are copied with multipart uploads and an interrupted Lambda leaves parts behind that you pay for.

## How it works

Each run:

1. Lists the source and target prefixes once (in parallel) and merge-joins them by relative key. A folder marker object whose key equals the prefix is ignored.
2. Plans a copy when a key is missing in the target, the sizes differ or the source `LastModified` is newer than the target's. With `deleteExtraneous`, plans a delete for target-only keys.
3. Copies in parallel batches through a Step Functions Distributed Map. Manifests and results live in a construct-owned work bucket (expired after 14 days).
4. Writes `runs/<execution>/summary.json` and publishes per-key failures to the alert topic.

A run that finds nothing to do (`NothingToDo`) or skips because another execution is still running (`Skipped`) ends early and writes no `summary.json`.

If a whole copy or delete batch fails after retries (for example a Lambda crash or timeout), every key in that batch is reported as a per-key failure. The other batches keep syncing and the run still completes.

No state is stored between runs. A key that fails to copy still differs from the target, so the next run retries it automatically.

## Deletes

`deleteExtraneous` is off by default. **There is no safety guard: if the source lists successfully as empty, every target key under the target prefix is deleted.** A listing error (expired keys, access denied) always fails the run before anything is deleted.

## Alerts

- Per-key copy or delete failures, including every key of a batch whose worker failed after retries: one SNS message per run with counts, up to 20 failed keys and a link to the full list in the work bucket. The execution still succeeds.
- Infrastructure failures (listing errors in Plan, Report errors, Distributed Map failures): the execution fails and a CloudWatch alarm on `ExecutionsFailed` notifies the same topic.

## Cost

Every run lists both prefixes: about $0.005 per million objects per bucket. In the cross-account case the source owner pays for source LIST requests unless Requester Pays is enabled.

## Limits

- Plan lists both sides in parallel within one 15-minute Lambda invocation. The practical ceiling is a few million keys in total per run, depending on key length and endpoint latency. Measure on your bucket. For larger buckets shard by prefix with one construct per prefix.
- Single objects larger than about 40 GB may not copy within one Lambda invocation.
- One-way only. Versions, tags and ACLs are not synced. Content headers and user metadata are.
- Changes made directly to target objects are not detected when the size is unchanged.
- A source overwrite with an unchanged size within the same second as the previous copy is not detected, because `LastModified` has one-second precision. On S3-compatible endpoints source clock skew can hide changes the same way.

## Development

```bash
npx projen build   # compile, jsii, jest + pytest, SAR template check
integ/run.sh       # deploys to your AWS account and runs an end-to-end check
integ/run.sh destroy
```

## License

Apache-2.0
