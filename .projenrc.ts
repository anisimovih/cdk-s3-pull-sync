import { awscdk, javascript } from 'projen';

const project = new awscdk.AwsCdkConstructLibrary({
  name: 'cdk-s3-pull-sync',
  description: 'Scheduled serverless incremental pull of objects from a bucket you can only read with access keys into your own S3 bucket.',
  author: 'anisimovih',
  authorAddress: 'anisimov4andrei@gmail.com',
  repositoryUrl: 'https://github.com/anisimovih/cdk-s3-pull-sync.git',
  license: 'Apache-2.0',
  defaultReleaseBranch: 'main',
  projenrcTs: true,
  packageManager: javascript.NodePackageManager.NPM,
  cdkVersion: '2.278.0',
  keywords: ['aws', 'cdk', 's3', 'sync', 'replication', 'step-functions', 'serverless'],
  release: false,
  publishToPypi: {
    distName: 'cdk-s3-pull-sync',
    module: 'cdk_s3_pull_sync',
  },
  jestOptions: {
    updateSnapshot: javascript.UpdateSnapshot.NEVER,
  },
  buildWorkflowOptions: {
    preBuildSteps: [{ name: 'Set up uv', uses: 'astral-sh/setup-uv@v6' }],
  },
  gitignore: ['/lambda/.venv/', '__pycache__/', '.pytest_cache/', 'cdk.out/', '/sar/build/'],
});

project.npmignore?.exclude(
  '/lambda/tests/',
  '/lambda/.venv/',
  '/lambda/uv.lock',
  '/lambda/pyproject.toml',
  '/lambda/.python-version',
  '__pycache__/',
  '.pytest_cache/',
  '/integ/',
  '/docs/',
  '/sar/',
);

project.eslint?.addLintPattern('sar');

const lambdaTests = project.addTask('test:lambda', {
  description: 'Run Python Lambda tests',
  exec: 'uv run --directory lambda pytest -q',
});
project.testTask.spawn(lambdaTests);

// Serverless Application Repository template, built from the construct; see sar/PUBLISHING.md.
const sarSynth = project.addTask('sar:synth', {
  description: 'Build and validate the SAR template in sar/build',
  steps: [
    { exec: 'ts-node --project sar/tsconfig.json sar/synth.ts' },
    { exec: 'uvx cfn-lint --ignore-checks W3005 -- sar/build/lint-template.json' },
  ],
});
project.testTask.spawn(sarSynth);

// Released manually with `npm publish`; bump together with CHANGELOG.md.
project.package.addVersion('0.1.0');

project.synth();
