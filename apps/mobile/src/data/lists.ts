/**
 * A branch room's mono line: its number, and the repository's name when the rooms span several (CT-170, AP-514). The
 * room's own header uses it.
 */
export function branchRoomMeta(
  room: { prNumber: number; repo?: string | null },
  repos: ReadonlySet<string>,
): string {
  const name = room.repo?.split('/')[1];
  return repos.size > 1 && name ? `${name} #${room.prNumber}` : `#${room.prNumber}`;
}
