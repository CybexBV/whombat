import { blankCode, CodeProjectMemory, MCP_TOOLS } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { dispatches } from '../db/schema/index';
import { badRequest, conflict, forbidden } from '../lib/errors';
import type { ToolHandler } from '../mcp/tools';
import { currentDispatchScope } from '../runtime/dispatch-scope';
import { changeProjectMemory, emptyManagement } from './management';
import { projectMemorySource } from './memory-context';

const toolInput = MCP_TOOLS.project_memory_update.input;

/** Only text outside Markdown quote and code blocks can supply a memory entry. */
function hasDirectQuote(text: string, quote: string): boolean {
  if (/[\r\n]/.test(quote)) return false;
  const prose = blankCode(text);
  // Compare at the same offset so the spaces masking a code span cannot supply part of a quote.
  for (const match of text.matchAll(/^[^\r\n]+/gm)) {
    const line = match[0];
    if (/^(?: {4}|\t|\s*>)/.test(line)) continue;
    for (let i = line.indexOf(quote); i >= 0; i = line.indexOf(quote, i + 1)) {
      if (prose.startsWith(quote, match.index + i)) return true;
    }
  }
  return false;
}

export const updateProjectMemory = defineCommand({
  name: 'code_project.update_memory',
  schema: toolInput.extend({ attempt: z.number().int().nonnegative(), tokenHash: z.string() }),
  async apply(tx, ctx, input): Promise<{ revision: number }> {
    const scope = currentDispatchScope();
    if (ctx.actor.kind !== 'agent' || !scope?.dispatchId || scope.agentId !== ctx.actor.id)
      throw forbidden('Project memory can be updated from the owner’s project chat.');
    const [turn] = await tx
      .select()
      .from(dispatches)
      .where(eq(dispatches.id, scope.dispatchId))
      .for('update');
    if (
      turn?.burrowId !== ctx.burrow.id ||
      turn.agentId !== ctx.actor.id ||
      (turn.state !== 'claimed' && turn.state !== 'running') ||
      turn.attempts !== input.attempt ||
      turn.tokenHash !== input.tokenHash ||
      !turn.tokenExpiresAt ||
      turn.tokenExpiresAt <= ctx.now
    )
      throw forbidden('The turn that received the owner’s message has ended.');
    const source = await projectMemorySource(tx, turn);
    if (!source) throw forbidden('Project memory can be updated from the owner’s project chat.');
    const { project, message } = source;
    const { memory, revision } = project.management ?? emptyManagement();
    if (input.revision !== revision)
      throw conflict('Project memory changed. Leave the newer version in place.');
    if (!hasDirectQuote(message.text, input.quote))
      throw badRequest('Use an exact phrase from the owner’s own message in this turn.');
    const before = memory[input.field];
    const lines = before ? before.split('\n') : [];
    const replaceAt = input.replaces ? lines.findIndex((line) => line.trim() === input.replaces) : -1;
    if (input.replaces && replaceAt < 0)
      throw conflict('The entry to correct has changed. Leave the newer version in place.');
    if (input.replaces) lines[replaceAt] = input.quote;
    else if (!lines.includes(input.quote)) lines.push(input.quote);
    const after = lines.join('\n');
    if (after === before) return { revision };
    const next = CodeProjectMemory.safeParse({ ...memory, [input.field]: after });
    if (!next.success) throw badRequest('The updated field would exceed 2,000 characters.');
    await changeProjectMemory(tx, ctx, project.id, revision, next.data);
    return { revision: revision + 1 };
  },
});

export const projectMemoryUpdate: ToolHandler<'project_memory_update'> = async (ctx, input) => {
  if (!ctx.dispatch.tokenHash) throw forbidden('A live agent token is required.');
  const result = await ctx.services.pipeline.commit(
    updateProjectMemory,
    { ...input, attempt: ctx.dispatch.attempts, tokenHash: ctx.dispatch.tokenHash },
    { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
  );
  // This command has no general-purpose key. It checks the signed-in turn and its source inside the transaction.
  if (result.status !== 'ok') throw forbidden('Project memory is unavailable in this turn.');
  return { status: 'ok', ...result.result };
};
