/**
 * A channel's new-thread box (docs/app/decisions/members-channels.md): the one composer under the channel's threads,
 * “Message #name”. It addresses nobody by itself — the assistant answers when someone mentions it (or every message
 * where the channel says so) — so its `@` list offers the people and the assistant; it has no skills or prompts after
 * `/`. Each message starts a thread. The draft is kept per channel.
 */
import { useQueryClient } from '@tanstack/react-query';
import { newClientId, OPTIMISTIC_PREFIX } from '@whombat/client/query';
import { useWhombat } from '@whombat/client/react';
import type { Message } from '@whombat/core';
import { type ReactNode, useMemo } from 'react';
import { Composer } from '../messaging/Composer';
import { draftKeyFor, readDraft, useDraft } from '../messaging/drafts';
import { channelMentionables } from '../messaging/mentionList';
import { pendingQuestion } from '../messaging/pendingSends';
import { useSend } from '../messaging/useRoom';
import { useStableCallback } from '../messaging/useStableCallback';
import { useUploads } from '../messaging/useUploads';
import { useChannelPeopleHere } from './useChannelPeopleHere';

export function useChannelComposer({
  burrow,
  conversationId,
  placeholder,
  destination,
  onStarted,
}: {
  burrow: string;
  conversationId: string | null;
  placeholder: string;
  destination?: string | undefined;
  /** A new message went through: its thread opens. */
  onStarted: (rootId: string) => void;
}): { element: ReactNode; pickFiles: ((files: File[]) => void) | null } {
  const { principals, me, people } = useChannelPeopleHere(burrow);
  const { commands } = useWhombat();
  const mentionables = useMemo(() => principals.filter((p) => p.kind !== 'system'), [principals]);
  const mentionList = useMemo(() => channelMentionables(principals, people), [principals, people]);
  const onSent = useStableCallback((m: Message) => {
    if (!m.threadRootId) onStarted(m.id);
  });
  const sender = useSend({
    burrow,
    conversationId: conversationId ?? undefined,
    principals,
    meId: me?.id,
    skills: [],
    agentId: null,
    onSent,
  });
  const uploads = useUploads(burrow, conversationId ?? '');
  const qc = useQueryClient();
  const key = draftKeyFor(qc, burrow, conversationId ?? '-');
  const [draft, setDraft] = useDraft(key);

  const submit = async (text: string) => {
    const previous = draft;
    const files = uploads.readyIds;
    setDraft('');
    const clientId = newClientId();
    const outcome = await sender.submit(text, files, {
      clientId,
      question: { room: 'chat', where: placeholder },
      attachments: uploads.attachments.flatMap((a) =>
        a.state === 'ready' && a.attachment && files.includes(a.attachment.id) ? [a.attachment] : [],
      ),
    });
    if (outcome !== 'lost') uploads.clearSent(files);
    else if (!readDraft(key)) setDraft(previous);
    if (outcome === 'pending') {
      const local = pendingQuestion(commands, `${OPTIMISTIC_PREFIX}${clientId}`);
      if (local) onStarted(local.message.id);
    }
  };

  const element = (
    <Composer
      placeholder={placeholder}
      destination={destination}
      value={draft}
      onValueChange={(v) => {
        setDraft(v);
        if (sender.notice) sender.clearNotice();
      }}
      onSubmit={(text) => void submit(text)}
      mentionables={mentionables}
      mentionList={mentionList}
      viewerId={me?.id}
      onPickFiles={conversationId ? uploads.pick : null}
      attachments={uploads.attachments}
      onRemoveAttachment={uploads.remove}
      onRetryAttachment={uploads.retry}
      notice={sender.notice ?? null}
      variant="chat"
      place="page"
      commandTool={false}
      burrow={burrow}
      voiceKey={`room:${conversationId ?? ''}`}
    />
  );
  return { element, pickFiles: conversationId ? uploads.pick : null };
}
