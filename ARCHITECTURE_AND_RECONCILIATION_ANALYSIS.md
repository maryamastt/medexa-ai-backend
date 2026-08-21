# Medexa Node Backend Architecture & Reconciliation Implementation Blueprint

This document provides a comprehensive technical breakdown of **`node-medexa-backend`**, analyzes its architectural foundations, and details how the **Payment Reconciliation & Variance Engine (WP-79 – WP-86)** and all its interconnected apps from the Django backend can be implemented in this NestJS/TypeScript stack.

---

## 1. Complete Architecture of `node-medexa-backend`

`node-medexa-backend` is a **NestJS + TypeScript Modular Monolith** designed for high-throughput, low-latency UAE Healthcare Revenue Cycle Management (RCM), hosted on **AWS ECS Fargate (`me-central-1`)** and backed by **Amazon Aurora PostgreSQL (with pgvector)**, **Redis**, and **Amazon Bedrock (Claude Sonnet / Haiku)**.

```
c:\medexa-main\node-medexa-backend/
├── .env.example
├── Dockerfile
├── docker-compose.yml
├── nest-cli.json
├── package.json
├── tsconfig.json
├── prisma/
│   └── schema.prisma                 # Target Prisma ORM schema
└── src/
    ├── main.ts                       # Application entry point, Swagger, Pipes, CORS
    ├── app.module.ts                 # Root module wiring config, common, infra, & 17 domains
    ├── config/                       # Configuration module & typed environment mapping
    │   ├── config.module.ts
    │   └── configuration.ts
    ├── common/                       # Shared domain enums, tenancy, filters, interceptors
    │   ├── common.module.ts
    │   ├── enums.ts
    │   ├── filters/                  # Global exception filter (HttpExceptionFilter)
    │   ├── interceptors/             # RequestIdInterceptor (x-request-id propagation)
    │   └── tenancy/                  # Multi-tenancy resolution & context
    ├── infrastructure/               # Reusable AWS & core infrastructure adapters
    │   ├── infrastructure.module.ts
    │   ├── bedrock/                  # BedrockGateway (Claude Sonnet reasoning, Haiku classification)
    │   ├── deidentification/         # TokenizationService (PHI de-identification boundary)
    │   ├── rules-engine/             # RulesEvaluator (Deterministic rules engine)
    │   ├── orchestration/            # StepFunctionsClient (Claim lifecycle state machines)
    │   ├── queue/                    # SqsClient (Asynchronous background task queues)
    │   ├── cache/                    # RedisClient (Idempotency, sessions, distributed caching)
    │   ├── storage/                  # S3ClientService (Clinical documents & ERA XML storage)
    │   └── identity/                 # CognitoAuthGuard (Amazon Cognito JWT validation)
    └── modules/                      # 17 Domain Feature Modules
        ├── accounts/                 # Tenant, Facility, AppUser management
        ├── agents/                   # BaseAgent, AgentDecision, ShadowComparison, ModelGateway
        ├── ambient-listening/        # Clinical scribe & encounter audio capture
        ├── analytics/                # RCM KPIs, denial recovery ROI, payer metrics
        ├── audit/                    # Append-only SHA-256 hash-chained AuditEvent ledger
        ├── claim-submission/         # Claim assembly, BRVR validation scrubbing, eClaimLink wire
        ├── claims/                   # Case aggregate, 5-axis status ledger, ServiceLine, Diagnosis
        ├── denials/                  # DenialCase, Appeal pipeline, DHIC HICAL dispute filing
        ├── documents/                # S3 attachment metadata, MIME validation, OCR indexing
        ├── eligibility/              # Real-time patient eligibility & benefit package checks
        ├── encounters/               # Encounter, Visit, ConsultationNote domain aggregates
        ├── health/                   # /health/ready, /health/live, & HTML root landing page
        ├── integrations/             # Wire adapters for DHA / eClaimLink / EDCH / DHPO
        ├── preauth/                  # Prior-authorization assessment & clinical necessity rules
        ├── rag/                      # pgvector retrieval for DHA regulatory policies & payer circulars
        ├── reconciliation/           # Payment reconciliation, line matching, variance & appeal seeding
        └── rules/                    # Rule definitions, BRVR validation rules, code dictionaries
```

