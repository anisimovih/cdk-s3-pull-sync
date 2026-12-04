/** Resource types this template may contain; all are on the SAR supported-resources list. */
export const SAR_ALLOWED_TYPES = new Set([
  'AWS::CloudFormation::CustomResource',
  'AWS::CloudWatch::Alarm',
  'AWS::Events::Rule',
  'AWS::IAM::Policy',
  'AWS::IAM::Role',
  'AWS::Lambda::Function',
  'AWS::Logs::LogGroup',
  'AWS::S3::Bucket',
  'AWS::S3::BucketPolicy',
  'AWS::SNS::Subscription',
  'AWS::SNS::Topic',
  'AWS::SNS::TopicPolicy',
  'AWS::StepFunctions::StateMachine',
]);

const BLOCKED_ACTIONS = ['iam:*', 'iam:attachrolepolicy', 'iam:putrolepolicy', '*'];

export interface SarMetadata {
  readonly name: string;
  readonly description: string;
  readonly author: string;
  readonly spdxLicenseId: string;
  readonly licenseUrl: string;
  readonly readmeUrl: string;
  readonly semanticVersion: string;
  readonly homePageUrl: string;
  readonly sourceCodeUrl: string;
  readonly labels: string[];
}

export interface TransformOptions {
  /** Bucket name the synthesizer put in asset references. */
  readonly placeholderBucket: string;
  /** Map from asset object key (e.g. `<hash>.zip`) to the local path written into the template. */
  readonly assetPaths: Record<string, string>;
  readonly metadata: SarMetadata;
  /** Replace S3 asset references with local paths for `sam package`. @default true */
  readonly localCode?: boolean;
}

/** Map object keys to local staged directories using a CDK `<stack>.assets.json` manifest. */
export function assetPathsFromManifest(manifest: any, pathPrefix: string): Record<string, string> {
  const paths: Record<string, string> = {};
  for (const file of Object.values<any>(manifest.files ?? {})) {
    if (file.source.packaging !== 'zip') continue;
    for (const dest of Object.values<any>(file.destinations ?? {})) {
      paths[dest.objectKey] = `${pathPrefix}/${file.source.path}`;
    }
  }
  return paths;
}

/** Turn a CDK-synthesized template into one SAR accepts and `sam package` can upload. */
export function toSarTemplate(template: any, opts: TransformOptions): any {
  const out = JSON.parse(JSON.stringify(template));
  for (const [id, resource] of Object.entries<any>(out.Resources ?? {})) {
    if (typeof resource.Type === 'string' && resource.Type.startsWith('Custom::')) {
      resource.Type = 'AWS::CloudFormation::CustomResource';
    }
    const code = resource.Type === 'AWS::Lambda::Function' ? resource.Properties?.Code : undefined;
    if (opts.localCode !== false && code?.S3Bucket === opts.placeholderBucket) {
      const local = opts.assetPaths[code.S3Key];
      if (!local) throw new Error(`${id}: no local asset for ${code.S3Key}`);
      resource.Properties.Code = local;
    }
    delete resource.Metadata?.['aws:asset:path'];
    delete resource.Metadata?.['aws:asset:is-bundled'];
    delete resource.Metadata?.['aws:asset:property'];
    if (resource.Metadata && Object.keys(resource.Metadata).length === 0) delete resource.Metadata;
  }
  const m = opts.metadata;
  out.Metadata = {
    ...out.Metadata,
    'AWS::ServerlessRepo::Application': {
      Name: m.name,
      Description: m.description,
      Author: m.author,
      SpdxLicenseId: m.spdxLicenseId,
      LicenseUrl: m.licenseUrl,
      ReadmeUrl: m.readmeUrl,
      Labels: m.labels,
      HomePageUrl: m.homePageUrl,
      SemanticVersion: m.semanticVersion,
      SourceCodeUrl: m.sourceCodeUrl,
    },
  };
  return out;
}

function asArray<T>(v: T | T[] | undefined): T[] {
  return v === undefined ? [] : Array.isArray(v) ? v : [v];
}

/** Return problems that would make SAR reject the template (empty when it is fine). */
export function validateSarTemplate(template: any, placeholderBucket: string): string[] {
  const problems: string[] = [];
  if (JSON.stringify(template).includes(placeholderBucket)) {
    problems.push(`template still references placeholder bucket ${placeholderBucket}`);
  }
  for (const [id, resource] of Object.entries<any>(template.Resources ?? {})) {
    if (!SAR_ALLOWED_TYPES.has(resource.Type)) {
      problems.push(`${id}: resource type ${resource.Type} is not allowed`);
    }
    const docs = [
      resource.Type === 'AWS::IAM::Policy' ? resource.Properties?.PolicyDocument : undefined,
      ...asArray<any>(resource.Type === 'AWS::IAM::Role' ? resource.Properties?.Policies : undefined)
        .map((p) => p.PolicyDocument),
    ].filter(Boolean);
    for (const doc of docs) {
      for (const st of asArray<any>(doc.Statement)) {
        if (st.Effect !== 'Allow') continue;
        for (const action of asArray<any>(st.Action)) {
          if (typeof action === 'string' && BLOCKED_ACTIONS.includes(action.toLowerCase())) {
            problems.push(`${id}: action ${action} is blocked by SAR`);
          }
        }
      }
    }
    if (JSON.stringify(resource.Properties?.ManagedPolicyArns ?? []).includes('AWSLambda_FullAccess')) {
      problems.push(`${id}: AWSLambda_FullAccess is blocked by SAR`);
    }
  }
  return problems;
}
