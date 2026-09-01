import { Scope } from '../../../common/auth/scopes';

export type AgentToolName =
  | 'assess'
  | 'queryClinicalContext'
  | 'draftNarrative'
  | 'buildFhirClaim'
  | 'buildPriorRequestXml'
  | 'submit'
  | 'shadowCompare';

/**
 * Maps tools to the minimum OAuth scopes required to invoke them.
 * Agent Authority enforces that the Agent cannot autonomously perform actions
 * (e.g., submit) that the human principal invoking the agent lacks authority for.
 */
export const TOOL_SCOPE_REQUIREMENTS: Record<AgentToolName, Scope[]> = {
  assess: [Scope.PREAUTH_WRITE],
  queryClinicalContext: [Scope.PREAUTH_READ],
  draftNarrative: [Scope.PREAUTH_WRITE],
  buildFhirClaim: [Scope.PREAUTH_READ],
  buildPriorRequestXml: [Scope.PREAUTH_READ],
  submit: [Scope.PREAUTH_SUBMIT], // Autonomous submission requires explicit SUBMIT authority
  shadowCompare: [Scope.PREAUTH_READ],
};

export class AgentAuthority {
  constructor(private readonly principalScopes: string[]) {}

  /**
   * Checks if the principal has the required scopes to use the given tool.
   */
  canUseTool(toolName: AgentToolName): boolean {
    const requiredScopes = TOOL_SCOPE_REQUIREMENTS[toolName];
    if (!requiredScopes || requiredScopes.length === 0) return true;

    return requiredScopes.every((reqScope) => this.principalScopes.includes(reqScope));
  }

  /**
   * Asserts authority, throwing an error if the principal lacks required scopes.
   */
  assertAuthority(toolName: AgentToolName): void {
    if (!this.canUseTool(toolName)) {
      throw new Error(`Agent Authority Denied: Missing required scopes for tool '${toolName}'.`);
    }
  }
}