---

## 2. Core Architectural Pillars of the Node Backend

### 2.1. The AI & PHI Boundary
* **Single AI Path**: `TokenizationService` $\rightarrow$ `BedrockGateway` (Amazon Bedrock).
* **Strict Rule**: No third-party SDKs (OpenAI, etc.) and **no clear-text PHI** crosses the Bedrock boundary. Patient identifiers (Emirates ID, MRN, Names, Phones) are tokenized before model invocation and re-identified only inside the trusted boundary.
* **Deterministic Decision-Making**: Deterministic rules evaluate facts to make decisions (matching, approvals, variance categorization). Claude models (*Sonnet 3.5* for reasoning/drafting, *Haiku 3.5* for classification) **explain and draft narratives only**.

### 2.2. Multi-Tenancy & Row-Level Security (RLS)
* Tenant isolation is enforced at the database level using PostgreSQL **Row-Level Security (RLS)** (`tenant_id = current_setting('app.current_tenant_id')`).
* `TenancyService` resolves the active tenant from Cognito JWT claims or the `x-tenant-id` header in development.

### 2.3. Asynchronous Orchestration & Event-Driven Processing
* Long-running multi-agent pipelines (Claim Assembly $\rightarrow$ BRVR Scrub $\rightarrow$ Submission $\rightarrow$ Reconciliation $\rightarrow$ Appeals) are modeled as **AWS Step Functions state machines**.
* Inter-agent messaging and asynchronous tasks are queued via **Amazon SQS**, keeping payloads free of clear PHI.

---

## 3. Deep Dive: Reconciliation Agent in Django & Its Concerned Apps

In the Django backend, Medexa Payment Reconciliation (**WP-79 – WP-86 / SOW Group I**) is a **deterministic, line-by-line, backend-authoritative** post-payment adjudication engine.

### 3.1. Concerned Apps Map & Responsibilities

| Django App | Key Models / Services | Role in Reconciliation |
| :--- | :--- | :--- |
| **`apps.reconciliation`** | `Remittance`, `RemitLine`, `Reconciliation`, `Variance`, `ReconException`, `scoring.py`, `services.py` | Core engine: ERA ingestion, line matching on `Activity.ID`, tolerance classification, financial rollup, WP-86 investigation gate, payment posting, variance flagging, appeal scoring. |
| **`apps.claims`** | `Case`, `ServiceLine`, `Payer`, `DenialCode`, `CaseStatusHistory`, `PayerStats` | Provides submitted claim baseline, `ServiceLine.activity_id`, Axis 5 `payment_status` ledger (`Paid`, `PartiallyPaid`, `Denied`), and payer historical winnability metrics. |
| **`apps.claim_submission`** | `ClaimSubmission`, `EclaimPayload`, `submission_status` | Enforces precondition: remittance can only be matched against submissions in `Acknowledged` status. |
| **`apps.denials`** | `DenialCase`, `Appeal`, `DenialFamily`, `AppealStatus` | Receives automated handoff of disputed shortfalls from `route_to_appeal()`, creating `DenialCase(status='Pending')` and `Appeal(status='Draft')`. |
| **`apps.audit`** | `AuditEvent`, `Provenance`, `trg_audit_event_chain` | Records immutable, SHA-256 hash-chained audit events on payment posting, exception resolution, and variance dispute creation. |
| **`apps.agents`** | `AgentDecision`, `ShadowComparison`, `GraduationCell`, `AIInvocation` | Records agent provenance, tracks human vs. agent shadow divergence, and maintains per-payer trust graduation accuracy. |
| **`apps.integrations`** | `Remittance.Advice` XML Parser, S3 ERA archive | Wire adapter for eClaimLink / EDCH / DHPO remittance payloads. |
| **`apps.rules`** | `Rule`, `ResolutionCategory`, Code dictionaries (`dict_cpt`, `denial_code`) | Maps DHA denial codes and adjustment reasons to root-cause dispute families. |
| **`apps.canonical`** | FHIR R4 projection models | Projects internal state into FHIR `PaymentReconciliation` and `ExplanationOfBenefit`. |

