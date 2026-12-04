import * as path from 'path';
import { ArnFormat, Duration, Names, RemovalPolicy, Size, Stack, Token } from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import { Construct } from 'constructs';
import { buildDefinition } from './state-machine';

const LAMBDA_DIR = path.join(__dirname, '..', 'lambda');

/** The bucket to pull from. Read with static access keys. */
export interface PullSyncSource {
  /** Source bucket name. */
  readonly bucket: string;
  /** Only keys under this prefix are synced. @default '' */
  readonly prefix?: string;
  /** Secret with JSON `{"accessKeyId": "...", "secretAccessKey": "..."}` for the source. */
  readonly credentials: secretsmanager.ISecret;
  /** Source bucket region. @default the stack region */
  readonly region?: string;
  /** Custom endpoint for S3-compatible stores. Best effort; tested on AWS S3 only. @default AWS S3 */
  readonly endpointUrl?: string;
}

/** The bucket in your account to sync into. */
export interface PullSyncTarget {
  /** Target bucket. */
  readonly bucket: s3.IBucket;
  /** Prefix that replaces the source prefix in target keys. @default '' */
  readonly prefix?: string;
}

export interface S3PullSyncProps {
  /** Where objects are pulled from. */
  readonly source: PullSyncSource;
  /** Where objects are written. */
  readonly target: PullSyncTarget;
  /** How often to run. @default Schedule.rate(Duration.hours(1)) */
  readonly schedule?: events.Schedule;
  /** Set to false to create no schedule (start executions yourself). @default true */
  readonly scheduleEnabled?: boolean;
  /**
   * Delete target keys under the target prefix that no longer exist in the source.
   * There is no safety guard: a source that lists as empty deletes every target key under the prefix.
   * @default false
   */
  readonly deleteExtraneous?: boolean;
  /** Maximum parallel copy batches (1-10000). @default 100 */
  readonly maxConcurrency?: number;
  /** Keys per copy worker invocation (1-1000). @default 25 */
  readonly copyBatchSize?: number;
  /** Topic for failure alerts. @default a new topic */
  readonly alertTopic?: sns.ITopic;
  /** Log retention for the Lambda functions. @default RetentionDays.ONE_MONTH */
  readonly logRetention?: logs.RetentionDays;
  /** Name of the state machine (unique per account and region). @default a name derived from the construct path */
  readonly stateMachineName?: string;
}

/** Scheduled, stateless, incremental pull of objects from a key-only-readable bucket into your own bucket. */
export class S3PullSync extends Construct {
  /** The sync state machine. */
  public readonly stateMachine: sfn.IStateMachine;
  /** Topic receiving per-key failure reports and failed-execution alarms. */
  public readonly alertTopic: sns.ITopic;
  /** Construct-owned bucket for manifests, results and summaries. */
  public readonly workBucket: s3.IBucket;

