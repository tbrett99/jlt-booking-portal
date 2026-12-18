import { isReadOnlyPortalAccount } from "./read-only-identity";

export type AgentSecurityRolloutAccount = {
  id?: unknown;
  email?: unknown;
  role?: unknown;
  isActive?: unknown;
  portalStatus?: unknown;
  mustChangePassword?: unknown;
  loginMethod?: unknown;
  merged?: unknown;
};

/** Availability only: this switch never imposes an enrolment deadline or session gate. */
export function agentSecurityRolloutEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env.PORTAL_AGENT_SECURITY_ROLLOUT_ENABLED !== "false";
}

/** Fresh account snapshots may include merge state; a known merge is never eligible. */
export function isAgentSecurityRolloutAccount(
  user: AgentSecurityRolloutAccount | null | undefined
): boolean {
  return (
    !!user &&
    user.role === "agent" &&
    typeof user.id === "number" &&
    Number.isSafeInteger(user.id) &&
    user.id > 0 &&
    user.isActive === true &&
    user.portalStatus === "active" &&
    user.mustChangePassword === false &&
    user.loginMethod === "password" &&
    (user.merged === undefined || user.merged === false) &&
    !isReadOnlyPortalAccount(user)
  );
}
