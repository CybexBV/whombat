import { useSetChannelNotify } from '@whombat/client/react';
import { type Channel, type NotifyLevel, notifyLevelLabels } from '@whombat/core';
import { type ContextMenuItem, useRowMenu } from '../../app/shell/ContextMenu';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { NOTIFY_ICONS, NOTIFY_LEVELS } from '../conversations/NotifyButton';
import styles from './ChannelRoomScreen.module.css';

/** What a channel tells you about until you choose: every new message and reply. */
const CHANNEL_DEFAULT: NotifyLevel = 'all';

/**
 * The channel head's bell: what the viewer hears about this channel, All / Mentions / Nothing, their own choice
 * (`channels.setNotify`), for the owner, an admin and a member alike. The level in effect is its icon and name.
 */
export function ChannelNotifyButton({ burrow, channel }: { burrow: string; channel: Channel }) {
  const { t, tag } = useWebI18n();
  const menu = useRowMenu();
  const set = useSetChannelNotify(burrow);
  const toast = useToast();
  const level = channel.notify ?? CHANNEL_DEFAULT;
  const labels = notifyLevelLabels(tag);
  const key = `notify:${channel.id}`;
  const label = t('mc.channels.notifyOf', { level: labels[level] });
  const change = (notify: NotifyLevel | null) =>
    set.mutate(
      { conversationId: channel.id, notify },
      {
        onSuccess: (result) => {
          if (result.status !== 'ok') toast.show(t('mc.channels.notifyFailed'));
        },
        onError: () => toast.show(t('mc.channels.notifyFailed')),
      },
    );
  // The default is stored as null, so a later default reaches whoever never chose.
  const items: ContextMenuItem[] = NOTIFY_LEVELS.map((l) => ({
    label: l === CHANNEL_DEFAULT ? t('mc.channels.notifyDefault', { level: labels[l] }) : labels[l],
    description: t(`mc.channels.notifyHint.${l}`),
    checked: l === level,
    onSelect: () => change(l === CHANNEL_DEFAULT ? null : l),
  }));
  return (
    <>
      <button
        type="button"
        className={cx(styles.headButton, menu.openKey === key && styles.headButtonOpen)}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={menu.openKey === key}
        data-channel-bell=""
        data-level={level}
        onClick={(e) => menu.openFrom(e.currentTarget, key, t('mc.channels.notify'), items, 'end')}
      >
        <Icon icon={NOTIFY_ICONS[level]} size={16} />
      </button>
      {menu.element}
    </>
  );
}
