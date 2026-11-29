/**
 * A guest's firewall (ported from Rackoon's `FirewallTab`; PX-01): a note when the datacenter's firewall is off (the
 * rules then do nothing), the switch, its policies and options with Options… (DHCP, NDP, router advertisement, MAC and
 * IP filter, policies, log levels), and the rules in order — add, edit, turn on or off, move up or down, delete, a
 * security group's rules too. Every change carries the digest it was based on; one made meanwhile reloads and says
 * “Changed meanwhile — review again.”
 */
import {
  DASH,
  FIREWALL_DEFAULTS,
  FIREWALL_LOG_LEVELS,
  FIREWALL_MACROS,
  FIREWALL_POLICIES,
  FIREWALL_PROTOCOLS,
  type FirewallRule,
  firewallActionWord,
  firewallOption,
  isOn,
  ruleSummary,
} from '@whombat/client/hosts';
import { useHostManageRead } from '@whombat/client/hosts/react';
import type { HostFirewall } from '@whombat/core/domain';
import { ChevronDown, ChevronUp, Ellipsis, Info, Plus, SlidersHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useRowMenu } from '../../../app/shell/ContextMenu';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SegmentedControl } from '../../../components/SegmentedControl';
import { Toggle } from '../../../components/Toggle';
import { liveT, liveText } from '../../../i18n/live';
import { currentLocale, useWebI18n } from '../../../i18n/provider';
import { Check, FormDialog, SelectField, TextField } from '../manage/fields';
import { useManage } from '../manage/useManage';
import { Card, Empty, ErrorLine, StateCell } from '../parts';
import styles from '../Things.module.css';
import wb from '../wb.module.css';
import type { GuestTabProps } from './tabProps';

const FLAGS: { key: string; label: string; hint: string }[] = [
  liveText({ hint: 'firewall.dhcpHint' }, { key: 'dhcp', label: 'DHCP' }),
  liveText({ hint: 'firewall.ndpHint' }, { key: 'ndp', label: 'NDP' }),
  liveText({ label: 'firewall.radv', hint: 'firewall.radvHint' }, { key: 'radv' }),
  liveText({ label: 'firewall.macFilter', hint: 'firewall.macFilterHint' }, { key: 'macfilter' }),
  liveText({ label: 'firewall.ipFilter', hint: 'firewall.ipFilterHint' }, { key: 'ipfilter' }),
];

/** A policy in words: what happens to traffic no rule matches. */
const policyWords = (p: string) =>
  p === 'ACCEPT'
    ? liveT('srv.allowedUnlessARuleStopsIt')
    : p === 'REJECT'
      ? liveT('srv.refusedUnlessARuleAllowsIt')
      : liveT('srv.droppedUnlessARuleAllowsIt');

