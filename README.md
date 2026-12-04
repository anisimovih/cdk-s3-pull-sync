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

## How it works

Each run:

1. Lists the source and target prefixes once and merge-joins them by relative key.
2. Plans a copy when a key is missing in the target, the sizes differ or the source `LastModified` is newer than the target's. With `deleteExtraneous`, plans a delete for target-only keys.
3. Copies in parallel batches through a Step Functions Distributed Map. Manifests and results live in a construct-owned work bucket (expired after 14 days).
4. Writes `runs/<execution>/summary.json` and emails per-key failures through the alert topic.

No state is stored between runs. A key that fails to copy still differs from the target, so the next run retries it automatically.

## Deletes

`deleteExtraneous` is off by default. **There is no safety guard: if the source lists successfully as empty, every target key under the target prefix is deleted.** A listing error (expired keys, access denied) always fails the run before anything is deleted.

## Alerts

- Per-key copy or delete failures: one SNS message per run with counts, up to 20 failed keys and a link to the full list. The execution still succeeds.
- Infrastructure failures (listing errors, Lambda errors after retries): a CloudWatch alarm on `ExecutionsFailed` notifies the same topic.

## Cost

Every run lists both prefixes: about $0.005 per million objects per bucket. In the cross-account case the source owner pays for source LIST requests unless Requester Pays is enabled.

## Limits

- About 5 million keys per run (Plan must list both sides within 15 minutes).
- Single objects larger than about 40 GB may not copy within one Lambda invocation.
- One-way only. Versions, tags and ACLs are not synced. Content headers and user metadata are.
- Changes made directly to target objects are not detected when the size is unchanged.

## Development

```bash
npx projen build   # compile, jsii, jest + pytest
integ/run.sh       # deploys to your AWS account and runs an end-to-end check
integ/run.sh destroy
```

## License

Apache-2.0
