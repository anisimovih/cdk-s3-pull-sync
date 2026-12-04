# API Reference <a name="API Reference" id="api-reference"></a>

## Constructs <a name="Constructs" id="Constructs"></a>

### S3PullSync <a name="S3PullSync" id="cdk-s3-pull-sync.S3PullSync"></a>

- *Implements:* constructs.IConstruct, constructs.IDependable

Scheduled, stateless, incremental pull of objects from a key-only-readable bucket into your own bucket.

#### Initializers <a name="Initializers" id="cdk-s3-pull-sync.S3PullSync.Initializer"></a>

```typescript
import { S3PullSync } from 'cdk-s3-pull-sync'

new S3PullSync(scope: Construct, id: string, props: S3PullSyncProps)
```

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.Initializer.parameter.scope">scope</a></code> | <code>constructs.Construct</code> | *No description.* |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.Initializer.parameter.id">id</a></code> | <code>string</code> | *No description.* |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.Initializer.parameter.props">props</a></code> | <code><a href="#cdk-s3-pull-sync.S3PullSyncProps">S3PullSyncProps</a></code> | *No description.* |

---

##### `scope`<sup>Required</sup> <a name="scope" id="cdk-s3-pull-sync.S3PullSync.Initializer.parameter.scope"></a>

- *Type:* constructs.Construct

---

##### `id`<sup>Required</sup> <a name="id" id="cdk-s3-pull-sync.S3PullSync.Initializer.parameter.id"></a>

- *Type:* string

---

##### `props`<sup>Required</sup> <a name="props" id="cdk-s3-pull-sync.S3PullSync.Initializer.parameter.props"></a>

- *Type:* <a href="#cdk-s3-pull-sync.S3PullSyncProps">S3PullSyncProps</a>

---

#### Methods <a name="Methods" id="Methods"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.toString">toString</a></code> | Returns a string representation of this construct. |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.with">with</a></code> | Applies one or more mixins to this construct. |

---

##### `toString` <a name="toString" id="cdk-s3-pull-sync.S3PullSync.toString"></a>

```typescript
public toString(): string
```

Returns a string representation of this construct.

##### `with` <a name="with" id="cdk-s3-pull-sync.S3PullSync.with"></a>

```typescript
public with(mixins: ...IMixin[]): IConstruct
```

Applies one or more mixins to this construct.

Mixins are applied in order. The list of constructs is captured at the
start of the call, so constructs added by a mixin will not be visited.
Use multiple `with()` calls if subsequent mixins should apply to added
constructs.

###### `mixins`<sup>Required</sup> <a name="mixins" id="cdk-s3-pull-sync.S3PullSync.with.parameter.mixins"></a>

- *Type:* ...constructs.IMixin[]

The mixins to apply.

---

#### Static Functions <a name="Static Functions" id="Static Functions"></a>

| **Name** | **Description** |
| --- | --- |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.isConstruct">isConstruct</a></code> | Checks if `x` is a construct. |

---

##### `isConstruct` <a name="isConstruct" id="cdk-s3-pull-sync.S3PullSync.isConstruct"></a>

```typescript
import { S3PullSync } from 'cdk-s3-pull-sync'

S3PullSync.isConstruct(x: any)
```

Checks if `x` is a construct.

Use this method instead of `instanceof` to properly detect `Construct`
instances, even when the construct library is symlinked.

Explanation: in JavaScript, multiple copies of the `constructs` library on
disk are seen as independent, completely different libraries. As a
consequence, the class `Construct` in each copy of the `constructs` library
is seen as a different class, and an instance of one class will not test as
`instanceof` the other class. `npm install` will not create installations
like this, but users may manually symlink construct libraries together or
use a monorepo tool: in those cases, multiple copies of the `constructs`
library can be accidentally installed, and `instanceof` will behave
unpredictably. It is safest to avoid using `instanceof`, and using
this type-testing method instead.

