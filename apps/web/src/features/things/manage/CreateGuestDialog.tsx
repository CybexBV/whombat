/**
 * A new guest (ported from Rackoon's `features/manage/CreateGuestDialog.tsx`; Whombat proxmox.md PX-01): a Proxmox VM
 * or container, or an Incus instance, in one dialog with sections — General, OS (or the template), Disk, CPU, Memory,
 * Network, DNS and a collapsed Advanced — and Proxmox's wizard defaults. Picking a Windows OS sets UEFI with an EFI
 * disk, q35 and a TPM. The keys it sets are `@whombat/client/hosts`' `vmCreateParams`, `ctCreateParams` and
 * `incusCreateParams`; the create runs as a task on the server.
 */
import {
  CT_ERROR_FIELDS,
  type CtCreateForm,
  createFieldErrors,
  ctCreateParams,
  ctDefaults,
  ctErrors,
  type FormErrors,
  formatBytesBinary,
  gibHint,
  hasErrors,
  isWindows,
  preferredIso,
  storagesFor,
  VM_ERROR_FIELDS,
  type VmCreateForm,
  vmCreateParams,
  vmDefaults,
  vmErrors,
  volumeChoices,
  withBios,
  withOsType,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostChoices } from '@whombat/core/domain';
import { type ReactNode, useState } from 'react';
import { Modal, ModalTitle } from '../../../components/Modal';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { HOST_OPTIONS } from '../../../i18n/clientWords';
import { liveT } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import wc from '../HostFleet.module.css';
import { ErrorLine, Skeleton } from '../parts';
import styles from '../Things.module.css';
import {
  Advanced,
  Check,
  FormDialog,
  Section,
  SelectField,
  type SelectOption,
  TextAreaField,
  TextField,
} from './fields';
import { StorageContentDialog } from './StorageContentDialog';
import { useManage } from './useManage';

export type CreateKind = 'vm' | 'container' | 'incus';

const TITLE = {
  vm: 'lv.newVirtualMachine',
  container: 'create.newContainer',
  incus: 'incus.newInstance',
} as const satisfies Record<CreateKind, string>;

interface Props {
  burrow: string;
  serverId: string;
  kind: CreateKind;
  onClose: () => void;
}

export function CreateGuestDialog({ burrow, serverId, kind, onClose }: Props) {
  const { t } = useWebI18n();
  const platform = kind === 'incus' ? 'incus' : 'pve';
  const read = useHostManageRead({ params: { burrow, serverId }, query: { op: 'choices', platform } });
  const choices = read.data?.op === 'choices' ? read.data.choices : undefined;
  if (!choices)
    return (
      <Modal open onOpenChange={(o) => !o && onClose()} width="lg">
        <ModalTitle className={styles.dialogTitle}>{t(TITLE[kind])}</ModalTitle>
        {read.error ? (
          <ErrorLine error={read.error} onRetry={() => void read.refetch()} />
        ) : (
          <Skeleton height={320} />
        )}
      </Modal>
    );
  const props = { burrow, serverId, choices, onClose };
  // An Incus instance has a dialog of its own (`incus/IncusCreateDialog.tsx`, AP-1579); CreateMenu opens it.
  return kind === 'vm' ? <VmCreate {...props} /> : <CtCreate {...props} />;
}

interface FormProps {
  burrow: string;
  serverId: string;
  choices: HostChoices;
  onClose: () => void;
}

