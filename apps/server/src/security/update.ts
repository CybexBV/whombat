/**
 * The person's press on Update, on a security card or the Security page (docs/decisions/security-watch.md SEC-26): the
 * plan that waits for these findings, or one made of exactly them (`security.offer`), and then its Go ahead as the
 * person (`look.fix`). There is no second way to say yes: the plan's own approval, its thread and its report are the look's.
 */
import type { SecurityUpdateResult } from '@whombat/core';
import type { AnyEndpoint } from '@whombat/core/contracts';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { ApiError } from '../lib/errors';
import { fixLook } from '../looks/research';
import { loadAgentRow } from '../read/principals';
import { commitAs } from '../routes/burrows';
import type { HandlerContext } from '../routes/define';
import { offerSecurityUpdate } from './commands';

export async function updateSecurity(
  ctx: Pick<HandlerContext<AnyEndpoint>, 'services' | 'access'>,
  findingIds: string[],
): Promise<SecurityUpdateResult> {
  const { services, access } = ctx;
  const burrowId = access.burrow.id;
  const locale = await burrowLocale(services, burrowId);
  const nothing = () => new ApiError('conflict', tServer(locale, 'security.update.none'));
  const agent = await loadAgentRow(services.db, burrowId);
  if (!agent) throw nothing();
  const offered = await services.pipeline.commit(
    offerSecurityUpdate,
    { findingIds, personId: access.principal.id, locale },
    { burrowId, actorId: agent.id },
  );
  if (offered.status !== 'ok') throw nothing();
  if (offered.result.doing) return offered.result.doing;
  const { lookKey } = offered.result;
  if (!lookKey) throw nothing();
  const { research } = await commitAs(ctx, fixLook, { key: lookKey });
  if (!research.conversationId || !research.threadRootId) throw nothing();
  return { conversationId: research.conversationId, threadRootId: research.threadRootId };
}
