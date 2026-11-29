/**
 * A guest's Cloud-Init (ported from Rackoon's `CloudInitTab`): the user, its password (set twice, never shown, and
 * removable), SSH keys (one per line, kept URL-encoded as Proxmox does), the DNS domain and servers, package upgrades
 * at the first start, and each network device's IPv4 and IPv6 addresses, each checked and sent through the review.
 */
import {
  currentValue,
  decodeSshKeys,
  encodeSshKeys,
  formatIpConfig,
  type IpConfig,
  ipConfigWords,
  ipErrors,
  isOn,
  keysOf,
  MASK,
  NET_RE,
  parseIpConfig,
  rowValue,
  sshKeyLabel,
  sshKeyLines,
  sshKeysError,
} from '@whombat/client/hosts';
import { useState } from 'react';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Field, TextField } from '../manage/fields';
import { Card } from '../parts';
import styles from '../Things.module.css';
import { type EditCtx, EditDialog } from './EditDialog';
import { EditBtn, KeyErrors, platformName, Row } from './editParts';
import { DnsDialog, IpFields, RemoveDialog } from './hardwareDialogs';
import { FlagDialog, TextKeyDialog } from './OptionsTab';

export function CloudInitTab({ ctx }: { ctx: EditCtx }) {
  const { t, tp } = useWebI18n();
  const [open, setOpen] = useState<string | null>(null);
  const cfg = ctx.config;
  const v = cfg.values;
  const name = ctx.guest.name;
  const lock = (k: string) => (cfg.restricted?.includes(k) ? platformName(cfg) : undefined);
  const next = (k: string, fmt: (x: string | undefined) => string) => {
    const r = rowValue(cfg, k);
    return r.next === undefined ? undefined : fmt(r.removed ? undefined : r.next);
  };
  const keys = sshKeyLines(decodeSshKeys(v.sshkeys));
  const keysText = (x: string | undefined) => {
    const n = sshKeyLines(decodeSshKeys(x)).length;
    return n ? tp('guest.keyCount', n) : t('guest.none');
  };
  const nets = keysOf(cfg, NET_RE);
  const close = () => setOpen(null);
  const p = { ctx, onClose: close };
  return (
    <>
      <Card title={liveT('srv.cloudInit')} meta={t('guest.cloudInitMeta')}>
        <div className={styles.rows}>
          <Row
            title={t('guest.user')}
            value={v.ciuser ?? t('guest.imageDefault')}
            mono={!!v.ciuser}
            muted={!v.ciuser}
            next={next('ciuser', (x) => x ?? t('guest.imageDefaultLower'))}
            locked={lock('ciuser')}
            action={<EditBtn label={t('guest.userLower')} onClick={() => setOpen('ciuser')} />}
          />
          <Row
            title={t('guest.password')}
            value={v.cipassword ? t('guest.set') : t('guest.none')}
            muted={!v.cipassword}
            next={next('cipassword', (x) => (x ? t('guest.aNewOne') : t('guest.noneLower')))}
            locked={lock('cipassword')}
            action={
              <>
                <EditBtn
                  label={t('guest.passwordLower')}
                  text={v.cipassword ? t('guest.change') : t('guest.set')}
                  onClick={() => setOpen('cipassword')}
                />
                {v.cipassword ? (
                  <EditBtn
                    label={t('guest.passwordLower')}
                    text={t('guest.remove')}
                    serious
                    onClick={() => setOpen('removePassword')}
                  />
                ) : null}
              </>
            }
          />
          <Row
            title={t('guest.sshKeys')}
            value={keysText(v.sshkeys)}
            muted={!keys.length}
            sub={keys.map(sshKeyLabel).join(', ') || undefined}
            next={next('sshkeys', keysText)}
            locked={lock('sshkeys')}
            action={<EditBtn label={t('guest.sshKeys')} onClick={() => setOpen('sshkeys')} />}
          />
          <Row
            title={t('guest.dnsDomain')}
            value={v.searchdomain ?? t('guest.theServers')}
            mono={!!v.searchdomain}
            muted={!v.searchdomain}
            next={next('searchdomain', (x) => x ?? t('guest.theServersLower'))}
            locked={lock('searchdomain')}
            action={<EditBtn label={t('guest.dnsDomain')} onClick={() => setOpen('dns')} />}
          />
          <Row
            title={t('guest.dnsServers')}
            value={v.nameserver ?? t('guest.theServers')}
            mono={!!v.nameserver}
            muted={!v.nameserver}
            next={next('nameserver', (x) => x ?? t('guest.theServersLower'))}
            locked={lock('nameserver')}
            action={<EditBtn label={t('guest.dnsServers')} onClick={() => setOpen('dns')} />}
          />
          <Row
            title={t('guest.upgradePackages')}
            value={isOn(v.ciupgrade, true) ? t('guest.yesFirstStart') : t('guest.no')}
            next={next('ciupgrade', (x) => (isOn(x, true) ? t('guest.yesLower') : t('guest.noLower')))}
            locked={lock('ciupgrade')}
            action={<EditBtn label={t('guest.packageUpgradesLower')} onClick={() => setOpen('ciupgrade')} />}
          />
          {nets.map((n) => {
            const k = `ipconfig${n.slice(3)}`;
            return (
              <Row
                key={k}
                title={t('guest.addressesOf', { device: n })}
                value={ipConfigWords(v[k], currentLocale())}
                mono={!!v[k] && parseIpConfig(v[k]).v4 === 'static'}
                muted={!v[k]}
                next={next(k, (x) => ipConfigWords(x, currentLocale()))}
                locked={lock(k)}
                action={
                  <EditBtn label={t('guest.addressesOfLower', { device: n })} onClick={() => setOpen(k)} />
                }
              />
            );
          })}
        </div>
      </Card>
      {open === 'ciuser' ? (
        <TextKeyDialog
          {...p}
          k="ciuser"
          label={t('guest.user')}
          mono
          hint={t('guest.userHint')}
          check={(s) => (/^[a-z_][a-z0-9_-]*\$?$/i.test(s) ? null : t('guest.userCheck'))}
        />
      ) : null}
      {open === 'cipassword' ? <PasswordDialog {...p} /> : null}
      {open === 'removePassword' ? (
        <RemoveDialog
          {...p}
          k="cipassword"
          title={t('guest.removePasswordTitle', { name })}
          description={t('guest.removePasswordBody')}
        />
      ) : null}
      {open === 'sshkeys' ? <SshKeysDialog {...p} /> : null}
      {open === 'dns' ? <DnsDialog {...p} /> : null}
      {open === 'ciupgrade' ? (
        <FlagDialog
          {...p}
          k="ciupgrade"
          title={t('guest.packageUpgradesTitle', { name })}
          label={t('guest.upgradeAtFirstStart')}
          defaultOn
        />
      ) : null}
      {open?.startsWith('ipconfig') ? <IpDialog {...p} k={open} /> : null}
    </>
  );
}