  constructor(scope: Construct, id: string, props: S3PullSyncProps) {
    super(scope, id);

    const copyBatchSize = props.copyBatchSize ?? 25;
    const maxConcurrency = props.maxConcurrency ?? 100;
    if (!Token.isUnresolved(copyBatchSize) && (copyBatchSize < 1 || copyBatchSize > 1000)) {
      throw new Error(`copyBatchSize must be between 1 and 1000, got ${copyBatchSize}`);
    }
    if (!Token.isUnresolved(maxConcurrency) && (maxConcurrency < 1 || maxConcurrency > 10000)) {
      throw new Error(`maxConcurrency must be between 1 and 10000, got ${maxConcurrency}`);
    }

    if (props.scheduleEnabled === false && props.schedule) {
      throw new Error('schedule cannot be set when scheduleEnabled is false');
    }

    const sourcePrefix = props.source.prefix ?? '';
    const targetPrefix = props.target.prefix ?? '';
    const deleteExtraneous = props.deleteExtraneous ?? false;
    const retention = props.logRetention ?? logs.RetentionDays.ONE_MONTH;

    this.alertTopic = props.alertTopic ?? new sns.Topic(this, 'AlertTopic', { enforceSSL: true });

    const workBucket = new s3.Bucket(this, 'WorkBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      lifecycleRules: [{ expiration: Duration.days(14), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });
    this.workBucket = workBucket;

    const environment: Record<string, string> = {
      SOURCE_BUCKET: props.source.bucket,
      SOURCE_PREFIX: sourcePrefix,
      SOURCE_SECRET_ARN: props.source.credentials.secretArn,
      SOURCE_REGION: props.source.region ?? '',
      SOURCE_ENDPOINT_URL: props.source.endpointUrl ?? '',
      TARGET_BUCKET: props.target.bucket.bucketName,
      TARGET_PREFIX: targetPrefix,
      WORK_BUCKET: workBucket.bucketName,
      DELETE_EXTRANEOUS: String(deleteExtraneous),
      ALERT_TOPIC_ARN: this.alertTopic.topicArn,
    };

    const makeFunction = (name: string, module: string, opts: Partial<lambda.FunctionProps>) =>
      new lambda.Function(this, name, {
        runtime: lambda.Runtime.PYTHON_3_13,
        handler: `s3_pull_sync.${module}.handler`,
        code: lambda.Code.fromAsset(LAMBDA_DIR, {
          exclude: ['tests', '.venv', '**/__pycache__', 'pyproject.toml', 'uv.lock', '.python-version', '.pytest_cache'],
        }),
        environment,
        loggingFormat: lambda.LoggingFormat.JSON,
        applicationLogLevelV2: lambda.ApplicationLogLevel.INFO,
        logGroup: new logs.LogGroup(this, `${name}Logs`, { retention, removalPolicy: RemovalPolicy.DESTROY }),
        ...opts,
      });

    const planFn = makeFunction('Plan', 'plan', {
      timeout: Duration.minutes(15),
      // 1769 MB is one full vCPU: the two listing threads and the merge-join run in parallel.
      memorySize: 1769,
      ephemeralStorageSize: Size.gibibytes(2),
    });
    const copyFn = makeFunction('CopyWorker', 'copy_worker', { timeout: Duration.minutes(15), memorySize: 1024 });
    const reportFn = makeFunction('Report', 'report', { timeout: Duration.minutes(15), memorySize: 1024 });
    const deleteFn = deleteExtraneous
      ? makeFunction('DeleteWorker', 'delete_worker', { timeout: Duration.minutes(5), memorySize: 256 })
      : undefined;

    props.source.credentials.grantRead(planFn);
    props.source.credentials.grantRead(copyFn);
    planFn.addToRolePolicy(new iam.PolicyStatement({
      actions: ['s3:ListBucket'],
      resources: [props.target.bucket.bucketArn],
      // No condition for an empty or deploy-time prefix: requests without a prefix carry no s3:prefix key.
      conditions: targetPrefix && !Token.isUnresolved(targetPrefix)
        ? { StringLike: { 's3:prefix': [`${targetPrefix}*`] } }
        : undefined,
    }));
    workBucket.grantPut(planFn, 'runs/*');
    props.target.bucket.grantPut(copyFn, `${targetPrefix}*`);
    if (deleteFn) {
      // Only s3:DeleteObject: the worker deletes current objects, never specific versions.
      deleteFn.addToRolePolicy(new iam.PolicyStatement({
        actions: ['s3:DeleteObject'],
        resources: [props.target.bucket.arnForObjects(`${targetPrefix}*`)],
      }));
    }
    workBucket.grantRead(reportFn, 'results/*');
    workBucket.grantRead(reportFn, 'runs/*');
    workBucket.grantPut(reportFn, 'runs/*');
    this.alertTopic.grantPublish(reportFn);

    const stack = Stack.of(this);
    const stateMachineName = props.stateMachineName ?? Names.uniqueResourceName(this, { maxLength: 80 });
    const stateMachineArn = stack.formatArn({
      service: 'states',
      resource: 'stateMachine',
      resourceName: stateMachineName,
      arnFormat: ArnFormat.COLON_RESOURCE_NAME,
    });

    const stateMachine = new sfn.StateMachine(this, 'StateMachine', {
      stateMachineName,
      definitionBody: sfn.DefinitionBody.fromChainable(buildDefinition(new Construct(this, 'Definition'), {
        planFn, copyFn, deleteFn, reportFn, workBucket, stateMachineArn, maxConcurrency, copyBatchSize,
      })),
    });
    stateMachine.addToRolePolicy(new iam.PolicyStatement({
      actions: ['states:DescribeExecution', 'states:StopExecution'],
      resources: [stack.formatArn({
        service: 'states',
        resource: 'execution',
        resourceName: `${stateMachineName}/*`,
        arnFormat: ArnFormat.COLON_RESOURCE_NAME,
      })],
    }));
    this.stateMachine = stateMachine;

    stateMachine.metricFailed({ period: Duration.minutes(5), statistic: 'Sum' })
      .createAlarm(this, 'FailedExecutionsAlarm', {
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
        alarmDescription: 'S3 pull sync execution failed (infrastructure error)',
      })
      .addAlarmAction(new cwActions.SnsAction(this.alertTopic));

    if (props.scheduleEnabled ?? true) {
      new events.Rule(this, 'Schedule', {
        schedule: props.schedule ?? events.Schedule.rate(Duration.hours(1)),
        targets: [new targets.SfnStateMachine(stateMachine)],
      });
    }
  }
}
