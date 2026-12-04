import { App, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { S3PullSync, S3PullSyncProps } from '../src';

function synth(overrides: Partial<S3PullSyncProps> = {}): Template {
  const app = new App();
  const stack = new Stack(app, 'Test', { env: { account: '111111111111', region: 'us-east-1' } });
  const secret = new secretsmanager.Secret(stack, 'VendorSecret');
  const bucket = new s3.Bucket(stack, 'Target');
  new S3PullSync(stack, 'Sync', {
    source: { bucket: 'vendor-bucket', prefix: 'exports/', credentials: secret },
    target: { bucket, prefix: 'vendor/' },
    ...overrides,
  });
  return Template.fromStack(stack);
}

function definitionString(template: Template): string {
  const machines = template.findResources('AWS::StepFunctions::StateMachine');
  return JSON.stringify(Object.values(machines)[0].Properties.DefinitionString);
}

function handlers(template: Template): string[] {
  return Object.values(template.findResources('AWS::Lambda::Function'))
    .map((r: any) => r.Properties.Handler)
    .filter((h: string | undefined) => h?.startsWith('s3_pull_sync.'))
    .sort();
}

test('creates plan, copy and report functions on python 3.13 with JSON logs', () => {
  const template = synth();
  expect(handlers(template)).toEqual([
    's3_pull_sync.copy_worker.handler',
    's3_pull_sync.plan.handler',
    's3_pull_sync.report.handler',
  ]);
  template.hasResourceProperties('AWS::Lambda::Function', {
    Handler: 's3_pull_sync.plan.handler',
    Runtime: 'python3.13',
    Timeout: 900,
    EphemeralStorage: { Size: 2048 },
    LoggingConfig: Match.objectLike({ LogFormat: 'JSON' }),
    Environment: {
      Variables: Match.objectLike({
        SOURCE_BUCKET: 'vendor-bucket',
        SOURCE_PREFIX: 'exports/',
        TARGET_PREFIX: 'vendor/',
        DELETE_EXTRANEOUS: 'false',
        SOURCE_SECRET_ARN: { Ref: Match.stringLikeRegexp('VendorSecret') },
      }),
    },
  });
});

test('adds delete worker and delete map only when deleteExtraneous is set', () => {
  expect(definitionString(synth())).not.toContain('DeleteBatch');
  const template = synth({ deleteExtraneous: true });
  expect(handlers(template)).toContain('s3_pull_sync.delete_worker.handler');
  expect(definitionString(template)).toContain('DeleteBatch');
});

test('state machine uses jsonl item reader, batching and result writer', () => {
  const definition = definitionString(synth({ copyBatchSize: 10, maxConcurrency: 7 }));
  expect(definition).toContain('JSONL');
  expect(definition).toContain('Key.$');
  expect(definition).toContain('MaxItemsPerBatch');
  expect(definition).toContain('ResultWriter');
  expect(definition).toContain('listExecutions');
});

test('schedules hourly by default and can be disabled', () => {
  synth().hasResourceProperties('AWS::Events::Rule', { ScheduleExpression: 'rate(1 hour)' });
  synth({ scheduleEnabled: false }).resourceCountIs('AWS::Events::Rule', 0);
});

test('alarms on failed executions to the alert topic', () => {
  const template = synth();
  template.hasResourceProperties('AWS::CloudWatch::Alarm', {
    MetricName: 'ExecutionsFailed',
    Namespace: 'AWS/States',
    Threshold: 1,
    ComparisonOperator: 'GreaterThanOrEqualToThreshold',
    AlarmActions: [{ Ref: Match.stringLikeRegexp('AlertTopic') }],
  });
});

test('plan may only list the target prefix', () => {
  synth().hasResourceProperties('AWS::IAM::Policy', {
    PolicyDocument: {
      Statement: Match.arrayWith([
        Match.objectLike({
          Action: 's3:ListBucket',
          Condition: { StringLike: { 's3:prefix': ['vendor/*'] } },
        }),
      ]),
    },
  });
});

test('work bucket blocks public access and expires objects', () => {
  synth().hasResourceProperties('AWS::S3::Bucket', {
    PublicAccessBlockConfiguration: Match.objectLike({ BlockPublicAcls: true, RestrictPublicBuckets: true }),
    LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 14, Status: 'Enabled' })] },
  });
});

test('rejects invalid batch size', () => {
  expect(() => synth({ copyBatchSize: 0 })).toThrow(/copyBatchSize/);
});