---

## 4. End-to-End Reconciliation Runtime Flow (20-Step Workcycle)

```mermaid
sequenceDiagram
    autonumber
    participant Payer as Payer / Clearinghouse (DHPO)
    participant Wire as Integrations Wire Adapter
    participant Recon as Reconciliation Engine (NestJS)
    participant Claims as Claims & ServiceLines
    participant Gate as WP-86 Exception Gate
    participant Ledger as 5-Axis Case Ledger
    participant Denials as Denial Appeal Agent
    participant Audit as Cryptographic Audit Ledger

    Payer->>Wire: Remittance.Advice XML
    Wire->>Recon: POST /api/v1/remittances/ingest
    Recon->>Recon: Ingest & Deduplicate on (tenant, transaction_reference)
    Recon->>Claims: Verify ClaimSubmission is "Acknowledged"
    Recon->>Recon: Persist Remittance & RemitLines (Quarantine malformed lines)
    Recon->>Claims: Match RemitLine to ServiceLine on Activity.ID
    Recon->>Recon: Classify Lines (Matched, Underpaid, Short-paid, Unmatched)
    Recon->>Recon: Financial Rollup (billed_aed, paid_aed, variance_aed)
    Recon->>Recon: Worst-Line Precedence: Unmatched > Short-paid > Underpaid > Matched
    Recon->>Gate: Check Extra/Missing/Parse Exceptions
    alt Exceptions Detected
        Gate->>Recon: Set investigation_status = "Open" (HARD BLOCK)
        Note over Recon,Ledger: Payment Posting & Variance Flagging BLOCKED
        Gate->>Gate: Human Investigator Resolves Exceptions
        Gate->>Recon: Set investigation_status = "Resolved" (GATE CLEARED)
    end
    alt 100% Matched
        Recon->>Ledger: post_payment() -> Case.payment_status = "Paid"
        Recon->>Audit: Append SHA-256 Chained Event ("Payment Posted")
    else Underpaid with Denial Code / Genuine Shortfall
        Recon->>Recon: flag_variance() -> Create aggregate VarianceCase
        Recon->>Denials: route_to_appeal() -> Seed DenialCase & Appeal (Draft)
        Denials->>Denials: Calculate Priority Score (0.5*Urgency + 0.3*Value + 0.2*Winnability)
        Recon->>Ledger: Case.payment_status = "PartiallyPaid" / "Denied"
        Recon->>Audit: Append SHA-256 Chained Event ("Variance Flagged")
    else Agreed Contractual Write-Off (e.g. CO-45)
        Recon->>Recon: flag_variance() -> Status = "WrittenOff" (No Appeal)
    end
```

---

## 5. Technical Implementation Blueprint for `node-medexa-backend`

### 5.1. Database Schema (`prisma/schema.prisma`)

Here is the exact Prisma schema representing the entire reconciliation domain and its cross-app foreign keys:

