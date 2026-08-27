#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import { MedexaDevStack } from '../lib/medexa-dev-stack';

const app = new cdk.App();
const account =
  process.env.CDK_DEFAULT_ACCOUNT ??
  app.node.tryGetContext('account') ??
  '732681370746';

new MedexaDevStack(app, 'MedexaDevStack', {
  env: {
    account,
    region: 'us-east-1',
  },
  description:
    'Synthetic-only Medexa Node backend development environment in us-east-1',
  tags: {
    project: 'medexa',
    environment: 'dev',
    'data-classification': 'synthetic-only',
  },
});
