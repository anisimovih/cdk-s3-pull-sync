import { App, CfnCondition, CfnParameter, CfnParameterProps, CliCredentialsStackSynthesizer, Fn, Stack, Token, Validations } from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sns from 'aws-cdk-lib/aws-sns';
import { S3PullSync } from '../src';

export const SAR_STACK_NAME = 'S3PullSyncSar';
/** Placeholder bucket in synthesized asset references; synth.ts replaces them with local paths. */
export const PLACEHOLDER_ASSET_BUCKET = 'sar-artifacts-placeholder';

/** Builds the stack published to the Serverless Application Repository. */
export function buildSarStack(app: App): Stack {
  const stack = new Stack(app, SAR_STACK_NAME, {
    analyticsReporting: false,
    synthesizer: new CliCredentialsStackSynthesizer({ fileAssetsBucketName: PLACEHOLDER_ASSET_BUCKET }),
    description: 'Scheduled incremental pull of objects from a bucket readable only with access keys into your own S3 bucket.',
  });

  const param = (id: string, props: CfnParameterProps) => new CfnParameter(stack, id, { type: 'String', ...props });

  const sourceBucket = param('SourceBucket', { description: 'Bucket to pull from.', minLength: 1 });
  const sourcePrefix = param('SourcePrefix', { description: 'Only keys under this prefix are synced.', default: '' });
  const sourceSecretArn = param('SourceSecretArn', {
    description: 'Full ARN of a Secrets Manager secret with JSON {"accessKeyId": "...", "secretAccessKey": "..."} for the source.',
    // Complete ARN including the 6-character suffix: IAM grants match the exact ARN.
    allowedPattern: '^arn:aws[a-z-]*:secretsmanager:[a-z0-9-]+:[0-9]{12}:secret:.+-[A-Za-z0-9]{6}$',
    constraintDescription: 'must be the complete secret ARN, ending in the 6-character suffix (e.g. ...:secret:vendor-keys-AbCdEf)',
  });
  const sourceRegion = param('SourceRegion', { description: 'Source bucket region. Empty means this stack region.', default: '' });
  const sourceEndpointUrl = param('SourceEndpointUrl', {
    description: 'Custom endpoint for S3-compatible stores. Empty means AWS S3.',
    default: '',
  });
  const targetBucketName = param('TargetBucketName', { description: 'Bucket in this account to sync into.', minLength: 1 });
  const targetPrefix = param('TargetPrefix', { description: 'Prefix that replaces the source prefix in target keys.', default: '' });
  const scheduleExpression = param('ScheduleExpression', {
    description: 'EventBridge schedule expression, e.g. rate(1 hour) or cron(0 2 * * ? *).',
    default: 'rate(1 hour)',
  });
  const scheduleEnabled = param('ScheduleEnabled', {
    description: 'Set to false to start executions yourself.',
    default: 'true',
    allowedValues: ['true', 'false'],
  });
  const deleteExtraneous = param('DeleteExtraneous', {
    description: 'Delete target keys that no longer exist in the source. No safety guard: an empty source listing deletes every target key under the prefix.',
    default: 'false',
    allowedValues: ['true', 'false'],
  });
  // Strings with integer patterns: a Number parameter accepts decimals, which the state machine rejects.
  const maxConcurrency = param('MaxConcurrency', {
    description: 'Maximum parallel copy batches (integer 1-10000).',
    default: '100',
    allowedPattern: '^([1-9][0-9]{0,3}|10000)$',
    constraintDescription: 'must be an integer from 1 to 10000',
  });
  const copyBatchSize = param('CopyBatchSize', {
    description: 'Keys per copy worker invocation (integer 1-1000).',
    default: '25',
    allowedPattern: '^([1-9][0-9]{0,2}|1000)$',
    constraintDescription: 'must be an integer from 1 to 1000',
  });
  const sourceSecretKmsKeyArn = param('SourceSecretKmsKeyArn', {
    description: 'ARN of the customer-managed KMS key encrypting the source secret. Empty for the default aws/secretsmanager key.',
    default: '',
    allowedPattern: '^(|arn:aws[a-z-]*:kms:[a-z0-9-]+:[0-9]{12}:key/.+)$',
  });
  const alertEmail = param('AlertEmail', {
    description: 'Email subscribed to failure alerts (confirm the subscription email). Empty means no subscription.',
    default: '',
  });

  const deleteOn = new CfnCondition(stack, 'DeleteExtraneousOn', {
    expression: Fn.conditionEquals(deleteExtraneous.valueAsString, 'true'),
  });
  const scheduleOn = new CfnCondition(stack, 'ScheduleOn', {
    expression: Fn.conditionEquals(scheduleEnabled.valueAsString, 'true'),
  });
  const hasSecretKmsKey = new CfnCondition(stack, 'HasSourceSecretKmsKey', {
    expression: Fn.conditionNot(Fn.conditionEquals(sourceSecretKmsKeyArn.valueAsString, '')),
  });
  const hasAlertEmail = new CfnCondition(stack, 'HasAlertEmail', {
    expression: Fn.conditionNot(Fn.conditionEquals(alertEmail.valueAsString, '')),
  });

  const sync = new S3PullSync(stack, 'Sync', {
    source: {
      bucket: sourceBucket.valueAsString,
      prefix: sourcePrefix.valueAsString,
      credentials: secretsmanager.Secret.fromSecretCompleteArn(stack, 'SourceSecret', sourceSecretArn.valueAsString),
      region: sourceRegion.valueAsString,
      endpointUrl: sourceEndpointUrl.valueAsString,
    },
    target: {
      bucket: s3.Bucket.fromBucketName(stack, 'TargetBucket', targetBucketName.valueAsString),
      prefix: targetPrefix.valueAsString,
    },
    schedule: events.Schedule.expression(scheduleExpression.valueAsString),
    // Built with the delete path; DeleteExtraneous decides at deploy time whether it is used.
    deleteExtraneous: true,
    maxConcurrency: Token.asNumber(maxConcurrency.valueAsString),
    copyBatchSize: Token.asNumber(copyBatchSize.valueAsString),
    // Unique per installation so the app can be deployed several times in one region.
    stateMachineName: Fn.join('-', ['s3-pull-sync', Fn.select(2, Fn.split('/', stack.stackId))]),
  });

  const deleteFlag = Fn.conditionIf(deleteOn.logicalId, 'true', 'false').toString();
  for (const child of sync.node.children) {
    if (child instanceof lambda.Function) {
      child.addEnvironment('DELETE_EXTRANEOUS', deleteFlag);
    }
  }

  const kmsPolicy = new iam.Policy(stack, 'SourceSecretKmsDecrypt', {
    statements: [new iam.PolicyStatement({
      actions: ['kms:Decrypt'],
      resources: [sourceSecretKmsKeyArn.valueAsString],
      conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${stack.region}.amazonaws.com` } },
    })],
  });
  for (const name of ['Plan', 'CopyWorker']) {
    kmsPolicy.attachToRole((sync.node.findChild(name) as lambda.Function).role!);
  }
  (kmsPolicy.node.defaultChild as iam.CfnPolicy).cfnOptions.condition = hasSecretKmsKey;

  const deleteWorker = sync.node.findChild('DeleteWorker') as lambda.Function;
  const deletePolicy = deleteWorker.role!.node.findChild('DefaultPolicy') as iam.Policy;
  (deletePolicy.node.defaultChild as iam.CfnPolicy).cfnOptions.condition = deleteOn;
  // The function must not depend on a policy that may not exist; its Role GetAtt already orders it.
  (deleteWorker.node.defaultChild as lambda.CfnFunction).addDeletionOverride('DependsOn');
  Validations.of(stack).acknowledge({ id: 'CloudFormation-Validate::W2509', reason: 'SourceSecretArn is an ARN, not a secret value' });

  const rule = sync.node.findChild('Schedule') as events.Rule;
  (rule.node.defaultChild as events.CfnRule).state = Fn.conditionIf(scheduleOn.logicalId, 'ENABLED', 'DISABLED').toString();

  const subscription = new sns.CfnSubscription(stack, 'AlertEmailSubscription', {
    topicArn: sync.alertTopic.topicArn,
    protocol: 'email',
    endpoint: alertEmail.valueAsString,
  });
  subscription.cfnOptions.condition = hasAlertEmail;

  return stack;
}