```prisma
datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

generator client {
  provider = "prisma-client-js"
}

enum ParseStatus {
  PARSED
  QUARANTINED
}

enum RemitLineStatus {
  MATCHED
  UNDERPAID
  SHORT_PAID
  UNMATCHED
}

enum ReconStatus {
  MATCHED
  UNDERPAID
  SHORT_PAID
  UNMATCHED
}

enum InvestigationStatus {
  NONE
  OPEN
  RESOLVED
}

enum VarianceReasonCode {
  CONTRACTUAL_WRITE_OFF
  GENUINE_UNDERPAYMENT
  PAYER_ERROR
}

enum VarianceStatus {
  INVESTIGATING
  RECOVERED
  WRITTEN_OFF
}

enum ReconExceptionKind {
  MISSING_REMIT_LINE
  EXTRA_REMIT_LINE
  PARSE_FAILURE
  AMBIGUOUS_MATCH
}

enum ReconExceptionStatus {
  OPEN
  RESOLVED
  DISCARDED
}

enum ReconExceptionResolutionKind {
  CORRELATED
  UNPAID_ACTIVITY
  DATA_DISCREPANCY
}

enum PaymentStatus {
  NOT_DUE
  PAID
  PARTIALLY_PAID
  DENIED
}

model Remittance {
  id                    String              @id @default(uuid()) @db.Uuid
  tenantId              String              @map("tenant_id") @db.Uuid
  claimSubmissionId     String              @map("claim_submission_id") @db.Uuid
  paymentReference      String              @map("payment_reference")
  transactionReference  String?             @map("transaction_reference")
  idPayer               String?             @map("id_payer")
  dateSettlement        DateTime            @map("date_settlement") @db.Date
  xmlS3Key              String              @map("xml_s3_key")
  receivedAt            DateTime            @default(now()) @map("received_at")
  parseStatus           ParseStatus         @default(PARSED) @map("parse_status")
  parseError            String?             @map("parse_error")
  createdAt             DateTime            @default(now()) @map("created_at")
  updatedAt             DateTime            @updatedAt @map("updated_at")

  lines                 RemitLine[]
  reconciliations       Reconciliation[]

  @@unique([tenantId, paymentReference, claimSubmissionId], name: "uniq_remittance_tenant_payref_submission")
  @@index([tenantId, claimSubmissionId])
  @@index([paymentReference])
  @@index([tenantId, parseStatus])
  @@index([tenantId, transactionReference])
  @@map("remittance")
}

model RemitLine {
  id                 String              @id @default(uuid()) @db.Uuid
  tenantId           String              @map("tenant_id") @db.Uuid
  remittanceId       String              @map("remittance_id") @db.Uuid
  activityId         String              @map("activity_id")
  code               String
  netAed             Decimal             @map("net_aed") @db.Decimal(12, 2)
  paymentAmountAed   Decimal             @map("payment_amount_aed") @db.Decimal(12, 2)
  denialCodeId       String?             @map("denial_code_id")
  status             RemitLineStatus
  serviceLineId      String?             @map("service_line_id") @db.Uuid
  adjustmentReason   String?             @map("adjustment_reason")
  createdAt          DateTime            @default(now()) @map("created_at")

  remittance         Remittance          @relation(fields: [remittanceId], references: [id], onDelete: Cascade)
  variances          Variance[]
  exceptions         ReconException[]

  @@index([tenantId, remittanceId])
  @@index([serviceLineId])
  @@index([denialCodeId])
  @@map("remit_line")
}

model Reconciliation {
  id                   String              @id @default(uuid()) @db.Uuid
  tenantId             String              @map("tenant_id") @db.Uuid
  caseId               String              @map("case_id") @db.Uuid
  claimId              String              @map("claim_id")
  payerId              String              @map("payer_id") @db.Uuid
  billedAed            Decimal             @default(0.00) @map("billed_aed") @db.Decimal(12, 2)
  paidAed              Decimal             @default(0.00) @map("paid_aed") @db.Decimal(12, 2)
  varianceAed          Decimal             @default(0.00) @map("variance_aed") @db.Decimal(12, 2)
  status               ReconStatus         @default(UNMATCHED)
  postedAt             DateTime?           @map("posted_at")
  remittanceId         String?             @map("remittance_id") @db.Uuid
  agentDecisionId      String?             @map("agent_decision_id") @db.Uuid
  investigationStatus  InvestigationStatus @default(NONE) @map("investigation_status")
  createdAt            DateTime            @default(now()) @map("created_at")
  updatedAt            DateTime            @updatedAt @map("updated_at")

  remittance           Remittance?         @relation(fields: [remittanceId], references: [id], onDelete: SetNull)
  variances            Variance[]
  exceptions           ReconException[]

  @@index([tenantId, caseId])
  @@index([tenantId, claimId])
  @@index([tenantId, status])
  @@index([tenantId, investigationStatus])
  @@map("reconciliation")
}

model Variance {
  id                   String              @id @default(uuid()) @db.Uuid
  tenantId             String              @map("tenant_id") @db.Uuid
  reconciliationId     String              @map("reconciliation_id") @db.Uuid
  remitLineId          String?             @map("remit_line_id") @db.Uuid
  serviceLineId        String?             @map("service_line_id") @db.Uuid
  amountAed            Decimal             @map("amount_aed") @db.Decimal(12, 2)
  denialCodeId         String?             @map("denial_code_id")
  reason               String?
  reasonCode           VarianceReasonCode  @map("reason_code")
  status               VarianceStatus      @default(INVESTIGATING)
  ownerId              String?             @map("owner_id") @db.Uuid
  dueAt                DateTime?           @map("due_at")
  resolvedAed          Decimal?            @map("resolved_aed") @db.Decimal(12, 2)
  resolvedAt           DateTime?           @map("resolved_at")
  routedToAppeal       Boolean             @default(false) @map("routed_to_appeal")
  appealId             String?             @map("appeal_id") @db.Uuid
  createdAt            DateTime            @default(now()) @map("created_at")
  updatedAt            DateTime            @updatedAt @map("updated_at")

  reconciliation       Reconciliation      @relation(fields: [reconciliationId], references: [id], onDelete: Restrict)
  remitLine            RemitLine?          @relation(fields: [remitLineId], references: [id], onDelete: SetNull)

  @@index([tenantId, reconciliationId])
  @@index([appealId])
  @@index([tenantId, status, dueAt])
  @@map("variance")
}

model ReconException {
  id                   String                        @id @default(uuid()) @db.Uuid
  tenantId             String                        @map("tenant_id") @db.Uuid
  reconciliationId     String                        @map("reconciliation_id") @db.Uuid
  kind                 ReconExceptionKind
  activityId           String                        @default("") @map("activity_id")
  serviceLineId        String?                       @map("service_line_id") @db.Uuid
  remitLineId          String?                       @map("remit_line_id") @db.Uuid
  status               ReconExceptionStatus          @default(OPEN)
  resolutionKind       ReconExceptionResolutionKind? @map("resolution_kind")
  resolutionNotes      String?                       @map("resolution_notes")
  resolvedById         String?                       @map("resolved_by_id") @db.Uuid
  resolvedAt           DateTime?                     @map("resolved_at")
  createdAt            DateTime                      @default(now()) @map("created_at")
  updatedAt            DateTime                      @updatedAt @map("updated_at")

  reconciliation       Reconciliation                @relation(fields: [reconciliationId], references: [id], onDelete: Cascade)
  remitLine            RemitLine?                    @relation(fields: [remitLineId], references: [id], onDelete: SetNull)

  @@unique([reconciliationId, kind, activityId], name: "uniq_recon_exception_reconciliation_kind_activity")
  @@index([tenantId, reconciliationId])
  @@index([tenantId, status])
  @@map("recon_exception")
}
```

