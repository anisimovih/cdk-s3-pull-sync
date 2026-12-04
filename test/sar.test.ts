import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { buildSarStack, PLACEHOLDER_ASSET_BUCKET } from '../sar/stack';
import { assetPathsFromManifest, SarMetadata, toSarTemplate, validateSarTemplate } from '../sar/transform';

const METADATA: SarMetadata = {
  name: 's3-pull-sync',
  description: 'd',
  author: 'a',
  spdxLicenseId: 'Apache-2.0',
  licenseUrl: '../../LICENSE',
  readmeUrl: '../README.md',
  semanticVersion: '1.2.3',
  homePageUrl: 'https://example.com',
  sourceCodeUrl: 'https://example.com',
  labels: ['s3'],
};

function synth(): Template {
  return Template.fromStack(buildSarStack(new App()));
}

function sarTemplate(): any {
  const cfn = synth().toJSON();
  const keys = new Set<string>();
  for (const r of Object.values<any>(cfn.Resources)) {
    if (r.Type === 'AWS::Lambda::Function') keys.add(r.Properties.Code.S3Key);
  }
  const assetPaths = Object.fromEntries([...keys].map((k) => [k, `cdk.out/asset.${k}`]));
  return toSarTemplate(cfn, { placeholderBucket: PLACEHOLDER_ASSET_BUCKET, assetPaths, metadata: METADATA });
}

function resourcesOf(template: any, type: string): [string, any][] {
  return Object.entries<any>(template.Resources).filter(([, r]) => r.Type === type);
}

test('exposes the documented parameters', () => {
  const params = synth().toJSON().Parameters;
  expect(Object.keys(params).sort()).toEqual([
    'AlertEmail', 'CopyBatchSize', 'DeleteExtraneous', 'MaxConcurrency', 'ScheduleEnabled', 'ScheduleExpression',
    'SourceBucket', 'SourceEndpointUrl', 'SourcePrefix', 'SourceRegion', 'SourceSecretArn', 'SourceSecretKmsKeyArn',
    'TargetBucketName',
    'TargetPrefix',
  ]);
  expect(params.DeleteExtraneous.Default).toBe('false');
  expect(params.ScheduleEnabled.Default).toBe('true');
  const accepts = (name: string, value: string) => new RegExp(params[name].AllowedPattern).test(value);
  for (const v of ['1', '100', '9999', '10000']) expect(accepts('MaxConcurrency', v)).toBe(true);
  for (const v of ['0', '1.5', '10001', '-1', '', '010']) expect(accepts('MaxConcurrency', v)).toBe(false);
  for (const v of ['1', '25', '999', '1000']) expect(accepts('CopyBatchSize', v)).toBe(true);
  for (const v of ['0', '2.5', '1001', '']) expect(accepts('CopyBatchSize', v)).toBe(false);
  expect(params.MaxConcurrency.Default).toBe('100');
  expect(params.CopyBatchSize.Default).toBe('25');
  for (const required of ['SourceBucket', 'SourceSecretArn', 'TargetBucketName']) {
    expect(params[required].Default).toBeUndefined();
  }
});

test('DeleteExtraneous drives the env var on every function and the delete permission', () => {
  const template = synth();
  const functions = template.findResources('AWS::Lambda::Function', {
    Properties: { Handler: Match.stringLikeRegexp('^s3_pull_sync\\.') },
  });
  expect(Object.keys(functions)).toHaveLength(4);
  for (const fn of Object.values<any>(functions)) {
    expect(fn.Properties.Environment.Variables.DELETE_EXTRANEOUS).toEqual({ 'Fn::If': ['DeleteExtraneousOn', 'true', 'false'] });
  }

  const deletePolicies = Object.values<any>(template.findResources('AWS::IAM::Policy'))
    .filter((p) => JSON.stringify(p.Properties.PolicyDocument).includes('s3:DeleteObject'));
  expect(deletePolicies).toHaveLength(1);
  expect(deletePolicies[0].Condition).toBe('DeleteExtraneousOn');
  // The whole policy is conditional, so it must hold nothing but the delete permission.
  expect(deletePolicies[0].Properties.PolicyDocument.Statement).toEqual([
    expect.objectContaining({ Action: 's3:DeleteObject', Effect: 'Allow' }),
  ]);

  const [deleteFn] = Object.values<any>(template.findResources('AWS::Lambda::Function', {
    Properties: { Handler: 's3_pull_sync.delete_worker.handler' },
  }));
  expect(deleteFn.DependsOn).toBeUndefined();
});

test('ScheduleEnabled and ScheduleExpression drive the rule', () => {
  synth().hasResourceProperties('AWS::Events::Rule', {
    ScheduleExpression: { Ref: 'ScheduleExpression' },
    State: { 'Fn::If': ['ScheduleOn', 'ENABLED', 'DISABLED'] },
  });
});

test('AlertEmail subscription is conditional', () => {
  synth().hasResource('AWS::SNS::Subscription', {
    Condition: 'HasAlertEmail',
    Properties: { Protocol: 'email', Endpoint: { Ref: 'AlertEmail' } },
  });
});

test('copy tuning parameters reach the state machine', () => {
  const definition = JSON.stringify(synth().toJSON().Resources);
  expect(definition).toContain('"Ref":"MaxConcurrency"');
  expect(definition).toContain('"Ref":"CopyBatchSize"');
});

