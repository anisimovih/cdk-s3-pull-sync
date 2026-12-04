# Changelog

## Unreleased

- Serverless Application Repository template built from the construct (`sar/`), with deploy-time parameters for every option and an optional customer-managed KMS key for the source secret. Not published yet.
- New optional `stateMachineName` prop.
- Target `s3:ListBucket` no longer carries an `s3:prefix` condition when the target prefix is a deploy-time token.

## 0.1.0

- Initial release: `S3PullSync` construct for a scheduled, stateless, incremental one-way pull from a bucket you can only read with access keys (AWS S3 or S3-compatible via `endpointUrl`) into your own bucket.
- Step Functions Distributed Maps for parallel copy and optional delete batches; failed batches are reported as per-key failures instead of blocking the run.
- Per-run `summary.json`, SNS alerts for per-key failures and a CloudWatch alarm for failed executions.
- Python 3.13 Lambdas with no third-party dependencies; TypeScript and Python (PyPI) bindings via jsii.