---

### 5.2. NestJS Module Decomposition

The `ReconciliationModule` in `src/modules/reconciliation/` will be structured with focused, single-responsibility services:

```
src/modules/reconciliation/
├── dto/
│   ├── ingest-remittance.dto.ts      # Class-validator DTO for inbound wire/JSON
│   ├── post-payment.dto.ts           # Biller sign-off & notes
│   ├── flag-variance.dto.ts          # Manual variance categorization & assignment
│   ├── resolve-exception.dto.ts      # Unmatched line triage (Correlated, UnpaidActivity)
│   └── resolve-variance.dto.ts       # Settlement/recovery resolution
├── services/
│   ├── reconciliation-agent.ts       # BaseAgent lifecycle coordinator
│   ├── remittance-ingest.service.ts  # Ingestion, deduplication, quarantine
│   ├── line-matching.service.ts      # Activity.ID correlation to ServiceLine
│   ├── line-classification.service.ts# Tolerance & status determination
│   ├── rollup.service.ts             # Financial math & worst-line precedence
│   ├── exception-gate.service.ts     # WP-86 hard investigation gate
│   ├── payment-posting.service.ts    # Idempotent posting & Axis 5 Case mutation
│   ├── variance.service.ts           # Aggregate dispute case creation
│   └── appeal-scoring.service.ts     # 0.5*Urgency + 0.3*Value + 0.2*Winnability formula
├── reconciliation.controller.ts      # OpenAPI §5.8 compliant REST controller
├── reconciliation.service.ts         # Facade coordinating domain services
└── reconciliation.module.ts
```