/** A new password, typed twice (Proxmox only says whether one is set). */
function PasswordDialog({ ctx, onClose }: { ctx: EditCtx; onClose: () => void }) {
  const { t } = useWebI18n();
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const mismatch = again && pw !== again ? t('guest.passwordsDiffer') : null;
  return (
    <EditDialog
      ctx={ctx}
      title={
        currentValue(ctx.config, 'cipassword')
          ? t('guest.newPasswordFor', { name: ctx.guest.name })
          : t('guest.aPasswordFor', { name: ctx.guest.name })
      }
      description={t('guest.passwordBody')}
      draft={!pw || pw !== again || pw === MASK ? null : { set: { cipassword: pw } }}
      onClose={onClose}
    >
      {(errors) => (
        <>
          <TextField
            label={t('guest.newPassword')}
            type="password"
            autoComplete="new-password"
            value={pw}
            autoFocus
            error={errors.cipassword}
            onChange={(e) => setPw(e.target.value)}
          />
          <TextField
            label={t('guest.sameAgain')}
            type="password"
            autoComplete="new-password"
            value={again}
            error={mismatch}
            onChange={(e) => setAgain(e.target.value)}
          />
        </>
      )}
    </EditDialog>
  );
}

/** OpenSSH public keys, one per line; stored URL-encoded like Proxmox's own dialog. */
function SshKeysDialog({ ctx, onClose }: { ctx: EditCtx; onClose: () => void }) {
  const { t, tp } = useWebI18n();
  const initial = decodeSshKeys(currentValue(ctx.config, 'sshkeys'));
  const [text, setText] = useState(initial);
  const lines = sshKeyLines(text);
  const error = sshKeysError(text, currentLocale());
  const same = text.trim() === initial.trim();
  return (
    <EditDialog
      ctx={ctx}
      title={t('guest.sshKeysOf', { name: ctx.guest.name })}
      draft={
        error
          ? null
          : same
            ? {}
            : text.trim()
              ? { set: { sshkeys: encodeSshKeys(`${text.trim()}\n`) } }
              : { delete: ['sshkeys'] }
      }
      onClose={onClose}
      wide
    >
      {(errors) => (
        <Field
          label={t('guest.publicKeys')}
          hint={t('guest.onePerLine', { keys: tp('guest.keyCount', lines.length) })}
          error={error ?? errors.sshkeys}
        >
          {(f) => (
            <textarea
              className={styles.input}
              rows={7}
              value={text}
              spellCheck={false}
              autoComplete="off"
              placeholder="ssh-ed25519 AAAA… you@laptop"
              onChange={(e) => setText(e.target.value)}
              {...f}
            />
          )}
        </Field>
      )}
    </EditDialog>
  );
}

function IpDialog({ ctx, k, onClose }: { ctx: EditCtx; k: string; onClose: () => void }) {
  const { t } = useWebI18n();
  const prev = currentValue(ctx.config, k) ?? '';
  const [initial] = useState(() => parseIpConfig(prev));
  const [c, setC] = useState<IpConfig>(initial);
  const e = ipErrors(c, currentLocale());
  const changed = JSON.stringify(c) !== JSON.stringify(initial);
  const value = formatIpConfig(c, prev);
  return (
    <EditDialog
      ctx={ctx}
      title={t('guest.addressesOfGuest', { name: ctx.guest.name, device: `net${k.slice(8)}` })}
      draft={
        Object.values(e).some(Boolean)
          ? null
          : !changed
            ? {}
            : value
              ? { set: { [k]: value } }
              : { delete: [k] }
      }
      onClose={onClose}
      wide
    >
      {(errors) => (
        <>
          <IpFields c={c} set={setC} />
          <KeyErrors errors={errors} keys={[k]} />
        </>
      )}
    </EditDialog>
  );
}
