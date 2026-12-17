/**
 * Link Gateway's settings as a small file: battery care, Link's three switches and the backup's monthly limit. Saving
 * writes only those values. Restoring reads a file of at most 4 KB, never shows or keeps it, and proposes each change
 * for the owner to tick; the monthly limit only when they tick it themselves. The ticked changes then go one at a time
 * as the page's own signed presses, each after a fresh read of the page and a new plan, and each must read back before
 * the next. Anything that changed, a busy line, a lost right or a press that didn't land stops the rest.
 */
import {
  LINK_GATEWAY_COPY_MAX_BYTES,
  type LinkGatewayRestoreChange,
  type LinkGatewaySettingsCopy,
  linkGatewayRestorePlan,
  parseLinkGatewaySettingsCopy,
} from '@whombat/core';
import { Download, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { Button } from '../../../components/Button';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { Modal, ModalTitle } from '../../../components/Modal';
import type { WebMessageKey } from '../../../i18n/provider';
import { useWebI18n } from '../../../i18n/provider';
import { saveBlob } from '../../../lib/saveBlob';
import { Badge, Note, Working } from './bits';
import {
  changeField,
  changeKey,
  defaultPicked,
  type PixelPage,
  pageVerdict,
  READ_BACK_MS,
  type RestoreField,
  type RestoreRow,
  type RestoreValue,
  restoreRows,
  settingsFile,
} from './model';
import styles from './Pixel.module.css';
import type { PixelPageRead } from './usePixelSession';

/** A signed press of the page with the pairing it was reviewed under. */
export type PageAct = (
  body: LinkGatewayRestoreChange,
  pairing: string,
) => Promise<{ ok: true } | { ok: false; said: string | null }>;

const FIELD: Record<RestoreField, WebMessageKey> = {
  battery: 'px.copy.f.battery',
  silent: 'px.copy.f.silent',
  reduce_wakes: 'px.copy.f.wakes',
  mute_media: 'px.copy.f.media',
  budget_mb: 'px.copy.f.budget',
};

type RowState = 'waiting' | 'sending' | 'done' | 'stopped' | 'skipped';
type StopWhy = 'changed' | 'busy' | 'rights' | 'unconfirmed' | 'refused' | 'unreadable' | 'cancelled';

const STOP_WORDS: Record<StopWhy, WebMessageKey> = {
  changed: 'px.copy.stop.changed',
  busy: 'px.copy.stop.busy',
  rights: 'px.copy.stop.rights',
  unconfirmed: 'px.copy.stop.unconfirmed',
  refused: 'px.copy.stop.refused',
  unreadable: 'px.copy.stop.unreadable',
  cancelled: 'px.copy.stop.cancelled',
};

type Step =
  | { kind: 'pick'; error: WebMessageKey | null }
  | { kind: 'review'; copy: LinkGatewaySettingsCopy; rows: RestoreRow[]; skipped: RestoreField[] }
  | {
      kind: 'apply';
      rows: RestoreRow[];
      states: Record<string, RowState>;
      running: boolean;
      stop: { why: StopWhy; said: string | null } | null;
    };

function useValueWords() {
  const { t } = useWebI18n();
  return (v: RestoreValue | null): string => {
    if (!v) return t('px.unknown');
    if (v.kind === 'care') return v.on ? t('px.copy.v.upTo', { n: v.limit }) : t('px.off');
    if (v.kind === 'switch') return v.on ? t('px.on') : t('px.off');
    if (v.mb === null) return t('px.copy.v.noLimit');
    return v.mb % 1024 === 0 ? t('px.copy.v.gb', { n: v.mb / 1024 }) : t('px.copy.v.mb', { n: v.mb });
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The two rows at the foot of the launcher: save a copy, and restore one. */
export function SettingsCopy({
  read,
  refresh,
  act,
  sessionOpen,
}: {
  read: () => PixelPageRead;
  refresh: () => Promise<PixelPageRead | null>;
  act: PageAct;
  /** A browser session is open: settings wait until it ends. */
  sessionOpen: boolean;
}) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  const pixel = read().pixel;
  const state = pixel?.settings ?? null;

  const save = () => {
    if (!state) return;
    saveBlob(new Blob([settingsFile(state)], { type: 'application/json' }), 'link-gateway-settings.json');
  };

  const restoreWhy: WebMessageKey | null = !pixel?.manage
    ? 'px.copy.lookOnly'
    : sessionOpen
      ? 'px.copy.sessionOpen'
      : !state?.canRestore
        ? 'px.copy.notNow'
        : null;

  return (
    <div className={styles.footRow}>
      <div className={styles.footText}>
        <b>{t('px.copy.title')}</b>
        <small>{restoreWhy && state ? t(restoreWhy) : t('px.copy.lead')}</small>
      </div>
      <div className={styles.footActs}>
        <Button size="sm" iconStart={<Icon icon={Download} size={14} />} onClick={save} disabled={!state}>
          {t('px.copy.save')}
        </Button>
        <Button
          size="sm"
          iconStart={<Icon icon={Upload} size={14} />}
          onClick={() => setOpen(true)}
          disabled={!state || restoreWhy !== null}
        >
          {t('px.copy.restore')}
        </Button>
      </div>
      {open ? <RestoreDialog read={read} refresh={refresh} act={act} onClose={() => setOpen(false)} /> : null}
    </div>
  );
}

function RestoreDialog({
  read,
  refresh,
  act,
  onClose,
}: {
  read: () => PixelPageRead;
  refresh: () => Promise<PixelPageRead | null>;
  act: PageAct;
  onClose: () => void;
}) {
  const { t } = useWebI18n();
  const words = useValueWords();
  const [step, setStep] = useState<Step>({ kind: 'pick', error: null });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  // The pairing the plan was reviewed under, compared before every press; memory only.
  const pairing = useRef<string | null>(null);
  const cancelled = useRef(false);

  const choose = async (file: File | null) => {
    if (input.current) input.current.value = '';
    if (!file) return;
    // Too big is refused before a byte is read.
    if (file.size > LINK_GATEWAY_COPY_MAX_BYTES) {
      setStep({ kind: 'pick', error: 'px.copy.err.size' });
      return;
    }
    let text: string;
    try {
      text = await file.text();
    } catch {
      setStep({ kind: 'pick', error: 'px.copy.err.read' });
      return;
    }
    const copy = parseLinkGatewaySettingsCopy(text);
    text = '';
    if (!copy) {
      setStep({ kind: 'pick', error: 'px.copy.err.file' });
      return;
    }
    const now = await refresh();
    const pixel = now?.pixel;
    const plan = now?.current && pixel?.manage ? linkGatewayRestorePlan(copy, pixel.settings ?? null) : null;
    if (!pixel?.settings || !plan) {
      setStep({ kind: 'pick', error: 'px.copy.err.notNow' });
      return;
    }
    pairing.current = pixel.pairing;
    const rows = restoreRows(plan.changes, pixel.settings);
    setPicked(defaultPicked(rows));
    setStep({ kind: 'review', copy, rows, skipped: plan.skipped });
  };

  const apply = async (copy: LinkGatewaySettingsCopy, rows: RestoreRow[]) => {
    const chosen = rows.filter((r) => picked.has(r.id));
    const states: Record<string, RowState> = Object.fromEntries(
      chosen.map((r) => [r.id, 'waiting' as RowState]),
    );
    cancelled.current = false;
    const show = (stop: { why: StopWhy; said: string | null } | null, running: boolean) =>
      setStep({ kind: 'apply', rows: chosen, states: { ...states }, running, stop });
    show(null, true);

    // A fresh page that still allows restoring, under the same pairing; null with why it doesn't.
    const fresh = async (): Promise<{ pixel: PixelPage } | { why: StopWhy }> => {
      const r = await refresh();
      if (!r?.current || !r.pixel) return { why: 'unreadable' };
      const verdict = pageVerdict(pairing.current ?? '', r.pixel);
      if (verdict === 'rights_lost') return { why: 'rights' };
      if (verdict !== 'keep') return { why: 'changed' };
      if (!r.pixel.settings?.canRestore) return { why: 'busy' };
      return { pixel: r.pixel };
    };

    for (const row of chosen) {
      if (cancelled.current) {
        show({ why: 'cancelled', said: null }, false);
        return;
      }
      const before = await fresh();
      if ('why' in before) {
        show({ why: before.why, said: null }, false);
        return;
      }
      const plan = linkGatewayRestorePlan(copy, before.pixel.settings ?? null);
      if (!plan) {
        show({ why: 'busy', said: null }, false);
        return;
      }
      const same = plan.changes.find((c) => changeKey(c) === row.id);
      if (!same) {
        // The setting moved meanwhile: as the copy says already (nothing to press), or somewhere else (stop).
        if (plan.changes.some((c) => changeField(c) === row.field)) {
          show({ why: 'changed', said: null }, false);
          return;
        }
        states[row.id] = 'skipped';
        show(null, true);
        continue;
      }
      states[row.id] = 'sending';
      show(null, true);
      const sent = await act(same, pairing.current ?? '');
      if (!sent.ok) {
        states[row.id] = 'stopped';
        show({ why: 'refused', said: sent.said }, false);
        return;
      }
      // It must read back before the next one goes.
      const until = Date.now() + READ_BACK_MS;
      let landed = false;
      while (Date.now() < until) {
        await wait(1500);
        const after = await fresh();
        if ('why' in after && after.why !== 'busy') break;
        const settings = ('pixel' in after ? after.pixel : read().pixel)?.settings;
        // Read back: the copy's value is what the Pixel has now (the plan for it has nothing left to do there).
        const left = settings ? linkGatewayRestorePlan(copy, { ...settings, canRestore: true }) : null;
        if (left && !left.changes.some((c) => changeField(c) === row.field)) {
          landed = true;
          break;
        }
      }
      if (!landed) {
        states[row.id] = 'stopped';
        show({ why: 'unconfirmed', said: null }, false);
        return;
      }
      states[row.id] = 'done';
      show(null, true);
    }
    show(null, false);
  };

  const close = () => {
    cancelled.current = true;
    pairing.current = null;
    onClose();
  };
  const running = step.kind === 'apply' && step.running;

  return (
    <Modal open onOpenChange={(o) => !o && !running && close()} width="md">
      <ModalTitle className={styles.dialogTitle}>{t('px.copy.restoreTitle')}</ModalTitle>
      {step.kind === 'pick' ? (
        <>
          <p className={styles.dialogBody}>{t('px.copy.restoreLead')}</p>
          {step.error ? <Note tone="bad">{t(step.error)}</Note> : null}
          <input
            ref={input}
            type="file"
            accept=".json,application/json"
            className={styles.srOnly}
            aria-label={t('px.copy.choose')}
            onChange={(e) => void choose(e.target.files?.[0] ?? null)}
          />
          <div className={styles.dialogActs}>
            <Button variant="secondary" onClick={close}>
              {t('px.cancel')}
            </Button>
            <Button variant="primary" onClick={() => input.current?.click()}>
              {t('px.copy.choose')}
            </Button>
          </div>
        </>
      ) : null}

      {step.kind === 'review' ? (
        <>
          {step.rows.length ? (
            <>
              <p className={styles.dialogBody}>{t('px.copy.reviewLead')}</p>
              <ul className={styles.restoreList}>
                {step.rows.map((r) => (
                  <li key={r.id} className={styles.restoreRow}>
                    <label className={styles.restorePick}>
                      <input
                        type="checkbox"
                        checked={picked.has(r.id)}
                        onChange={(e) =>
                          setPicked((prev) => {
                            const next = new Set(prev);
                            if (e.target.checked) next.add(r.id);
                            else next.delete(r.id);
                            return next;
                          })
                        }
                      />
                      <span className={styles.restoreName}>{t(FIELD[r.field])}</span>
                    </label>
                    <span className={styles.restoreChange}>
                      {words(r.before)} <span aria-hidden="true">→</span>
                      <span className={styles.srOnly}>{t('px.copy.becomes')}</span> <b>{words(r.after)}</b>
                    </span>
                    {r.field === 'budget_mb' ? (
                      <small className={styles.restoreHint}>{t('px.copy.budgetHint')}</small>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <Note tone="ok">{t('px.copy.same')}</Note>
          )}
          {step.skipped.length ? (
            <p className={styles.quiet}>
              {t('px.copy.skipped', { names: step.skipped.map((f) => t(FIELD[f])).join(', ') })}
            </p>
          ) : null}
          <p className={styles.quiet}>{t('px.copy.oneByOne')}</p>
          <div className={styles.dialogActs}>
            <Button variant="secondary" onClick={close}>
              {t('px.cancel')}
            </Button>
            {step.rows.length ? (
              <Button
                variant="primary"
                disabled={picked.size === 0}
                onClick={() => void apply(step.copy, step.rows)}
              >
                {t('px.copy.apply', { n: picked.size })}
              </Button>
            ) : null}
          </div>
        </>
      ) : null}

      {step.kind === 'apply' ? (
        <>
          <ul className={styles.restoreList} aria-live="polite">
            {step.rows.map((r) => {
              const s = step.states[r.id] ?? 'waiting';
              return (
                <li key={r.id} className={cx(styles.restoreRow, styles.restoreRun)}>
                  <span className={styles.restoreName}>{t(FIELD[r.field])}</span>
                  <span className={styles.restoreChange}>{words(r.after)}</span>
                  {s === 'sending' ? (
                    <Working>{t('px.copy.s.sending')}</Working>
                  ) : (
                    <Badge tone={s === 'done' || s === 'skipped' ? 'ok' : s === 'stopped' ? 'bad' : 'mut'}>
                      {t(
                        s === 'done'
                          ? 'px.copy.s.done'
                          : s === 'skipped'
                            ? 'px.copy.s.already'
                            : s === 'stopped'
                              ? 'px.copy.s.stopped'
                              : 'px.copy.s.waiting',
                      )}
                    </Badge>
                  )}
                </li>
              );
            })}
          </ul>
          {step.stop ? (
            <Note tone={step.stop.why === 'cancelled' ? 'info' : 'bad'}>
              {t(STOP_WORDS[step.stop.why])}
              {step.stop.said ? <span className={styles.endDetail}>{step.stop.said}</span> : null}
            </Note>
          ) : !step.running ? (
            <Note tone="ok">{t('px.copy.finished')}</Note>
          ) : null}
          <div className={styles.dialogActs}>
            {step.running ? (
              <Button
                variant="secondary"
                onClick={() => {
                  cancelled.current = true;
                }}
              >
                {t('px.copy.stopRest')}
              </Button>
            ) : (
              <Button variant="primary" onClick={close}>
                {t('px.close')}
              </Button>
            )}
          </div>
        </>
      ) : null}
    </Modal>
  );
}