---

### 5.3. Core Implementation Services (TypeScript)

#### A. Appeal Priority Scoring Service (`appeal-scoring.service.ts`)
```typescript
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';

export interface PriorityScoreBreakdown {
  total: number;
  urgency: number;
  value: number;
  winnability: number;
}

@Injectable()
export class AppealScoringService {
  private readonly URGENCY_WEIGHT = new Decimal('0.50');
  private readonly VALUE_WEIGHT = new Decimal('0.30');
  private readonly WINNABILITY_WEIGHT = new Decimal('0.20');

  calculateScore(params: {
    amountAed: Decimal | number | string;
    daysRemaining: number;
    windowDays: number;
    payerApprovalRate?: number;
    valueCeilingAed?: number;
  }): PriorityScoreBreakdown {
    const amount = new Decimal(params.amountAed);
    const windowDays = params.windowDays || 30;
    const ceiling = new Decimal(params.valueCeilingAed || 10000);

    // 1. Urgency: Rises as the window closes (50%)
    let urgency = new Decimal(100);
    if (windowDays > 0) {
      const consumed = new Decimal(windowDays - Math.max(params.daysRemaining, 0)).dividedBy(windowDays);
      urgency = Decimal.min(100, Decimal.max(0, consumed.times(100)));
    }

    // 2. Value: Scaled against facility ceiling (30%)
    const value = Decimal.min(100, Decimal.max(0, amount.dividedBy(ceiling).times(100)));

    // 3. Winnability: Historical payer overturn rate (20%)
    const winnability = new Decimal(params.payerApprovalRate ?? 50.0);

    // Composite total
    const total = urgency.times(this.URGENCY_WEIGHT)
      .plus(value.times(this.VALUE_WEIGHT))
      .plus(winnability.times(this.WINNABILITY_WEIGHT))
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    return {
      total: total.toNumber(),
      urgency: urgency.toDecimalPlaces(2).toNumber(),
      value: value.toDecimalPlaces(2).toNumber(),
      winnability: winnability.toDecimalPlaces(2).toNumber(),
    };
  }
}
```

#### B. Line Matching & Classification Service (`line-classification.service.ts`)
```typescript
import { Injectable } from '@nestjs/common';
import Decimal from 'decimal.js';
import { RemitLineStatus } from '@prisma/client';

export interface ClassifyInput {
  netAed: Decimal;
  paymentAmountAed: Decimal;
  serviceLineId: string | null;
  denialCodeId?: string | null;
  adjustmentReason?: string | null;
  materialityToleranceAed?: Decimal;
}

@Injectable()
export class LineClassificationService {
  classifyLine(input: ClassifyInput): { status: RemitLineStatus; variance: Decimal } {
    if (!input.serviceLineId) {
      return {
        status: RemitLineStatus.UNMATCHED,
        variance: input.netAed.minus(input.paymentAmountAed),
      };
    }

    const tolerance = input.materialityToleranceAed ?? new Decimal('0.00');
    const variance = input.netAed.minus(input.paymentAmountAed);

    if (variance.lessThanOrEqualTo(tolerance)) {
      return { status: RemitLineStatus.MATCHED, variance };
    }

    // Variance exceeds tolerance
    if (input.denialCodeId || (input.adjustmentReason && input.adjustmentReason.trim().length > 0)) {
      return { status: RemitLineStatus.UNDERPAID, variance };
    }

    // Short-paid without stated reason
    return { status: RemitLineStatus.SHORT_PAID, variance };
  }
}
```

