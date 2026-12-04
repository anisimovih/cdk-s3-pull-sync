import { Duration } from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';

export interface DefinitionProps {
  readonly planFn: lambda.IFunction;
  readonly copyFn: lambda.IFunction;
  readonly deleteFn?: lambda.IFunction;
  readonly reportFn: lambda.IFunction;
  readonly workBucket: s3.IBucket;
  readonly stateMachineArn: string;
  readonly maxConcurrency: number;
  readonly copyBatchSize: number;
}

const THROTTLE_RETRY: sfn.RetryProps = {
  errors: ['Lambda.TooManyRequestsException'],
  interval: Duration.seconds(2),
  maxAttempts: 6,
  backoffRate: 2,
  maxDelay: Duration.seconds(60),
  jitterStrategy: sfn.JitterType.FULL,
};

/** Keeps a batch under the 256 KiB state payload limit even with 1 KiB keys. */
const MAX_BATCH_INPUT_BYTES = 200 * 1024;
/** Delete output repeats each key with an error when the batch fails, so its input gets more headroom. */
const MAX_DELETE_BATCH_INPUT_BYTES = 100 * 1024;

/** Child execution outputs only, one JSON object per line, so Report can stream them. */
const COMPACT_JSONL = new sfn.WriterConfig({
  outputType: sfn.OutputType.JSONL,
  transformation: sfn.Transformation.COMPACT,
});

/**
 * Runs a worker for one batch. If the batch fails after retries (Lambda crash, timeout),
 * its keys are returned as a failedBatch so Report alerts on them and the other batches keep going.
 */
function batchProcessor(scope: Construct, id: string, fn: lambda.IFunction): sfn.IChainable {
  const task = new tasks.LambdaInvoke(scope, `${id}Batch`, { lambdaFunction: fn, payloadResponseOnly: true });
  task.addRetry(THROTTLE_RETRY);
  task.addCatch(new sfn.Pass(scope, `${id}BatchFailed`, {
    parameters: {
      failedBatch: {
        items: sfn.JsonPath.listAt('$.Items'),
        // The whole error object: Cause is not always present and a missing path would fail this state.
        error: sfn.JsonPath.objectAt('$.error'),
      },
    },
  }), { errors: [sfn.Errors.ALL], resultPath: '$.error' });
  return task;
}

