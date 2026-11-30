/**
 * The owner's two channel dialogs (docs/app/decisions/members-channels.md): New channel (a name, an optional topic; the
 * first one is offered as “general”) and Channel settings (rename, the topic, “{assistant} answers everything here”
 * and Archive). Only the owner sees them; the server refuses anyone else anyway.
 */
import { firstChannelName, membersErrorText } from '@whombat/client';
import { useCreateChannel, useTheAgent, useUpdateChannel } from '@whombat/client/react';
import { CHANNEL_NAME_MAX, CHANNEL_TOPIC_MAX, type Channel } from '@whombat/core';
import { type FormEvent, type Ref, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { ToggleRow } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import styles from './ChannelDialogs.module.css';

/** Why a channel change didn't go through, in the person's words. */
function refusal(result: unknown, locale: string | undefined): string | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { status?: string; message?: string; error?: unknown };
  if (r.status === 'ok') return null;
  return r.message ?? membersErrorText(r.error ?? result, locale);
}

/** The name and topic fields both dialogs share. */
function NameAndTopic({
  name,
  topic,
  onName,
  onTopic,
  nameRef,
}: {
  name: string;
  topic: string;
  onName: (v: string) => void;
  onTopic: (v: string) => void;
  nameRef?: Ref<HTMLInputElement>;
}) {
  const { t } = useWebI18n();
  const ids = useId();
  return (
    <>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={`${ids}-name`}>
          {t('mc.channels.name')}
        </label>
        <div className={styles.nameRow}>
          <span className={styles.hash} aria-hidden="true">
            #
          </span>
          <Input
            ref={nameRef}
            id={`${ids}-name`}
            size="lg"
            className={styles.nameInput}
            maxLength={CHANNEL_NAME_MAX}
            autoComplete="off"
            value={name}
            onChange={(e) => onName(e.target.value)}
            data-channel-name=""
          />
        </div>
      </div>
      <div className={styles.field}>
        <label className={styles.fieldLabel} htmlFor={`${ids}-topic`}>
          {t('mc.channels.topic')}
        </label>
        <Input
          id={`${ids}-topic`}
          size="lg"
          maxLength={CHANNEL_TOPIC_MAX}
          placeholder={t('mc.channels.topicPlaceholder')}
          value={topic}
          onChange={(e) => onTopic(e.target.value)}
          data-channel-topic=""
        />
      </div>
    </>
  );
}

export interface NewChannelDialogProps {
  burrow: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Whether it is the Whombat's first channel: its name is offered then. */
  first: boolean;
  onCreated: (channel: Channel) => void;
}

