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
  maxAttempts: 3,
  backoffRate: 2,
};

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
  plan.addRetry({ errors: [sfn.Errors.ALL], interval: Duration.seconds(10), maxAttempts: 2, backoffRate: 2 });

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
      itemBatcher: new sfn.ItemBatcher({ maxItemsPerBatch: 1000 }),
      resultWriterV2: new sfn.ResultWriterV2({ bucket: props.workBucket, prefix: 'results/delete' }),
      maxConcurrency: 10,
      toleratedFailurePercentage: 0,
      mapExecutionType: sfn.StateMachineType.STANDARD,
      resultPath: '$.results.delete',
    });
    const deleteTask = new tasks.LambdaInvoke(scope, 'DeleteBatch', {
      lambdaFunction: props.deleteFn,
      payloadResponseOnly: true,
    });
    deleteTask.addRetry(THROTTLE_RETRY);
    deleteMap.itemProcessor(deleteTask);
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
    itemBatcher: new sfn.ItemBatcher({ maxItemsPerBatch: props.copyBatchSize }),
    resultWriterV2: new sfn.ResultWriterV2({ bucket: props.workBucket, prefix: 'results/copy' }),
    maxConcurrency: props.maxConcurrency,
    toleratedFailurePercentage: 0,
    mapExecutionType: sfn.StateMachineType.STANDARD,
    resultPath: '$.results.copy',
  });
  const copyTask = new tasks.LambdaInvoke(scope, 'CopyBatch', {
    lambdaFunction: props.copyFn,
    payloadResponseOnly: true,
  });
  copyTask.addRetry(THROTTLE_RETRY);
  copyMap.itemProcessor(copyTask);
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