export function buildDefinition(scope: Construct, props: DefinitionProps): sfn.IChainable {
  // A library cannot rely on consumer feature flags: DistributedMap only renders
  // resultWriterV2 when this flag is on, so enable it on the private definition scope.
  scope.node.setContext('@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2', true);

  const init = new sfn.Pass(scope, 'Init', {
    result: sfn.Result.fromObject({ copy: null, delete: null }),
    resultPath: '$.results',
  });

  const guard = new tasks.CallAwsService(scope, 'GuardOverlap', {
    service: 'sfn',
    action: 'listExecutions',
    iamAction: 'states:ListExecutions',
    iamResources: [props.stateMachineArn],
    parameters: {
      StateMachineArn: sfn.JsonPath.stringAt('$$.StateMachine.Id'),
      StatusFilter: 'RUNNING',
      MaxResults: 2,
    },
    resultSelector: { running: sfn.JsonPath.arrayLength(sfn.JsonPath.listAt('$.Executions')) },
    resultPath: '$.guard',
  });
  guard.addRetry({
    errors: ['Sfn.SfnException', 'States.TaskFailed'],
    interval: Duration.seconds(2),
    maxAttempts: 3,
    backoffRate: 2,
  });

  const plan = new tasks.LambdaInvoke(scope, 'Plan', {
    lambdaFunction: props.planFn,
    payload: sfn.TaskInput.fromObject({ runId: sfn.JsonPath.stringAt('$$.Execution.Name') }),
    payloadResponseOnly: true,
    resultPath: '$.plan',
  });
  // A misordered listing will not fix itself and a 15-minute Lambda timeout (Sandbox.Timedout) would only repeat.
  plan.addRetry({ errors: ['ListingOrderError', 'Sandbox.Timedout'], maxAttempts: 0 });
  plan.addRetry({ errors: [sfn.Errors.TASKS_FAILED], interval: Duration.seconds(10), maxAttempts: 2, backoffRate: 2 });

  const report = new tasks.LambdaInvoke(scope, 'Report', {
    lambdaFunction: props.reportFn,
    payload: sfn.TaskInput.fromObject({
      runId: sfn.JsonPath.stringAt('$$.Execution.Name'),
      executionArn: sfn.JsonPath.stringAt('$$.Execution.Id'),
      plan: sfn.JsonPath.stringAt('$.plan'),
      copy: sfn.JsonPath.stringAt('$.results.copy'),
      delete: sfn.JsonPath.stringAt('$.results.delete'),
    }),
    payloadResponseOnly: true,
  });
  report.next(new sfn.Succeed(scope, 'Done'));

  let afterCopy: sfn.IChainable = report;
  if (props.deleteFn) {
    const deleteMap = new sfn.DistributedMap(scope, 'Delete', {
      itemReader: new sfn.S3JsonLItemReader({
        bucket: props.workBucket,
        key: sfn.JsonPath.stringAt('$.plan.deleteManifestKey'),
      }),
      itemBatcher: new sfn.ItemBatcher({ maxItemsPerBatch: 1000, maxInputBytesPerBatch: MAX_DELETE_BATCH_INPUT_BYTES }),
      resultWriterV2: new sfn.ResultWriterV2({
        bucket: props.workBucket,
        prefix: 'results/delete',
        writerConfig: COMPACT_JSONL,
      }),
      maxConcurrency: 10,
      toleratedFailurePercentage: 0,
      mapExecutionType: sfn.StateMachineType.STANDARD,
      resultPath: '$.results.delete',
    });
    deleteMap.itemProcessor(batchProcessor(scope, 'Delete', props.deleteFn));
    deleteMap.next(report);
    afterCopy = new sfn.Choice(scope, 'HasDeletes')
      .when(sfn.Condition.numberGreaterThan('$.plan.deleteCount', 0), deleteMap)
      .otherwise(report);
  }

  const copyMap = new sfn.DistributedMap(scope, 'Copy', {
    itemReader: new sfn.S3JsonLItemReader({
      bucket: props.workBucket,
      key: sfn.JsonPath.stringAt('$.plan.copyManifestKey'),
    }),
    itemBatcher: new sfn.ItemBatcher({
      maxItemsPerBatch: props.copyBatchSize,
      maxInputBytesPerBatch: MAX_BATCH_INPUT_BYTES,
    }),
    resultWriterV2: new sfn.ResultWriterV2({
      bucket: props.workBucket,
      prefix: 'results/copy',
      writerConfig: COMPACT_JSONL,
    }),
    maxConcurrency: props.maxConcurrency,
    toleratedFailurePercentage: 0,
    mapExecutionType: sfn.StateMachineType.STANDARD,
    resultPath: '$.results.copy',
  });
  copyMap.itemProcessor(batchProcessor(scope, 'Copy', props.copyFn));
  copyMap.next(afterCopy);

  const hasCopies = new sfn.Choice(scope, 'HasCopies')
    .when(sfn.Condition.numberGreaterThan('$.plan.copyCount', 0), copyMap)
    .otherwise(afterCopy);

  const anyWork = new sfn.Choice(scope, 'AnyWork')
    .when(
      sfn.Condition.and(
        sfn.Condition.numberEquals('$.plan.copyCount', 0),
        sfn.Condition.numberEquals('$.plan.deleteCount', 0),
      ),
      new sfn.Succeed(scope, 'NothingToDo'),
    )
    .otherwise(hasCopies);

  const overlap = new sfn.Choice(scope, 'AlreadyRunning')
    .when(
      sfn.Condition.numberGreaterThan('$.guard.running', 1),
      new sfn.Succeed(scope, 'Skipped', { comment: 'Another execution is already running' }),
    )
    .otherwise(plan.next(anyWork));

  return init.next(guard).next(overlap);
}
