/** Only messages from this tab, separate from the shared cache of reads the box has confirmed. */
import { sendRequestId } from '@whombat/client/react';
import {
  type ApplianceSession,
  type CommandTracker,
  type ConnectionState,
  NotDeliveredError,
  OutcomeUnknownError,
  scopeFromInfo,
  scopeKey,
} from '@whombat/client/session';
import { api, ChatRoom, Message } from '@whombat/core';
import { fromBase64url, toBase64url } from '@whombat/core/backup';
import { z } from 'zod';
import { type PendingSend, rememberSend, watchPendingSends } from '../features/messaging/pendingSends';
import { openBytes, sealBytes } from './browserCache';
import {
  boxEpoch,
  clearTabSends,
  getOrCreateCacheKey,
  getWipeAllEpoch,
  TAB_SEND_PREFIX,
} from './browserCacheWipe';

const endpoint = api.messages.send;
const Saved = z.object({
  message: Message,
  room: ChatRoom.optional(),
  where: z.string().optional(),
  input: z.object({ params: endpoint.params, body: endpoint.body, query: endpoint.query }),
  state: z.enum(['unknown', 'acknowledged', 'not_delivered']),
});
type Delivery = z.infer<typeof Saved>['state'];

/** A reload ends the call. Restore the check or retry controls without issuing the request. */
function restore(commands: CommandTracker, requestId: string, value: string, override: string) {
  const raw = JSON.parse(value);
  const { message, room, where, input, state } = Saved.parse(raw);
  const { burrow, conversationId } = input.params;
  const { clientId, threadRootId = null, runtime } = input.body;
  if (
    !clientId ||
    sendRequestId(clientId) !== requestId ||
    message.clientId !== clientId ||
    message.id !== `msg_local-${clientId}` ||
    message.threadRootId !== threadRootId ||
    message.conversationId !== conversationId ||
    message.text !== input.body.text
  )
    throw new Error('Mismatched message');
  rememberSend(commands, {
    requestId,
    clientId,
    burrow,
    conversationId,
    threadRootId,
    message,
    ...(room && { room }),
    ...(where && { where }),
    ...(runtime && { runtime }),
  });
  // Validation can trim text and drop extra fields. Keep the exact original for the request digest.
  commands.begin({ requestId, endpoint, input: raw.input, label: 'Message' });
  // The marker can only restrict what the encrypted record allows.
  const delivery =
    override === '!' || state === 'acknowledged' ? 'acknowledged' : override === '?' ? 'unknown' : state;
  commands.settle(requestId, {
    ok: false,
    error:
      delivery === 'not_delivered'
        ? new NotDeliveredError(endpoint.id, requestId)
        : new OutcomeUnknownError(endpoint.id, requestId, { acknowledged: delivery === 'acknowledged' }),
  });
  return delivery;
}

export function startPendingSendPersistence(
  session: ApplianceSession,
  commands: CommandTracker,
  orgId: string,
  storageScope: string,
): () => void {
  let stop: (() => void) | undefined;
  let active: string | undefined;
  const onState = (connection: ConnectionState) => {
    if (connection.status !== 'open') return;
    const scope = scopeFromInfo(orgId, connection.info);
    const next = scope ? scopeKey(scope) : undefined;
    if (!next || connection.info.clearCache || (active && next !== active)) clearTabSends(storageScope);
    if (next === active) return;
    stop?.();
    active = next;
    if (next) stop = follow(commands, storageScope, next);
  };
  const off = session.onState(onState);
  onState(session.state());
  return () => {
    off();
    stop?.();
  };
}

function follow(commands: CommandTracker, storageScope: string, scope: string) {
  const prefix = `${TAB_SEND_PREFIX}${storageScope}:`;
  const aad = (key: string) => `v1:${key}:${scope}`;
  const epoch = getWipeAllEpoch();
  let stopped = false;
  const live = () => !stopped && epoch === getWipeAllEpoch();
  const saved = new Map<string, { state: Delivery }>();
  let restoring: string | undefined;
  async function read(key: string) {
    const requestId = key.slice(prefix.length);
    const entry = sessionStorage.getItem(key);
    if (!entry || commands.get(requestId)) return;
    const current = () => live() && !commands.get(requestId) && sessionStorage.getItem(key) === entry;
    try {
      const secret = await getOrCreateCacheKey(false, epoch);
      if (!secret || !current()) return;
      const bytes = fromBase64url(entry.slice(1));
      const plain =
        bytes && (await openBytes(secret, bytes.subarray(0, 12), bytes.slice(12).buffer, aad(key)));
      if (!plain) throw new Error('Unreadable message');
      if (!current()) return;
      // begin and settle both notify the tracker. Leave the existing record intact through both.
      restoring = requestId;
      try {
        const state = restore(commands, requestId, new TextDecoder().decode(plain), entry[0] ?? '');
        saved.set(requestId, { state });
      } finally {
        restoring = undefined;
      }
    } catch {
      if (current()) sessionStorage.removeItem(key);
    }
  }

  async function write(send: PendingSend, input: unknown, record: { state: Delivery }) {
    const key = prefix + send.requestId;
    const box = boxEpoch(storageScope);
    const current = () => live() && boxEpoch(storageScope) === box && saved.get(send.requestId) === record;
    // Until the new ciphertext is ready, an acknowledgement must already prevent a retry, and
    // pressing Send again must invalidate the previous permission to resend.
    const previous = sessionStorage.getItem(key);
    if (previous && record.state !== 'not_delivered') {
      sessionStorage.setItem(key, (record.state === 'acknowledged' ? '!' : '?') + previous.slice(1));
    }
    const secret = await getOrCreateCacheKey(true, epoch);
    if (!secret || !current()) return;
    const { message, room, where } = send;
    const json = JSON.stringify({ message, room, where, input, state: record.state });
    const { iv, ct } = await sealBytes(secret, new TextEncoder().encode(json), aad(key));
    if (current()) sessionStorage.setItem(key, `.${toBase64url(iv)}${toBase64url(new Uint8Array(ct))}`);
  }

  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(prefix)) void read(key).catch(() => {});
    }
  } catch {
    // Private browsing can deny access. The tracker still works in memory.
    return () => {
      stopped = true;
    };
  }
  const off = watchPendingSends(commands, (sends) => {
    if (!live()) return;
    for (const [id, send] of sends) {
      if (id === restoring) continue;
      const command = commands.get(id);
      if (
        !command ||
        command.endpoint.id !== endpoint.id ||
        command.phase === 'completed' ||
        command.phase === 'rejected'
      )
        continue;
      const state = command.acknowledged
        ? 'acknowledged'
        : command.phase === 'not_delivered'
          ? 'not_delivered'
          : 'unknown';
      if (saved.get(id)?.state === state) continue;
      const record = { state } as const;
      saved.set(id, record);
      void write(send, command.input, record).catch(() => {});
    }
    for (const id of saved.keys()) {
      const command = commands.get(id);
      if (sends.has(id) && command && command.phase !== 'completed' && command.phase !== 'rejected') continue;
      saved.delete(id);
      try {
        sessionStorage.removeItem(prefix + id);
      } catch {
        /* Storage was disabled. */
      }
    }
  });
  return () => {
    stopped = true;
    off();
  };
}
