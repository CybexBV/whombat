/**
 * The small things a person leaves as they are in a home's pages, in this browser only: which floors are folded, which lines
 * a dashboard hides. A floor's id can be made from its name, so all of it goes when the home does.
 */
import { webHomeAgentLinks } from './agentLinks';

const KINDS = ['floors', 'notice'] as const;

const keyOf = (kind: (typeof KINDS)[number], box: string) => `whombat:home:${kind}:${box}`;

/** The stored text; null when there is none or the browser keeps nothing. */
export function homeKept(kind: (typeof KINDS)[number], box: string): string | null {
  try {
    return localStorage.getItem(keyOf(kind, box));
  } catch {
    return null;
  }
}

export function keepForHome(kind: (typeof KINDS)[number], box: string, text: string): void {
  try {
    localStorage.setItem(keyOf(kind, box), text);
  } catch {
    // A browser that keeps nothing keeps it for this visit only.
  }
}

/**
 * What goes from this browser with a home's record, on its own pages (`hub.ts`) and in the list of homes alike: folds,
 * hidden lines and the assistant someone picked for it.
 */
export function forgetHomeKept(box: string): void {
  webHomeAgentLinks().forgetHome(box);
  try {
    for (const kind of KINDS) localStorage.removeItem(keyOf(kind, box));
  } catch {
    // Nothing was kept.
  }
}
