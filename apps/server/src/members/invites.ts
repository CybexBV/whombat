/** An invitation's state at a moment (docs/decisions/members-channels.md): pure, so the rules are tested alone. */

export type InviteState = 'open' | 'used' | 'withdrawn' | 'expired';

/** Used and withdrawn win over expired: the person is told what happened, not only that time ran out. */
export function inviteState(
  row: { usedAt: Date | null; withdrawnAt: Date | null; expiresAt: Date },
  now: Date,
): InviteState {
  if (row.usedAt) return 'used';
  if (row.withdrawnAt) return 'withdrawn';
  if (row.expiresAt.getTime() <= now.getTime()) return 'expired';
  return 'open';
}
