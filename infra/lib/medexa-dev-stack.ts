import * as path from 'node:path';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecrassets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import { Construct } from 'constructs';

export class MedexaDevStack extends Stack {
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    const vpc = new ec2.Vpc(this, 'Vpc', {
      ipAddresses: ec2.IpAddresses.cidr('10.20.0.0/16'),
      maxAzs: 2,
      natGateways: 1,
      subnetConfiguration: [
        {
          name: 'public-egress',
          subnetType: ec2.SubnetType.PUBLIC,
          cidrMask: 24,
        },
        {
          name: 'private-app',
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          cidrMask: 24,
        },
        {
          name: 'isolated-data',
          subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
          cidrMask: 24,
        },
      ],
    });

    const vpcLinkSecurityGroup = new ec2.SecurityGroup(
      this,
      'VpcLinkSecurityGroup',
      {
        vpc,
        description: 'API Gateway VPC Link to internal ALB',
        allowAllOutbound: true,
      },
    );
    const albSecurityGroup = new ec2.SecurityGroup(
      this,
      'AlbSecurityGroup',
      {
        vpc,
        description: 'Internal ALB accepts only API Gateway VPC Link traffic',
        allowAllOutbound: true,
      },
    );
    const apiSecurityGroup = new ec2.SecurityGroup(
      this,
      'ApiSecurityGroup',
      {
        vpc,
        description: 'Medexa API task',
        allowAllOutbound: true,
      },
    );
    const databaseSecurityGroup = new ec2.SecurityGroup(
      this,
      'DatabaseSecurityGroup',
      {
        vpc,
        description: 'Aurora accepts only Medexa API task traffic',
        allowAllOutbound: false,
      },
    );

    albSecurityGroup.addIngressRule(
      vpcLinkSecurityGroup,
      ec2.Port.tcp(80),
      'API Gateway VPC Link',
    );
    apiSecurityGroup.addIngressRule(
      albSecurityGroup,
      ec2.Port.tcp(3000),
      'Internal ALB',
    );
    databaseSecurityGroup.addIngressRule(
      apiSecurityGroup,
      ec2.Port.tcp(5432),
      'Medexa API',
    );

