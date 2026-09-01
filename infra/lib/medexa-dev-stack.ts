import * as path from 'node:path';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  type StackProps,
} from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as integrations from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecr from 'aws-cdk-lib/aws-ecr';
import * as ecrassets from 'aws-cdk-lib/aws-ecr-assets';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as elbv2 from 'aws-cdk-lib/aws-elasticloadbalancingv2';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import { Construct } from 'constructs';

const BACKEND_ENV_SECRET_NAME = 'medexa/dev/backend-env';
const BACKEND_ENV_SECRET_KEYS = [
  'NODE_ENV',
  'PORT',
  'API_PREFIX',
  'CORS_ALLOWED_ORIGINS',
  'BEDROCK_SONNET_MODEL_ID',
  'BEDROCK_HAIKU_MODEL_ID',
  'BEDROCK_GUARDRAIL_ID',
  'BEDROCK_GUARDRAIL_VERSION',
  'DB_AUTH_MODE',
  'DATABASE_URL',
  'DB_HOST',
  'DB_PORT',
  'DB_NAME',
  'DB_USER',
  'TYPEORM_MIGRATIONS_RUN',
  'PAYER_PROVIDER',
  'DEPLOYMENT_ENVIRONMENT',
  'ELIGIBILITY_QA_MODE',
  'REDIS_URL',
  'COGNITO_USER_POOL_ID',
  'COGNITO_CLIENT_ID',
  'COGNITO_ISSUER',
  'STEP_FUNCTIONS_STATE_MACHINE_ARN',
  'SQS_AGENT_TASKS_URL',
  'SQS_REMITTANCE_QUEUE_URL',
  'SQS_REMITTANCE_DLQ_URL',
  'SQS_APPEAL_GEN_QUEUE_URL',
  'SQS_APPEAL_GEN_DLQ_URL',
  'S3_DOCUMENTS_BUCKET',
  'S3_DOCUMENTS_KMS_KEY_ID',
  'S3_UPLOAD_URL_EXPIRES_SECONDS',
  'S3_MAX_DOCUMENT_BYTES',
  'EVENT_BUS_NAME',
  'EVENT_REMITTANCE_RECEIVED',
  'EVENT_RECON_TO_APPEAL',
  'RECON_DEFAULT_AGENT_MODE',
  'RECON_MATERIALITY_TOLERANCE_AED',
  'RECON_ENABLE_QUEUE_CONSUMER',
  'DEFAULT_TENANT_HEADER',
  'OPS_ADMIN_USERNAME',
  'OPS_ADMIN_PASSWORD',
  'PHI_ENCRYPTION_KEY',
  'PHI_HMAC_KEY',
] as const;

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
    vpc.addGatewayEndpoint('S3GatewayEndpoint', {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    const clinicalStorageKey = new kms.Key(this, 'ClinicalStorageKey', {
      alias: 'alias/medexa-dev-clinical-storage',
      description: 'Encrypts Medexa development clinical documents and audio',
      enableKeyRotation: true,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const clinicalStorageBucket = new s3.Bucket(this, 'ClinicalStorageBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: clinicalStorageKey,
      enforceSSL: true,
      versioned: true,
      lifecycleRules: [
        {
          abortIncompleteMultipartUploadAfter: Duration.days(1),
          noncurrentVersionExpiration: Duration.days(30),
        },
      ],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const applicationEventBus = new events.EventBus(
      this,
      'ApplicationEventBus',
      {
        eventBusName: 'medexa-dev-events',
      },
    );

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

    const cluster = new ecs.Cluster(this, 'Cluster', {
      vpc,
      clusterName: 'medexa-dev',
      containerInsightsV2: ecs.ContainerInsights.ENABLED,
    });

    const logGroup = new logs.LogGroup(this, 'ApiLogGroup', {
      logGroupName: '/medexa/dev/api',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const accessLogGroup = new logs.LogGroup(this, 'ApiAccessLogGroup', {
      logGroupName: '/medexa/dev/api-gateway',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: RemovalPolicy.RETAIN,
    });
    accessLogGroup.addToResourcePolicy(
      new iam.PolicyStatement({
        principals: [new iam.ServicePrincipal('apigateway.amazonaws.com')],
        actions: ['logs:CreateLogStream', 'logs:PutLogEvents'],
        resources: [`${accessLogGroup.logGroupArn}:*`],
      }),
    );

    const apiRepository = new ecr.Repository(this, 'ApiRepository', {
      repositoryName: 'medexa-dev-api',
      imageScanOnPush: true,
      lifecycleRules: [{ maxImageCount: 30 }],
      removalPolicy: RemovalPolicy.RETAIN,
    });
    const imageTag = this.node.tryGetContext('imageTag') as string | undefined;
    const apiImage = imageTag
      ? ecs.ContainerImage.fromEcrRepository(apiRepository, imageTag)
      : ecs.ContainerImage.fromDockerImageAsset(
          new ecrassets.DockerImageAsset(this, 'ApiImage', {
            directory: path.join(__dirname, '..', '..'),
            platform: ecrassets.Platform.LINUX_AMD64,
          }),
        );

    const githubProvider = new iam.OpenIdConnectProvider(
      this,
      'GitHubOidcProvider',
      {
        url: 'https://token.actions.githubusercontent.com',
        clientIds: ['sts.amazonaws.com'],
      },
    );
    const githubDeployRole = new iam.Role(this, 'GitHubDeployRole', {
      roleName: 'medexa-live-be-github-deploy',
      description:
        'GitHub Actions OIDC deploy role restricted to samsidd/medexa-ai-backend live-be',
      assumedBy: new iam.WebIdentityPrincipal(
        githubProvider.openIdConnectProviderArn,
        {
          StringEquals: {
            'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
            'token.actions.githubusercontent.com:sub':
              'repo:samsidd/medexa-ai-backend:ref:refs/heads/live-be',
          },
        },
      ),
    });
    apiRepository.grantPullPush(githubDeployRole);
    githubDeployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['sts:AssumeRole', 'sts:TagSession'],
        resources: [
          `arn:aws:iam::${this.account}:role/cdk-hnb659fds-*`,
        ],
      }),
    );

    const taskDefinition = new ecs.FargateTaskDefinition(
      this,
      'ApiTaskDefinition',
      {
        family: 'medexa-dev-api',
        cpu: 1024,
        memoryLimitMiB: 2048,
      },
    );

    const transcribeDataAccessRole = new iam.Role(
      this,
      'TranscribeDataAccessRole',
      {
        assumedBy: new iam.ServicePrincipal('transcribe.amazonaws.com'),
        description:
          'Allows Amazon Transcribe jobs to read and write encrypted Medexa clinical storage',
      },
    );
    clinicalStorageBucket.grantReadWrite(transcribeDataAccessRole);
    clinicalStorageKey.grantEncryptDecrypt(transcribeDataAccessRole);

    clinicalStorageBucket.grantReadWrite(taskDefinition.taskRole);
    clinicalStorageKey.grantEncryptDecrypt(taskDefinition.taskRole);
    applicationEventBus.grantPutEventsTo(taskDefinition.taskRole);
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['states:StartExecution'],
        resources: [
          `arn:aws:states:${this.region}:${this.account}:stateMachine:medexa-dev-*`,
        ],
      }),
    );
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['states:SendTaskSuccess'],
        resources: ['*'],
      }),
    );
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: [
          'transcribe:StartTranscriptionJob',
          'transcribe:GetTranscriptionJob',
          'transcribe:DeleteTranscriptionJob',
        ],
        resources: ['*'],
      }),
    );
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [transcribeDataAccessRole.roleArn],
        conditions: {
          StringEquals: {
            'iam:PassedToService': 'transcribe.amazonaws.com',
          },
        },
      }),
    );

    const enableBedrock =
      this.node.tryGetContext('enableBedrock') === 'true';
    const bedrockActions = [
      'bedrock:InvokeModel',
      'bedrock:InvokeModelWithResponseStream',
    ];
    const bedrockDestinationRegions = ['us-east-1', 'us-east-2', 'us-west-2'];
    const bedrockModels = [
      {
        profileId: 'us.anthropic.claude-sonnet-4-6',
        foundationModelId: 'anthropic.claude-sonnet-4-6',
      },
      {
        profileId: 'us.anthropic.claude-haiku-4-5-20251001-v1:0',
        foundationModelId: 'anthropic.claude-haiku-4-5-20251001-v1:0',
      },
    ];

    if (enableBedrock) {
      for (const { profileId, foundationModelId } of bedrockModels) {
        const profileArn = `arn:aws:bedrock:${this.region}:${this.account}:inference-profile/${profileId}`;
        taskDefinition.taskRole.addToPrincipalPolicy(
          new iam.PolicyStatement({
            actions: bedrockActions,
            resources: [profileArn],
          }),
        );

        taskDefinition.taskRole.addToPrincipalPolicy(
          new iam.PolicyStatement({
            actions: bedrockActions,
            resources: bedrockDestinationRegions.map(
              (region) =>
                `arn:aws:bedrock:${region}::foundation-model/${foundationModelId}`,
            ),
            conditions: {
              StringEquals: { 'bedrock:InferenceProfileArn': profileArn },
            },
          }),
        );
      }
    }

    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['rds-db:connect'],
        resources: [
          `arn:aws:rds-db:${this.region}:${this.account}:dbuser:cluster-AVGFMJO6IPRKH4QQCXRQNHYQAM/postgres`,
        ],
      }),
    );

    const backendEnvSecret = secretsmanager.Secret.fromSecretNameV2(
      this,
      'BackendEnvSecret',
      BACKEND_ENV_SECRET_NAME,
    );
    backendEnvSecret.grantRead(taskDefinition.obtainExecutionRole());
    backendEnvSecret.grantRead(githubDeployRole);
    githubDeployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ['secretsmanager:PutSecretValue'],
        resources: [backendEnvSecret.secretArn],
      }),
    );
    const infrastructureEnvironmentKeys = new Set([
      'S3_DOCUMENTS_BUCKET',
      'S3_DOCUMENTS_KMS_KEY_ID',
      'EVENT_BUS_NAME',
      'PORT',
      'NODE_ENV',
    ]);
    const containerSecrets = Object.fromEntries(
      BACKEND_ENV_SECRET_KEYS.filter(
        (key) =>
          !infrastructureEnvironmentKeys.has(key) &&
          (enableBedrock || !key.startsWith('BEDROCK_')),
      ).map((key) => [
        key,
        ecs.Secret.fromSecretsManager(backendEnvSecret, key),
      ]),
    );

    const container = taskDefinition.addContainer('ApiContainer', {
      image: apiImage,
      logging: ecs.LogDrivers.awsLogs({
        logGroup,
        streamPrefix: 'api',
      }),
      secrets: containerSecrets,
    });
    container.addPortMappings({
      containerPort: 3000,
      protocol: ecs.Protocol.TCP,
    });
    container.addEnvironment('PORT', '3000');
    container.addEnvironment('NODE_ENV', 'production');
    container.addEnvironment('AWS_REGION', this.region);
    container.addEnvironment('AWS_DEFAULT_REGION', this.region);
    container.addEnvironment(
      'S3_DOCUMENTS_BUCKET',
      clinicalStorageBucket.bucketName,
    );
    container.addEnvironment(
      'S3_DOCUMENTS_KMS_KEY_ID',
      clinicalStorageKey.keyArn,
    );
    container.addEnvironment(
      'TRANSCRIBE_DATA_ACCESS_ROLE_ARN',
      transcribeDataAccessRole.roleArn,
    );
    container.addEnvironment('EVENT_BUS_NAME', applicationEventBus.eventBusName);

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
      healthCheckGracePeriod: Duration.seconds(300),
      minHealthyPercent: 0,
      maxHealthyPercent: 200,
    });
    container.addEnvironment(
      'OPS_RELEASE_ID',
      imageTag || 'local-asset',
    );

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
    const targetGroup = listener.addTargets('ApiTargets', {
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
        'Health/ops plus narrow Eligibility QA Check-In routes; other business APIs stay unpublished',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: [
          'authorization',
          'content-type',
          'x-correlation-id',
          'idempotency-key',
          'x-eligibility-scenario',
          'x-medexa-eligibility-qa-key',
        ],
      },
    });
    const defaultStage = httpApi.defaultStage?.node
      .defaultChild as apigwv2.CfnStage;
    defaultStage.accessLogSettings = {
      destinationArn: accessLogGroup.logGroupArn,
      format: JSON.stringify({
        requestTime: '$context.requestTime',
        routeKey: '$context.routeKey',
        method: '$context.httpMethod',
        path: '$context.path',
        sourceIp: '$context.identity.sourceIp',
        protocol: '$context.protocol',
        userAgent: '$context.identity.userAgent',
        requestId: '$context.requestId',
        status: '$context.status',
        responseLength: '$context.responseLength',
        integrationStatus: '$context.integrationStatus',
        integrationError: '$context.integrationErrorMessage',
        responseLatency: '$context.responseLatency',
        integrationLatency: '$context.integrationLatency',
      }),
    };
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
      '/ops',
      '/api/v1/ops/summary',
      '/api/v1/ops/logs',
      '/api/v1/ops/live',
      '/api/v1/ops/api-logs',
      '/api/v1/ops/agents',
      '/api/v1/ops/user-activity',
      '/api/v1/ops/login-activity',
      '/api/v1/ops/environment',
    ]) {
      httpApi.addRoutes({
        path: routePath,
        methods: [apigwv2.HttpMethod.GET],
        integration: albIntegration,
      });
    }

    // Narrow Eligibility QA surface only. Nest EligibilityQaIngressMiddleware
    // requires x-medexa-eligibility-qa-key and forces the QA user sub using
    // temporary backend constants (Secrets Manager migration later).
    const eligibilityQaRoutes: Array<{
      path: string;
      methods: apigwv2.HttpMethod[];
    }> = [
      {
        path: '/api/v1/patients/lookup',
        methods: [apigwv2.HttpMethod.POST],
      },
      { path: '/api/v1/facilities', methods: [apigwv2.HttpMethod.GET] },
      { path: '/api/v1/coverages', methods: [apigwv2.HttpMethod.GET] },
      {
        path: '/api/v1/visits',
        methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      },
      { path: '/api/v1/visits/{visitId}', methods: [apigwv2.HttpMethod.GET] },
      {
        path: '/api/v1/visits/{visitId}/eligibility',
        methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      },
      {
        path: '/api/v1/visits/{visitId}/eligibility/history',
        methods: [apigwv2.HttpMethod.GET],
      },
      {
        path: '/api/v1/visits/{visitId}/eligibility/benefits',
        methods: [apigwv2.HttpMethod.GET],
      },
      {
        path: '/api/v1/visits/{visitId}/eligibility/resolve',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/api/v1/visits/{visitId}/eligibility/bypass',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/api/v1/visits/{visitId}/eligibility/reconcile',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/api/v1/reviewer-inbox/eligibility',
        methods: [apigwv2.HttpMethod.GET],
      },
      {
        path: '/api/v1/reviewer-inbox/eligibility/{reviewId}/resolve',
        methods: [apigwv2.HttpMethod.POST],
      },
      {
        path: '/api/v1/eligibility/status',
        methods: [apigwv2.HttpMethod.GET],
      },
    ];
    for (const route of eligibilityQaRoutes) {
      httpApi.addRoutes({
        path: route.path,
        methods: route.methods,
        integration: albIntegration,
      });
    }

    new CfnOutput(this, 'EligibilityQaApiNote', {
      value:
        'Eligibility QA routes require the Nest temporary QA ingress header; FE aws-qa proxy injects it server-side from local env.',
    });

    container.addEnvironment('OPS_API_ID', httpApi.apiId);
    container.addEnvironment('OPS_ECS_CLUSTER', cluster.clusterName);
    container.addEnvironment('OPS_ECS_TASK_FAMILY', 'medexa-dev-api');
    container.addEnvironment(
      'OPS_API_ACCESS_LOG_GROUP',
      accessLogGroup.logGroupName,
    );
    container.addEnvironment(
      'OPS_ALB_FULL_NAME',
      loadBalancer.loadBalancerFullName,
    );
    container.addEnvironment(
      'OPS_TARGET_GROUP_FULL_NAME',
      targetGroup.targetGroupFullName,
    );
    container.addEnvironment('OPS_LOG_GROUP', logGroup.logGroupName);

    logGroup.grantRead(taskDefinition.taskRole);
    accessLogGroup.grantRead(taskDefinition.taskRole);
    taskDefinition.taskRole.addToPrincipalPolicy(
      new iam.PolicyStatement({
        actions: ['cloudwatch:GetMetricData', 'cloudwatch:GetMetricStatistics'],
        resources: ['*'],
      }),
    );

    const apiDimensions = { ApiId: httpApi.apiId };
    const apiRequests = new cloudwatch.Metric({
      namespace: 'AWS/ApiGateway',
      metricName: 'Count',
      dimensionsMap: apiDimensions,
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    const apiLatency = new cloudwatch.Metric({
      namespace: 'AWS/ApiGateway',
      metricName: 'Latency',
      dimensionsMap: apiDimensions,
      statistic: 'Average',
      period: Duration.minutes(5),
    });
    const api5xx = new cloudwatch.Metric({
      namespace: 'AWS/ApiGateway',
      metricName: '5xx',
      dimensionsMap: apiDimensions,
      statistic: 'Sum',
      period: Duration.minutes(5),
    });
    new cloudwatch.Alarm(this, 'Api5xxAlarm', {
      metric: api5xx,
      threshold: 5,
      evaluationPeriods: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    new cloudwatch.Alarm(this, 'UnhealthyTargetsAlarm', {
      metric: targetGroup.metricUnhealthyHostCount(),
      threshold: 1,
      evaluationPeriods: 2,
      treatMissingData: cloudwatch.TreatMissingData.BREACHING,
    });
    new cloudwatch.Alarm(this, 'ApiCpuAlarm', {
      metric: service.metricCpuUtilization(),
      threshold: 80,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });
    new cloudwatch.Alarm(this, 'ApiMemoryAlarm', {
      metric: service.metricMemoryUtilization(),
      threshold: 80,
      evaluationPeriods: 3,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    const dashboardName = 'medexa-dev-operations';
    const dashboard = new cloudwatch.Dashboard(this, 'OperationsDashboard', {
      dashboardName,
    });
    dashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'API traffic and errors',
        left: [apiRequests, api5xx],
      }),
      new cloudwatch.GraphWidget({
        title: 'API latency',
        left: [apiLatency],
      }),
      new cloudwatch.GraphWidget({
        title: 'ECS CPU and memory',
        left: [
          service.metricCpuUtilization(),
          service.metricMemoryUtilization(),
        ],
      }),
      new cloudwatch.GraphWidget({
        title: 'ALB target health',
        left: [
          targetGroup.metricHealthyHostCount(),
          targetGroup.metricUnhealthyHostCount(),
        ],
      }),
      new cloudwatch.LogQueryWidget({
        title: 'Recent API errors',
        logGroupNames: [logGroup.logGroupName],
        queryString:
          'fields @timestamp, @message | filter @message like /ERROR|Exception/ | sort @timestamp desc | limit 50',
        width: 24,
      }),
    );

    if (this.node.tryGetContext('enableCustomDomain') === 'true') {
      const certificate = acm.Certificate.fromCertificateArn(
        this,
        'ApiCertificate',
        'arn:aws:acm:us-east-1:732681370746:certificate/25b573c0-1089-48b5-b4c4-4f00807c0fe5',
      );
      const domainName = new apigwv2.DomainName(this, 'ApiDomainName', {
        domainName: 'medexa-v2.allstartech.net',
        certificate,
      });
      new apigwv2.ApiMapping(this, 'ApiDomainMapping', {
        api: httpApi,
        domainName,
        stage: httpApi.defaultStage,
      });
      new CfnOutput(this, 'CustomDomainDnsTarget', {
        value: domainName.regionalDomainName,
        description:
          'Create a CNAME for medexa-v2.allstartech.net at the external DNS provider',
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
    new CfnOutput(this, 'OpsUrl', {
      value: `${httpApi.apiEndpoint}/ops`,
    });
    new CfnOutput(this, 'BackendEnvSecretName', {
      value: BACKEND_ENV_SECRET_NAME,
    });
    new CfnOutput(this, 'ClinicalStorageBucketName', {
      value: clinicalStorageBucket.bucketName,
    });
    new CfnOutput(this, 'ClinicalStorageKmsKeyArn', {
      value: clinicalStorageKey.keyArn,
    });
    new CfnOutput(this, 'TranscribeDataAccessRoleArn', {
      value: transcribeDataAccessRole.roleArn,
    });
    new CfnOutput(this, 'ApplicationEventBusName', {
      value: applicationEventBus.eventBusName,
    });
    new CfnOutput(this, 'AllowedStateMachineArnPattern', {
      value: `arn:aws:states:${this.region}:${this.account}:stateMachine:medexa-dev-*`,
      description:
        'ECS may start future state machines whose names begin with medexa-dev-',
    });
    new CfnOutput(this, 'CloudWatchDashboardUrl', {
      value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=${dashboardName}`,
    });
    new CfnOutput(this, 'ApiRepositoryUri', {
      value: apiRepository.repositoryUri,
    });
    new CfnOutput(this, 'GitHubDeployRoleArn', {
      value: githubDeployRole.roleArn,
    });
  }
}