/** New channel: a name (the first offered as “general”), an optional topic, Make channel. */
export function NewChannelDialog({ burrow, open, onOpenChange, first, onCreated }: NewChannelDialogProps) {
  const { t, tag } = useWebI18n();
  const create = useCreateChannel(burrow);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // A fresh dialog each time it opens, with the name ready to type over.
  useEffect(() => {
    if (!open) return;
    setName(first ? firstChannelName(tag) : '');
    setTopic('');
    setError(null);
    const timer = window.setTimeout(() => nameRef.current?.select(), 30);
    return () => window.clearTimeout(timer);
  }, [open, first, tag]);

  const trimmed = name.trim().replace(/^#\s*/, '');
  const ready = trimmed.length > 0 && !create.isPending;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setError(null);
    try {
      const result = await create.mutateAsync({
        name: trimmed,
        ...(topic.trim() ? { topic: topic.trim() } : {}),
      });
      if (result.status === 'ok') {
        onCreated(result.data.channel);
        return;
      }
      setError(refusal(result, tag));
    } catch (err) {
      setError(membersErrorText(err, tag));
    }
  };

  return (
    <Modal open={open} onOpenChange={(o) => !create.isPending && onOpenChange(o)} width="md">
      <form className={styles.form} onSubmit={submit} noValidate data-new-channel="">
        <div className={styles.heading}>
          <ModalTitle className={styles.title}>{t('mc.channels.new')}</ModalTitle>
          <ModalDescription className={styles.description}>{t('mc.channels.newLine')}</ModalDescription>
        </div>
        <NameAndTopic name={name} topic={topic} onName={setName} onTopic={setTopic} nameRef={nameRef} />
        {error ? (
          <p className={styles.error} role="alert">
            {error}
          </p>
        ) : null}
        <div className={styles.actions}>
          <ModalClose asChild>
            <Button type="button" variant="secondary" size="xl" disabled={create.isPending}>
              {t('common.cancel')}
            </Button>
          </ModalClose>
          <Button type="submit" variant="primary" size="xl" padX={20} disabled={!ready}>
            {create.isPending ? t('mc.channels.creating') : t('mc.channels.create')}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export interface ChannelSettingsDialogProps {
  burrow: string;
  channel: Channel | null;
  onClose: () => void;
  /** It was archived: the room goes. */
  onArchived: () => void;
}

/** Channel settings: rename, the topic, whether the assistant answers every message, and Archive. */
export function ChannelSettingsDialog({ burrow, channel, onClose, onArchived }: ChannelSettingsDialogProps) {
  const { t, tag } = useWebI18n();
  const { words } = useTheAgent(burrow);
  const update = useUpdateChannel(burrow);
  const [name, setName] = useState('');
  const [topic, setTopic] = useState('');
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = channel?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: filled again only when another channel's dialog opens
  useEffect(() => {
    if (!channel) return;
    setName(channel.name);
    setTopic(channel.topic ?? '');
    setAll(channel.assistantListens === 'all');
    setError(null);
  }, [id]);

  const send = async (body: Parameters<typeof update.mutateAsync>[0]) => {
    setError(null);
    try {
      const result = await update.mutateAsync(body);
      const why = refusal(result, tag);
      if (why) setError(why);
      return !why;
    } catch (err) {
      setError(membersErrorText(err, tag));
      return false;
    }
  };

  const trimmed = name.trim().replace(/^#\s*/, '');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!channel || !trimmed || update.isPending) return;
    const listens: Channel['assistantListens'] = all ? 'all' : 'mentions';
    const body = {
      conversationId: channel.id,
      ...(trimmed !== channel.name ? { name: trimmed } : {}),
      ...(topic.trim() !== (channel.topic ?? '') ? { topic: topic.trim() } : {}),
      ...(listens !== channel.assistantListens ? { assistantListens: listens } : {}),
    } as const;
    if (Object.keys(body).length === 1) {
      onClose();
      return;
    }
    if (await send(body)) onClose();
  };

  return (
    <Modal open={channel !== null} onOpenChange={(o) => !o && !update.isPending && onClose()} width="md">
      {channel ? (
        <form className={styles.form} onSubmit={submit} noValidate data-channel-settings="">
          <div className={styles.heading}>
            <ModalTitle className={styles.title}>{t('mc.channels.settings')}</ModalTitle>
          </div>
          <NameAndTopic name={name} topic={topic} onName={setName} onTopic={setTopic} />
          <ToggleRow
            label={t('mc.channels.listensAll', { assistant: words.name })}
            hint={t('mc.channels.listensAllHint', { assistant: words.name })}
            checked={all}
            onCheckedChange={setAll}
          />
          <div className={styles.archive}>
            <span className={styles.archiveText}>
              <span>{t('mc.channels.archive')}</span>
              <span className={styles.archiveHint}>{t('mc.channels.archiveHint')}</span>
            </span>
            <Button
              type="button"
              variant="secondary"
              disabled={update.isPending}
              onClick={async () => {
                if (await send({ conversationId: channel.id, archived: true })) onArchived();
              }}
              data-channel-archive=""
            >
              {t('mc.channels.archive')}
            </Button>
          </div>
          {error ? (
            <p className={styles.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={styles.actions}>
            <ModalClose asChild>
              <Button type="button" variant="secondary" size="xl" disabled={update.isPending}>
                {t('common.cancel')}
              </Button>
            </ModalClose>
            <Button
              type="submit"
              variant="primary"
              size="xl"
              padX={20}
              disabled={!trimmed || update.isPending}
            >
              {t('common.save')}
            </Button>
          </div>
        </form>
      ) : null}
    </Modal>
  );
}
