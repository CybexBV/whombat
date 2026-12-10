/**
 * Voice assistants on a Home box (Home API 2.8), on the web: Settings' card (the owner switches the Home box's Matter
 * bridge on or off and opens pairing, which shows the code and its QR code while it is open; admins see how many
 * assistants are paired and what is shared) and a device page's own switch (owners and admins).
 */

import type { DeviceKind } from '@whombat/client/home-box';
import { formatHomeKind, type HomeViewOptions } from '@whombat/client/home-box';
import {
  deviceVoiceOn,
  formatMatterManualCode,
  homeAppErrorText,
  homeDeviceSetupWords,
  homePowers,
  homeVoiceSpoken,
  voicePairingOpen,
  voicePairingText,
  voiceSummary,
} from '@whombat/client/home-box-app';
import { useHomeDeviceChanges, useHomeVoice, useHomeVoiceSet } from '@whombat/client/home-box-app/react';
import { Mic } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { QrCode } from '../../components/QrCode';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import hb from '../homeBox/HomeBox.module.css';
import type { HomeBoxHere } from './context';
import v from './HomeVoice.module.css';

/** Whether the voice parts show: a Home box at 2.8, open, to someone who sets the home up. */
export function homeVoiceShown(here: HomeBoxHere | null): here is HomeBoxHere {
  return (
    !!here &&
    here.state.phase === 'open' &&
    homeVoiceSpoken(here.state.api) &&
    homePowers(here.role ?? 'member').setUp
  );
}

/** The time now, a second at a time while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/** Settings' Voice assistants card. */
export function HomeVoiceCard({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const w = homeDeviceSetupWords(o.locale).voice;
  const toast = useToast();
  const titleId = useId();
  const labelId = useId();
  const owner = homePowers(here.role ?? 'member').decide;
  const voice = useHomeVoice(here.app);
  const set = useHomeVoiceSet(here.app);
  const [hidden, setHidden] = useState(false);
  const state = voice.data;
  const now = useNow(!!state?.pairing);
  const pairing = state && voicePairingOpen(state.pairing, now) && !hidden ? state.pairing : null;
  const kinds = (state?.exposedKinds ?? []).map((k) =>
    formatHomeKind(k as DeviceKind, o.locale).toLowerCase(),
  );
  const summary = state ? voiceSummary(state, kinds, o.locale) : null;
  const fail = (err: unknown) => toast.show(homeAppErrorText(err, { locale: o.locale }));

  return (
    <section className={hb.card} aria-labelledby={titleId} data-home-voice="">
      <div className={hb.head}>
        <span className={hb.tile} aria-hidden="true">
          <Icon icon={Mic} size={18} />
        </span>
        <span className={hb.headText}>
          <h2 id={titleId} className={hb.headTitle}>
            {w.title}
          </h2>
          <small className={hb.headMeta}>{w.lead}</small>
        </span>
      </div>
      <dl className={hb.rows}>
        <div className={cx(hb.row, hb.switchRow)} data-home-voice-row="switch">
          <dt id={labelId} className={hb.rowLabel}>
            {w.switch}
          </dt>
          <dd className={hb.rowText} aria-live="polite">
            {voice.error ? (
              homeAppErrorText(voice.error, { locale: o.locale })
            ) : state?.on && summary ? (
              <>
                <b className={hb.rowLead}>{summary.assistants}</b> · {summary.devices}
                <small className={hb.rowSmall}>{summary.shared}</small>
              </>
            ) : state ? (
              <>
                {w.off}
                {summary ? <small className={hb.rowSmall}>{summary.shared}</small> : null}
              </>
            ) : null}
            {!owner ? <small className={hb.rowSmall}>{w.onlyOwner}</small> : null}
          </dd>
          <Toggle
            checked={state?.on ?? false}
            disabled={!owner || !state || set.isPending}
            aria-labelledby={labelId}
            onCheckedChange={(on) => set.mutate({ on }, { onError: fail })}
            data-home-voice-switch=""
          />
        </div>
        {owner && state?.on ? (
          <div className={hb.row} data-home-voice-row="pair">
            <dt className={hb.rowLabel}>{pairing ? w.pairingTitle : ''}</dt>
            <dd className={hb.rowText}>
              {pairing ? (
                <div className={v.pairing} data-home-voice-pairing="">
                  <QrCode value={pairing.qrPayload} size={148} label={w.qrLabel} className={v.qr} />
                  <div className={v.pairingText}>
                    <p>{voicePairingText(pairing, o.locale, o.timeZone)}</p>
                    <code className={v.code}>{formatMatterManualCode(pairing.manualCode)}</code>
                    <Button variant="secondary" size="sm" onClick={() => setHidden(true)}>
                      {w.closePairing}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={set.isPending}
                  onClick={() => {
                    setHidden(false);
                    set.mutate({ on: true, openPairing: true }, { onError: fail });
                  }}
                  data-home-voice-add=""
                >
                  {w.add}
                </Button>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}

/** A device page's own Voice assistants switch: shared with them or not, as the Home box keeps it. */
export function DeviceVoiceCard({
  here,
  device,
  o,
}: {
  here: HomeBoxHere;
  device: { id: string; kind: DeviceKind; voice?: boolean | undefined };
  o: HomeViewOptions;
}) {
  const w = homeDeviceSetupWords(o.locale).voice;
  const toast = useToast();
  const labelId = useId();
  const voice = useHomeVoice(here.app);
  const update = useHomeDeviceChanges(here.app).update;
  const on = deviceVoiceOn(device);
  const bridgeOff = voice.data ? !voice.data.on : false;
  return (
    <section className={hb.card} data-home-device-voice="">
      <dl className={hb.rows}>
        <div className={cx(hb.row, hb.switchRow, v.firstRow)}>
          <dt id={labelId} className={hb.rowLabel}>
            {w.device}
          </dt>
          <dd className={hb.rowText} aria-live="polite">
            {on ? w.deviceOn : w.deviceOff}
            {bridgeOff ? <small className={hb.rowSmall}>{w.bridgeOff}</small> : null}
          </dd>
          <Toggle
            checked={on}
            disabled={update.isPending}
            aria-labelledby={labelId}
            onCheckedChange={(next) =>
              update.mutate(
                { device: device.id, voice: next },
                { onError: (err) => toast.show(homeAppErrorText(err, { locale: o.locale })) },
              )
            }
            data-home-device-voice-switch=""
          />
        </div>
      </dl>
    </section>
  );
}
