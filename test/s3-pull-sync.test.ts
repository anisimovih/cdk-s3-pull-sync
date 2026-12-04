import { App, Duration, Stack } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import * as events from 'aws-cdk-lib/aws-events';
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

function parseDefinition(template: Template): any {
  const machines = template.findResources('AWS::StepFunctions::StateMachine');
  const def = Object.values(machines)[0].Properties.DefinitionString;
  const text = typeof def === 'string'
    ? def
    : def['Fn::Join'][1].map((part: any) => (typeof part === 'string' ? part : '<token>')).join('');
  return JSON.parse(text);
}

function policiesFor(template: Template, roleIdPattern: RegExp): any[] {
  return Object.values(template.findResources('AWS::IAM::Policy'))
    .filter((r: any) => (r.Properties.Roles ?? []).some((role: any) => roleIdPattern.test(role.Ref ?? '')));
}

function statements(policies: any[]): any[] {
  return policies.flatMap((p: any) => [p.Properties.PolicyDocument.Statement].flat());
}

function actionsOf(statement: any): string[] {
  return [statement.Action].flat();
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

test('wires copy, delete and report states', () => {
  const withDeletes = parseDefinition(synth({ deleteExtraneous: true })).States;
  expect(withDeletes.Copy.Next).toBe('HasDeletes');
  expect(parseDefinition(synth()).States.Copy.Next).toBe('Report');
  expect(withDeletes.Copy.ItemReader.Parameters['Key.$']).toBe('$.plan.copyManifestKey');
  expect(withDeletes.Copy.ItemReader.ReaderConfig.InputType).toBe('JSONL');
  expect(withDeletes.Report.Parameters).toMatchObject({
    'copy.$': '$.results.copy',
    'delete.$': '$.results.delete',
    'plan.$': '$.plan',
  });
});

test('result writers target the work bucket results prefixes', () => {
  const states = parseDefinition(synth({ deleteExtraneous: true })).States;
  expect(states.Copy.ResultWriter.Resource).toMatch(/^arn:.*:states:::s3:putObject$/);
  expect(states.Copy.ResultWriter.Parameters.Prefix).toBe('results/copy');
  expect(states.Delete.ResultWriter.Parameters.Prefix).toBe('results/delete');
});

test('guard overlap retries on throttling', () => {
  expect(parseDefinition(synth()).States.GuardOverlap.Retry).toEqual([
    expect.objectContaining({ ErrorEquals: expect.arrayContaining(['Sfn.SfnException']), MaxAttempts: 3 }),
  ]);
});

test('state machine policy covers execution guard and work bucket access', () => {
  const stmts = statements(policiesFor(synth({ deleteExtraneous: true }), /StateMachineRole/));
  const find = (action: string) => stmts.filter((s) => actionsOf(s).includes(action));
  expect(find('states:ListExecutions')).toHaveLength(1);
  expect(JSON.stringify(find('states:ListExecutions')[0].Resource)).toContain('stateMachine');
  expect(find('states:DescribeExecution').length).toBeGreaterThan(0);
  expect(JSON.stringify(find('states:StopExecution').map((x) => x.Resource))).toContain(':execution:');
  expect(find('states:StartExecution').length).toBeGreaterThan(0);
  expect(find('s3:GetObject').length).toBeGreaterThan(0);
  expect(find('s3:PutObject').length).toBeGreaterThan(0);
  expect(find('s3:AbortMultipartUpload').length).toBeGreaterThan(0);
});

test('report function cannot delete from the work bucket', () => {
  const stmts = statements(policiesFor(synth(), /SyncReportServiceRole/));
  const actions = stmts.flatMap(actionsOf);
  expect(actions).not.toContain('s3:DeleteObject*');
  expect(actions).toContain('s3:PutObject');
  const resources = JSON.stringify(stmts.filter((s) => actionsOf(s).some((a) => a.startsWith('s3:'))));
  expect(resources).toContain('/runs/*');
  expect(resources).toContain('/results/*');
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
  const stmts = statements(policiesFor(synth(), /SyncPlanServiceRole/));
  expect(stmts).toContainEqual(expect.objectContaining({
    Action: 's3:ListBucket',
    Condition: { StringLike: { 's3:prefix': ['vendor/*'] } },
  }));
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

test('rejects schedule together with scheduleEnabled false', () => {
  expect(() => synth({ scheduleEnabled: false, schedule: events.Schedule.rate(Duration.hours(2)) }))
    .toThrow(/scheduleEnabled/);
});

describe('distributed maps', () => {
  const states = () => parseDefinition(synth({ deleteExtraneous: true })).States;

  test('write compact JSONL results', () => {
    const s = states();
    for (const map of [s.Copy, s.Delete]) {
      expect(map.ResultWriter.WriterConfig).toEqual({ OutputType: 'JSONL', Transformation: 'COMPACT' });
    }
  });

  test('bound batch input size below the state payload limit', () => {
    const s = states();
    expect(s.Copy.ItemBatcher.MaxInputBytesPerBatch).toBe(200 * 1024);
    expect(s.Delete.ItemBatcher.MaxInputBytesPerBatch).toBe(100 * 1024);
    expect(s.Delete.ItemBatcher.MaxItemsPerBatch).toBe(1000);
  });

  test('keep zero tolerated failures for map-level errors', () => {
    const s = states();
    for (const map of [s.Copy, s.Delete]) {
      // CDK omits the field when it equals the service default of 0.
      expect(map.ToleratedFailurePercentage ?? 0).toBe(0);
      expect(map.ToleratedFailureCount).toBeUndefined();
    }
  });

  test.each([
    ['Copy', 'CopyBatch', 'CopyBatchFailed'],
    ['Delete', 'DeleteBatch', 'DeleteBatchFailed'],
  ])('%s map turns a failed batch into per-key failures', (map, task, fallback) => {
    const processor = states()[map].ItemProcessor.States;
    expect(processor[task].Catch).toEqual([
      { ErrorEquals: ['States.ALL'], ResultPath: '$.error', Next: fallback },
    ]);
    expect(processor[fallback]).toEqual({
      Type: 'Pass',
      Parameters: {
        failedBatch: { 'items.$': '$.Items', 'error.$': '$.error' },
      },
      End: true,
    });
  });

  test('batch tasks retry throttling with full jitter', () => {
    const s = states();
    for (const [map, task] of [['Copy', 'CopyBatch'], ['Delete', 'DeleteBatch']]) {
      expect(s[map].ItemProcessor.States[task].Retry).toContainEqual({
        ErrorEquals: ['Lambda.TooManyRequestsException'],
        IntervalSeconds: 2,
        MaxAttempts: 6,
        BackoffRate: 2,
        MaxDelaySeconds: 60,
        JitterStrategy: 'FULL',
      });
    }
  });
});

test('plan does not retry listing order errors or timeouts', () => {
  const retry: any[] = parseDefinition(synth()).States.Plan.Retry;
  const noRetry = retry.findIndex((r) => r.ErrorEquals.includes('ListingOrderError'));
  const general = retry.findIndex((r) => r.ErrorEquals.includes('States.TaskFailed'));
  expect(retry[noRetry]).toEqual({ ErrorEquals: ['ListingOrderError', 'Sandbox.Timedout'], MaxAttempts: 0 });
  expect(retry[general]).toEqual({
    ErrorEquals: ['States.TaskFailed'], IntervalSeconds: 10, MaxAttempts: 2, BackoffRate: 2,
  });
  // Step Functions applies the first matching retrier, and States.TaskFailed also matches ListingOrderError.
  expect(noRetry).toBeGreaterThanOrEqual(0);
  expect(noRetry).toBeLessThan(general);
  expect(JSON.stringify(retry)).not.toContain('States.ALL');
});

test('sizes plan and report functions for large runs', () => {
  const template = synth();
  template.hasResourceProperties('AWS::Lambda::Function', {
    Handler: 's3_pull_sync.plan.handler', MemorySize: 1769, Timeout: 900,
  });
  template.hasResourceProperties('AWS::Lambda::Function', {
    Handler: 's3_pull_sync.report.handler', MemorySize: 1024, Timeout: 900,
  });
});

test('functions default to INFO application logs', () => {
  const functions = Object.values(synth({ deleteExtraneous: true }).findResources('AWS::Lambda::Function'))
    .filter((r: any) => r.Properties.Handler?.startsWith('s3_pull_sync.'));
  expect(functions).toHaveLength(4);
  for (const fn of functions) {
    expect(fn.Properties.LoggingConfig).toMatchObject({ LogFormat: 'JSON', ApplicationLogLevel: 'INFO' });
  }
});

test('work bucket aborts incomplete multipart uploads', () => {
  synth().hasResourceProperties('AWS::S3::Bucket', {
    LifecycleConfiguration: {
      Rules: [Match.objectLike({ AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 } })],
    },
  });
});

test('delete worker may only delete current objects under the target prefix', () => {
  const stmts = statements(policiesFor(synth({ deleteExtraneous: true }), /SyncDeleteWorkerServiceRole/));
  const s3Actions = stmts.flatMap(actionsOf).filter((a) => a.startsWith('s3:'));
  expect(s3Actions).toEqual(['s3:DeleteObject']);
  const del = stmts.find((s) => actionsOf(s).includes('s3:DeleteObject'));
  expect(JSON.stringify(del.Resource)).toContain('/vendor/*');
});

test('rejects maxConcurrency outside 1..10000', () => {
  expect(() => synth({ maxConcurrency: 0 })).toThrow(/maxConcurrency/);
  expect(() => synth({ maxConcurrency: 10001 })).toThrow(/maxConcurrency/);
  expect(() => synth({ maxConcurrency: 10000 })).not.toThrow();
});

test('stateMachineName names the state machine and its execution policy', () => {
  const template = synth({ stateMachineName: 'vendor-sync' });
  template.hasResourceProperties('AWS::StepFunctions::StateMachine', { StateMachineName: 'vendor-sync' });
  expect(JSON.stringify(template.toJSON())).toContain(':execution:vendor-sync/*');
});