/** A form's state with its errors (a field's error clears when it changes). */
function useForm<F extends object>(initial: () => F) {
  const [f, setF] = useState<F>(initial);
  const [errors, setErrors] = useState<FormErrors<F>>({});
  const set = <K extends keyof F>(k: K, v: F[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };
  return { f, setF, errors, setErrors, set };
}

/** Sends the create; field errors from the platform go back to their fields, the rest is said under the form. */
function useCreate<F>(burrow: string, serverId: string, map: Record<string, keyof F>, onDone: () => void) {
  const { send, busy } = useManage(burrow, serverId);
  const [error, setError] = useState<string | null>(null);
  const create = async (
    params: { name: string } & Record<string, unknown>,
    setErrors: (e: FormErrors<F>) => void,
  ) => {
    setError(null);
    const out = await send({ op: 'guest.create', params, name: params.name });
    if (out.ok) return onDone();
    const mapped = createFieldErrors<F>(out.fields, map);
    setErrors(mapped);
    setError(Object.keys(mapped).length ? liveT('create.fieldsNeedLook') : out.message);
  };
  return { create, busy, error };
}

const storageOptions = (list: HostChoices['storages'], none: string): SelectOption[] =>
  list.length
    ? list.map((s) => ({
        value: s.id,
        label:
          s.availBytes != null
            ? liveT('create.storageFree', { id: s.id, size: formatBytesBinary(s.availBytes) })
            : s.id,
      }))
    : [{ value: '', label: none }];

const bridgeOptions = (c: HostChoices): SelectOption[] =>
  c.bridges.length
    ? c.bridges.map((b) => ({ value: b, label: b }))
    : [{ value: '', label: liveT('lv.noneFound') }];

/** Fields side by side; `cols` keeps a lone field from taking the whole width. */
function Row({ children, cols }: { children: ReactNode; cols?: number }) {
  return (
    <div
      className={styles.formRow}
      style={cols ? { gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` } : undefined}
    >
      {children}
    </div>
  );
}

function Checks({ children }: { children: ReactNode }) {
  return <div className={wc.wcChecks}>{children}</div>;
}

/* Proxmox VM ------------------------------------------------------------------------------------------- */

function VmCreate({ burrow, serverId, choices, onClose }: FormProps) {
  const { t } = useWebI18n();
  const { f, setF, errors, setErrors, set } = useForm<VmCreateForm>(() => vmDefaults(choices));
  const { create, busy, error } = useCreate<VmCreateForm>(burrow, serverId, VM_ERROR_FIELDS, onClose);
  const disks = storagesFor(choices, 'images');
  const isos = volumeChoices(choices.isos);
  const cpus = [...new Set([f.cpu, ...(choices.cpuTypes ?? [])])];
  const submit = () => {
    const errs = vmErrors(f, currentLocale());
    setErrors(errs);
    if (!hasErrors(errs)) void create(vmCreateParams(f), setErrors);
  };
  return (
    <FormDialog
      title={t(TITLE.vm)}
      description={t('create.madeOn', { server: serverId })}
      action={busy ? t('lv.creating') : t('lv.createVm')}
      busy={busy}
      error={error}
      onSubmit={submit}
      onClose={onClose}
      width="lg"
    >
      <Section title={t('create.general')}>
        <Row>
          <TextField
            label={t('create.name')}
            mono
            value={f.name}
            autoFocus
            placeholder="web-03"
            error={errors.name}
            onChange={(e) => set('name', e.target.value)}
          />
          <TextField
            label={t('create.vmId')}
            mono
            inputMode="numeric"
            value={f.vmid}
            placeholder={t('create.nextFree')}
            error={errors.vmid}
            onChange={(e) => set('vmid', e.target.value)}
          />
        </Row>
      </Section>
      <Section title="OS">
        <Row>
          <SelectField
            label={t('create.guestOs')}
            value={f.ostype}
            options={HOST_OPTIONS.createOsTypes.map((o) => ({ value: o.value, label: o.label }))}
            hint={isWindows(f.ostype) ? t('create.windowsHint') : undefined}
            onChange={(e) => {
              const ostype = e.target.value;
              setF((x) => ({ ...withOsType(x, ostype), iso: preferredIso(isos, ostype, x.iso) }));
            }}
          />
          <SelectField
            label={t('create.installFrom')}
            value={f.iso}
            error={errors.iso}
            options={[
              { value: '', label: t('lv.noIso') },
              ...isos.map((i) => ({ value: i.volume, label: i.name, group: i.storage })),
            ]}
            hint={isos.length ? undefined : t('create.noIsos')}
            onChange={(e) => set('iso', e.target.value)}
          />
        </Row>
      </Section>
      <Section title={t('create.disk')}>
        <Row>
          <SelectField
            label={t('create.storage')}
            value={f.storage}
            error={errors.storage}
            options={storageOptions(disks, t('create.noVmStorage'))}
            onChange={(e) => set('storage', e.target.value)}
          />
          <TextField
            label={t('create.sizeGib')}
            inputMode="numeric"
            value={f.diskGb}
            error={errors.diskGb}
            hint={t('create.diskHint')}
            onChange={(e) => set('diskGb', e.target.value)}
          />
        </Row>
      </Section>
      <Section title="CPU">
        <Row>
          <TextField
            label={liveT('srv.cores')}
            inputMode="numeric"
            value={f.cores}
            error={errors.cores}
            onChange={(e) => set('cores', e.target.value)}
          />
          <TextField
            label={liveT('srv.sockets')}
            inputMode="numeric"
            value={f.sockets}
            error={errors.sockets}
            onChange={(e) => set('sockets', e.target.value)}
          />
          <SelectField
            label={liveT('srv.type')}
            value={f.cpu}
            error={errors.cpu}
            options={cpus.map((c) => ({ value: c, label: c }))}
            onChange={(e) => set('cpu', e.target.value)}
          />
        </Row>
      </Section>
      <Section title={t('create.memory')}>
        <Row cols={2}>
          <TextField
            label={t('create.memoryMib')}
            inputMode="numeric"
            value={f.memoryMb}
            error={errors.memoryMb}
            hint={gibHint(f.memoryMb)}
            onChange={(e) => set('memoryMb', e.target.value)}
          />
        </Row>
      </Section>
      <Section title={t('create.network')}>
        <Row>
          <SelectField
            label={t('lv.bridge')}
            value={f.bridge}
            error={errors.bridge}
            options={bridgeOptions(choices)}
            onChange={(e) => set('bridge', e.target.value)}
          />
          <TextField
            label="VLAN"
            inputMode="numeric"
            value={f.vlan}
            placeholder={t('create.none')}
            error={errors.vlan}
            onChange={(e) => set('vlan', e.target.value)}
          />
          <SelectField
            label={liveT('srv.model')}
            value={f.model}
            options={HOST_OPTIONS.createNicModels}
            onChange={(e) => set('model', e.target.value)}
          />
        </Row>
        <Check label={t('create.nicFirewall')} checked={f.firewall} onChange={(v) => set('firewall', v)} />
      </Section>
      <Advanced>
        <Row>
          <SelectField
            label="BIOS"
            value={f.bios}
            options={[
              { value: 'seabios', label: 'SeaBIOS' },
              { value: 'ovmf', label: 'UEFI (OVMF)' },
            ]}
            hint={
              f.bios === 'ovmf'
                ? liveT('srv.addsAnEFIDiskOnValue', { value: f.storage || liveT('srv.theStorage') })
                : undefined
            }
            onChange={(e) => setF((x) => withBios(x, e.target.value as VmCreateForm['bios']))}
          />
          <SelectField
            label={liveT('srv.machine')}
            value={f.machine}
            options={[
              { value: 'i440fx', label: t('create.defaultMachine') },
              { value: 'q35', label: 'q35' },
            ]}
            onChange={(e) => set('machine', e.target.value as VmCreateForm['machine'])}
          />
        </Row>
        <Checks>
          <Check label="TPM 2.0" hint={t('create.tpmHint')} checked={f.tpm} onChange={(v) => set('tpm', v)} />
          <Check
            label={t('create.qemuAgent')}
            hint={t('create.qemuAgentHint')}
            checked={f.agent}
            onChange={(v) => set('agent', v)}
          />
          <Check label={t('create.startWithServer')} checked={f.onboot} onChange={(v) => set('onboot', v)} />
          <Check label={t('create.startOnceMade')} checked={f.start} onChange={(v) => set('start', v)} />
        </Checks>
      </Advanced>
    </FormDialog>
  );
}

/* Proxmox container ------------------------------------------------------------------------------------ */

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div className={wc.wcChoice}>
      <span aria-hidden="true">{label}</span>
      <SegmentedControl options={options} value={value} onChange={onChange} label={label} variant="soft" />
    </div>
  );
}

function CtCreate({ burrow, serverId, choices, onClose }: FormProps) {
  const { t } = useWebI18n();
  const { f, errors, setErrors, set } = useForm<CtCreateForm>(() => ctDefaults(choices));
  const { create, busy, error } = useCreate<CtCreateForm>(burrow, serverId, CT_ERROR_FIELDS, onClose);
  const [getTemplates, setGetTemplates] = useState(false);
  const disks = storagesFor(choices, 'rootdir');
  const tplStorage = storagesFor(choices, 'vztmpl')[0];
  const templates = volumeChoices(choices.ctTemplates);
  // A template downloaded meanwhile shows when the choices come back: it is picked if none was.
  const template = f.template || templates[0]?.volume || '';
  const submit = () => {
    const form = { ...f, template };
    const errs = ctErrors(form, currentLocale());
    setErrors(errs);
    if (!hasErrors(errs)) void create(ctCreateParams(form), setErrors);
  };
  return (
    <>
      <FormDialog
        title={t(TITLE.container)}
        description={t('create.madeOn', { server: serverId })}
        action={busy ? t('lv.creating') : t('create.createContainer')}
        busy={busy}
        error={error}
        onSubmit={submit}
        onClose={onClose}
        width="lg"
      >
        <Section title={t('create.general')}>
          <Row>
            <TextField
              label={t('create.name')}
              mono
              value={f.hostname}
              autoFocus
              placeholder="dns-2"
              error={errors.hostname}
              hint={t('create.alsoHostName')}
              onChange={(e) => set('hostname', e.target.value)}
            />
            <TextField
              label={t('create.ctId')}
              mono
              inputMode="numeric"
              value={f.vmid}
              placeholder={t('create.nextFree')}
              error={errors.vmid}
              onChange={(e) => set('vmid', e.target.value)}
            />
          </Row>
        </Section>
        <Section title={t('create.template')}>
          <SelectField
            label={t('create.madeFrom')}
            value={template}
            error={errors.template}
            options={
              templates.length
                ? templates.map((t) => ({ value: t.volume, label: t.name, group: t.storage }))
                : [{ value: '', label: t('create.noTemplates') }]
            }
            hint={
              tplStorage ? (
                <button type="button" className={wc.wcInlineLink} onClick={() => setGetTemplates(true)}>
                  {t('create.getTemplates')}
                </button>
              ) : undefined
            }
            onChange={(e) => set('template', e.target.value)}
          />
        </Section>
        <Section title={t('create.disk')}>
          <Row>
            <SelectField
              label={t('create.storage')}
              value={f.storage}
              error={errors.storage}
              options={storageOptions(disks, t('create.noCtStorage'))}
              onChange={(e) => set('storage', e.target.value)}
            />
            <TextField
              label={t('create.sizeGib')}
              inputMode="numeric"
              value={f.diskGb}
              error={errors.diskGb}
              onChange={(e) => set('diskGb', e.target.value)}
            />
          </Row>
        </Section>
        <Section title={t('lv.cpuAndMemory')}>
          <Row>
            <TextField
              label={liveT('srv.cores')}
              inputMode="numeric"
              value={f.cores}
              error={errors.cores}
              onChange={(e) => set('cores', e.target.value)}
            />
            <TextField
              label={t('create.memoryMib')}
              inputMode="numeric"
              value={f.memoryMb}
              error={errors.memoryMb}
              hint={gibHint(f.memoryMb)}
              onChange={(e) => set('memoryMb', e.target.value)}
            />
            <TextField
              label={liveT('srv.swapMiB')}
              inputMode="numeric"
              value={f.swapMb}
              error={errors.swapMb}
              onChange={(e) => set('swapMb', e.target.value)}
            />
          </Row>
        </Section>
        <Section title={t('create.network')}>
          <Row>
            <SelectField
              label={t('lv.bridge')}
              value={f.bridge}
              error={errors.bridge}
              options={bridgeOptions(choices)}
              onChange={(e) => set('bridge', e.target.value)}
            />
            <TextField
              label="VLAN"
              inputMode="numeric"
              value={f.vlan}
              placeholder={t('create.none')}
              error={errors.vlan}
              onChange={(e) => set('vlan', e.target.value)}
            />
          </Row>
          <Choice
            label="IPv4"
            value={f.ipv4}
            onChange={(v) => set('ipv4', v)}
            options={[
              { value: 'dhcp', label: 'DHCP' },
              { value: 'static', label: t('create.static') },
              { value: 'none', label: t('create.none') },
            ]}
          />
          {f.ipv4 === 'static' ? (
            <Row>
              <TextField
                label={t('create.ipv4Address')}
                mono
                value={f.ip4}
                placeholder="10.0.0.5/24"
                error={errors.ip4}
                onChange={(e) => set('ip4', e.target.value)}
              />
              <TextField
                label={liveT('srv.gateway')}
                mono
                value={f.gw4}
                placeholder="10.0.0.1"
                error={errors.gw4}
                onChange={(e) => set('gw4', e.target.value)}
              />
            </Row>
          ) : null}
          <Choice
            label="IPv6"
            value={f.ipv6}
            onChange={(v) => set('ipv6', v)}
            options={[
              { value: 'auto', label: 'SLAAC' },
              { value: 'dhcp', label: 'DHCP' },
              { value: 'static', label: t('create.static') },
              { value: 'none', label: t('create.none') },
            ]}
          />
          {f.ipv6 === 'static' ? (
            <Row>
              <TextField
                label={t('create.ipv6Address')}
                mono
                value={f.ip6}
                placeholder="fd00::5/64"
                error={errors.ip6}
                onChange={(e) => set('ip6', e.target.value)}
              />
              <TextField
                label={t('create.ipv6Gateway')}
                mono
                value={f.gw6}
                placeholder="fd00::1"
                error={errors.gw6}
                onChange={(e) => set('gw6', e.target.value)}
              />
            </Row>
          ) : null}
          <Check label={t('create.nicFirewall')} checked={f.firewall} onChange={(v) => set('firewall', v)} />
        </Section>
        <Section title="DNS">
          <Row>
            <TextField
              label={t('guest.dnsServers')}
              mono
              value={f.nameserver}
              placeholder={t('create.fromServer')}
              error={errors.nameserver}
              onChange={(e) => set('nameserver', e.target.value)}
            />
            <TextField
              label={t('create.searchDomain')}
              mono
              value={f.searchdomain}
              placeholder={t('create.fromServer')}
              error={errors.searchdomain}
              onChange={(e) => set('searchdomain', e.target.value)}
            />
          </Row>
        </Section>
        <Advanced>
          <TextField
            label={t('create.rootPassword')}
            type="password"
            autoComplete="new-password"
            value={f.password}
            error={errors.password}
            hint={t('create.rootPasswordHint')}
            onChange={(e) => set('password', e.target.value)}
          />
          <TextAreaField
            label={t('create.sshPublicKeys')}
            value={f.sshKeys}
            error={errors.sshKeys}
            placeholder="ssh-ed25519 AAAA… you@laptop"
            hint={t('create.sshKeysHint')}
            onChange={(e) => set('sshKeys', e.target.value)}
          />
          <Checks>
            <Check
              label={liveT('srv.nesting')}
              hint={t('create.nestingHint')}
              checked={f.nesting}
              onChange={(v) => set('nesting', v)}
            />
            <Check
              label={t('create.unprivileged')}
              hint={t('create.unprivilegedHint')}
              checked
              disabled
              onChange={() => {}}
            />
            <Check
              label={t('create.startWithServer')}
              checked={f.onboot}
              onChange={(v) => set('onboot', v)}
            />
            <Check label={t('create.startOnceMade')} checked={f.start} onChange={(v) => set('start', v)} />
          </Checks>
        </Advanced>
      </FormDialog>
      {getTemplates && tplStorage ? (
        <StorageContentDialog
          burrow={burrow}
          serverId={serverId}
          storage={tplStorage}
          download={!!choices.download}
          initial="appliances"
          onClose={() => setGetTemplates(false)}
        />
      ) : null}
    </>
  );
}
