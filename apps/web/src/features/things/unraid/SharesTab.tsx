/**
 * An Unraid server's shares, read only (Whombat incus-unraid.md IU-05, IU-10; AP-1596): each share with its note,
 * where its files live (the array, a pool, or a pool and the array with the mover's way), how it's shared over SMB and
 * NFS, whether it's encrypted, and the space left for it. Changing shares stays in Unraid's own page, which is linked.
 */
import { shareSmbWords, shareWhere, unraidDetail, unraidPageUrl, unraidSize } from '@whombat/client/hosts';
import { ExternalLink, Lock } from 'lucide-react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { liveT, liveTranslator } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Card, Empty } from '../parts';
import styles from '../Things.module.css';
import type { UnraidTabProps } from './ArrayTab';
import wu from './Unraid.module.css';

export function SharesTab({ detail, serverId }: UnraidTabProps) {
  const { t } = useWebI18n();
  const u = unraidDetail(detail);
  const url = unraidPageUrl(detail, liveT('srv.shares'));
  const shares = [...(u?.shares ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' }),
  );
  const link = url ? (
    <a className={cx(styles.cardLink, wu.wuExternal)} href={url} target="_blank" rel="noreferrer">
      {t('unraid.sharesInUnraid')}
      <Icon icon={ExternalLink} size={13} />
    </a>
  ) : undefined;
  return (
    <Card
      title={liveT('srv.shares')}
      meta={shares.length ? liveTranslator().tp('srv.countShares', shares.length) : undefined}
      link={link}
    >
      {shares.length ? (
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col" className={styles.cellMain}>
                {t('unraid.share')}
              </th>
              <th scope="col" className={styles.dropM}>
                {t('unraid.storedOn')}
              </th>
              <th scope="col" className={styles.dropS}>
                SMB
              </th>
              <th scope="col" className={styles.dropL}>
                NFS
              </th>
              <th scope="col" className={wu.wuRight}>
                {liveT('srv.free2')}
              </th>
            </tr>
          </thead>
          <tbody>
            {shares.map((s) => (
              <tr key={s.name}>
                <td className={styles.cellMain}>
                  <span className={wu.wuShare}>
                    <span className={styles.mono}>{s.name}</span>
                    {s.encrypted ? (
                      <span
                        className={wu.wuLock}
                        role="img"
                        aria-label={liveT('srv.encrypted')}
                        title={liveT('srv.encrypted')}
                      >
                        <Icon icon={Lock} size={12} />
                      </span>
                    ) : null}
                  </span>
                  {s.comment ? <div className={wu.wuSub}>{s.comment}</div> : null}
                </td>
                <td className={cx(styles.mono, styles.dropM)}>{shareWhere(s, currentLocale())}</td>
                <td className={cx(s.smb ? undefined : styles.muted, styles.dropS)}>
                  {shareSmbWords(s.smb, currentLocale())}
                </td>
                <td className={cx(s.nfs ? undefined : styles.muted, styles.dropL)}>
                  {s.nfs ? liveT('srv.shared') : liveT('srv.notShared')}
                </td>
                <td className={cx(styles.num, wu.wuRight)}>{unraidSize(s.freeBytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Empty>
          {u ? t('unraid.noShares', { server: serverId }) : t('unraid.noSharesWord', { server: serverId })}
        </Empty>
      )}
      <p className={styles.cardNote}>
        {t('unraid.changeShares')}
        {url ? (
          <>
            {' '}
            <a className={cx(styles.cardLink, wu.wuInline)} href={url} target="_blank" rel="noreferrer">
              {t('unraid.openIt')}
            </a>
          </>
        ) : null}
      </p>
    </Card>
  );
}
