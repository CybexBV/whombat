/**
 * Settings → People's channels, the owner's and admins' (Whombat members-channels.md): each channel the viewer sees,
 * `# name` with the lock on one only the people picked see, opens its Channel settings, and New channel makes one and
 * opens it. Under it, only while there are some, the archived channels with Bring back and, for the owner on a
 * Whombat that knows how, Delete…, which asks first: a deleted channel's threads, messages and files go for everyone.
 */
import { channelLabel, membersErrorText, membersWords, sortChannels } from '@whombat/client';
import { useChannelDelete, useChannels, useDeleteChannel, useUpdateChannel } from '@whombat/client/react';
import type { Channel } from '@whombat/core';
import { Lock, Plus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalClose, ModalDescription, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useWebI18n } from '../../i18n/provider';
import { ChannelSettingsDialog, channelRefusal, NewChannelDialog } from '../channels/ChannelDialogs';
import p from './PeoplePage.module.css';
import { channelsOffer, type PeopleViewer } from './peopleChannels';
import styles from './SettingsScreen.module.css';

export function PeopleChannels({ burrow, viewer }: { burrow: string; viewer: PeopleViewer }) {
  const { t, tag } = useWebI18n();
  const w = membersWords(tag);
  const offer = channelsOffer(viewer, useChannelDelete());
  const list = useChannels(offer.manages ? burrow : null);
  const archivedList = useChannels(offer.manages ? burrow : null, { archived: true });
  const update = useUpdateChannel(burrow);
  const navigate = useNavigateHref();
  const [making, setMaking] = useState(false);
  const [settingUpId, setSettingUp] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Channel | null>(null);
  const [error, setError] = useState<string | null>(null);
  const channels = useMemo(
    () => sortChannels((list.data?.channels ?? []).filter((c) => !c.archived)),
    [list.data],
  );
  const archived = useMemo(() => sortChannels(archivedList.data?.channels ?? []), [archivedList.data]);
  if (!offer.manages || !list.data) return null;
  const settingUp = channels.find((c) => c.id === settingUpId) ?? null;

  const bringBack = async (c: Channel) => {
    setError(null);
    try {
      const why = channelRefusal(await update.mutateAsync({ conversationId: c.id, archived: false }), tag);
      if (why) setError(why);
    } catch (err) {
      setError(membersErrorText(err, tag));
    }
  };

  return (
    <>
      <section className={styles.section} data-section="channels">
        <SectionLabel as="h2">{w.channels}</SectionLabel>
        <div className={styles.card}>
          {channels.map((c) => (
            <button
              key={c.id}
              type="button"
              className={cx(styles.row, p.channelRow)}
              aria-label={[channelLabel(c.name, tag), c.visibility === 'picked' ? w.onlyPicked : null]
                .filter(Boolean)
                .concat(t('mc.channels.settings'))
                .join(', ')}
              onClick={() => setSettingUp(c.id)}
              data-people-channel={c.id}
            >
              <span className={styles.rowMain}>
                <span className={styles.rowTitle}>{channelLabel(c.name, tag)}</span>
                {c.topic ? <span className={styles.rowMeta}>{c.topic}</span> : null}
              </span>
              {c.visibility === 'picked' ? (
                <span className={p.lock} title={w.onlyPicked} aria-hidden="true">
                  <Icon icon={Lock} size={14} />
                </span>
              ) : null}
            </button>
          ))}
          <button
            type="button"
            className={cx(styles.row, styles.lastRow, p.channelRow, p.newChannelRow)}
            onClick={() => setMaking(true)}
            data-people-new-channel=""
          >
            <Icon icon={Plus} size={16} />
            <span className={styles.rowTitle}>{t('mc.channels.new')}</span>
          </button>
        </div>
      </section>

      {archived.length > 0 ? (
        <section className={styles.section} data-section="archived-channels">
          <SectionLabel as="h2">{t('mc.channels.archived')}</SectionLabel>
          <div className={styles.card}>
            {archived.map((c, n) => {
              const name = channelLabel(c.name, tag);
              return (
                <div
                  key={c.id}
                  className={cx(styles.row, n === archived.length - 1 && styles.lastRow)}
                  data-archived-channel={c.id}
                >
                  <span className={styles.rowMain}>
                    <span className={styles.rowTitle}>{name}</span>
                    {c.topic ? <span className={styles.rowMeta}>{c.topic}</span> : null}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={update.isPending}
                    aria-label={t('mc.channels.bringBackOf', { channel: name })}
                    onClick={() => void bringBack(c)}
                    data-channel-bring-back=""
                  >
                    {t('mc.channels.bringBack')}
                  </Button>
                  {offer.deletes ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      className={p.danger}
                      aria-label={t('mc.channels.deleteOf', { channel: name })}
                      onClick={() => setDeleting(c)}
                      data-channel-delete=""
                    >
                      {t('mc.channels.delete')}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
          {error ? (
            <p className={p.error} role="alert">
              {error}
            </p>
          ) : null}
        </section>
      ) : null}

      <NewChannelDialog
        burrow={burrow}
        open={making}
        onOpenChange={setMaking}
        first={channels.length === 0}
        onCreated={(c) => {
          setMaking(false);
          navigate(`/channels/${c.id}`);
        }}
      />
      <ChannelSettingsDialog
        burrow={burrow}
        channel={settingUp}
        onClose={() => setSettingUp(null)}
        onArchived={() => setSettingUp(null)}
      />
      {offer.deletes ? (
        <DeleteChannelDialog burrow={burrow} channel={deleting} onClose={() => setDeleting(null)} />
      ) : null}
    </>
  );
}

/** “Delete # ops for good?”: its threads, messages and files go for everyone, and it can't be undone. */
function DeleteChannelDialog({
  burrow,
  channel,
  onClose,
}: {
  burrow: string;
  channel: Channel | null;
  onClose: () => void;
}) {
  const { t, tag } = useWebI18n();
  const remove = useDeleteChannel(burrow);
  const [error, setError] = useState<string | null>(null);
  const id = channel?.id ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fresh dialog for each channel
  useEffect(() => setError(null), [id]);
  const confirm = async () => {
    if (!channel) return;
    setError(null);
    try {
      const why = channelRefusal(await remove.mutateAsync({ conversationId: channel.id }), tag);
      if (why) setError(why);
      else onClose();
    } catch (err) {
      setError(membersErrorText(err, tag));
    }
  };
  return (
    <Modal open={channel !== null} onOpenChange={(o) => !o && !remove.isPending && onClose()} width="md">
      {channel ? (
        <div className={p.dialog} data-delete-channel="">
          <div className={p.dialogHead}>
            <ModalTitle className={p.dialogTitle}>
              {t('mc.channels.deleteTitle', { name: channel.name })}
            </ModalTitle>
            <ModalDescription className={p.dialogLine}>{t('mc.channels.deleteLine')}</ModalDescription>
          </div>
          {error ? (
            <p className={p.error} role="alert">
              {error}
            </p>
          ) : null}
          <div className={p.dialogActions}>
            <ModalClose asChild>
              <Button variant="secondary" size="xl" disabled={remove.isPending}>
                {t('common.cancel')}
              </Button>
            </ModalClose>
            <Button
              variant="primary"
              size="xl"
              padX={20}
              className={p.dangerPrimary}
              disabled={remove.isPending}
              onClick={() => void confirm()}
              data-delete-channel-confirm=""
            >
              {t('mc.channels.deleteConfirm')}
            </Button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
