import { WHATS_NEW_FILE } from './markdown';

/**
 * Whether What's new reads the notes the box serves now: on the box's own page, a page left open across an update still
 * runs the version from before it, with that version's changelog built in, while the box already serves the new one.
 * The hosted app shows its own build's changelog (it can't read its own files: its page policy allows only control,
 * the relay and the boxes).
 */
export function whatsNewReadsFresh(): boolean {
  return import.meta.env.VITE_WHOMBAT_TARGET === 'box';
}

/** The notes the box serves now, or null when they can't be read (the built-in ones are shown then). */
export async function fetchWhatsNew(): Promise<string | null> {
  try {
    const res = await fetch(WHATS_NEW_FILE, { cache: 'no-cache' });
    // A page's address answers with the app itself: only the plain-text file counts.
    if (!res.ok || !res.headers.get('content-type')?.startsWith('text/plain')) return null;
    const text = await res.text();
    return text.trim() ? text : null;
  } catch {
    return null;
  }
}
