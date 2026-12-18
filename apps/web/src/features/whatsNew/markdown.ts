/**
 * What's new as people read it, from the changelog's text. Pure and without the app's packages, so the build
 * (`whats-new-file.ts`) makes the same file the app shows.
 */

/**
 * Where the build puts What's new as plain text, beside `version.json`; the box's own page reads it afresh. It holds
 * every app's lines with their tags: each app picks its own as it shows them (`whatsNewFor`).
 */
export const WHATS_NEW_FILE = '/whats-new.txt';

/** The page people read: the changelog without the note for those who keep it, which follows its first `---`. */
export function whatsNewMarkdown(text: string): string {
  const cut = text.search(/^---[ \t]*$/m);
  return `${(cut === -1 ? text : text.slice(0, cut)).trimEnd()}\n`;
}

/** The changelog without its own title: the window over the page has its heading already. */
export function withoutTitle(markdown: string): string {
  return markdown.replace(/^\s*# [^\n]*\n+/, '');
}