###### `x`<sup>Required</sup> <a name="x" id="cdk-s3-pull-sync.S3PullSync.isConstruct.parameter.x"></a>

- *Type:* any

Any object.

---

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.property.node">node</a></code> | <code>constructs.Node</code> | The tree node. |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.property.alertTopic">alertTopic</a></code> | <code>aws-cdk-lib.aws_sns.ITopic</code> | Topic receiving per-key failure reports and failed-execution alarms. |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.property.stateMachine">stateMachine</a></code> | <code>aws-cdk-lib.aws_stepfunctions.IStateMachine</code> | The sync state machine. |
| <code><a href="#cdk-s3-pull-sync.S3PullSync.property.workBucket">workBucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | Construct-owned bucket for manifests, results and summaries. |

---

##### `node`<sup>Required</sup> <a name="node" id="cdk-s3-pull-sync.S3PullSync.property.node"></a>

```typescript
public readonly node: Node;
```

- *Type:* constructs.Node

The tree node.

---

##### `alertTopic`<sup>Required</sup> <a name="alertTopic" id="cdk-s3-pull-sync.S3PullSync.property.alertTopic"></a>

```typescript
public readonly alertTopic: ITopic;
```

- *Type:* aws-cdk-lib.aws_sns.ITopic

Topic receiving per-key failure reports and failed-execution alarms.

---

##### `stateMachine`<sup>Required</sup> <a name="stateMachine" id="cdk-s3-pull-sync.S3PullSync.property.stateMachine"></a>

```typescript
public readonly stateMachine: IStateMachine;
```

- *Type:* aws-cdk-lib.aws_stepfunctions.IStateMachine

The sync state machine.

---

##### `workBucket`<sup>Required</sup> <a name="workBucket" id="cdk-s3-pull-sync.S3PullSync.property.workBucket"></a>

```typescript
public readonly workBucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

Construct-owned bucket for manifests, results and summaries.

---


## Structs <a name="Structs" id="Structs"></a>

### PullSyncSource <a name="PullSyncSource" id="cdk-s3-pull-sync.PullSyncSource"></a>

The bucket to pull from.

Read with static access keys.

#### Initializer <a name="Initializer" id="cdk-s3-pull-sync.PullSyncSource.Initializer"></a>

```typescript
import { PullSyncSource } from 'cdk-s3-pull-sync'

const pullSyncSource: PullSyncSource = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#cdk-s3-pull-sync.PullSyncSource.property.bucket">bucket</a></code> | <code>string</code> | Source bucket name. |
| <code><a href="#cdk-s3-pull-sync.PullSyncSource.property.credentials">credentials</a></code> | <code>aws-cdk-lib.aws_secretsmanager.ISecret</code> | Secret with JSON `{"accessKeyId": "...", "secretAccessKey": "..."}` for the source. |
| <code><a href="#cdk-s3-pull-sync.PullSyncSource.property.endpointUrl">endpointUrl</a></code> | <code>string</code> | Custom endpoint for S3-compatible stores. |
| <code><a href="#cdk-s3-pull-sync.PullSyncSource.property.prefix">prefix</a></code> | <code>string</code> | Only keys under this prefix are synced. |
| <code><a href="#cdk-s3-pull-sync.PullSyncSource.property.region">region</a></code> | <code>string</code> | Source bucket region. |

---

##### `bucket`<sup>Required</sup> <a name="bucket" id="cdk-s3-pull-sync.PullSyncSource.property.bucket"></a>

```typescript
public readonly bucket: string;
```

- *Type:* string

Source bucket name.

---

##### `credentials`<sup>Required</sup> <a name="credentials" id="cdk-s3-pull-sync.PullSyncSource.property.credentials"></a>

```typescript
public readonly credentials: ISecret;
```

- *Type:* aws-cdk-lib.aws_secretsmanager.ISecret

Secret with JSON `{"accessKeyId": "...", "secretAccessKey": "..."}` for the source.

