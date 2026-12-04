/**
 * House settings → Sources → a Home Assistant source → What Home Assistant has (docs/decisions/house-inventory.md): the
 * owner's inventory of the house's Home Assistant, grouped by what Whombat can run (itself, through its own
 * connections, through the maker's cloud, not yet), each integration's devices and what uses a device, the other parts
 * (automations, scripts, scenes, helpers, notifications, Apple Home bridges), and the owner's decision per part, which
 * the dialog asks before it is sent. An admin token reads the rest and is dropped when the page closes.
 */
import { BrandMark } from '@whombat/brand/react';
import { formatHouseError, formatHouseTime, houseRefusal } from '@whombat/client/house';
import {
  formatInventoryCounts,
  formatInventoryError,
  formatInventoryIntegrationLine,
  formatInventoryMissing,
  formatInventoryStatus,
  groupInventoryIntegrations,
  HOUSE_INVENTORY_FILTER_ORDER,
  houseInventoryRefusal,
  houseInventoryWords,
  inventoryDecisionChoices,
  inventoryIntegrationMark,
} from '@whombat/client/house-inventory';
import {
  useDecideHouseInventory,
  useDropInventoryTokenOnClose,
  useHouseInventoryInfinite,
  useHouseInventoryRelated,
  useRefreshHouseInventory,
  useSetHouseInventoryToken,
} from '@whombat/client/house-inventory/react';
import type {
  HouseInventoryDecision,
  HouseInventoryDeviceView,
  HouseInventoryIntegrationView,
  HouseInventoryItemKind,
  HouseInventoryReadResponse,
  HouseInventoryRelatedResponse,
  HouseInventorySection,
  HouseInventoryStatus,
  HouseInventoryStatusFilter,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import styles from './House.module.css';
import { useDialogFocus } from './useDialogFocus';

/** What the settings sheet's Back and Escape ask the inventory first: true when it went back a page itself. */
export type InventoryBack = MutableRefObject<(() => boolean) | null>;

type OtherSection = Exclude<HouseInventorySection, 'integrations' | 'devices'>;

const OTHER_SECTIONS: readonly OtherSection[] = [
  'automations',
  'scripts',
  'scenes',
  'helpers',
  'notifications',
  'apple_home',
];

const SECTION_SUMMARY = {
  automations: 'automations',
  scripts: 'scripts',
  scenes: 'scenes',
  helpers: 'helpers',
  notifications: 'notifications',
  apple_home: 'appleHomeBridges',
} as const;

const SECTION_KIND: Record<OtherSection, HouseInventoryItemKind> = {
  automations: 'automation',
  scripts: 'script',
  scenes: 'scene',
  helpers: 'helper',
  notifications: 'notification',
  apple_home: 'apple_home',
};

type InvView =
  | { kind: 'list' }
  | { kind: 'integration'; integration: HouseInventoryIntegrationView }
  | { kind: 'device'; device: HouseInventoryDeviceView }
  | { kind: 'section'; section: OtherSection }
  | { kind: 'token' };

/** Something the owner is deciding about, and what the dialog says about it now. */
interface DecideTarget {
  itemKind: HouseInventoryItemKind;
  itemKey: string;
  name: string;
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
  decisionInherited?: boolean;
}

/** One item of the other parts, in the shape the list shows. */
interface OtherItem {
  key: string;
  name: string;
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
}

function otherItems(page: HouseInventoryReadResponse['page']): OtherItem[] {
  switch (page.section) {
    case 'automations':
      return page.automations.map((a) => ({
        key: a.key,
        name: a.alias,
        status: a.status,
        decision: a.decision,
      }));
    case 'scripts':
      return page.scripts.map((a) => ({ key: a.key, name: a.alias, status: a.status, decision: a.decision }));
    case 'scenes':
      return page.scenes.map((a) => ({ key: a.key, name: a.name, status: a.status, decision: a.decision }));
    case 'helpers':
      return page.helpers.map((a) => ({ key: a.key, name: a.name, status: a.status, decision: a.decision }));
    case 'notifications':
      return page.notifications.map((a) => ({
        key: a.key,
        name: a.name,
        status: a.status,
        decision: a.decision,
      }));
    case 'apple_home':
      return page.appleHomeBridges.map((a) => ({
        key: a.key,
        name: a.title,
        status: a.status,
        decision: a.decision,
      }));
    default:
      return [];
  }
}

export function HouseInventorySubView({
  burrow,
  sourceId,
  backRef,
  onToast,
  onPage,
}: {
  burrow: string;
  sourceId: string;
  backRef: InventoryBack;
  onToast: (message: string) => void;
  /** A new page in the stack starts at its top. */
  onPage?: () => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const [stack, setStack] = useState<readonly InvView[]>([{ kind: 'list' }]);
  const top = stack[stack.length - 1] ?? { kind: 'list' };
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the page changes
  useEffect(() => onPage?.(), [stack.length, onPage]);
  const push = (view: InvView) => setStack((s) => [...s, view]);
  const pop = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  const [decide, setDecide] = useState<DecideTarget | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A held admin token goes when the owner leaves the inventory (or after 24 hours on the box).
  useDropInventoryTokenOnClose(burrow, sourceId);

  backRef.current = () => {
    if (decide) {
      setDecide(null);
      return true;
    }
    if (stack.length > 1) {
      setError(null);
      pop();
      return true;
    }
    return false;
  };
  useEffect(
    () => () => {
      backRef.current = null;
    },
    [backRef],
  );

  const refusalWords = (err: unknown) => {
    const code = houseInventoryRefusal(err) ?? houseRefusal(err)?.code;
    return formatInventoryError(code, locale) ?? formatHouseError(code ?? undefined, locale);
  };

  return (
    <>
      {error ? (
        <p className={styles.errorNote} role="alert">
          {error}
        </p>
      ) : null}
      {top.kind === 'list' ? (
        <InventoryList
          burrow={burrow}
          sourceId={sourceId}
          onOpen={(view) => {
            setError(null);
            push(view);
          }}
          onToast={onToast}
          onError={(err) => setError(refusalWords(err))}
        />
      ) : top.kind === 'integration' ? (
        <InventoryIntegration
          burrow={burrow}
          sourceId={sourceId}
          snapshot={top.integration}
          onDecide={setDecide}
          onOpenDevice={(device) => push({ kind: 'device', device })}
        />
      ) : top.kind === 'device' ? (
        <InventoryDevice burrow={burrow} sourceId={sourceId} snapshot={top.device} onDecide={setDecide} />
      ) : top.kind === 'section' ? (
        <InventorySection burrow={burrow} sourceId={sourceId} section={top.section} onDecide={setDecide} />
      ) : (
        <InventoryToken
          burrow={burrow}
          sourceId={sourceId}
          onDone={() => {
            pop();
            onToast(w.read.read);
          }}
          onCancel={pop}
          onError={(err) => setError(refusalWords(err))}
        />
      )}
      {decide ? (
        <DecideDialog
          burrow={burrow}
          sourceId={sourceId}
          target={decide}
          onClose={() => setDecide(null)}
          onSaved={() => {
            setDecide(null);
            onToast(w.decide.saved);
          }}
          onRefused={(err) => {
            setDecide(null);
            setError(refusalWords(err));
          }}
        />
      ) : null}
    </>
  );
}

function InventoryList({
  burrow,
  sourceId,
  onOpen,
  onToast,
  onError,
}: {
  burrow: string;
  sourceId: string;
  onOpen: (view: InvView) => void;
  onToast: (message: string) => void;
  onError: (err: unknown) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const [filter, setFilter] = useState<HouseInventoryStatusFilter>('all');
  const list = useHouseInventoryInfinite(burrow, { sourceId, section: 'integrations', status: filter });
  const refresh = useRefreshHouseInventory(burrow);
  const dropToken = useSetHouseInventoryToken(burrow);
  const first = list.data?.pages[0];
  const integrations = (list.data?.pages ?? []).flatMap((p) =>
    p.page.section === 'integrations' ? p.page.integrations : [],
  );

  if (list.isLoading) return <p className={styles.hint}>{t('common.loading')}</p>;
  if (!first) {
    return (
      <>
        <p className={styles.hint}>{w.failed}</p>
        <div className={styles.fieldRow}>
          <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={() => void list.refetch()}>
            {w.tryAgain}
          </button>
        </div>
      </>
    );
  }

  const readNow = async () => {
    try {
      await refresh.mutateAsync({ sourceId });
      onToast(w.read.read);
    } catch (err) {
      onError(err);
    }
  };
  const summary = first.summary;

  return (
    <>
      <h3>{w.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          {first.hasRead && first.readAt ? (
            <>
              <b>{interpolate(w.read.at, { when: formatHouseTime(first.readAt, { locale }) })}</b>
              <small>
                {[
                  first.haVersion ? interpolate(w.read.version, { version: first.haVersion }) : null,
                  summary
                    ? interpolate(w.rowLine, {
                        integrations: w.integrations(summary.integrations.total),
                        devices: w.devices(summary.devices.total),
                      })
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </>
          ) : (
            <>
              <b>{w.notRead}</b>
              <small>{w.read.never}</small>
            </>
          )}
        </div>
        <div className={styles.ctlEnd}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={refresh.isPending}
            onClick={() => void readNow()}
          >
            {refresh.isPending ? w.read.reading : first.hasRead ? w.read.again : w.read.now}
          </button>
        </div>
      </div>
      {first.hasAdminToken && first.adminTokenExpiresAt ? (
        <div className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{w.admin.title}</b>
            <small>
              {interpolate(w.admin.held, { when: formatHouseTime(first.adminTokenExpiresAt, { locale }) })}
            </small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              disabled={dropToken.isPending}
              onClick={() =>
                void dropToken.mutateAsync({ sourceId, token: null }).catch((err: unknown) => onError(err))
              }
            >
              {w.admin.drop}
            </button>
          </div>
        </div>
      ) : first.hasRead && first.missingParts.length > 0 ? (
        <div className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{w.admin.title}</b>
            <small>
              {interpolate(w.admin.missing, { parts: formatInventoryMissing(first.missingParts, locale) })}
            </small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              onClick={() => onOpen({ kind: 'token' })}
            >
              {w.admin.give}
            </button>
          </div>
        </div>
      ) : null}

      {first.hasRead ? (
        <>
          {summary ? <p className={styles.hint}>{formatInventoryCounts(summary.devices, locale)}</p> : null}
          <div className={styles.fieldRow}>
            <fieldset className={styles.pick} aria-label={w.filter.label} style={{ border: 0, margin: 0 }}>
              {HOUSE_INVENTORY_FILTER_ORDER.map((f) => (
                <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
                  {w.filter[f]}
                </button>
              ))}
            </fieldset>
          </div>
          {integrations.length === 0 ? (
            <p className={styles.hint}>{filter === 'all' ? w.empty : w.nothingMatches}</p>
          ) : null}
          {groupInventoryIntegrations(integrations).map((group) => (
            <section key={group.takeover} aria-label={w.groups[group.takeover]}>
              <h3>{w.groups[group.takeover]}</h3>
              {group.integrations.map((ig) => {
                const mark = inventoryIntegrationMark(ig);
                return (
                  <div key={ig.key} className={styles.ctl}>
                    {mark ? (
                      <span className={styles.nativeMark}>
                        <BrandMark mark={mark} size={22} />
                      </span>
                    ) : null}
                    <div className={styles.ctlTx}>
                      <b>{ig.title}</b>
                      <small>
                        {formatInventoryIntegrationLine(ig, locale)} · {formatInventoryStatus(ig, locale)}
                      </small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        aria-label={`${w.open}: ${ig.title}`}
                        onClick={() => onOpen({ kind: 'integration', integration: ig })}
                      >
                        {w.open}
                      </button>
                    </div>
                  </div>
                );
              })}
              <p className={styles.hint}>{w.groupHints[group.takeover]}</p>
            </section>
          ))}
          {list.hasNextPage ? (
            <div className={styles.fieldRow}>
              <button
                type="button"
                className={cx(styles.btn, styles.btnSm)}
                disabled={list.isFetchingNextPage}
                onClick={() => void list.fetchNextPage()}
              >
                {w.showMore}
              </button>
            </div>
          ) : null}

          {summary && OTHER_SECTIONS.some((s) => summary[SECTION_SUMMARY[s]].total > 0) ? (
            <>
              <h3>{w.sections.title}</h3>
              {OTHER_SECTIONS.filter((s) => summary[SECTION_SUMMARY[s]].total > 0).map((s) => {
                const counts = summary[SECTION_SUMMARY[s]];
                return (
                  <div key={s} className={styles.ctl}>
                    <div className={styles.ctlTx}>
                      <b>
                        {w.sections[s]} · {counts.total}
                      </b>
                      <small>{formatInventoryCounts(counts, locale)}</small>
                    </div>
                    <div className={styles.ctlEnd}>
                      <button
                        type="button"
                        className={cx(styles.btn, styles.btnSm)}
                        aria-label={`${w.open}: ${w.sections[s]}`}
                        onClick={() => onOpen({ kind: 'section', section: s })}
                      >
                        {w.open}
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function DecideButton({
  status,
  decision,
  onPress,
}: {
  status: HouseInventoryStatus;
  decision: HouseInventoryDecision | null;
  onPress: () => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  if (status === 'moved') return null;
  return (
    <button type="button" className={cx(styles.btn, styles.btnSm)} onClick={onPress}>
      {decision ? w.decide.change : w.decide.button}
    </button>
  );
}

function InventoryIntegration({
  burrow,
  sourceId,
  snapshot,
  onDecide,
  onOpenDevice,
}: {
  burrow: string;
  sourceId: string;
  snapshot: HouseInventoryIntegrationView;
  onDecide: (target: DecideTarget) => void;
  onOpenDevice: (device: HouseInventoryDeviceView) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  // The list's read stays in the cache, and is read again after a decision: the integration as it is now.
  const list = useHouseInventoryInfinite(burrow, { sourceId, section: 'integrations', status: 'all' });
  const ig =
    (list.data?.pages ?? [])
      .flatMap((p) => (p.page.section === 'integrations' ? p.page.integrations : []))
      .find((x) => x.key === snapshot.key) ?? snapshot;
  const devices = useHouseInventoryInfinite(burrow, { sourceId, section: 'devices', integrationKey: ig.key });
  const deviceList = (devices.data?.pages ?? []).flatMap((p) =>
    p.page.section === 'devices' ? p.page.devices : [],
  );

  return (
    <>
      <h3>{ig.title}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{formatInventoryStatus(ig, locale)}</b>
          <small>
            {[
              interpolate(w.integration.domain, { domain: ig.domain }),
              formatInventoryIntegrationLine(ig, locale),
            ].join(' · ')}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <DecideButton
            status={ig.status}
            decision={ig.decision}
            onPress={() =>
              onDecide({
                itemKind: 'integration',
                itemKey: ig.key,
                name: ig.title,
                status: ig.status,
                decision: ig.decision,
              })
            }
          />
        </div>
      </div>
      {ig.deviceCount > 0 ? (
        <p className={styles.hint}>{formatInventoryCounts(ig.devicesCounts, locale)}</p>
      ) : null}

      {ig.deviceCount > 0 ? <h3>{w.devices(ig.deviceCount)}</h3> : null}
      {devices.isLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
      {deviceList.map((d) => (
        <div key={d.key} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{d.name}</b>
            <small>{[d.areaName, formatInventoryStatus(d, locale)].filter(Boolean).join(' · ')}</small>
          </div>
          <div className={styles.ctlEnd}>
            <button
              type="button"
              className={cx(styles.btn, styles.btnSm)}
              aria-label={`${w.open}: ${d.name}`}
              onClick={() => onOpenDevice(d)}
            >
              {w.open}
            </button>
          </div>
        </div>
      ))}
      {devices.hasNextPage ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={devices.isFetchingNextPage}
            onClick={() => void devices.fetchNextPage()}
          >
            {w.showMore}
          </button>
        </div>
      ) : null}
    </>
  );
}

const RELATED_KINDS = [
  'automations',
  'scripts',
  'scenes',
  'groups',
  'whombatAutomations',
  'appleHomeBridges',
] as const satisfies readonly (keyof HouseInventoryRelatedResponse)[];

function InventoryDevice({
  burrow,
  sourceId,
  snapshot,
  onDecide,
}: {
  burrow: string;
  sourceId: string;
  snapshot: HouseInventoryDeviceView;
  onDecide: (target: DecideTarget) => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const devices = useHouseInventoryInfinite(burrow, {
    sourceId,
    section: 'devices',
    integrationKey: snapshot.integrationKey,
  });
  const d =
    (devices.data?.pages ?? [])
      .flatMap((p) => (p.page.section === 'devices' ? p.page.devices : []))
      .find((x) => x.key === snapshot.key) ?? snapshot;
  const related = useHouseInventoryRelated(burrow, {
    sourceId,
    ...(d.haDeviceId
      ? { haDeviceId: d.haDeviceId }
      : d.primaryEntityId
        ? { entityId: d.primaryEntityId }
        : {}),
  });
  const r = related.data;
  const groups = r
    ? RELATED_KINDS.map((k) => ({
        k,
        names:
          k === 'whombatAutomations'
            ? r.whombatAutomations.map((a) => (a.enabled ? a.name : `${a.name} (${w.device.off})`))
            : r[k].map((x) => x.name),
      })).filter((g) => g.names.length > 0)
    : [];

  return (
    <>
      <h3>{d.name}</h3>
      <div className={styles.ctl}>
        <div className={styles.ctlTx}>
          <b>{formatInventoryStatus(d, locale)}</b>
          <small>
            {[d.manufacturer, d.model, d.areaName, w.entities(d.entityCount)].filter(Boolean).join(' · ')}
          </small>
        </div>
        <div className={styles.ctlEnd}>
          <DecideButton
            status={d.status}
            decision={d.decisionInherited ? null : d.decision}
            onPress={() =>
              onDecide({
                itemKind: 'device',
                itemKey: d.key,
                name: d.name,
                status: d.status,
                decision: d.decisionInherited ? null : d.decision,
                decisionInherited: d.decisionInherited,
              })
            }
          />
        </div>
      </div>
      {d.exposedToAppleHome ? <p className={styles.hint}>{w.device.inAppleHome}</p> : null}

      <h3>{w.device.uses}</h3>
      {related.isLoading ? (
        <p className={styles.hint}>{w.device.usesLoading}</p>
      ) : related.error || !r ? (
        <p className={styles.hint}>{w.device.usesFailed}</p>
      ) : (
        <>
          {groups.map((g) => (
            <div key={g.k} className={styles.ctl}>
              <div className={styles.ctlTx}>
                <b>{w.device.kinds[g.k]}</b>
                <small>{g.names.join(', ')}</small>
              </div>
            </div>
          ))}
          {r.haAccessDenied ? (
            <p className={styles.hint}>{w.device.usesDenied}</p>
          ) : groups.length === 0 ? (
            <p className={styles.hint}>{w.device.usesNone}</p>
          ) : null}
        </>
      )}
    </>
  );
}

function InventorySection({
  burrow,
  sourceId,
  section,
  onDecide,
}: {
  burrow: string;
  sourceId: string;
  section: OtherSection;
  onDecide: (target: DecideTarget) => void;
}) {
  const { t, tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const list = useHouseInventoryInfinite(burrow, { sourceId, section });
  const items = (list.data?.pages ?? []).flatMap((p) => otherItems(p.page));

  return (
    <>
      <h3>{w.sections[section]}</h3>
      {list.isLoading ? <p className={styles.hint}>{t('common.loading')}</p> : null}
      {!list.isLoading && items.length === 0 ? <p className={styles.hint}>{w.empty}</p> : null}
      {items.map((it) => (
        <div key={it.key} className={styles.ctl}>
          <div className={styles.ctlTx}>
            <b>{it.name}</b>
            <small>{formatInventoryStatus(it, locale)}</small>
          </div>
          <div className={styles.ctlEnd}>
            <DecideButton
              status={it.status}
              decision={it.decision}
              onPress={() =>
                onDecide({
                  itemKind: SECTION_KIND[section],
                  itemKey: it.key,
                  name: it.name,
                  status: it.status,
                  decision: it.decision,
                })
              }
            />
          </div>
        </div>
      ))}
      {list.hasNextPage ? (
        <div className={styles.fieldRow}>
          <button
            type="button"
            className={cx(styles.btn, styles.btnSm)}
            disabled={list.isFetchingNextPage}
            onClick={() => void list.fetchNextPage()}
          >
            {w.showMore}
          </button>
        </div>
      ) : null}
    </>
  );
}

function InventoryToken({
  burrow,
  sourceId,
  onDone,
  onCancel,
  onError,
}: {
  burrow: string;
  sourceId: string;
  onDone: () => void;
  onCancel: () => void;
  onError: (err: unknown) => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const setToken = useSetHouseInventoryToken(burrow);
  const refresh = useRefreshHouseInventory(burrow);
  // Never kept anywhere but this field: sent once, then gone.
  const [token, setTokenText] = useState('');
  const busy = setToken.isPending || refresh.isPending;
  return (
    <>
      <h3>{w.admin.formTitle}</h3>
      <p className={styles.hint}>{w.admin.formHint}</p>
      <div className={styles.fieldCol}>
        <label className={styles.fieldLabel}>
          {w.admin.formLabel}
          <input
            type="password"
            autoComplete="off"
            spellCheck={false}
            className={styles.input}
            value={token}
            onChange={(e) => setTokenText(e.target.value)}
          />
        </label>
      </div>
      <div className={cx(styles.rowEnd, styles.fieldRow)}>
        <button type="button" className={styles.btn} onClick={onCancel}>
          {w.admin.cancel}
        </button>
        <button
          type="button"
          className={cx(styles.btn, styles.btnPrimary)}
          disabled={busy || !token.trim()}
          onClick={async () => {
            const sent = token.trim();
            setTokenText('');
            try {
              // Once sent, the mutation forgets it too.
              await setToken.mutateAsync({ sourceId, token: sent }).finally(() => setToken.reset());
              await refresh.mutateAsync({ sourceId });
              onDone();
            } catch (err) {
              onError(err);
            }
          }}
        >
          {busy ? houseInventoryWords(locale).read.reading : w.admin.formUse}
        </button>
      </div>
    </>
  );
}

function DecideDialog({
  burrow,
  sourceId,
  target,
  onClose,
  onSaved,
  onRefused,
}: {
  burrow: string;
  sourceId: string;
  target: DecideTarget;
  onClose: () => void;
  onSaved: () => void;
  onRefused: (err: unknown) => void;
}) {
  const { tag: locale } = useWebI18n();
  const w = houseInventoryWords(locale);
  const decideMut = useDecideHouseInventory(burrow);
  const [lost, setLost] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(true, ref);
  const choiceWords = (d: HouseInventoryDecision | null) =>
    d === 'keep_in_ha' ? w.decide.keep : d === 'drop' ? w.decide.drop : w.decide.clear;

  const send = async (decision: HouseInventoryDecision | null) => {
    setLost(false);
    try {
      await decideMut.mutateAsync({ sourceId, itemKind: target.itemKind, itemKey: target.itemKey, decision });
      onSaved();
    } catch (err) {
      // A refusal is an answer; anything else may not have reached the box, and is only sent again on the owner's word.
      if (houseRefusal(err)) onRefused(err);
      else setLost(true);
    }
  };

  return (
    <>
      <div className={cx(styles.scrim, styles.scrimTop)} onClick={onClose} aria-hidden="true" />
      <div
        ref={ref}
        tabIndex={-1}
        className={styles.dialog}
        role="alertdialog"
        aria-modal="true"
        aria-label={target.name}
      >
        <h2>{target.name}</h2>
        <p>
          {formatInventoryStatus(target, locale)}
          {target.itemKind === 'integration' ? `. ${w.decide.forDevices}` : ''}
        </p>
        {lost ? (
          <p className={styles.errorNote} role="alert">
            {w.decide.lost}
          </p>
        ) : null}
        {inventoryDecisionChoices(target.decision).map((choice) => {
          const cw = choiceWords(choice);
          return (
            <button
              key={choice ?? 'clear'}
              type="button"
              className={cx(styles.ctl, styles.ctlRowBtn)}
              disabled={decideMut.isPending}
              onClick={() => void send(choice)}
            >
              <span className={styles.ctlTx}>
                <b>{cw.label}</b>
                <small>{cw.hint}</small>
              </span>
            </button>
          );
        })}
        <div className={cx(styles.rowEnd, styles.fieldRow)}>
          <button type="button" className={styles.btn} onClick={onClose}>
            {w.decide.cancel}
          </button>
        </div>
      </div>
    </>
  );
}
