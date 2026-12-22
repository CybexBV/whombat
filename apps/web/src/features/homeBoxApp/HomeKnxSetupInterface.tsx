/** The KNX/IP interface of the home: what it does now, those found on the network, and an address by hand. */
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeDiscoveryWords,
  type KnxSetupStatus,
  type KnxSetupWords,
} from '@whombat/client/home-box-app';
import type { KnxSetup } from '@whombat/client/home-box-app/react';
import { Check, Radar, RefreshCw } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import { HomeBrandMark } from '../homeBox/HomeBrandMark';
import { Button, Card } from '../homeBox/householdParts';
import s from './HomeKnxSetup.module.css';

/** What both KNX screens know of the interface. */
type InterfaceForm = Pick<
  KnxSetup,
  | 'busy'
  | 'canMap'
  | 'found'
  | 'lastScanAt'
  | 'address'
  | 'refresh'
  | 'scan'
  | 'setAddress'
  | 'previewInterface'
> & { draft: unknown; notice: string | null };

export function KnxInterfaceCard({
  k,
  w,
  status,
  discovery,
}: {
  discovery?: string | null | undefined;
  k: InterfaceForm;
  w: KnxSetupWords;
  status: Pick<KnxSetupStatus, 'interface' | 'tunnel'>;
}) {
  const { tag } = useWebI18n();
  const addressId = useId();
  const active = (address: string) => address === status.interface && status.tunnel !== 'off';
  return (
    <Card
      title={w.interface}
      level={3}
      extra={
        <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refresh()}>
          {w.refresh}
        </Button>
      }
    >
      <div className={s.summary}>
        <HomeBrandMark maker="knx" kind="interface" tile />
        <div>
          {status.interface && <div className={s.mono}>{status.interface}</div>}
          <strong className={k.canMap ? s.connected : undefined}>{w.tunnel[status.tunnel]}</strong>
        </div>
      </div>
      <p className={s.hint}>{w.interfaceHint}</p>
      {!k.draft && (
        <>
          <div className={s.bar}>
            <div>
              {!!k.found.length && <h4 className={s.label}>{w.found}</h4>}
              {k.lastScanAt && (
                <time dateTime={k.lastScanAt} className={s.hint}>
                  {fillWords(homeDiscoveryWords(tag).lastScan, {
                    when: homeSince(k.lastScanAt, { locale: tag }),
                  })}
                </time>
              )}
            </div>
            <Button icon={Radar} disabled={!!k.busy} onClick={() => void k.scan()}>
              {w.scan}
            </Button>
          </div>
          {k.found.map((item) => (
            <div
              className={cx(s.bar, s.gateway)}
              key={item.id}
              aria-current={item.id === discovery || undefined}
            >
              <div>
                <strong>{item.name}</strong>
                <div className={s.hint}>
                  <span className={s.mono}>{item.address}</span>
                  {item.model && ` · ${item.model}`}
                </div>
              </div>
              <Button
                icon={item.id === discovery ? Check : undefined}
                label={`${w.reviewInterface} · ${item.name} · ${item.address}`}
                disabled={!!k.busy || active(item.address)}
                onClick={() => void k.previewInterface(item.id)}
              >
                {w.reviewInterface}
              </Button>
            </div>
          ))}
          <div className={s.manual}>
            <label className={s.field} htmlFor={addressId}>
              {w.address}
              <Input
                id={addressId}
                value={k.address}
                autoComplete="off"
                spellCheck={false}
                disabled={!!k.busy}
                onChange={(event) => k.setAddress(event.currentTarget.value)}
                invalid={k.notice === 'invalid_address'}
              />
            </label>
            <Button
              disabled={!!k.busy || !k.address.trim() || active(k.address.trim())}
              onClick={() => void k.previewInterface()}
            >
              {w.reviewInterface}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
