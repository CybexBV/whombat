/**
 * Settings → Software development → Models per kind of work: a row per kind that reads in one line (“Default”, or its
 * builder, reviewers and fallback) and opens to its builder, read-only reviewers, whether they must agree, and its
 * fallback.
 */
import {
  type CouncilProviderOption,
  SOFTWARE_REVIEWERS_MAX,
  type SoftwareKindSetup,
  type SoftwareSetup,
  WORK_KINDS,
  type WorkKind,
} from '@whombat/core';
import { Plus } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { Toggle } from '../../components/Toggle';
import { useWebI18n } from '../../i18n/provider';
import settings from '../settings/SettingsScreen.module.css';
import { ModelPicker } from './ModelPicker';
import s from './Software.module.css';
import { EMPTY_KIND, isMissing, kindIsDefault, modelKey, modelLine, nextModel } from './softwareModel';

interface KindsProps {
  setup: SoftwareSetup;
  options: readonly CouncilProviderOption[] | null;
  missing: ReadonlySet<string>;
  onKind: (kind: WorkKind, update: (k: SoftwareKindSetup) => SoftwareKindSetup) => void;
}

export function KindsSection({ setup, options, missing, onKind }: KindsProps) {
  const { t } = useWebI18n();
  const ids = useId();
  const [open, setOpen] = useState<WorkKind | null>(null);
  return (
    <section className={settings.section} aria-labelledby={`${ids}-title`} data-software-kinds="">
      <SectionLabel as="h2" id={`${ids}-title`}>
        {t('sw.kinds.title')}
      </SectionLabel>
      <p className={settings.sectionHint}>{t('sw.kinds.hint')}</p>
      <div className={cx(settings.card, s.card)}>
        {WORK_KINDS.map((kind) => (
          <KindRow
            key={kind}
            kind={kind}
            setup={setup.kinds[kind] ?? EMPTY_KIND}
            options={options}
            missing={missing}
            open={open === kind}
            onOpen={(o) => setOpen(o ? kind : null)}
            onChange={(update) => onKind(kind, update)}
          />
        ))}
      </div>
    </section>
  );
}

function KindRow({
  kind,
  setup,
  options,
  missing,
  open,
  onOpen,
  onChange,
}: {
  kind: WorkKind;
  setup: SoftwareKindSetup;
  options: readonly CouncilProviderOption[] | null;
  missing: ReadonlySet<string>;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChange: (update: (k: SoftwareKindSetup) => SoftwareKindSetup) => void;
}) {
  const { t, tp } = useWebI18n();
  const ids = useId();
  const title = t(`sw.kind.${kind}`);
  const summary = kindIsDefault(setup)
    ? t('sw.default')
    : [
        setup.builder ? modelLine(setup.builder, options) : t('sw.default'),
        setup.reviewers.length > 0 ? tp('sw.summary.reviewers', setup.reviewers.length) : null,
        setup.reviewers.length > 0 && setup.mustAgree ? t('sw.summary.mustAgree') : null,
        setup.fallback ? t('sw.summary.fallback', { model: modelLine(setup.fallback, options) }) : null,
      ]
        .filter(Boolean)
        .join(' · ');
  const anyMissing = [setup.builder, setup.fallback, ...setup.reviewers].some((m) => isMissing(missing, m));
  const reviewerKeys = setup.reviewers.map(modelKey);
  const canAdd = options !== null && setup.reviewers.length < SOFTWARE_REVIEWERS_MAX;
  const addReviewer = () =>
    onChange((k) => {
      const next = nextModel(options ?? [], k.reviewers);
      return next ? { ...k, reviewers: [...k.reviewers, next] } : k;
    });

  return (
    <div className={s.kind} data-software-kind={kind} data-open={open}>
      <div className={cx(settings.row, s.kindHead)}>
        <span className={settings.rowMain}>
          <span className={settings.rowTitle} id={`${ids}-title`}>
            {title}
          </span>
          <span className={settings.rowMeta}>{summary}</span>
          {anyMissing && !open ? <span className={s.missing}>{t('sw.missing')}</span> : null}
        </span>
        <Button
          variant="secondary"
          size="sm"
          aria-expanded={open}
          aria-controls={`${ids}-body`}
          aria-describedby={`${ids}-title`}
          onClick={() => onOpen(!open)}
        >
          {open ? t('sw.done') : t('sw.change')}
        </Button>
      </div>
      {open ? (
        <div className={s.kindBody} id={`${ids}-body`}>
          <Field label={t('sw.builder')} hint={t('sw.builderHint')}>
            <ModelPicker
              label={`${title} · ${t('sw.builder')}`}
              value={setup.builder}
              options={options}
              empty={t('sw.default')}
              missing={isMissing(missing, setup.builder)}
              onChange={(builder) => onChange((k) => ({ ...k, builder }))}
            />
          </Field>
          <Field label={t('sw.reviewers')} hint={t('sw.reviewersHint')}>
            {setup.reviewers.length === 0 ? <span className={s.quiet}>{t('sw.noReviewers')}</span> : null}
            {setup.reviewers.map((r, i) => (
              <ModelPicker
                key={modelKey(r)}
                label={`${title} · ${t('sw.reviewer', { n: i + 1 })}`}
                value={r}
                options={options}
                taken={reviewerKeys}
                missing={isMissing(missing, r)}
                onChange={(next) =>
                  next &&
                  onChange((k) => ({ ...k, reviewers: k.reviewers.map((x, j) => (j === i ? next : x)) }))
                }
                {...(options !== null && {
                  onRemove: () =>
                    onChange((k) => ({ ...k, reviewers: k.reviewers.filter((_, j) => j !== i) })),
                  removeLabel: t('sw.removeReviewer', { n: i + 1 }),
                })}
              />
            ))}
            {canAdd ? (
              <Button
                variant="ghost"
                size="sm"
                className={s.add}
                iconStart={<Icon icon={Plus} size={14} />}
                onClick={addReviewer}
              >
                {t('sw.addReviewer')}
              </Button>
            ) : null}
          </Field>
          <div className={s.toggleField}>
            <span className={s.fieldMain}>
              <label className={s.fieldLabel} htmlFor={`${ids}-agree`}>
                {t('sw.mustAgree')}
              </label>
              <span className={s.fieldHint} id={`${ids}-agree-hint`}>
                {setup.reviewers.length > 0 ? t('sw.mustAgreeHint') : t('sw.mustAgreeNone')}
              </span>
            </span>
            <Toggle
              id={`${ids}-agree`}
              aria-describedby={`${ids}-agree-hint`}
              checked={setup.reviewers.length > 0 && setup.mustAgree}
              disabled={setup.reviewers.length === 0}
              onCheckedChange={(mustAgree) => onChange((k) => ({ ...k, mustAgree }))}
            />
          </div>
          <Field label={t('sw.fallback')} hint={t('sw.fallbackHint')}>
            <ModelPicker
              label={`${title} · ${t('sw.fallback')}`}
              value={setup.fallback}
              options={options}
              empty={t('sw.none')}
              missing={isMissing(missing, setup.fallback)}
              onChange={(fallback) => onChange((k) => ({ ...k, fallback }))}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

/** A labelled part of an open kind or the council: its name, one line, then its pickers. */
export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const ids = useId();
  return (
    <div className={s.field}>
      <span className={s.fieldMain}>
        <span className={s.fieldLabel} id={`${ids}-label`}>
          {label}
        </span>
        {hint ? <span className={s.fieldHint}>{hint}</span> : null}
      </span>
      <div className={s.fieldBody}>{children}</div>
    </div>
  );
}
