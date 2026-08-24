/** Appeal / denial status values used by the Denial & Appeal agent. */
export enum AppealStatus {
  DRAFT = 'DRAFT',
  SUBMITTED = 'SUBMITTED',
  PENDING = 'PENDING',
  WON = 'WON',
  LOST = 'LOST',
  ESCALATED = 'ESCALATED',
  CLOSED = 'CLOSED',
}

export enum AppealAuthor {
  AGENT = 'agent',
  HUMAN = 'human',
}

/** Root-cause family codes stored on DenialCase.rootCause (Prisma default CODE). */
export enum DenialFamily {
  AUTH = 'AUTH',
  MNEC = 'MNEC',
  CODE = 'CODE',
  BENX = 'BENX',
  PRCE = 'PRCE',
}

export enum PaymentStatus {
  NOT_DUE = 'NOT_DUE',
  PENDING = 'PENDING',
  PAID = 'PAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  DENIED = 'DENIED',
  RECONCILED = 'RECONCILED',
}

export const VALID_APPEAL_TRANSITIONS: Record<string, string[]> = {
  [AppealStatus.DRAFT]: [AppealStatus.SUBMITTED, AppealStatus.ESCALATED],
  [AppealStatus.SUBMITTED]: [AppealStatus.PENDING, AppealStatus.ESCALATED],
  [AppealStatus.PENDING]: [
    AppealStatus.WON,
    AppealStatus.LOST,
    AppealStatus.ESCALATED,
  ],
  [AppealStatus.ESCALATED]: [
    AppealStatus.WON,
    AppealStatus.LOST,
    AppealStatus.DRAFT,
    AppealStatus.CLOSED,
  ],
  [AppealStatus.WON]: [AppealStatus.CLOSED],
  [AppealStatus.LOST]: [AppealStatus.CLOSED, AppealStatus.ESCALATED],
  [AppealStatus.CLOSED]: [],
};
