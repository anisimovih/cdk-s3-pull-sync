# Publishing the SAR app

The template is generated from the `S3PullSync` construct by `sar/stack.ts` and `sar/synth.ts`. `npx projen sar:synth` (part of `npx projen test`) writes and validates `sar/build/template.json`; it needs no AWS access.

## One-time setup

Needs the AWS SAM CLI and credentials for the publishing account.

1. Use `us-east-1` or `us-east-2`: apps shared publicly must be published there.
2. Create an artifact bucket in that region and allow SAR to read it:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Service": "serverlessrepo.amazonaws.com" },
    "Action": "s3:GetObject",
    "Resource": "arn:aws:s3:::<bucket>/*",
    "Condition": { "StringEquals": { "aws:SourceAccount": "<account-id>" } }
  }]
}
```

## Each release

The SAR version comes from `package.json`; publish after the npm release of the same version.

```bash
sar/publish.sh <artifact-bucket> us-east-1
```

This runs `sar:synth`, `sam package` (uploads the Lambda code, README and LICENSE) and `sam publish`. A new version of an existing application is added on each run; SAR rejects a version that already exists.

The first publish creates a private application. To share it publicly (once):

```bash
aws serverlessrepo put-application-policy --region us-east-1 \
  --application-id <application-arn> \
  --statements Principals='*',Actions=Deploy
```
