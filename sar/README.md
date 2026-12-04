# s3-pull-sync

Scheduled serverless incremental **pull** of objects from an S3 bucket you can only read with access keys into a bucket in your own AWS account. Typical case: a vendor gives you a bucket name plus read-only IAM user keys.

Each run lists the source and target prefixes, copies keys that are missing, have a different size or are newer in the source, and optionally deletes target-only keys. It runs on Step Functions Distributed Maps and Lambda; no state is stored between runs.

Full documentation: https://github.com/anisimovih/cdk-s3-pull-sync

## Before you deploy

1. Create a Secrets Manager secret in the deployment region with JSON `{"accessKeyId": "...", "secretAccessKey": "..."}` for the source. Use its full ARN for `SourceSecretArn`.
2. The keys need `s3:ListBucket` on the source bucket and `s3:GetObject` on the objects under the source prefix.
3. The target bucket must already exist in the deployment account.

## Parameters

| Parameter | Default | Meaning |
|---|---|---|
| `SourceBucket` | required | Bucket to pull from |
| `SourceSecretArn` | required | Full ARN of the credentials secret |
| `TargetBucketName` | required | Bucket in this account to sync into |
| `SourcePrefix` | empty | Only keys under this prefix are synced. End it with `/` |
| `TargetPrefix` | empty | Prefix that replaces the source prefix in target keys |
| `SourceSecretKmsKeyArn` | empty | Customer-managed KMS key ARN of the secret, if it does not use `aws/secretsmanager` |
| `SourceRegion` | empty (stack region) | Region of the source bucket |
| `SourceEndpointUrl` | empty (AWS S3) | Endpoint of an S3-compatible store (best effort) |
| `ScheduleExpression` | `rate(1 hour)` | EventBridge schedule expression |
| `ScheduleEnabled` | `true` | `false` creates a disabled schedule; start executions yourself |
| `DeleteExtraneous` | `false` | Delete target keys that no longer exist in the source |
| `MaxConcurrency` | `100` | Maximum parallel copy batches (1-10000) |
| `CopyBatchSize` | `25` | Keys per copy worker invocation (1-1000) |
| `AlertEmail` | empty | Email subscribed to failure alerts (confirm the subscription email) |

**`DeleteExtraneous` has no safety guard: if the source lists successfully as empty, every target key under the target prefix is deleted.**

Deploying needs the `CAPABILITY_IAM` and `CAPABILITY_RESOURCE_POLICY` acknowledgements: the app creates Lambda and Step Functions roles plus bucket and topic policies.

## Results and alerts

Each run writes `runs/<execution>/summary.json` to the stack's work bucket. Per-key failures and failed executions are published to the stack's SNS alert topic.
