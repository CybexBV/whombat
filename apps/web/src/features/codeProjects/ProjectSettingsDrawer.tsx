/**
 * Project settings (the Projects place, Whombat docs/decisions/projects-place.md): a drawer over a project's page with
 * whether the assistant looks after the person's own T3 Code threads, and the models per kind of work, the council and
 * the usual finish line this project uses over Settings → Software development. Each part is “Same as Settings” (it
 * follows Settings, also when that changes) or “Own” (a copy that no longer follows). Saved as you go: every change is
 * sent at once and shows before the Whombat answers.
 */
import { useCodeProjectSettings, useSaveCodeProjectSettings, useTheAgent } from '@whombat/client/react';
import {
  COUNCIL_MEMBERS_MAX,
  type CodeProjectRef,
  type CouncilProviderOption,
  type CouncilSeatSetup,
  type ProjectSoftwareOverrides,
  repoFinishLine,
  SOFTWARE_REVIEWERS_MAX,
  type SoftwareCouncil,
  type SoftwareFinishLine,
  type SoftwareKindSetup,
  type SoftwareModel,
  WORK_KINDS,
  type WorkKind,
} from '@whombat/core';
import type { CodeProjectSettingsResponse, SaveCodeProjectSettingsBody } from '@whombat/core/contracts';
import { ChevronDown, Plus } from 'lucide-react';
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { LoadErrorNote } from '../../app/runtime';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SkeletonRows } from '../../components/ListState';
import { SectionLabel } from '../../components/SectionLabel';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
import { useWebI18n, type WebTranslator } from '../../i18n/provider';
import { ModelPicker } from '../software/ModelPicker';
import s from '../software/Software.module.css';
import {
  COUNCIL_ROUNDS,
  EMPTY_KIND,
  isMissing,
  kindIsDefault,
  missingModels,
  modelKey,
  modelLine,
  nextModel,
  STOP_SCORES,
} from '../software/softwareModel';
import { Drawer, DrawerNote } from './Drawer';
import c from './ProjectSettingsDrawer.module.css';
import { pressFailed } from './parts';