#### C. Payment Posting Service with Hard Gate (`payment-posting.service.ts`)
```typescript
import { Injectable, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { AuditWriter } from '../agents/services/audit-writer';
import { PaymentStatus, InvestigationStatus, ReconStatus } from '@prisma/client';

@Injectable()
export class PaymentPostingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditWriter: AuditWriter,
  ) {}

  async postPayment(params: {
    tenantId: string;
    reconciliationId: string;
    actorId: string;
    note?: string;
  }) {
    return this.prisma.$transaction(async (tx) => {
      const recon = await tx.reconciliation.findUnique({
        where: { id: params.reconciliationId },
        include: { case: true },
      });

      if (!recon) throw new BadRequestException('Reconciliation record not found');
      if (recon.postedAt) throw new ConflictException('Payment already posted');
      
      // WP-86 Hard Investigation Gate
      if (recon.investigationStatus === InvestigationStatus.OPEN) {
        throw new BadRequestException('Cannot post payment while reconciliation has open investigation exceptions.');
      }

      const now = new Date();
      const updatedRecon = await tx.reconciliation.update({
        where: { id: recon.id },
        data: { postedAt: now },
      });

      // Derive Axis 5 PaymentStatus
      let targetStatus: PaymentStatus = PaymentStatus.DENIED;
      if (recon.status === ReconStatus.MATCHED) {
        targetStatus = PaymentStatus.PAID;
      } else if (recon.paidAed.greaterThan(0)) {
        targetStatus = PaymentStatus.PARTIALLY_PAID;
      }

      // Mutate Case.payment_status & record Status History
      await tx.case.update({
        where: { id: recon.caseId },
        data: { paymentStatus: targetStatus },
      });

      await tx.caseStatusHistory.create({
        data: {
          tenantId: params.tenantId,
          caseId: recon.caseId,
          fieldChanged: 'payment_status',
          fromValue: recon.case.paymentStatus,
          toValue: targetStatus,
          actor: params.actorId,
          reasonNotes: params.note ?? 'Payment posted by reconciliation agent',
        },
      });

      // Immutable SHA-256 chained audit event
      await this.auditWriter.write({
        tenantId: params.tenantId,
        caseId: recon.caseId,
        actor: params.actorId,
        action: 'PAYMENT_POSTED',
        detail: `Payment posted for claim ${recon.claimId}. Billed: ${recon.billedAed}, Paid: ${recon.paidAed}`,
      });

      return updatedRecon;
    });
  }
}
```

---

## 6. Comparison Table: Django vs. NestJS Implementation

| Architectural Concern | Python / Django Backend | NestJS `node-medexa-backend` |
| :--- | :--- | :--- |
| **Runtime & Concurrency** | Python 3.12 (WSGI/Gunicorn synchronous + Celery workers) | Node.js LTS (Event-driven asynchronous I/O + TypeScript) |
| **Data Access & ORM** | Django ORM with `select_related` / `prefetch_related` | Prisma ORM with typed queries, relations, & extensions |
| **Financial Decimal Math** | `decimal.Decimal` (native Python arbitrary precision) | `decimal.js` / Prisma `Decimal` (avoids JS float drift) |
| **Multi-Tenancy** | Middleware setting PostgreSQL session variables (`app.current_tenant_id`) | NestJS Middleware / Prisma extension with session variables & RLS |
| **API Envelope & Docs** | `SpecApiView` custom DRF wrapper + `drf-spectacular` | NestJS `HttpExceptionFilter` + `@nestjs/swagger` OpenAPI 3.1 |
| **Validation** | DRF `serializers.Serializer` with `is_valid()` | `class-validator` + `ValidationPipe` (or `zod` pipes) |
| **Async Orchestration** | Celery tasks (`@shared_task`) + Redis message broker | AWS Step Functions (`StepFunctionsClient`) + Amazon SQS |
| **Audit Log Chaining** | PostgreSQL trigger `trg_audit_event_chain` on `audit_event` | Same PostgreSQL trigger `trg_audit_event_chain` + `AuditWriter` |
| **AI Integration** | Bedrock Claude / Groq fallback behind custom de-ID | `TokenizationService` $\rightarrow$ `BedrockGateway` (Sonnet/Haiku only) |

