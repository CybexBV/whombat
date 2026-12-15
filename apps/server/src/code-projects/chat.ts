/**
 * The project chat (docs/decisions/projects-place.md): one threaded room per code project, keyed
 * `code-project:<id>`, left out of Chat's list. Its root holds the person's talk with Dusty; each job and idea has a
 * thread of its own with its own project record.
 *
 * STUB: the chat's owner fills these in; the signatures are what the views and routes call.
 */
import type { CodeProjectIdea } from '@whombat/core';
import type { Services } from '../services';

/** The project chat's conversation, made on first use when `create`; null when there is none yet. */
export async function projectChatOf(
  _services: Services,
  _ctx: { burrowId: string; personId: string },
  _codeProjectId: string,
  _create: boolean,
): Promise<string | null> {
  return null;
}

/** The project's ideas: Dusty's projects of the project chat still in their interview or waiting for Go. */
export async function ideasOf(
  _services: Services,
  _burrowId: string,
  _codeProjectId: string,
): Promise<CodeProjectIdea[]> {
  return [];
}