export interface ProjectSettingsDrawerProps {
  burrow: string;
  project: CodeProjectRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type Options = readonly CouncilProviderOption[] | null;
type Source = 'same' | 'own';
/** The project's own models T3 Code can't run now, by `missingKey`. */
type Missing = ReadonlySet<string>;

const FINISH_LINES: readonly SoftwareFinishLine[] = ['pr', 'landed', 'beta'];

export function ProjectSettingsDrawer({ burrow, project, open, onOpenChange }: ProjectSettingsDrawerProps) {
  const { t } = useWebI18n();
  const assistant = useTheAgent(burrow).words.Name;
  // Asked only while it shows; the cache keeps the last answer for the next time it opens.
  const { data, error, refetch } = useCodeProjectSettings(burrow, open ? project.id : null);
  const name = project.name;
  return (
    <Drawer
      open={open}
      onOpenChange={onOpenChange}
      title={t('cpset.title', { name })}
      sub={t('cpset.sub', { name })}
      footer={
        <>
          <DrawerNote>{t('cpset.saved', { assistant })}</DrawerNote>
          <Button variant="primary" size="lg" onClick={() => onOpenChange(false)}>
            {t('sw.done')}
          </Button>
        </>
      }
    >
      {data ? (
        <SettingsBody burrow={burrow} project={project} data={data} assistant={assistant} />
      ) : error ? (
        <LoadErrorNote error={error} message={t('cpset.loadFailed')} onRetry={() => void refetch()} />
      ) : (
        <SkeletonRows count={5} lines={2} />
      )}
    </Drawer>
  );
}

/**
 * The page's choices as the person sees them: what they changed last, until the Whombat's answer to it is in. Saves go
 * one after another, so the last answer is the last change.
 */
function useSavedAsYouGo(burrow: string, project: CodeProjectRef, data: CodeProjectSettingsResponse) {
  const { t } = useWebI18n();
  const toast = useToast();
  const save = useSaveCodeProjectSettings(burrow, project.id);
  const [shown, setShown] = useState<SaveCodeProjectSettingsBody>({});
  const latest = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const send = (body: SaveCodeProjectSettingsBody) => {
    setShown((now) => ({ ...now, ...body }));
    latest.current += 1;
    const n = latest.current;
    queue.current = queue.current.then(async () => {
      try {
        await save.mutateAsync(body);
      } catch (err) {
        toast.show(pressFailed(err, t('cpset.saveFailed')));
      }
      // The answer (or, after a refusal, what is kept) shows once nothing newer waits.
      if (n === latest.current) setShown({});
    });
  };
  return {
    ownThreads: shown.ownThreads ?? data.ownThreads,
    overrides: (shown.overrides as ProjectSoftwareOverrides | undefined) ?? data.overrides,
    send,
  };
}

function SettingsBody({
  burrow,
  project,
  data,
  assistant,
}: {
  burrow: string;
  project: CodeProjectRef;
  data: CodeProjectSettingsResponse;
  assistant: string;
}) {
  const tr = useWebI18n();
  const { t, tx, locale } = tr;
  const ids = useId();
  const { ownThreads, overrides, send } = useSavedAsYouGo(burrow, project, data);
  const [openKind, setOpenKind] = useState<WorkKind | null>(null);
  const { setup, options } = data;
  const sits = data.council ?? [];
  // Read from what the Whombat last answered: its places are in the overrides it saw.
  const missing = useMemo(
    () =>
      missingModels(
        {
          ...data.setup,
          kinds: data.overrides.kinds,
          council: data.overrides.council ?? { ...data.setup.council, seats: [] },
        },
        data.missing ?? [],
      ),
    [data],
  );
  const name = project.name;

  const commit = (next: ProjectSoftwareOverrides) => send({ overrides: next });
  const setKindSource = (kind: WorkKind, source: Source) => {
    const kinds = { ...overrides.kinds };
    // Own starts from what Settings has for it now; Same leaves the kind out, so it follows Settings again.
    if (source === 'own') kinds[kind] = kinds[kind] ?? setup.kinds[kind] ?? EMPTY_KIND;
    else delete kinds[kind];
    commit({ ...overrides, kinds });
  };
  const changeKind = (kind: WorkKind, update: (k: SoftwareKindSetup) => SoftwareKindSetup) => {
    const own = overrides.kinds[kind];
    if (!own) return;
    const next = update(own);
    // Must agree means nothing without reviewers.
    const k = next.reviewers.length === 0 && next.mustAgree ? { ...next, mustAgree: false } : next;
    commit({ ...overrides, kinds: { ...overrides.kinds, [kind]: k } });
  };
  const setCouncilSource = (source: Source) =>
    commit({ ...overrides, council: source === 'own' ? (overrides.council ?? setup.council) : null });
  const changeCouncil = (update: (council: SoftwareCouncil) => SoftwareCouncil) => {
    if (overrides.council) commit({ ...overrides, council: update(overrides.council) });
  };

  const ownParts = [
    ...WORK_KINDS.filter((k) => overrides.kinds[k]).map((k) => t(`sw.kind.${k}`)),
    ...(overrides.council ? [t('cpset.owned.council')] : []),
    ...(project.repo && overrides.finishLine ? [t('cpset.owned.finishLine')] : []),
  ];
  const list = new Intl.ListFormat(locale, { type: 'conjunction' }).format(ownParts);

  return (
    <div className={c.body} data-project-settings={project.id}>
      <p className={c.owned} data-project-settings-owned="">
        {ownParts.length > 0 ? tx('cpset.owned', { name, list: <b>{list}</b> }) : t('cpset.ownedNone')}
      </p>
      {options === null ? (
        <p className={c.notice}>{data.t3 === 'not_connected' ? t('sw.needsT3') : t('sw.unreachable')}</p>
      ) : null}

      <section aria-labelledby={`${ids}-threads`}>
        <Heading id={`${ids}-threads`} first>
          {t('cpset.threads.title')}
        </Heading>
        <SwitchRow
          label={t('cpset.threads.switch', { assistant })}
          hint={ownThreads ? t('cpset.threads.on', { assistant }) : t('cpset.threads.off', { assistant })}
          checked={ownThreads}
          onChange={(next) => send({ ownThreads: next })}
        />
        <p className={cx(c.calm, c.never)}>{t('cpset.threads.never', { assistant })}</p>
      </section>

      <section aria-labelledby={`${ids}-kinds`} data-project-settings-kinds="">
        <Heading id={`${ids}-kinds`}>{t('sw.kinds.title')}</Heading>
        {WORK_KINDS.map((kind) => (
          <KindRow
            key={kind}
            kind={kind}
            name={name}
            assistant={assistant}
            own={overrides.kinds[kind] ?? null}
            settings={setup.kinds[kind] ?? EMPTY_KIND}
            options={options}
            missing={missing}
            open={openKind === kind}
            onOpen={(o) => setOpenKind(o ? kind : null)}
            onSource={(source) => setKindSource(kind, source)}
            onChange={(update) => changeKind(kind, update)}
          />
        ))}
      </section>

      <section aria-labelledby={`${ids}-council`} data-project-settings-council="">
        <Heading id={`${ids}-council`} source={overrides.council ? 'own' : 'same'}>
          {t('sw.council.title')}
        </Heading>
        <p className={cx(c.calm, c.lead)}>{t('cpset.council.hint', { assistant, name })}</p>
        <SourceChoice
          label={`${t('sw.council.title')} · ${t('cpset.source.label')}`}
          name={name}
          value={overrides.council ? 'own' : 'same'}
          onChange={setCouncilSource}
        />
        {overrides.council ? (
          <CouncilEditor
            council={overrides.council}
            options={options}
            missing={missing}
            sits={sits}
            onChange={changeCouncil}
          />
        ) : (
          <ReadOnly note={t('cpset.council.follows')}>
            {councilLine(setup.council, options, sits, tr)}
          </ReadOnly>
        )}
      </section>

      {project.repo ? (
        <FinishLine
          project={project}
          own={overrides.finishLine}
          settings={repoFinishLine(setup, project.repo)}
          onChange={(finishLine) => commit({ ...overrides, finishLine })}
        />
      ) : null}
    </div>
  );
}

/** A part's heading: its name, a rule, and where its choice comes from. */
function Heading({
  id,
  first = false,
  source,
  children,
}: {
  id: string;
  first?: boolean;
  source?: Source;
  children: ReactNode;
}) {
  return (
    <div className={cx(c.heading, first && c.first)}>
      <SectionLabel as="h3" id={id}>
        {children}
      </SectionLabel>
      <span className={c.rule} aria-hidden="true" />
      {source ? <SourceTag source={source} /> : null}
    </div>
  );
}

/** “Own” (filled) or “Settings” (outlined). */
function SourceTag({ source }: { source: Source }) {
  const { t } = useWebI18n();
  return (
    <span className={cx(c.src, source === 'own' ? c.srcOwn : c.srcSettings)} data-source={source}>
      {source === 'own' ? t('cpset.source.own') : t('cpset.source.settings')}
    </span>
  );
}

/** “Same as Settings” or “Own for {name}”. */
function SourceChoice({
  label,
  name,
  value,
  onChange,
}: {
  label: string;
  name: string;
  value: Source;
  onChange: (source: Source) => void;
}) {
  const { t } = useWebI18n();
  return (
    <SegmentedControl<Source>
      label={label}
      role="radiogroup"
      options={[
        { value: 'same', label: t('cpset.same') },
        { value: 'own', label: t('cpset.own', { name }) },
      ]}
      value={value}
      onChange={(next) => next !== value && onChange(next)}
    />
  );
}

/** What Settings has, in words, and that it follows Settings. */
function ReadOnly({ note, children }: { note: string; children: ReactNode }) {
  return (
    <div className={c.ro}>
      {children}
      <small className={c.roNote}>{note}</small>
    </div>
  );
}

/** A switch with its name and a line under it. */
function SwitchRow({
  label,
  hint,
  checked,
  disabled = false,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const ids = useId();
  return (
    <div className={c.switchRow}>
      <span className={c.switchText}>
        <label className={c.switchLabel} htmlFor={`${ids}-switch`}>
          {label}
        </label>
        <span className={c.switchHint} id={`${ids}-hint`}>
          {hint}
        </span>
      </span>
      <Toggle
        id={`${ids}-switch`}
        className={c.switch}
        checked={checked}
        disabled={disabled}
        aria-describedby={`${ids}-hint`}
        onCheckedChange={onChange}
      />
    </div>
  );
}

/** A part of an open kind or the council: its name and a line on the left, its pickers on the right. */
function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint: string;
  /** The one control it names (a select); without it the part names its group of pickers. */
  htmlFor?: string;
  children: ReactNode;
}) {
  const ids = useId();
  return (
    <div className={c.field}>
      <span className={c.fieldMain}>
        {htmlFor ? (
          <label className={c.fieldLabel} htmlFor={htmlFor}>
            {label}
          </label>
        ) : (
          <span className={c.fieldLabel} id={`${ids}-label`}>
            {label}
          </span>
        )}
        <small className={c.fieldHint}>{hint}</small>
      </span>
      <div className={c.fieldBody} {...(htmlFor ? {} : { role: 'group', 'aria-labelledby': `${ids}-label` })}>
        {children}
      </div>
    </div>
  );
}

