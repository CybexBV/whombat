/**
 * The move's address on the web (`/homebox/<key>/migrate`). Where the move stands lives on the Home box; the address
 * only opens a step the move has reached (`step`), What still needs Home Assistant (`status`) or the address and token
 * (`manual`), so the address alone never changes the move. Kept apart from the move's screens so the routes can read
 * it without loading them.
 */

const MOVE_STEPS = ['connect', 'bring_in', 'brought_in'] as const;
const MOVE_PARTS = ['ledger', 'entities', 'maintenance'] as const;

/**
 * Where the move is in the URL: a step opened by hand, What still needs Home Assistant, the address and token. With
 * `status`, one of `ledger`, `entities` or `maintenance` opens that part of the page: Home Assistant's automations one
 * by one (Home API 2.24), its entries by what each needs (2.27) or its maintenance jobs (2.35). The page offers each
 * only where the Home box and the person's role allow it.
 */
export interface MoveSearch {
  step?: (typeof MOVE_STEPS)[number];
  status?: true;
  manual?: true;
  ledger?: true;
  entities?: true;
  maintenance?: true;
}

/** The move's address from what the browser holds: anything else, or a step the page doesn't know, is left out. */
export function moveSearchOf(search: Record<string, unknown>): MoveSearch {
  const out: MoveSearch = {};
  if ((MOVE_STEPS as readonly unknown[]).includes(search.step)) out.step = search.step as MoveSearch['step'];
  if (search.status) out.status = true;
  if (search.manual) out.manual = true;
  for (const part of MOVE_PARTS) if (search[part]) out[part] = true;
  return out;
}
