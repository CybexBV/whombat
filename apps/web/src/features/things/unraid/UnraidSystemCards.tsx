/**
 * What an Unraid server's System tab has of its own (Whombat incus-unraid.md IU-05, IU-08; AP-1589; moved here from the
 * old Summary when every server's Summary became the dashboard, dashboards-web.md AP-2050…): updates — Unraid itself,
 * plugins, containers, each with its way out — and Unraid's own unread notifications with Archive and Archive all. The
 * Summary links here (“Notifications”, “Updates”).
 */
import {
  canUpdateContainer,
  detailGuests,
  formatAgoIso,
  notificationTitle,
  notificationTone,
  pluginUpdates,
  unraidDetail,
  unraidPageUrl,
  unraidVersionView,
} from '@whombat/client/hosts';
import type { HostServerDetail, HostUnraidDetail } from '@whombat/core/domain';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Button, ButtonLink } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { NOTIFICATION_WORDS } from '../../../i18n/clientWords';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Card, Dot, Empty, StateCell } from '../parts';
import { useThingSearch } from '../search';
import styles from '../Things.module.css';
import type { UnraidTabProps } from './ArrayTab';
import wu from './Unraid.module.css';
import { type UnraidDialog, UnraidDialogs } from './UnraidDialogs';
import { type UnraidAccess, useUnraidAccess, useUnraidChange } from './useUnraid';

export function UnraidSystemCards({ burrow, detail }: UnraidTabProps) {
  const u = unraidDetail(detail);
  const access = useUnraidAccess(burrow, detail);
  const [dialog, setDialog] = useState<UnraidDialog | null>(null);
  if (!u) return null;
  return (
    <>
      <UpdatesCard burrow={burrow} detail={detail} u={u} access={access} onDialog={setDialog} />
      <NotificationsCard burrow={burrow} detail={detail} u={u} access={access} />
      <UnraidDialogs burrow={burrow} detail={detail} dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

function UpdatesCard({
  burrow,
  detail,
  u,
  access,
  onDialog,
}: {
  burrow: string;
  detail: HostServerDetail;
  u: HostUnraidDetail;
  access: UnraidAccess;
  onDialog: (d: UnraidDialog) => void;
}) {
  const { t } = useWebI18n();
  const [, set] = useThingSearch();
  const { run, busy } = useUnraidChange(burrow, detail.server.id);
  const version = unraidVersionView(u, currentLocale());
  const updateUrl = unraidPageUrl(detail, 'Tools/Update');
  const plugins = pluginUpdates(u);
  const outdated = detailGuests(detail).filter((g) => g.platform === 'docker' && g.updateAvailable === true);
  const updatable = outdated.filter((g) => canUpdateContainer(g, true));
  return (
    <Card title={liveT('srv.updates')}>
      <div className={styles.rows}>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <b>{version.text}</b>
            <small>
              <StateCell
                tone={version.update ? 'warn' : 'ok'}
                text={version.update ?? liveT('srv.upToDate')}
              />
            </small>
          </div>
          {version.update && updateUrl ? (
            <span className={wu.wuEnd}>
              <ButtonLink
                size="sm"
                href={updateUrl}
                target="_blank"
                rel="noreferrer"
                iconEnd={<Icon icon={ExternalLink} size={13} />}
              >
                {t('unraid.updateInUnraid')}
              </ButtonLink>
            </span>
          ) : null}
        </div>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <b>{liveT('srv.plugins')}</b>
            <small title={plugins.map((p) => p.name).join(', ')}>
              <StateCell
                tone={plugins.length ? 'warn' : 'ok'}
                text={
                  plugins.length
                    ? liveTranslator().tp('srv.updatesList', plugins.length, {
                        names: plugins.map((p) => p.name).join(', '),
                      })
                    : liveT('srv.upToDate')
                }
              />
            </small>
          </div>
          <span className={wu.wuEnd}>
            {plugins.length && access.can ? (
              <Button size="sm" disabled={busy} onClick={() => onDialog({ kind: 'plugins', file: 'all' })}>
                {t('unraid.updateAll')}
              </Button>
            ) : (
              <button
                type="button"
                className={styles.cardLink}
                onClick={() => set({ tab: 'plugins' }, { replace: true })}
              >
                {t('unraid.openPlugins')}
              </button>
            )}
          </span>
        </div>
        <div className={styles.row}>
          <div className={styles.rowMain}>
            <b>{liveT('srv.containers')}</b>
            <small title={outdated.map((g) => g.name).join(', ')}>
              <StateCell
                tone={outdated.length ? 'warn' : 'ok'}
                text={
                  outdated.length
                    ? liveTranslator().tp('srv.updatesList', outdated.length, {
                        names: outdated.map((g) => g.name).join(', '),
                      })
                    : liveT('srv.upToDate')
                }
              />
            </small>
          </div>
          <span className={wu.wuEnd}>
            {access.can ? (
              <>
                {updatable.length === 1 && updatable[0] ? (
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => onDialog({ kind: 'container', guestId: updatable[0]?.id ?? '' })}
                  >
                    {liveT('srv.updateName', { name: updatable[0].name })}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void run('containers.check', { inline: false })}
                >
                  {liveT('srv.check')}
                </Button>
              </>
            ) : null}
            {updatable.length !== 1 || !access.can ? (
              <button
                type="button"
                className={styles.cardLink}
                onClick={() => set({ tab: 'guests' }, { replace: true })}
              >
                {t('unraid.openGuests')}
              </button>
            ) : null}
          </span>
        </div>
      </div>
    </Card>
  );
}

function NotificationsCard({
  burrow,
  detail,
  u,
  access,
}: {
  burrow: string;
  detail: HostServerDetail;
  u: HostUnraidDetail;
  access: UnraidAccess;
}) {
  const { t } = useWebI18n();
  const { run, busy } = useUnraidChange(burrow, detail.server.id);
  const now = Date.parse(detail.asOf);
  const list = u.notifications;
  const archive = (id?: string) =>
    void run('notification.archive', { ...(id ? { params: { id }, target: id } : {}), inline: false });
  return (
    <Card
      id="wu-notifications"
      title={t('unraid.fromUnraid')}
      meta={list.length ? t('unraid.unread', { n: list.length }) : t('unraid.nothingUnread')}
      link={
        list.length && access.can ? (
          <button type="button" className={styles.cardLink} disabled={busy} onClick={() => archive()}>
            {t('unraid.archiveAll')}
          </button>
        ) : undefined
      }
    >
      {list.length ? (
        <div>
          {list.map((n) => (
            <div key={n.id} className={wu.wuNote}>
              <span className={wu.wuNoteDot}>
                <Dot tone={notificationTone(n)} label={NOTIFICATION_WORDS[n.importance]} />
              </span>
              <div className={wu.wuNoteMain}>
                <b>{notificationTitle(n)}</b>
                {n.description ? <span>{n.description}</span> : null}
                <small>
                  {n.event} · {formatAgoIso(n.at, now, currentLocale())}
                </small>
              </div>
              {access.can ? (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => archive(n.id)}
                  aria-label={liveT('srv.archiveTitle', { title: notificationTitle(n) })}
                >
                  {liveT('srv.archive')}
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : (
        <Empty>{t('unraid.nothingNew')}</Empty>
      )}
    </Card>
  );
}
