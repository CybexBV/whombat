/**
 * An Unraid server's plugins and Unraid itself (Whombat incus-unraid.md IU-05, IU-10; AP-1595): the version line
 * (“Unraid 7.3.1 · Pro”; a newer one is updated in Unraid, linked to the server's own Update page), then every plugin
 * with its author, version and the newer one, Update (asked), Update all and Check for updates. Unraid's own OS plugin
 * isn't listed: Whombat doesn't update the OS (it needs a restart).
 */
import {
  pluginRows,
  pluginUpdates,
  unraidDetail,
  unraidPageUrl,
  unraidVersionView,
} from '@whombat/client/hosts';
import { ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { Button, ButtonLink } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Badge, Card, Empty, StateCell } from '../parts';
import styles from '../Things.module.css';
import { AccessNote, type UnraidTabProps } from './ArrayTab';
import wu from './Unraid.module.css';
import { type UnraidDialog, UnraidDialogs } from './UnraidDialogs';
import { useUnraidAccess, useUnraidChange } from './useUnraid';

export function PluginsTab({ burrow, serverId, detail }: UnraidTabProps) {
  const { t } = useWebI18n();
  const u = unraidDetail(detail);
  const access = useUnraidAccess(burrow, detail);
  const { run, busy } = useUnraidChange(burrow, serverId);
  const [dialog, setDialog] = useState<UnraidDialog | null>(null);
  if (!u) return <Empty>{liveT('srv.noWordAboutPlugins', { server: serverId })}</Empty>;
  const version = unraidVersionView(u, currentLocale());
  const updateUrl = unraidPageUrl(detail, 'Tools/Update');
  const rows = pluginRows(u);
  const updates = pluginUpdates(u);
  return (
    <>
      <Card title={liveT('srv.unraid')}>
        <div className={styles.rows}>
          <div className={styles.row}>
            <div className={styles.rowMain}>
              <b>{version.text}</b>
              <small>
                <StateCell
                  tone={version.update ? 'warn' : 'ok'}
                  text={version.update ?? liveT('srv.upToDateWhombatTellsYou')}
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
        </div>
        {version.update ? (
          <p className={styles.cardNote}>{liveT('srv.updatingUnraidRestartsServer', { server: serverId })}</p>
        ) : null}
      </Card>
      <Card
        title={liveT('srv.plugins')}
        meta={`${liveTranslator().tp('srv.countPlugins', rows.length)} · ${updates.length ? liveTranslator().tp('srv.countUpdates', updates.length) : liveT('srv.allUpToDate')}`}
        link={
          access.can ? (
            <span className={wu.wuHeadActs}>
              <Button size="sm" disabled={busy} onClick={() => void run('plugin.check', { inline: false })}>
                {t('unraid.checkUpdates')}
              </Button>
              {updates.length > 1 ? (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => setDialog({ kind: 'plugins', file: 'all' })}
                >
                  {t('unraid.updateAll')}
                </Button>
              ) : null}
            </span>
          ) : undefined
        }
      >
        {rows.length ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col" className={styles.cellMain}>
                  {liveT('srv.plugin')}
                </th>
                <th scope="col" className={styles.dropM}>
                  {liveT('srv.version')}
                </th>
                <th scope="col" className={styles.dropS}>
                  {liveT('srv.update')}
                </th>
                <th scope="col">
                  <span className={styles.srOnly}>{liveT('srv.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p) => (
                <tr key={p.file}>
                  <td className={styles.cellMain}>
                    <span className={styles.mono} title={p.name}>
                      {p.name}
                    </span>
                    {p.author ? (
                      <div className={wu.wuSub}>{liveT('srv.byAuthor', { author: p.author })}</div>
                    ) : null}
                  </td>
                  <td className={cx(styles.num, styles.dropM)}>{p.version}</td>
                  <td className={styles.dropS}>
                    {p.update ? (
                      <Badge tone="warn">{t('unraid.isOut', { version: p.update })}</Badge>
                    ) : (
                      <span className={styles.muted}>{t('unraid.upToDate')}</span>
                    )}
                  </td>
                  <td className={wu.wuActs}>
                    <span className={wu.wuRowActs}>
                      {p.supportUrl ? (
                        <a
                          className={cx(styles.cardLink, wu.wuExternal)}
                          href={p.supportUrl}
                          target="_blank"
                          rel="noreferrer"
                          aria-label={liveT('srv.supportForName', { name: p.name })}
                        >
                          {liveT('srv.support')}
                          <Icon icon={ExternalLink} size={12} />
                        </a>
                      ) : null}
                      {p.update && access.can ? (
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => setDialog({ kind: 'plugins', file: p.file })}
                          aria-label={liveT('srv.updateName', { name: p.name })}
                        >
                          {liveT('srv.update')}
                        </Button>
                      ) : null}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <Empty>{t('unraid.noPlugins')}</Empty>
        )}
        <AccessNote access={access} />
      </Card>
      <UnraidDialogs burrow={burrow} detail={detail} dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}
