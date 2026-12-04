import * as fs from 'fs';
import * as path from 'path';
import { App } from 'aws-cdk-lib';
import { buildSarStack, PLACEHOLDER_ASSET_BUCKET, SAR_STACK_NAME } from './stack';
import { assetPathsFromManifest, SarMetadata, toSarTemplate, validateSarTemplate } from './transform';

const ROOT = path.join(__dirname, '..');
const BUILD_DIR = path.join(__dirname, 'build');
const CDK_OUT = path.join(BUILD_DIR, 'cdk.out');

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const homePage = 'https://github.com/anisimovih/cdk-s3-pull-sync';

export const SAR_METADATA: SarMetadata = {
  name: 's3-pull-sync',
  description: 'Scheduled incremental pull of objects from a bucket you can only read with access keys into your own S3 bucket.',
  author: 'anisimovih',
  spdxLicenseId: 'Apache-2.0',
  // Relative to sar/build/template.json; `sam package` uploads them.
  licenseUrl: '../../LICENSE',
  readmeUrl: '../README.md',
  semanticVersion: pkg.version,
  homePageUrl: homePage,
  sourceCodeUrl: homePage,
  labels: ['s3', 'sync', 'replication', 'step-functions', 'serverless'],
};

function main(): void {
  fs.rmSync(BUILD_DIR, { recursive: true, force: true });
  const app = new App({ outdir: CDK_OUT });
  buildSarStack(app);
  app.synth();

  const template = JSON.parse(fs.readFileSync(path.join(CDK_OUT, `${SAR_STACK_NAME}.template.json`), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(CDK_OUT, `${SAR_STACK_NAME}.assets.json`), 'utf8'));
  const base = { placeholderBucket: PLACEHOLDER_ASSET_BUCKET, metadata: SAR_METADATA };

  const sarTemplate = toSarTemplate(template, { ...base, assetPaths: assetPathsFromManifest(manifest, 'cdk.out') });
  const problems = validateSarTemplate(sarTemplate, PLACEHOLDER_ASSET_BUCKET);
  if (problems.length) {
    throw new Error(`SAR template is invalid:\n- ${problems.join('\n- ')}`);
  }
  fs.writeFileSync(path.join(BUILD_DIR, 'template.json'), JSON.stringify(sarTemplate, undefined, 2));
  // Same template with S3 code references, for cfn-lint (it rejects local Code paths).
  const lintTemplate = toSarTemplate(template, { ...base, assetPaths: {}, localCode: false });
  fs.writeFileSync(path.join(BUILD_DIR, 'lint-template.json'), JSON.stringify(lintTemplate, undefined, 2));
  console.log(`Wrote ${path.relative(ROOT, path.join(BUILD_DIR, 'template.json'))} (version ${pkg.version})`);
}

main();