/** A model's name as T3 Code gives it now, else as it was kept. */
function modelName(m: SoftwareModel | CouncilSeatSetup, options: Options): string {
  return (
    options?.find((p) => p.id === m.provider)?.models.find((x) => x.id === m.model)?.label ??
    m.modelLabel ??
    m.model
  );
}

/** A kind in one line: builder and effort · reviewers · must agree · fallback. */
function kindLine(k: SoftwareKindSetup, options: Options, { t, tp }: WebTranslator): string {
  if (kindIsDefault(k)) return t('sw.default');
  return [
    k.builder ? modelLine(k.builder, options) : t('sw.default'),
    k.reviewers.length > 0 ? tp('sw.summary.reviewers', k.reviewers.length) : null,
    k.reviewers.length > 0 && k.mustAgree ? t('sw.summary.mustAgree') : null,
    k.fallback ? t('sw.summary.fallback', { model: modelName(k.fallback, options) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Models by name, as one list (“A, B and C”). */
function namesOf(
  models: readonly (SoftwareModel | CouncilSeatSetup)[],
  options: Options,
  locale: string,
): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(
    models.map((m) => modelName(m, options)),
  );
}

/** T3 Code's own council, with who it sits now where that is known. */
function t3CouncilWords(
  sits: readonly CouncilSeatSetup[],
  options: Options,
  { t, locale }: WebTranslator,
): string {
  return sits.length > 0
    ? t('cpset.council.t3Sits', { who: namesOf(sits, options, locale) })
    : t('cpset.council.t3');
}

/** A council in one line: who sits · most rounds · stop score. */
function councilLine(
  council: SoftwareCouncil,
  options: Options,
  sits: readonly CouncilSeatSetup[],
  tr: WebTranslator,
): string {
  const { t, tp, locale } = tr;
  const who =
    council.seats.length > 0 ? namesOf(council.seats, options, locale) : t3CouncilWords(sits, options, tr);
  const score = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return [
    who,
    council.rounds !== null ? tp('cpset.council.rounds', council.rounds) : null,
    council.target !== null ? t('cpset.council.stopsAt', { score: score.format(council.target) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

function KindRow({
  kind,
  name,
  assistant,
  own,
  settings,
  options,
  missing,
  open,
  onOpen,
  onSource,
  onChange,
}: {
  kind: WorkKind;
  name: string;
  assistant: string;
  own: SoftwareKindSetup | null;
  settings: SoftwareKindSetup;
  options: Options;
  missing: Missing;
  open: boolean;
  onOpen: (open: boolean) => void;
  onSource: (source: Source) => void;
  onChange: (update: (k: SoftwareKindSetup) => SoftwareKindSetup) => void;
}) {
  const tr = useWebI18n();
  const { t } = tr;
  const ids = useId();
  const title = t(`sw.kind.${kind}`);
  const source: Source = own ? 'own' : 'same';
  const line = kindLine(own ?? settings, options, tr);
  return (
    <div className={c.kind} data-project-settings-kind={kind} data-source={source}>
      <button
        type="button"
        className={c.kindHead}
        aria-expanded={open}
        aria-controls={`${ids}-body`}
        onClick={() => onOpen(!open)}
      >
        <span className={c.kindText}>
          <span className={c.kindName}>{title}</span>
          <span className={c.kindLine}>{line}</span>
        </span>
        <SourceTag source={source} />
        <Icon icon={ChevronDown} size={16} className={cx(c.chevron, open && c.chevronOpen)} />
      </button>
      {open ? (
        <div className={c.kindBody} id={`${ids}-body`}>
          <SourceChoice
            label={`${title} · ${t('cpset.source.label')}`}
            name={name}
            value={source}
            onChange={onSource}
          />
          {own ? (
            <KindEditor
              title={title}
              kind={own}
              options={options}
              missing={missing}
              assistant={assistant}
              onChange={onChange}
            />
          ) : (
            <ReadOnly note={t('cpset.follows')}>{line}</ReadOnly>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** One kind's own builder, reviewers, whether they must agree, and fallback, as Settings edits them. */
function KindEditor({
  title,
  kind,
  options,
  missing,
  assistant,
  onChange,
}: {
  title: string;
  kind: SoftwareKindSetup;
  options: Options;
  missing: Missing;
  assistant: string;
  onChange: (update: (k: SoftwareKindSetup) => SoftwareKindSetup) => void;
}) {
  const { t } = useWebI18n();
  const reviewerKeys = kind.reviewers.map(modelKey);
  const canAdd = options !== null && kind.reviewers.length < SOFTWARE_REVIEWERS_MAX;
  return (
    <div className={c.editor}>
      <Field label={t('sw.builder')} hint={t('sw.builderHint')}>
        <ModelPicker
          label={`${title} · ${t('sw.builder')}`}
          value={kind.builder}
          options={options}
          missing={isMissing(missing, kind.builder)}
          empty={t('sw.default')}
          onChange={(builder) => onChange((k) => ({ ...k, builder }))}
        />
      </Field>
      <Field label={t('sw.reviewers')} hint={t('cpset.reviewersHint')}>
        {kind.reviewers.length === 0 ? <span className={c.calm}>{t('sw.noReviewers')}</span> : null}
        {kind.reviewers.map((r, i) => (
          <ModelPicker
            key={modelKey(r)}
            label={`${title} · ${t('sw.reviewer', { n: i + 1 })}`}
            value={r}
            options={options}
            missing={isMissing(missing, r)}
            taken={reviewerKeys}
            onChange={(next) =>
              next && onChange((k) => ({ ...k, reviewers: k.reviewers.map((x, j) => (j === i ? next : x)) }))
            }
            {...(options !== null && {
              onRemove: () => onChange((k) => ({ ...k, reviewers: k.reviewers.filter((_, j) => j !== i) })),
              removeLabel: t('sw.removeReviewer', { n: i + 1 }),
            })}
          />
        ))}
        {canAdd ? (
          <AddButton
            onClick={() =>
              onChange((k) => {
                const next = nextModel(options ?? [], k.reviewers);
                return next ? { ...k, reviewers: [...k.reviewers, next] } : k;
              })
            }
          >
            {t('sw.addReviewer')}
          </AddButton>
        ) : null}
      </Field>
      {kind.reviewers.length > 0 ? (
        <SwitchRow
          label={t('sw.mustAgree')}
          hint={t('sw.mustAgreeHint')}
          checked={kind.mustAgree}
          onChange={(mustAgree) => onChange((k) => ({ ...k, mustAgree }))}
        />
      ) : null}
      <Field label={t('sw.fallback')} hint={t('cpset.fallbackHint', { assistant })}>
        <ModelPicker
          label={`${title} · ${t('sw.fallback')}`}
          value={kind.fallback}
          options={options}
          missing={isMissing(missing, kind.fallback)}
          empty={t('sw.none')}
          onChange={(fallback) => onChange((k) => ({ ...k, fallback }))}
        />
      </Field>
    </div>
  );
}

/** The council's own members (two to four, or T3 Code's own), most rounds and stop score. */
function CouncilEditor({
  council,
  options,
  missing,
  sits,
  onChange,
}: {
  council: SoftwareCouncil;
  options: Options;
  missing: Missing;
  /** Who T3 Code's own council sits now. */
  sits: readonly CouncilSeatSetup[];
  onChange: (update: (council: SoftwareCouncil) => SoftwareCouncil) => void;
}) {
  const tr = useWebI18n();
  const { t, locale } = tr;
  const ids = useId();
  const keys = council.seats.map(modelKey);
  const score = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  // Picking needs two models T3 Code runs now.
  const canPick = options !== null && options.reduce((n, p) => n + p.models.length, 0) >= 2;
  const pickTwo = () =>
    onChange((cn) => {
      const first = options ? nextModel(options, []) : null;
      const second = first && options ? nextModel(options, [first]) : null;
      return first && second ? { ...cn, seats: [first, second] } : cn;
    });
  return (
    <div className={c.editor}>
      <Field label={t('sw.council.members')} hint={t('cpset.council.size')}>
        {council.seats.length === 0 ? (
          <>
            <span className={c.calm} data-council-sits={sits.length}>
              {sits.length > 0 ? t3CouncilWords(sits, options, tr) : t('sw.council.sitsUnknown')}
            </span>
            {canPick ? <AddButton onClick={pickTwo}>{t('cpset.council.pick')}</AddButton> : null}
          </>
        ) : (
          <>
            {council.seats.map((seat, i) => (
              <ModelPicker
                key={modelKey(seat)}
                label={t('sw.council.member', { n: i + 1 })}
                value={seat}
                options={options}
                missing={isMissing(missing, seat)}
                taken={keys}
                onChange={(next) =>
                  next && onChange((cn) => ({ ...cn, seats: cn.seats.map((x, j) => (j === i ? next : x)) }))
                }
                {...(options !== null &&
                  council.seats.length > 2 && {
                    onRemove: () => onChange((cn) => ({ ...cn, seats: cn.seats.filter((_, j) => j !== i) })),
                    removeLabel: t('sw.council.removeMember', { n: i + 1 }),
                  })}
              />
            ))}
            {options !== null && council.seats.length < COUNCIL_MEMBERS_MAX ? (
              <AddButton
                onClick={() =>
                  onChange((cn) => {
                    const next = nextModel(options, cn.seats);
                    return next ? { ...cn, seats: [...cn.seats, next] } : cn;
                  })
                }
              >
                {t('sw.council.addMember')}
              </AddButton>
            ) : null}
          </>
        )}
      </Field>
      <Field label={t('sw.council.rounds')} hint={t('cpset.council.roundsHint')} htmlFor={`${ids}-rounds`}>
        <select
          id={`${ids}-rounds`}
          className={cx(s.select, s.small)}
          value={council.rounds ?? ''}
          onChange={(e) => {
            const rounds = e.target.value ? Number(e.target.value) : null;
            onChange((cn) => ({ ...cn, rounds }));
          }}
        >
          <option value="">{t('cpset.council.itsOwn')}</option>
          {COUNCIL_ROUNDS.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('sw.council.target')} hint={t('cpset.council.targetHint')} htmlFor={`${ids}-target`}>
        <select
          id={`${ids}-target`}
          className={cx(s.select, s.small)}
          value={council.target ?? ''}
          onChange={(e) => {
            const target = e.target.value ? Number(e.target.value) : null;
            onChange((cn) => ({ ...cn, target }));
          }}
        >
          <option value="">{t('cpset.council.itsOwn')}</option>
          {STOP_SCORES.map((n) => (
            <option key={n} value={n}>
              {score.format(n)}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/**
 * How far a job in the project goes: Settings' line for its repository (null: the job's own words decide), or a line of
 * its own; null follows Settings again.
 */
function FinishLine({
  project,
  own,
  settings,
  onChange,
}: {
  project: CodeProjectRef;
  own: SoftwareFinishLine | null;
  settings: SoftwareFinishLine | null;
  onChange: (finishLine: SoftwareFinishLine | null) => void;
}) {
  const { t } = useWebI18n();
  const ids = useId();
  const source: Source = own ? 'own' : 'same';
  const title = t('sw.rules.finishLines');
  // Beta is for Whombat's own repository; a line kept from before still shows.
  const lines = FINISH_LINES.filter((f) => f !== 'beta' || project.beta || own === 'beta');
  return (
    <section aria-labelledby={`${ids}-title`} data-project-settings-finish={own ?? settings ?? ''}>
      <Heading id={`${ids}-title`} source={source}>
        {title}
      </Heading>
      <p className={cx(c.calm, c.lead)} id={`${ids}-hint`}>
        {t('cpset.finish.hint', { name: project.name })}
      </p>
      <SourceChoice
        label={`${title} · ${t('cpset.source.label')}`}
        name={project.name}
        value={source}
        // Own starts from Settings' line, else the shortest: a pull request.
        onChange={(next) => onChange(next === 'own' ? (settings ?? 'pr') : null)}
      />
      {own ? (
        <div className={c.editor}>
          <SegmentedControl<SoftwareFinishLine>
            label={title}
            role="radiogroup"
            describedBy={`${ids}-hint`}
            options={lines.map((f) => ({ value: f, label: t(`sw.rules.finish.${f}`) }))}
            value={own}
            onChange={(next) => next !== own && onChange(next)}
          />
        </div>
      ) : (
        <ReadOnly note={t('cpset.follows')}>
          {settings ? t(`sw.rules.finish.${settings}`) : t('sw.rules.noRepos')}
        </ReadOnly>
      )}
    </section>
  );
}

/** “+ Add a reviewer”, “+ Add a member”. */
function AddButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button variant="link" className={c.add} iconStart={<Icon icon={Plus} size={14} />} onClick={onClick}>
      {children}
    </Button>
  );
}
