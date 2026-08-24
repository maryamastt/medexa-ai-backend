import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppConfigModule } from './config/config.module';
import { CommonModule } from './common/common.module';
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

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env'] }),
    AppConfigModule,
    CommonModule,
    InfrastructureModule,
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
    IntegrationsModule,
  ],
})
export class AppModule {}
