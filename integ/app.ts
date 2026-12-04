import { App, CfnOutput, RemovalPolicy, SecretValue, Stack } from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { S3PullSync } from '../src';

const app = new App();
const stack = new Stack(app, 'S3PullSyncInteg');

// Simulates the vendor: a bucket readable only through an IAM user's access keys.
const source = new s3.Bucket(stack, 'Source', { removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true });
const vendorUser = new iam.User(stack, 'VendorReader');
source.grantRead(vendorUser);
const accessKey = new iam.AccessKey(stack, 'VendorKey', { user: vendorUser });
const vendorSecret = new secretsmanager.Secret(stack, 'VendorSecret', {
  secretObjectValue: {
    accessKeyId: SecretValue.unsafePlainText(accessKey.accessKeyId),
    secretAccessKey: accessKey.secretAccessKey,
  },
});

const target = new s3.Bucket(stack, 'Target', { removalPolicy: RemovalPolicy.DESTROY, autoDeleteObjects: true });

const sync = new S3PullSync(stack, 'Sync', {
  source: { bucket: source.bucketName, prefix: 'in/', credentials: vendorSecret },
  target: { bucket: target, prefix: 'out/' },
  scheduleEnabled: false,
  deleteExtraneous: true,
});

new CfnOutput(stack, 'SourceBucket', { value: source.bucketName });
new CfnOutput(stack, 'TargetBucket', { value: target.bucketName });
new CfnOutput(stack, 'StateMachineArn', { value: sync.stateMachine.stateMachineArn });
