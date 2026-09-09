export type ReconciliationExecutionContext = Readonly<{
  demoRun?: boolean;
}>;

/**
 * Trusted, process-local capability passed only by server-side demo orchestrators.
 * Object identity prevents user-shaped input from enabling demo reconciliation.
 */
export const DEMO_RECONCILIATION_EXECUTION_CONTEXT: ReconciliationExecutionContext =
  Object.freeze({ demoRun: true });

export function isDemoReconciliationExecutionContext(
  context?: ReconciliationExecutionContext,
): boolean {
  return (
    context === DEMO_RECONCILIATION_EXECUTION_CONTEXT &&
    context.demoRun === true
  );
}
