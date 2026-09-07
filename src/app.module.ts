import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { AppConfigModule } from './config/config.module';
import { CommonModule } from './common/common.module';
import { EligibilityQaIngressMiddleware } from './common/tenancy/eligibility-qa-ingress.middleware';
import { TenantContextMiddleware } from './common/tenancy/tenant-context.middleware';
import { AuthGuard } from './common/guards/auth.guard';
import { TenantGuard } from './common/guards/tenant.guard';
import { PermissionGuard } from './common/guards/permission.guard';
import { ScopeGuard } from './common/guards/scope.guard';
import { AuditInterceptor } from './common/interceptors/audit.interceptor';
import { InfrastructureModule } from './infrastructure/infrastructure.module';
import { HealthModule } from './modules/health/health.module';
import { AccountsModule } from './modules/accounts/accounts.module';
import { AgentsModule } from './modules/agents/agents.module';
import { EligibilityModule } from './modules/eligibility/eligibility.module';
import { PreauthModule } from './modules/preauth/preauth.module';
import { ClaimsModule } from './modules/claims/claims.module';
import { ClaimSubmissionModule } from './modules/claim-submission/claim-submission.module';
import { EncountersModule } from './modules/encounters/encounters.module';
import { DenialsModule } from './modules/denials/denials.module';
import { PatientsModule } from './modules/patients/patients.module';
import { ReconciliationModule } from './modules/reconciliation/reconciliation.module';
import { DocumentsModule } from './modules/documents/documents.module';
import { RulesModule } from './modules/rules/rules.module';
import { RagModule } from './modules/rag/rag.module';
import { AuditModule } from './modules/audit/audit.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { AmbientListeningModule } from './modules/ambient-listening/ambient-listening.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { FhirModule } from './fhir/fhir.module';
import { OpsModule } from './modules/ops/ops.module';
import { DemoRunModule } from './modules/demo_run/demo-run.module';
import { LivePipelineModule } from './modules/live_pipeline/live-pipeline.module';
import { ClinicalDocumentationModule } from './modules/clinical-documentation/clinical-documentation.module';
import { ServiceOrdersModule } from './modules/service-orders/service-orders.module';
import { RcmPipelineModule } from './modules/rcm-pipeline/rcm-pipeline.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    AppConfigModule,
    CommonModule,
    InfrastructureModule,
    FhirModule,
    HealthModule,
    AccountsModule,
    AgentsModule,
    EligibilityModule,
    PreauthModule,
    ClaimsModule,
    ClaimSubmissionModule,
    EncountersModule,
    PatientsModule,
    DenialsModule,
    ReconciliationModule,
    DocumentsModule,
    RulesModule,
    RagModule,
    AuditModule,
    AnalyticsModule,
    AmbientListeningModule,
    ClinicalDocumentationModule,
    ServiceOrdersModule,
    RcmPipelineModule,
    IntegrationsModule,
    OpsModule,
    DemoRunModule,
    LivePipelineModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: TenantGuard },
    { provide: APP_GUARD, useClass: ScopeGuard },
    { provide: APP_GUARD, useClass: PermissionGuard },
    { provide: APP_INTERCEPTOR, useClass: AuditInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    // EligibilityQaIngressMiddleware must run before TenantContextMiddleware so
    // AWS QA can force x-user-sub + x-tenant-id prior to tenancy resolution.
    consumer
      .apply(EligibilityQaIngressMiddleware, TenantContextMiddleware)
      .forRoutes('*');
  }
}