---

##### `endpointUrl`<sup>Optional</sup> <a name="endpointUrl" id="cdk-s3-pull-sync.PullSyncSource.property.endpointUrl"></a>

```typescript
public readonly endpointUrl: string;
```

- *Type:* string
- *Default:* AWS S3

Custom endpoint for S3-compatible stores.

Best effort; tested on AWS S3 only.

---

##### `prefix`<sup>Optional</sup> <a name="prefix" id="cdk-s3-pull-sync.PullSyncSource.property.prefix"></a>

```typescript
public readonly prefix: string;
```

- *Type:* string
- *Default:* ''

Only keys under this prefix are synced.

---

##### `region`<sup>Optional</sup> <a name="region" id="cdk-s3-pull-sync.PullSyncSource.property.region"></a>

```typescript
public readonly region: string;
```

- *Type:* string
- *Default:* the stack region

Source bucket region.

---

### PullSyncTarget <a name="PullSyncTarget" id="cdk-s3-pull-sync.PullSyncTarget"></a>

The bucket in your account to sync into.

#### Initializer <a name="Initializer" id="cdk-s3-pull-sync.PullSyncTarget.Initializer"></a>

```typescript
import { PullSyncTarget } from 'cdk-s3-pull-sync'

const pullSyncTarget: PullSyncTarget = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#cdk-s3-pull-sync.PullSyncTarget.property.bucket">bucket</a></code> | <code>aws-cdk-lib.aws_s3.IBucket</code> | Target bucket. |
| <code><a href="#cdk-s3-pull-sync.PullSyncTarget.property.prefix">prefix</a></code> | <code>string</code> | Prefix that replaces the source prefix in target keys. |

---

##### `bucket`<sup>Required</sup> <a name="bucket" id="cdk-s3-pull-sync.PullSyncTarget.property.bucket"></a>

```typescript
public readonly bucket: IBucket;
```

- *Type:* aws-cdk-lib.aws_s3.IBucket

Target bucket.

---

##### `prefix`<sup>Optional</sup> <a name="prefix" id="cdk-s3-pull-sync.PullSyncTarget.property.prefix"></a>

```typescript
public readonly prefix: string;
```

- *Type:* string
- *Default:* ''

Prefix that replaces the source prefix in target keys.

---

### S3PullSyncProps <a name="S3PullSyncProps" id="cdk-s3-pull-sync.S3PullSyncProps"></a>

#### Initializer <a name="Initializer" id="cdk-s3-pull-sync.S3PullSyncProps.Initializer"></a>

```typescript
import { S3PullSyncProps } from 'cdk-s3-pull-sync'