    const database = new rds.DatabaseCluster(this, 'Database', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_4,
      }),
      writer: rds.ClusterInstance.serverlessV2('writer'),
      serverlessV2MinCapacity: 0.5,
      serverlessV2MaxCapacity: 2,
      credentials: rds.Credentials.fromGeneratedSecret('medexa_admin'),
      defaultDatabaseName: 'medexa_dev',
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_ISOLATED,
      },
      securityGroups: [databaseSecurityGroup],
      storageEncrypted: true,
      backup: {
        retention: Duration.days(1),
      },
      deletionProtection: false,
      removalPolicy: RemovalPolicy.SNAPSHOT,
    });

    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      clusterName: 'medexa-dev',
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const logGroup = new logs.LogGroup(this, 'ApiLogGroup', {
      logGroupName: '/medexa/dev/api',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.DESTROY,
    });

    const imageAsset = new ecrassets.DockerImageAsset(this, 'ApiImage', {
      directory: path.join(__dirname, '..', '..'),
      platform: ecrassets.Platform.LINUX_AMD64,
    });

    const taskDefinition = new ecs.FargateTaskDefinition(
      this,
      'ApiTaskDefinition',
      {
        family: 'medexa-dev-api',
        cpu: 512,
        memoryLimitMiB: 1024,
      },
    );

    const databaseSecret = database.secret;
    if (!databaseSecret) {
      throw new Error('Aurora database secret was not created');
    }

    const container = taskDefinition.addContainer('ApiContainer', {
      image: ecs.ContainerImage.fromDockerImageAsset(imageAsset),
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'api',
      }),
      environment: {
        NODE_ENV: 'development',
        PORT: '3000',
        API_PREFIX: 'api/v1',
        AWS_REGION: 'us-east-1',
        DEPLOYMENT_ENVIRONMENT: 'development',
        PAYER_PROVIDER: 'mock',
        ELIGIBILITY_QA_MODE: 'true',
        TYPEORM_MIGRATIONS_RUN: 'false',
        CORS_ALLOWED_ORIGINS: '*',
      },
      secrets: {
        DB_HOST: ecs.Secret.fromSecretsManager(databaseSecret, 'host'),
        DB_PORT: ecs.Secret.fromSecretsManager(databaseSecret, 'port'),
        DB_NAME: ecs.Secret.fromSecretsManager(databaseSecret, 'dbname'),
        DB_USER: ecs.Secret.fromSecretsManager(databaseSecret, 'username'),
        DB_PASSWORD: ecs.Secret.fromSecretsManager(databaseSecret, 'password'),
      },
      healthCheck: {
        command: [
          'CMD-SHELL',
          'wget -qO- http://localhost:3000/api/v1/health/ready >/dev/null || exit 1',
        ],
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
        retries: 3,
        startPeriod: Duration.seconds(60),
      },
    });
    container.addPortMappings({
      containerPort: 3000,
      protocol: ecs.Protocol.TCP,
    });

    const service = new ecs.FargateService(this, 'ApiService', {
      cluster,
      taskDefinition,
      desiredCount: 1,
      assignPublicIp: false,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      securityGroups: [apiSecurityGroup],
      circuitBreaker: {
        rollback: true,
      },
      minHealthyPercent: 0,
      maxHealthyPercent: 200,
    });

    const loadBalancer = new elbv2.ApplicationLoadBalancer(
      this,
      'InternalLoadBalancer',
      {
        vpc,
        internetFacing: false,
        vpcSubnets: {
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
        },
        securityGroup: albSecurityGroup,
      },
    );
    const listener = loadBalancer.addListener('HttpListener', {
      port: 80,
      open: false,
    });
    listener.addTargets('ApiTargets', {
      port: 3000,
      protocol: elbv2.ApplicationProtocol.HTTP,
      targets: [
        service.loadBalancerTarget({
          containerName: 'ApiContainer',
          containerPort: 3000,
        }),
      ],
      healthCheck: {
        path: '/api/v1/health/ready',
        healthyHttpCodes: '200',
        interval: Duration.seconds(30),
        timeout: Duration.seconds(5),
      },
      deregistrationDelay: Duration.seconds(30),
    });

    const vpcLink = new apigwv2.VpcLink(this, 'ApiVpcLink', {
      vpc,
      subnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      securityGroups: [vpcLinkSecurityGroup],
    });
    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      apiName: 'medexa-dev-health',
      description:
        'Synthetic-only health endpoint; business routes intentionally disabled',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [apigwv2.CorsHttpMethod.GET],
        allowHeaders: ['content-type', 'x-correlation-id'],
      },
    });
    const albIntegration = new integrations.HttpAlbIntegration(
      'InternalAlbIntegration',
      listener,
      {
        vpcLink,
      },
    );

    for (const routePath of [
      '/',
      '/api/v1/health',
      '/api/v1/health/ready',
    ]) {
      httpApi.addRoutes({
        path: routePath,
        methods: [apigwv2.HttpMethod.GET],
        integration: albIntegration,
      });
    }

    new CfnOutput(this, 'ApiUrl', {
      value: httpApi.apiEndpoint,
      description: 'Public health-only API Gateway endpoint',
    });
    new CfnOutput(this, 'HealthUrl', {
      value: `${httpApi.apiEndpoint}/api/v1/health/ready`,
    });
    new CfnOutput(this, 'EcsClusterName', {
      value: cluster.clusterName,
    });
    new CfnOutput(this, 'EcsServiceName', {
      value: service.serviceName,
    });
    new CfnOutput(this, 'DatabaseSecretArn', {
      value: databaseSecret.secretArn,
    });
  }
}
