/**
 * The Projects place's pages on the stack (docs/decisions/projects.md): one project, its chat with the assistant, the
 * list behind one of today's numbers and a project's settings, with their addresses (the web's `/projects/…`). All
 * projects is a tab (`TabParamList.Projects`). Pure.
 */
import { BURROW_SECTIONS } from '@whombat/client';

export type ProjectParams = {
  /**
   * One project's page; `title` shows while it loads, `back` names the page under it, `thread` opens a thread of its chat
   * over it (the web's `/projects/<id>?thread=<rootId>`, where an Inbox question asked there links).
   */
  CodeProject: { codeProjectId: string; title?: string; back?: string; thread?: string };
  /** A project's chat, made on first use; `fill` puts words in its box (a start of Start something), never sends them. */
  CodeProjectChat: { codeProjectId: string; title?: string; fill?: string; back?: string };
  /** The list behind one of today's numbers, for a project or (without one) all of them; `range` `today` or `week`. */
  CodeProjectTile: { tile: string; codeProjectId?: string; title?: string; range?: string; back?: string };
  /** A project's settings, read-only: they change on the web. */
  CodeProjectSettings: { codeProjectId: string; title?: string; back?: string };
};

/** Where those open from a link; today's lists before a project's id, which would take the word `today`. */
export const PROJECT_LINKS = {
  CodeProjectTile: 'projects/today/:tile',
  CodeProject: 'projects/:codeProjectId',
  CodeProjectChat: 'projects/:codeProjectId/chat',
  CodeProjectSettings: 'projects/:codeProjectId/settings',
} as const;

/** Another project (or its chat) opened from a link while one is open is a page of its own (`SCREEN_IDS`). */
export const PROJECT_SCREEN_IDS = {
  CodeProject: ({ params }: { params?: ProjectParams['CodeProject'] }) => params?.codeProjectId,
  CodeProjectChat: ({ params }: { params?: ProjectParams['CodeProjectChat'] }) => params?.codeProjectId,
};

/**
 * The web's `/projects`, one project's `/projects/<id>` and its `/settings` (and the app's own `/chat`), burrow-less or
 * after a burrow (a first segment that is a screen's isn't one), as the app's own address; null for any other path. A
 * question's `?thread=` opens its thread before this is asked.
 */
export function projectScreenUrl(pathname: string): string | null {
  const m = /^(?:\/([^/]+))?\/projects(\/cdp_[A-Za-z0-9_-]{1,64}(?:\/(?:chat|settings))?)?\/?$/.exec(
    pathname,
  );
  if (!m || (m[1] !== undefined && BURROW_SECTIONS.includes(m[1]))) return null;
  return `whombat://projects${m[2] ?? ''}`;
}