---

## 7. Migration Checklist & Verification Strategy

To successfully implement the Reconciliation Agent in `node-medexa-backend`, execute the following phases:

### Phase 1: Database & Shared Enums
- [ ] Add Prisma models (`Remittance`, `RemitLine`, `Reconciliation`, `Variance`, `ReconException`) to `prisma/schema.prisma`.
- [ ] Run `npx prisma generate` and `npx prisma migrate dev`.
- [ ] Ensure the PostgreSQL database trigger for SHA-256 hash chaining (`trg_audit_event_chain`) is registered in migrations.

### Phase 2: Domain Services Implementation
- [ ] Implement `RemittanceIngestService` with SHA-256 transaction deduplication and unparseable line quarantine.
- [ ] Implement `LineMatchingService` for `Activity.ID` correlation against `ServiceLine`.
- [ ] Implement `LineClassificationService` and `RollupService` with worst-line precedence logic.
- [ ] Implement `ExceptionGateService` enforcing the WP-86 hard block when `investigation_status === 'OPEN'`.
- [ ] Implement `PaymentPostingService` with 5-axis `Case.payment_status` transitions.
- [ ] Implement `AppealScoringService` with the contract-defined $0.5 \times \text{Urgency} + 0.3 \times \text{Value} + 0.2 \times \text{Winnability}$ formula.
- [ ] Implement `VarianceService` with automated handoff to `DenialCase` and `Appeal`.

### Phase 3: REST API & Controller Wiring
- [ ] Implement `POST /api/v1/remittances/ingest` (Ingest ERA payload).
- [ ] Implement `GET /api/v1/remittances` (Worklist with filters: `status`, `payer`, `investigation_status`).
- [ ] Implement `GET /api/v1/cases/:caseId/reconciliation` (Claim comparison view).
- [ ] Implement `POST /api/v1/cases/:caseId/reconciliation/post` (Idempotent payment posting).
- [ ] Implement `POST /api/v1/variances/:id/resolve` (Dispute resolution).
- [ ] Implement `POST /api/v1/reconciliations/:reconId/exceptions/:id/resolve` (Investigation clearance).

### Phase 4: Verification Against the 5 Canonical QA Scenarios
- [ ] **Scenario 1 (Full Match)**: CLM-1001 Net=300, Paid=300 $\rightarrow$ Rollup = `MATCHED`, `Case.payment_status` = `PAID`.
- [ ] **Scenario 2 (Underpaid Denial)**: CLM-1002 Net=210, Paid=0, DenialCode=`PRCE-002` $\rightarrow$ Rollup = `UNDERPAID`, `DenialCase` + `Appeal(Draft)` auto-seeded.
- [ ] **Scenario 3 (Short-Paid No Reason)**: CLM-1003 Net=500, Paid=350, No CARC $\rightarrow$ Rollup = `SHORT_PAID`, held for human review.
- [ ] **Scenario 4 (Unmatched Extra Line)**: CLM-1004 Unmatched Activity 99999 $\rightarrow$ `ExtraRemitLine` opened, `investigation_status` = `OPEN`, payment posting **HARD BLOCKED**.
- [ ] **Scenario 5 (Contractual Write-Off)**: CLM-1005 CO-45 discount $\rightarrow$ Variance resolved as `WRITTEN_OFF`, excluded from appeal routing.