test('target ListBucket has no prefix condition when the prefix is a parameter', () => {
  const policies = Object.values<any>(synth().findResources('AWS::IAM::Policy'));
  const listStatements = policies.flatMap((p) => p.Properties.PolicyDocument.Statement)
    .filter((s: any) => s.Action === 's3:ListBucket');
  expect(listStatements.length).toBeGreaterThan(0);
  for (const s of listStatements) expect(s.Condition).toBeUndefined();
});

test('SAR template has only allowed types, local code, metadata and no CDK leftovers', () => {
  const template = sarTemplate();
  expect(validateSarTemplate(template, PLACEHOLDER_ASSET_BUCKET)).toEqual([]);
  const types = Object.values<any>(template.Resources).map((r) => r.Type);
  expect(types.some((t) => t.startsWith('Custom::'))).toBe(false);
  expect(types).not.toContain('AWS::CDK::Metadata');
  expect(template.Parameters.BootstrapVersion).toBeUndefined();
  for (const [, fn] of resourcesOf(template, 'AWS::Lambda::Function')) {
    expect(fn.Properties.Code).toMatch(/^cdk\.out\/asset\./);
  }
  expect(template.Metadata['AWS::ServerlessRepo::Application']).toMatchObject({
    Name: 's3-pull-sync', SemanticVersion: '1.2.3', SpdxLicenseId: 'Apache-2.0', LicenseUrl: '../../LICENSE',
  });
});

test('toSarTemplate fails on a missing asset', () => {
  const cfn = synth().toJSON();
  expect(() => toSarTemplate(cfn, { placeholderBucket: PLACEHOLDER_ASSET_BUCKET, assetPaths: {}, metadata: METADATA }))
    .toThrow(/no local asset/);
});

test('validateSarTemplate reports unsupported types, blocked actions and leftover placeholders', () => {
  const problems = validateSarTemplate({
    Resources: {
      Bad: { Type: 'AWS::EC2::Instance' },
      Policy: {
        Type: 'AWS::IAM::Policy',
        Properties: { PolicyDocument: { Statement: [{ Effect: 'Allow', Action: 'iam:PutRolePolicy', Resource: '*' }] } },
      },
      Role: {
        Type: 'AWS::IAM::Role',
        Properties: { ManagedPolicyArns: ['arn:aws:iam::aws:policy/AWSLambda_FullAccess'] },
      },
      Fn: { Type: 'AWS::Lambda::Function', Properties: { Code: { S3Bucket: PLACEHOLDER_ASSET_BUCKET } } },
    },
  }, PLACEHOLDER_ASSET_BUCKET);
  expect(problems).toEqual([
    expect.stringContaining('placeholder bucket'),
    expect.stringContaining('AWS::EC2::Instance'),
    expect.stringContaining('iam:PutRolePolicy'),
    expect.stringContaining('AWSLambda_FullAccess'),
  ]);
});

test('assetPathsFromManifest maps object keys to staged directories', () => {
  const manifest = {
    files: {
      abc: { source: { path: 'asset.abc', packaging: 'zip' }, destinations: { d: { bucketName: 'b', objectKey: 'abc.zip' } } },
      tpl: { source: { path: 'Stack.template.json', packaging: 'file' }, destinations: { d: { bucketName: 'b', objectKey: 'tpl.json' } } },
    },
  };
  expect(assetPathsFromManifest(manifest, 'cdk.out')).toEqual({ 'abc.zip': 'cdk.out/asset.abc' });
});

test('state machine name is unique per installation', () => {
  const [machine] = Object.values<any>(synth().findResources('AWS::StepFunctions::StateMachine'));
  expect(typeof machine.Properties.StateMachineName).not.toBe('string');
  expect(JSON.stringify(machine.Properties.StateMachineName)).toContain('AWS::StackId');
});

test('SourceSecretArn requires the complete ARN', () => {
  const pattern = new RegExp(synth().toJSON().Parameters.SourceSecretArn.AllowedPattern);
  expect(pattern.test('arn:aws:secretsmanager:us-east-1:123456789012:secret:vendor-keys-AbCdEf')).toBe(true);
  expect(pattern.test('arn:aws:secretsmanager:us-east-1:123456789012:secret:vendor-keys')).toBe(false);
});

test('copy tuning parameters are inserted into the definition as numbers', () => {
  const [machine] = Object.values<any>(synth().findResources('AWS::StepFunctions::StateMachine'));
  const parts: any[] = machine.Properties.DefinitionString['Fn::Join'][1];
  for (const name of ['MaxConcurrency', 'CopyBatchSize']) {
    const i = parts.findIndex((p) => p?.Ref === name);
    expect(i).toBeGreaterThan(0);
    expect(parts[i - 1]).toMatch(/:$/);
  }
});

test('optional KMS key grants decrypt to the functions that read the secret', () => {
  const template = synth();
  template.hasResource('AWS::IAM::Policy', {
    Condition: 'HasSourceSecretKmsKey',
    Properties: {
      PolicyDocument: { Statement: [Match.objectLike({ Action: 'kms:Decrypt', Resource: { Ref: 'SourceSecretKmsKeyArn' } })] },
      Roles: Match.arrayWith([{ Ref: Match.stringLikeRegexp('^SyncPlanServiceRole') }, { Ref: Match.stringLikeRegexp('^SyncCopyWorkerServiceRole') }]),
    },
  });
  const pattern = new RegExp(template.toJSON().Parameters.SourceSecretKmsKeyArn.AllowedPattern);
  expect(pattern.test('')).toBe(true);
  expect(pattern.test('arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab')).toBe(true);
  expect(pattern.test('alias/my-key')).toBe(false);
});