export function FirewallTab({ burrow, serverId, guest }: GuestTabProps) {
  const { t } = useWebI18n();
  const q = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'firewall.get', guestId: guest.id, platform: 'pve' },
  });
  const fw = q.data?.op === 'firewall.get' ? q.data.firewall : undefined;
  const { send, busy } = useManage(burrow, serverId);
  const menu = useRowMenu();
  const [dialog, setDialog] = useState<
    | { kind: 'options' }
    | { kind: 'rule'; rule: FirewallRule | null }
    | { kind: 'delete'; rule: FirewallRule }
    | null
  >(null);
  if (q.error) return <ErrorLine error={q.error} onRetry={() => void q.refetch()} />;
  if (!fw)
    return (
      <Card title={liveT('srv.firewall')}>
        <Empty>{liveT('srv.looking')}</Empty>
      </Card>
    );
  const on = isOn(firewallOption(fw, 'enable'));
  const flags = FLAGS.filter((f) => isOn(firewallOption(fw, f.key))).map((f) => f.label);
  const rules = [...fw.rules].sort((a, b) => a.pos - b.pos);
  const update = (r: FirewallRule, change: { rule?: FirewallRule; moveTo?: number }, done: string) =>
    void send(
      {
        op: 'firewall.rule_update',
        guestId: guest.id,
        params: { pos: r.pos, ...change },
        ...(fw.rulesDigest ? { digest: fw.rulesDigest } : {}),
        name: guest.name,
        done,
      },
      { inline: false },
    );
  return (
    <>
      {fw.clusterEnabled ? null : (
        <div className={styles.notice} role="note">
          <span className={`${styles.noticeIcon} ${styles.noticeIconMut}`} aria-hidden="true">
            <Icon icon={Info} size={16} />
          </span>
          <div>
            <b>{t('firewall.datacenterOff')}</b>
            <p>{t('firewall.datacenterOffBody')}</p>
          </div>
        </div>
      )}
      <Card
        title={t('firewall.title')}
        link={
          <Button
            size="sm"
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={SlidersHorizontal} size={14} />}
            onClick={() => setDialog({ kind: 'options' })}
          >
            {t('firewall.options')}
          </Button>
        }
      >
        <div className={styles.rows}>
          <div className={styles.row}>
            <div className={styles.rowMain}>
              <b id="fw-on">{t('firewall.for', { name: guest.name })}</b>
              <small>{t('firewall.appliesTo')}</small>
            </div>
            <Toggle
              aria-labelledby="fw-on"
              checked={on}
              disabled={busy}
              onCheckedChange={(v) =>
                void send(
                  {
                    op: 'firewall.options',
                    guestId: guest.id,
                    params: { set: { enable: v ? '1' : '0' } },
                    ...(fw.optionsDigest ? { digest: fw.optionsDigest } : {}),
                    name: guest.name,
                    done: v
                      ? liveT('srv.firewallOnFor', { name: guest.name })
                      : liveT('srv.firewallOffFor', { name: guest.name }),
                  },
                  { inline: false },
                )
              }
            />
          </div>
        </div>
        <dl className={wb.wbKv} style={{ borderTop: '1px solid var(--line)', paddingTop: 14 }}>
          <div>
            <dt>{t('firewall.incoming')}</dt>
            <dd>{policyWords(firewallOption(fw, 'policy_in'))}</dd>
          </div>
          <div>
            <dt>{t('firewall.outgoing')}</dt>
            <dd>{policyWords(firewallOption(fw, 'policy_out'))}</dd>
          </div>
          <div>
            <dt>{t('firewall.allowedFilters')}</dt>
            <dd>{flags.join(' · ') || DASH}</dd>
          </div>
          <div>
            <dt>{liveT('srv.logInOut')}</dt>
            <dd className={styles.mono}>
              {firewallOption(fw, 'log_level_in')} / {firewallOption(fw, 'log_level_out')}
            </dd>
          </div>
        </dl>
      </Card>
      <Card
        title={liveT('srv.rules')}
        meta={liveT('srv.checkedFromTheTopTheFirst')}
        link={
          <Button
            size="sm"
            style={{ marginLeft: 'auto' }}
            iconStart={<Icon icon={Plus} size={14} />}
            onClick={() => setDialog({ kind: 'rule', rule: null })}
          >
            {t('firewall.addRule')}
          </Button>
        }
      >
        {rules.length ? (
          <table className={styles.table}>
            <thead>
              <tr>
                <th scope="col" className={styles.dropS}>
                  #
                </th>
                <th scope="col">{liveT('srv.on')}</th>
                <th scope="col" className={styles.dropM}>
                  {liveT('srv.direction')}
                </th>
                <th scope="col">
                  <span className={styles.narrowSr}>{liveT('srv.does')}</span>
                </th>
                <th scope="col" className={styles.cellMain}>
                  {liveT('srv.matches')}
                </th>
                <th scope="col" className={styles.dropL}>
                  {liveT('srv.note')}
                </th>
                <th scope="col">
                  <span className={styles.srOnly}>{liveT('srv.actions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rules.map((r, i) => {
                const name = `rule ${r.pos}`;
                return (
                  <tr key={r.pos} className={r.enable ? undefined : wb.wbOff}>
                    <td className={cx(styles.num, styles.dropS)}>{r.pos}</td>
                    <td>
                      <Toggle
                        size="sm"
                        aria-label={`${name} on`}
                        checked={r.enable}
                        disabled={busy}
                        onCheckedChange={(v) =>
                          update(
                            r,
                            { rule: { ...r, enable: v } },
                            v ? liveT('srv.ruleIsOn') : liveT('srv.ruleIsOff'),
                          )
                        }
                      />
                    </td>
                    <td className={styles.dropM}>
                      {r.type === 'in'
                        ? liveT('srv.in')
                        : r.type === 'out'
                          ? liveT('srv.out')
                          : liveT('srv.group')}
                    </td>
                    <td>
                      {r.type === 'group' ? (
                        <span className={styles.mono}>{r.action}</span>
                      ) : (
                        <StateCell
                          tone={r.action === 'ACCEPT' ? 'ok' : 'bad'}
                          text={firewallActionWord(r.action, currentLocale())}
                          compact
                        />
                      )}
                    </td>
                    <td className={cx(styles.mono, wb.wbTd, styles.cellMain)}>
                      {ruleSummary(r)}
                      {r.log && r.log !== 'nolog' ? (
                        <span className={styles.kind}> {liveT('srv.logLevel', { level: r.log })}</span>
                      ) : null}
                    </td>
                    <td className={cx(styles.muted, wb.wbTd, styles.dropL)}>{r.comment ?? ''}</td>
                    <td>
                      <span className={wb.wbTools}>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label={t('firewall.moveUpLabel', { name })}
                          title={t('common.moveUp')}
                          disabled={busy || i === 0}
                          onClick={() => update(r, { moveTo: r.pos - 1 }, liveT('srv.movedRuleUp'))}
                        >
                          <Icon icon={ChevronUp} size={14} />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label={t('firewall.moveDownLabel', { name })}
                          title={t('common.moveDown')}
                          disabled={busy || i === rules.length - 1}
                          onClick={() => update(r, { moveTo: r.pos + 1 }, liveT('srv.movedRuleDown'))}
                        >
                          <Icon icon={ChevronDown} size={14} />
                        </button>
                        <button
                          type="button"
                          className={styles.iconBtn}
                          aria-label={liveT('srv.moreForName', { name })}
                          aria-haspopup="menu"
                          disabled={busy}
                          onClick={(e) =>
                            menu.openFrom(
                              e.currentTarget,
                              `rule:${r.pos}`,
                              name,
                              [
                                {
                                  label: liveT('srv.edit2'),
                                  onSelect: () => setDialog({ kind: 'rule', rule: r }),
                                },
                                {
                                  label: liveT('srv.delete'),
                                  danger: true,
                                  separated: true,
                                  onSelect: () => setDialog({ kind: 'delete', rule: r }),
                                },
                              ],
                              'end',
                            )
                          }
                        >
                          <Icon icon={Ellipsis} size={15} />
                        </button>
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <Empty>{liveT('srv.noRulesThePoliciesAboveDecide')}</Empty>
        )}
      </Card>
      {menu.element}
      {dialog?.kind === 'options' ? (
        <OptionsDialog
          burrow={burrow}
          serverId={serverId}
          guestId={guest.id}
          name={guest.name}
          fw={fw}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'rule' ? (
        <RuleDialog
          burrow={burrow}
          serverId={serverId}
          guestId={guest.id}
          name={guest.name}
          fw={fw}
          rule={dialog.rule}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === 'delete' ? (
        <DeleteRuleDialog
          burrow={burrow}
          serverId={serverId}
          guestId={guest.id}
          name={guest.name}
          fw={fw}
          rule={dialog.rule}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}

interface EditProps {
  burrow: string;
  serverId: string;
  guestId: string;
  name: string;
  fw: HostFirewall;
  onClose: () => void;
}

function OptionsDialog({ burrow, serverId, guestId, name, fw, onClose }: EditProps) {
  const { t } = useWebI18n();
  const [v, setV] = useState<Record<string, string>>(() =>
    Object.fromEntries(Object.keys(FIREWALL_DEFAULTS).map((k) => [k, firewallOption(fw, k)])),
  );
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  const put = (k: string, x: string) => setV((o) => ({ ...o, [k]: x }));
  const changed = Object.fromEntries(Object.entries(v).filter(([k, x]) => x !== firewallOption(fw, k)));
  const policies = FIREWALL_POLICIES.map((p) => ({
    value: p,
    label: p === 'ACCEPT' ? liveT('srv.allow') : p === 'DROP' ? liveT('srv.drop') : liveT('srv.refuse'),
  }));
  const levels = FIREWALL_LOG_LEVELS.map((l) => ({
    value: l,
    label: l === 'nolog' ? liveT('srv.noLog') : l,
  }));
  return (
    <FormDialog
      title={liveT('srv.firewallOptionsForName', { name })}
      action={busy ? liveT('srv.saving') : liveT('srv.save')}
      busy={busy}
      disabled={!Object.keys(changed).length}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'firewall.options',
            guestId,
            params: { set: changed },
            ...(fw.optionsDigest ? { digest: fw.optionsDigest } : {}),
            name,
            done: liveT('srv.savedFirewallOptions'),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    >
      <div className={styles.formRow}>
        <SelectField
          label={liveT('srv.incomingByDefault')}
          options={policies}
          value={v.policy_in}
          onChange={(e) => put('policy_in', e.target.value)}
        />
        <SelectField
          label={liveT('srv.outgoingByDefault')}
          options={policies}
          value={v.policy_out}
          onChange={(e) => put('policy_out', e.target.value)}
        />
      </div>
      {FLAGS.map((f) => (
        <div key={f.key} className={wb.wbSwitchRow}>
          <span>
            <b id={`fw-opt-${f.key}`}>{f.label}</b>
            <small>{f.hint}</small>
          </span>
          <Toggle
            aria-labelledby={`fw-opt-${f.key}`}
            checked={isOn(v[f.key])}
            onCheckedChange={(c) => put(f.key, c ? '1' : '0')}
          />
        </div>
      ))}
      <div className={styles.formRow}>
        <SelectField
          label={t('firewall.logIncoming')}
          options={levels}
          value={v.log_level_in}
          onChange={(e) => put('log_level_in', e.target.value)}
        />
        <SelectField
          label={t('firewall.logOutgoing')}
          options={levels}
          value={v.log_level_out}
          onChange={(e) => put('log_level_out', e.target.value)}
        />
      </div>
    </FormDialog>
  );
}

type RuleForm = Omit<FirewallRule, 'pos'>;
const PORTS_RE = /^\d{1,5}([:,]\d{1,5})*$/;

function RuleDialog({
  burrow,
  serverId,
  guestId,
  name,
  fw,
  rule,
  onClose,
}: EditProps & { rule: FirewallRule | null }) {
  const { t } = useWebI18n();
  const cfg = useHostManageRead({
    params: { burrow, serverId },
    query: { op: 'config.get', guestId, platform: 'pve' },
  });
  const nics =
    cfg.data?.op === 'config.get'
      ? Object.keys(cfg.data.config.values).filter((k) => /^net\d+$/.test(k))
      : [];
  const [r, setR] = useState<RuleForm>(() =>
    rule ? { ...rule } : { type: 'in', action: 'ACCEPT', enable: true },
  );
  const [error, setError] = useState<string | null>(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const { send, busy } = useManage(burrow, serverId);
  const put = <K extends keyof RuleForm>(k: K, v: RuleForm[K]) => setR((o) => ({ ...o, [k]: v }));
  const group = r.type === 'group';
  const ports = !group && !r.macro && (r.proto === 'tcp' || r.proto === 'udp' || r.proto === 'sctp');
  const portBad = (p: string | undefined) =>
    ports && p?.trim() && !PORTS_RE.test(p.trim()) ? liveT('srv.portsLike44380008100Or') : null;
  const errs = {
    dport: portBad(r.dport),
    sport: portBad(r.sport),
    action: group && !r.action ? liveT('srv.pickSecurityGroup') : null,
  };
  const clean = (): RuleForm => {
    const out: RuleForm = { type: r.type, action: r.action, enable: r.enable };
    const keep = group
      ? (['iface', 'comment'] as const)
      : (['macro', 'proto', 'source', 'dest', 'sport', 'dport', 'iface', 'log', 'comment'] as const);
    for (const k of keep) {
      const v = r[k]?.trim();
      if (!v) continue;
      if ((k === 'sport' || k === 'dport') && !ports) continue;
      if (k === 'proto' && r.macro) continue;
      if (k === 'log' && v === 'nolog') continue;
      out[k] = v;
    }
    return out;
  };
  const any = (label = liveT('srv.any')) => ({ value: '', label });
  return (
    <FormDialog
      title={rule ? liveT('srv.editRulePos', { pos: rule.pos }) : liveT('srv.addARuleForName', { name })}
      description={rule ? undefined : liveT('srv.newRulesGoToTheTop')}
      action={busy ? liveT('srv.saving') : rule ? liveT('srv.save') : liveT('srv.addRule')}
      busy={busy}
      width="lg"
      disabled={Object.values(errs).some(Boolean)}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          setFields({});
          const out = await send(
            rule
              ? {
                  op: 'firewall.rule_update',
                  guestId,
                  params: { pos: rule.pos, rule: { pos: rule.pos, ...clean() } },
                  ...(fw.rulesDigest ? { digest: fw.rulesDigest } : {}),
                  name,
                  done: liveT('srv.savedTheRule'),
                }
              : {
                  op: 'firewall.rule_add',
                  guestId,
                  params: { rule: { pos: 0, ...clean() } },
                  name,
                  done: liveT('srv.addedTheRule'),
                },
          );
          if (out.ok) onClose();
          else {
            setFields(
              Object.fromEntries(Object.entries(out.fields).map(([k, v]) => [k.replace(/^rule\./, ''), v])),
            );
            setError(out.conflict || !Object.keys(out.fields).length ? out.message : null);
          }
        })()
      }
    >
      <div className={styles.field}>
        <span>{t('firewall.direction')}</span>
        <SegmentedControl
          options={[
            { value: 'in', label: t('firewall.incoming') },
            { value: 'out', label: t('firewall.outgoing') },
            { value: 'group', label: t('firewall.securityGroup'), disabled: !fw.groups?.length },
          ]}
          value={r.type}
          onChange={(t) =>
            setR((o) => ({
              ...o,
              type: t,
              action: t === 'group' ? (fw.groups?.[0] ?? '') : o.type === 'group' ? 'ACCEPT' : o.action,
            }))
          }
          label={liveT('srv.direction')}
          variant="soft"
        />
      </div>
      <div className={styles.formRow}>
        {group ? (
          <SelectField
            label={t('firewall.securityGroup')}
            options={(fw.groups ?? []).map((x) => ({ value: x, label: x }))}
            value={r.action}
            error={errs.action ?? fields.action}
            onChange={(e) => put('action', e.target.value)}
          />
        ) : (
          <>
            <SelectField
              label={liveT('srv.does')}
              options={FIREWALL_POLICIES.map((p) => ({
                value: p,
                label: firewallActionWord(p, currentLocale()),
              }))}
              value={r.action}
              error={fields.action}
              onChange={(e) => put('action', e.target.value)}
            />
            <SelectField
              label={liveT('srv.macro')}
              options={[
                any(liveT('srv.none')),
                ...[...new Set([...FIREWALL_MACROS, ...(r.macro ? [r.macro] : [])])].map((m) => ({
                  value: m,
                  label: m,
                })),
              ]}
              value={r.macro ?? ''}
              hint={liveT('srv.aReadyMadeServiceSuchAs')}
              error={fields.macro}
              onChange={(e) => put('macro', e.target.value || undefined)}
            />
            <SelectField
              label={liveT('srv.protocol')}
              options={[
                any(),
                ...[...new Set([...FIREWALL_PROTOCOLS, ...(r.proto ? [r.proto] : [])])].map((p) => ({
                  value: p,
                  label: p,
                })),
              ]}
              value={r.macro ? '' : (r.proto ?? '')}
              disabled={!!r.macro}
              hint={r.macro ? liveT('srv.theMacroSetsIt') : undefined}
              error={fields.proto}
              onChange={(e) => put('proto', e.target.value || undefined)}
            />
          </>
        )}
        <SelectField
          label={liveT('srv.interface')}
          options={[
            any(),
            ...[...new Set([...nics, ...(r.iface ? [r.iface] : [])])].map((n) => ({ value: n, label: n })),
          ]}
          value={r.iface ?? ''}
          error={fields.iface}
          onChange={(e) => put('iface', e.target.value || undefined)}
        />
      </div>
      {group ? null : (
        <>
          <div className={styles.formRow}>
            <TextField
              label={liveT('srv.from')}
              mono
              value={r.source ?? ''}
              placeholder="anywhere"
              hint={liveT('srv.anAddressANetwork100')}
              error={fields.source}
              onChange={(e) => put('source', e.target.value)}
            />
            <TextField
              label={liveT('srv.to')}
              mono
              value={r.dest ?? ''}
              placeholder="anywhere"
              error={fields.dest}
              onChange={(e) => put('dest', e.target.value)}
            />
          </div>
          <div className={styles.formRow}>
            {ports ? (
              <>
                <TextField
                  label={t('firewall.toPort')}
                  mono
                  value={r.dport ?? ''}
                  placeholder="443"
                  error={errs.dport ?? fields.dport}
                  onChange={(e) => put('dport', e.target.value)}
                />
                <TextField
                  label={t('firewall.fromPort')}
                  mono
                  value={r.sport ?? ''}
                  placeholder="any"
                  error={errs.sport ?? fields.sport}
                  onChange={(e) => put('sport', e.target.value)}
                />
              </>
            ) : null}
            <SelectField
              label={liveT('srv.log2')}
              options={FIREWALL_LOG_LEVELS.map((l) => ({
                value: l,
                label: l === 'nolog' ? liveT('srv.noLog') : l,
              }))}
              value={r.log ?? 'nolog'}
              onChange={(e) => put('log', e.target.value)}
            />
          </div>
        </>
      )}
      <TextField
        label={liveT('srv.note')}
        value={r.comment ?? ''}
        maxLength={200}
        error={fields.comment}
        onChange={(e) => put('comment', e.target.value)}
      />
      <Check label={t('firewall.ruleOn')} checked={r.enable} onChange={(v) => put('enable', v)} />
    </FormDialog>
  );
}

function DeleteRuleDialog({
  burrow,
  serverId,
  guestId,
  name,
  fw,
  rule,
  onClose,
}: EditProps & { rule: FirewallRule }) {
  const [error, setError] = useState<string | null>(null);
  const { send, busy } = useManage(burrow, serverId);
  return (
    <FormDialog
      title={liveT('srv.deleteRulePos', { pos: rule.pos })}
      description={`${rule.comment ? `“${rule.comment}”: ` : ''}${firewallActionWord(rule.action, currentLocale())} ${ruleSummary(rule)}.`}
      action={busy ? liveT('srv.deleting') : liveT('srv.deleteRule')}
      serious
      busy={busy}
      error={error}
      onClose={onClose}
      onSubmit={() =>
        void (async () => {
          setError(null);
          const out = await send({
            op: 'firewall.rule_delete',
            guestId,
            params: { pos: rule.pos },
            ...(fw.rulesDigest ? { digest: fw.rulesDigest } : {}),
            name,
            done: liveT('srv.deletedTheRule'),
          });
          if (out.ok) onClose();
          else setError(out.message);
        })()
      }
    />
  );
}