const s3PullSyncProps: S3PullSyncProps = { ... }
```

#### Properties <a name="Properties" id="Properties"></a>

| **Name** | **Type** | **Description** |
| --- | --- | --- |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.source">source</a></code> | <code><a href="#cdk-s3-pull-sync.PullSyncSource">PullSyncSource</a></code> | Where objects are pulled from. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.target">target</a></code> | <code><a href="#cdk-s3-pull-sync.PullSyncTarget">PullSyncTarget</a></code> | Where objects are written. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.alertTopic">alertTopic</a></code> | <code>aws-cdk-lib.aws_sns.ITopic</code> | Topic for failure alerts. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.copyBatchSize">copyBatchSize</a></code> | <code>number</code> | Keys per copy worker invocation (1-1000). |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.deleteExtraneous">deleteExtraneous</a></code> | <code>boolean</code> | Delete target keys under the target prefix that no longer exist in the source. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.logRetention">logRetention</a></code> | <code>aws-cdk-lib.aws_logs.RetentionDays</code> | Log retention for the Lambda functions. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.maxConcurrency">maxConcurrency</a></code> | <code>number</code> | Maximum parallel copy batches (1-10000). |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.schedule">schedule</a></code> | <code>aws-cdk-lib.aws_events.Schedule</code> | How often to run. |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.scheduleEnabled">scheduleEnabled</a></code> | <code>boolean</code> | Set to false to create no schedule (start executions yourself). |
| <code><a href="#cdk-s3-pull-sync.S3PullSyncProps.property.stateMachineName">stateMachineName</a></code> | <code>string</code> | Name of the state machine (unique per account and region). |

---

##### `source`<sup>Required</sup> <a name="source" id="cdk-s3-pull-sync.S3PullSyncProps.property.source"></a>

```typescript
public readonly source: PullSyncSource;
```

- *Type:* <a href="#cdk-s3-pull-sync.PullSyncSource">PullSyncSource</a>

Where objects are pulled from.

---

##### `target`<sup>Required</sup> <a name="target" id="cdk-s3-pull-sync.S3PullSyncProps.property.target"></a>

```typescript
public readonly target: PullSyncTarget;
```

- *Type:* <a href="#cdk-s3-pull-sync.PullSyncTarget">PullSyncTarget</a>

Where objects are written.

---

##### `alertTopic`<sup>Optional</sup> <a name="alertTopic" id="cdk-s3-pull-sync.S3PullSyncProps.property.alertTopic"></a>

```typescript
public readonly alertTopic: ITopic;
```

- *Type:* aws-cdk-lib.aws_sns.ITopic
- *Default:* a new topic

Topic for failure alerts.

---

##### `copyBatchSize`<sup>Optional</sup> <a name="copyBatchSize" id="cdk-s3-pull-sync.S3PullSyncProps.property.copyBatchSize"></a>

```typescript
public readonly copyBatchSize: number;
```

- *Type:* number
- *Default:* 25

Keys per copy worker invocation (1-1000).

---

##### `deleteExtraneous`<sup>Optional</sup> <a name="deleteExtraneous" id="cdk-s3-pull-sync.S3PullSyncProps.property.deleteExtraneous"></a>

```typescript
public readonly deleteExtraneous: boolean;
```

- *Type:* boolean
- *Default:* false

Delete target keys under the target prefix that no longer exist in the source.

There is no safety guard: a source that lists as empty deletes every target key under the prefix.

---

##### `logRetention`<sup>Optional</sup> <a name="logRetention" id="cdk-s3-pull-sync.S3PullSyncProps.property.logRetention"></a>

```typescript
public readonly logRetention: RetentionDays;
```

- *Type:* aws-cdk-lib.aws_logs.RetentionDays
- *Default:* RetentionDays.ONE_MONTH

Log retention for the Lambda functions.

---

##### `maxConcurrency`<sup>Optional</sup> <a name="maxConcurrency" id="cdk-s3-pull-sync.S3PullSyncProps.property.maxConcurrency"></a>

```typescript
public readonly maxConcurrency: number;
```

- *Type:* number
- *Default:* 100

Maximum parallel copy batches (1-10000).

---

##### `schedule`<sup>Optional</sup> <a name="schedule" id="cdk-s3-pull-sync.S3PullSyncProps.property.schedule"></a>

```typescript
public readonly schedule: Schedule;
```

- *Type:* aws-cdk-lib.aws_events.Schedule
- *Default:* Schedule.rate(Duration.hours(1))

How often to run.

---

##### `scheduleEnabled`<sup>Optional</sup> <a name="scheduleEnabled" id="cdk-s3-pull-sync.S3PullSyncProps.property.scheduleEnabled"></a>

```typescript
public readonly scheduleEnabled: boolean;
```

- *Type:* boolean
- *Default:* true

Set to false to create no schedule (start executions yourself).

---

##### `stateMachineName`<sup>Optional</sup> <a name="stateMachineName" id="cdk-s3-pull-sync.S3PullSyncProps.property.stateMachineName"></a>

```typescript
public readonly stateMachineName: string;
```

- *Type:* string
- *Default:* a name derived from the construct path

Name of the state machine (unique per account and region).

---



