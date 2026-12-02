import { User } from '../types';

/**
 * Normalizes team strings such as "TIM 4", "tim 4", or "4" to a canonical token ("4").
 * Returns an empty string if no team is assigned.
 */
export function normalizeTeamName(team?: string): string {
  if (!team) return '';
  const trimmed = team.trim().toUpperCase();
  if (!trimmed) return '';
  return trimmed.replace(/^TIM\s*/i, '').trim();
}

/**
 * Formats a team string into a consistent display label like "TIM 4".
 */
export function formatTeamLabel(team?: string): string {
  const norm = normalizeTeamName(team);
  if (!norm) return '';
  return `TIM ${norm}`;
}

/**
 * Builds a case-insensitive map from agent full name -> normalized team token.
 */
export function buildAgentTeamMap(users: User[]): Map<string, string> {
  const map = new Map<string, string>();
  users.forEach((u) => {
    if (u.name && u.team) {
      const norm = normalizeTeamName(u.team);
      if (norm) {
        map.set(u.name.trim().toLowerCase(), norm);
      }
    }
  });
  return map;
}

/**
 * Checks whether an agent/evaluation belongs to the target team.
 * Strictly returns false if targetTeam is empty/unassigned so Team Leaders
 * without a team assignment or from a different team never see other teams' data.
 */
export function isAgentInTeam(
  agentName: string | undefined,
  explicitTeam: string | undefined,
  targetTeam: string | undefined,
  agentTeamMap: Map<string, string>
): boolean {
  const target = normalizeTeamName(targetTeam);
  if (!target) return false;

  const fromAgentDir = agentName ? agentTeamMap.get(agentName.trim().toLowerCase()) || '' : '';
  const fromExplicit = normalizeTeamName(explicitTeam);
  const resolvedTeam = fromAgentDir || fromExplicit;

  return resolvedTeam === target;
}
