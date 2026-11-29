/**
 * A libvirt VM's Options (Whombat incus-unraid.md IU-13; AP-1652): its name (renamed while it's stopped), title, whether
 * it starts with the server, what happens when it switches itself off, restarts or crashes, and its notes — each
 * through the Proxmox review, reusing the Proxmox Options dialogs (`TextKeyDialog`, `SelectKeyDialog`).
 */
import { isRestricted, LIBVIRT_LATER, powerEventWords, rowValue } from '@whombat/client/hosts';
import { type ReactNode, useState } from 'react';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT } from '../../../i18n/live';
import { useWebI18n } from '../../../i18n/provider';
import { EditBtn, Row } from '../guest/editParts';
import { SelectKeyDialog } from '../guest/hardwareDialogs';
import { TextKeyDialog } from '../guest/OptionsTab';
import { Card } from '../parts';
import styles from '../Things.module.css';
import type { LibvirtTabProps } from './LibvirtHardwareTab';

interface Spec {
  key: string;
  title: string;
  show: (v: string | undefined) => string;
  rich?: (v: string | undefined) => ReactNode;
  dialog: ReactNode;
  muted?: boolean;
  mono?: boolean;
  /** Its own words for the action (Rename…). */
  text?: string;
}

export function LibvirtOptionsTab({
  ctx,
  lockPlace,
  readOnly,
  onRename,
}: LibvirtTabProps & { onRename: () => void }) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState<string | null>(null);
  const cfg = ctx.config;
  const v = cfg.values;
  const name = ctx.guest.name;
  const close = () => setOpen(null);
  const p = { ctx, onClose: close };
  const event = (key: string, title: string, fallback: string, hint: string): Spec => ({
    key,
    title,
    show: (x) => powerEventWords(x, fallback),
    dialog: (
      <SelectKeyDialog
        {...p}
        k={key}
        title={`${title} (${name})`}
        label={liveT('srv.then')}
        options={HOST_OPTIONS.powerEventActions}
        read={(x) => x ?? fallback}
        write={(x) => x}
        hint={() => hint}
      />
    ),
  });
  const rows: Spec[] = [
    {
      key: 'name',
      title: liveT('srv.name'),
      show: (x) => x ?? name,
      mono: true,
      text: liveT('srv.rename2'),
      dialog: null,
    },
    {
      key: 'title',
      title: liveT('srv.title'),
      show: (x) => x || liveT('srv.none'),
      muted: !v.title,
      dialog: (
        <TextKeyDialog
          {...p}
          k="title"
          label={liveT('srv.title')}
          hint={liveT('srv.aShortLineVirtManagerAnd')}
        />
      ),
    },
    {
      key: 'autostart',
      title: t('options.startWithServer'),
      show: (x) => (x === '1' ? t('lv.yes') : t('lv.no')),
      dialog: (
        <SelectKeyDialog
          {...p}
          k="autostart"
          title={liveT('srv.startNameWithTheServer2', { name })}
          label={t('lv.startsWithServer')}
          options={[
            { value: '0', label: liveT('srv.no') },
            { value: '1', label: liveT('srv.yes') },
          ]}
          read={(x) => x ?? '0'}
          write={(x) => x}
        />
      ),
    },
    event(
      'on_poweroff',
      liveT('srv.whenItSwitchesItselfOff'),
      'destroy',
      liveT('srv.whatLibvirtDoesWhenTheSystem'),
    ),
    event('on_reboot', liveT('srv.whenItRestarts'), 'restart', liveT('srv.whatLibvirtDoesWhenTheSystem2')),
    event('on_crash', liveT('srv.whenItCrashes'), 'destroy', liveT('srv.whatLibvirtDoesWhenTheVM')),
    {
      key: 'description',
      title: liveT('srv.notes'),
      show: (x) => (x ? (x.length > 60 ? `${x.slice(0, 60)}…` : x) : liveT('srv.none')),
      rich: (x) =>
        x ? <span style={{ fontWeight: 400, whiteSpace: 'pre-wrap' }}>{x}</span> : liveT('srv.none'),
      muted: !v.description,
      dialog: (
        <TextKeyDialog
          {...p}
          k="description"
          label={liveT('srv.notes')}
          multiline
          hint={liveT('srv.plainTextVirtManagerAndUnraid')}
        />
      ),
    },
  ];
  const shown = open ? rows.find((r) => r.key === open) : undefined;
  return (
    <>
      <Card title={liveT('srv.options')}>
        <div className={styles.rows}>
          {rows.map((r) => {
            const rv = rowValue(cfg, r.key);
            return (
              <Row
                key={r.key}
                title={r.title}
                value={r.rich ? r.rich(v[r.key]) : r.show(v[r.key])}
                mono={r.mono}
                muted={r.muted}
                next={rv.next === undefined ? undefined : r.show(rv.removed ? undefined : rv.next)}
                later={LIBVIRT_LATER}
                locked={isRestricted(cfg, r.key) ? lockPlace : undefined}
                action={
                  readOnly ? undefined : (
                    <EditBtn
                      label={r.title.toLowerCase()}
                      text={r.text}
                      onClick={() => (r.key === 'name' ? onRename() : setOpen(r.key))}
                    />
                  )
                }
              />
            );
          })}
        </div>
      </Card>
      {shown?.dialog ?? null}
    </>
  );
}
