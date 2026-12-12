/**
 * Finance's guided first-hour start (`/finance` when no business exists yet, and `/finance/setup` while steps are
 * open; docs/architecture/finance.md): four short steps (Your business, Where invoices arrive, Your bank, Your
 * accountant) with clear done/now/later states, a ready-to-copy email to the accountant shared with To do's setup
 * rows, and an end state telling the owner what Whombat is reading.
 */

import { Link, useNavigate } from '@tanstack/react-router';
import { financeFileSource } from '@whombat/client/finance/photo';
import {
  type FinanceUploaded,
  useFinanceBankAccounts,
  useFinanceChange,
  useFinanceMailSources,
  useFinanceStatements,
  useFinanceTodo,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import { todoTotal } from '@whombat/client/finance/review';
import { useConnectors, useSessionProtocol } from '@whombat/client/react';
import {
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAdministration,
  type FinanceAdministrationInput,
  type FinanceSetupFact,
  type FinanceTodoCounts,
  type OfficialFiler,
  type PeriodKey,
  type VatFiling,
  type VatPeriod,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  type AccountantEmailSpec,
  accountantCutoffPresets,
  accountantEmailSpec,
  type GuidedStartStep,
  type GuidedStartStepId,
  guidedStartSteps,
  isNoVatReturns,
  SHORT_NAME_MAX,
  shortNameOf,
  startDateFromAccountantDay,
  templateForForm,
} from '@whombat/core/finance';
import {
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_TODO_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Check, ChevronDown, ChevronRight, Copy, Mail } from 'lucide-react';
import { type FormEvent, useId, useRef, useState } from 'react';
import { copyText } from '../../components/CopyButton';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { BankLinkSetupModal, useBankLinkOn, useBankLinks } from './BankLink';
import { formKindOf, newBusinessDraft, savedDraft } from './BusinessForm';
import stripCss from './BusinessStrip.module.css';
import { settingsShows } from './bankLinkModel';
import { type FinanceFormat, ibanGroups } from './format';
import s from './GuidedStart.module.css';
import {
  ChoiceList,
  ChoiceOption,
  DossierLink,
  fin,
  Notice,
  Refusal,
  StatusChip,
  TabLink,
  today,
  useRefusalWords,
} from './parts';
import { BankAccountModal, MailSourceModal, mailFolderName } from './SettingsModals';
import { addedFilePurpose } from './uploadPurpose';
import { useUploadedInvoice } from './useUploadedInvoice';

const f = api.finance;

const LEGAL_FORMS = [
  'B.V.',
  'N.V.',
  'Eenmanszaak',
  'V.O.F.',
  'Maatschap',
  'Stichting',
  'Vereniging',
  'Coöperatie',
] as const;

const VAT_FILINGS: readonly VatFiling[] = ['returns', 'mixed', 'unity', 'kor', 'exempt'];
const VAT_PERIODS: readonly VatPeriod[] = ['month', 'quarter', 'year'];
const DUTCH_BANKS = ['ing', 'rabobank', 'abn', 'other'] as const;
type DutchBank = (typeof DUTCH_BANKS)[number];

interface StartLocalPrefs {
  mailSelf?: boolean;
}

function prefsKey(burrow: string): string {
  return `whombat:finance-start:${burrow}`;
}

function readPrefs(burrow: string): StartLocalPrefs {
  try {
    const raw = window.localStorage.getItem(prefsKey(burrow));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object') {
      const rec = parsed as Record<string, unknown>;
      return { mailSelf: rec.mailSelf === true };
    }
    return {};
  } catch {
    return {};
  }
}

function writePrefs(burrow: string, next: StartLocalPrefs): void {
  try {
    window.localStorage.setItem(prefsKey(burrow), JSON.stringify(next));
  } catch {
    // Storage may be blocked in private browsing; in-memory state still works for this session.
  }
}

/** Formats the ready-to-copy accountant email (subject + body) from structured facts. */
export function formatAccountantEmail(
  spec: AccountantEmailSpec,
  fmt: FinanceFormat,
  options: { includeVatReturns?: boolean } = {},
): { subject: string; body: string; mailto: string } {
  const { t } = fmt;
  const day = fmt.day(spec.startDate);
  const year = spec.startDate.slice(0, 4);
  const subject = t('fin.start.email.subject', { business: spec.businessName, day });
  const bullets: string[] = [
    spec.isYearStart
      ? t('fin.start.email.xafYearStart', { year, day })
      : t('fin.start.email.xafMidYear', { day }),
  ];
  if ((options.includeVatReturns && spec.filesVatReturns) || spec.earlierPeriods) {
    bullets.push(t('fin.start.email.vatReturns', { business: spec.businessName, day }));
  }
  if (spec.askVatFiling) {
    bullets.push(t('fin.start.email.vatFiling', { business: spec.businessName }));
  }
  const body = [
    t('fin.start.email.greeting'),
    '',
    t('fin.start.email.intro', { business: spec.businessName, day }),
    ...bullets,
    '',
    t('fin.start.email.signoff'),
  ].join('\n');
  const mailto = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  return { subject, body, mailto };
}

/**
 * The import that brings in the starting figures: a year's export (auditfile) opens on the fiscal year's first day,
 * so books that start later in the year take the starting figures as a CSV, as the email asks for them.
 */
export function openingImportKind(spec: Pick<AccountantEmailSpec, 'isYearStart'>): 'xaf' | 'opening_csv' {
  return spec.isYearStart ? 'xaf' : 'opening_csv';
}

/** Ready-to-copy email for the accountant, shared between Step 4 of Guided Start and To do's setup rows. */
export function AccountantEmailBox({
  spec,
  fmt,
  includeVatReturns = true,
  compact = false,
}: {
  spec: AccountantEmailSpec;
  fmt: FinanceFormat;
  includeVatReturns?: boolean;
  compact?: boolean;
}) {
  const { t } = fmt;
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const email = formatAccountantEmail(spec, fmt, { includeVatReturns });
  const copy = async () => {
    const full = `${t('fin.start.s4.emailSubjectLabel')}: ${email.subject}\n\n${email.body}`;
    const ok = await copyText(full);
    if (!ok) {
      toast.show(t('common.copyDenied'));
      return;
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div className={cx(s.emailCard, compact && s.emailCardCompact)} data-accountant-email="">
      <div className={s.emailHead}>
        <b>{t('fin.start.s4.emailTitle')}</b>
        <div className={s.actions}>
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            data-accountant-email-copy=""
            onClick={() => void copy()}
          >
            <Icon icon={copied ? Check : Copy} size={14} />
            {copied ? t('fin.start.s4.copied') : t('fin.start.s4.copy')}
          </button>
          <a href={email.mailto} className={cx(fin.btn, fin.small)} data-accountant-email-mailto="">
            <Icon icon={Mail} size={14} />
            {t('fin.start.s4.openMail')}
          </a>
        </div>
      </div>
      <p className={s.emailSubject}>
        <strong>{t('fin.start.s4.emailSubjectLabel')}:</strong> {email.subject}
      </p>
      <pre className={s.emailBody}>{email.body}</pre>
    </div>
  );
}

/**
 * Live guided-start state across FinanceScreen, FinanceHeader and Settings → Finance. It reads To do's setup facts of
 * every business itself (the header's business picker narrows To do, not the start), and counts as loaded only once
 * they are in, so a step never shows as done while they load.
 */
export function useGuidedStart(
  burrow: string,
  enabled: boolean,
  admins: readonly FinanceAdministration[],
  selectedStep?: GuidedStartStepId | null,
) {
  const hasBusiness = admins.length > 0;
  const active = enabled && hasBusiness;
  const todoBox = protocolAtLeast(useSessionProtocol(), FINANCE_TODO_MINOR);
  const mailSources = useFinanceMailSources(active ? { params: { burrow } } : null);
  const statements = useFinanceStatements(
    active ? { params: { burrow }, query: { latest: true, limit: 200 } } : null,
  );
  const todo = useFinanceTodo(active && todoBox ? { params: { burrow }, query: { limit: 1 } } : null);
  const todoSetup = todo.data?.setup;
  const bankLinkOn = useBankLinkOn();
  const bankLinks = useBankLinks(burrow);
  const [prefs, setPrefs] = useState<StartLocalPrefs>(() => readPrefs(burrow));

  const setMailSelf = (mailSelf: boolean) => {
    const next = { ...prefs, mailSelf };
    setPrefs(next);
    writePrefs(burrow, next);
  };

  const sources = mailSources.data?.sources ?? [];
  const statementList = statements.data?.statements ?? [];
  const linkList = bankLinkOn ? (bankLinks.data?.links ?? []) : [];
  const needsAccountantFiles =
    hasBusiness &&
    (todoSetup
      ? todoSetup.some((fact) => fact.kind === 'opening_balance' || fact.kind === 'earlier_returns')
      : false);
  // An older box without To do has no setup facts to wait for; a failed read doesn't hold the start back.
  const todoSettled = !todoBox || todo.isSuccess || todo.isError;
  const loaded = !active || (mailSources.isSuccess && statements.isSuccess && todoSettled);

  const guide = guidedStartSteps(
    {
      hasBusiness,
      hasMailSource: sources.length > 0,
      mailSelf: prefs.mailSelf === true,
      hasBankStatement: statementList.length > 0,
      hasBankLink: linkList.length > 0,
      needsAccountantFiles,
    },
    selectedStep,
  );

  return {
    ...guide,
    loaded,
    sources,
    statements: statementList,
    bankLinksData: bankLinkOn ? bankLinks.data : undefined,
    bankLinkOn,
    todoSetup,
    mailSelf: prefs.mailSelf === true,
    setMailSelf,
    setupOpen: loaded && !guide.allDone,
  };
}

/** Earliest books start date across the owner's businesses (used as mail default `activeFrom`). */
export function earliestStartDate(admins: readonly FinanceAdministration[]): string | undefined {
  let earliest: string | undefined;
  for (const a of admins) {
    if (!earliest || a.startDate < earliest) earliest = a.startDate;
  }
  return earliest;
}

export function GuidedStart({
  burrow,
  admins,
  counts,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  counts: FinanceTodoCounts | null;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const navigate = useNavigate();
  const [selected, setSelected] = useState<GuidedStartStepId | null>(null);
  const [finished, setFinished] = useState(false);
  const guide = useGuidedStart(burrow, true, admins, selected);
  const primary = admins[0] ?? null;
  // Only the documents Whombat is still reading: one already read waits in To do, which the end card names instead.
  const readingCount = counts?.reading ?? 0;
  const todoCount = counts ? todoTotal(counts) : 0;
  // Before the first business is saved, step 1's choice of who files says it.
  const [draftFiler, setDraftFiler] = useState<OfficialFiler | null>(null);
  // Step 4 is about the accountant only when one keeps a business's official books; else the owner's own figures.
  const ownBooks =
    admins.length > 0 ? admins.every((a) => a.officialFiler === 'whombat') : draftFiler === 'whombat';

  const openStep = (id: GuidedStartStepId) => {
    setFinished(false);
    setSelected(id);
  };

  const showEnd = admins.length > 0 && guide.loaded && (finished || (guide.allDone && selected === null));

  const stepSummary = (step: GuidedStartStep): string => {
    switch (step.id) {
      case 'business':
        if (admins.length === 1 && primary) {
          return t('fin.start.s1.doneLine', { business: primary.legalName, day: fmt.day(primary.startDate) });
        }
        if (admins.length > 1) return tp('fin.start.s1.doneMulti', admins.length);
        return t('fin.start.s1.line');
      case 'mail':
        if (guide.sources.length > 0) return tp('fin.start.s2.doneMail', guide.sources.length);
        if (guide.mailSelf) return t('fin.start.s2.doneManual');
        return t('fin.start.s2.line');
      case 'bank':
        if ((guide.bankLinksData?.links.length ?? 0) > 0) return t('fin.start.s3.doneLink');
        if (guide.statements.length > 0) return t('fin.start.s3.doneStatement');
        return t('fin.start.s3.line');
      case 'accountant':
        if (step.done) return t('fin.start.s4.doneLine');
        if (finished) return t(ownBooks ? 'fin.start.s4.laterLineOwn' : 'fin.start.s4.laterLine');
        if (ownBooks) {
          return primary
            ? t('fin.start.s4.lineOwn', { day: fmt.day(primary.startDate) })
            : t('fin.start.s4.lineOwnGeneric');
        }
        return primary
          ? t('fin.start.s4.line', { day: fmt.day(primary.startDate) })
          : t('fin.start.s4.lineGeneric');
    }
  };

  const chipTone = (state: GuidedStartStep['state']) =>
    state === 'done' ? 'ok' : state === 'now' ? 'warn' : 'off';

  return (
    <div className={cx(fin.body, s.wrap)} data-finance-start="">
      <div className={s.intro}>
        <div>
          <h2>{t('fin.start.title')}</h2>
          <p>{t('fin.start.lead')}</p>
        </div>
        {admins.length > 0 ? (
          <TabLink tab="overview" className={fin.linkish}>
            {t('fin.start.backFinance')}
          </TabLink>
        ) : null}
      </div>

      {showEnd ? (
        <section className={s.endCard} data-start-end="">
          <div className={s.endHead}>
            <span className={cx(s.num, s.numDone)} aria-hidden="true">
              <Icon icon={Check} size={15} />
            </span>
            <h2>{t('fin.start.end.title')}</h2>
          </div>
          <p
            className={s.endLine}
            data-start-reading={String(readingCount)}
            data-start-todo={String(todoCount)}
          >
            {todoCount > 0
              ? tp('fin.start.end.todo', todoCount)
              : readingCount > 0
                ? tp('fin.start.end.reading', readingCount)
                : t('fin.start.end.readingNone')}
          </p>
          {guide.openCount > 0 ? (
            <p className={fin.muted}>{tp('fin.start.end.openLater', guide.openCount)}</p>
          ) : null}
          <div className={s.actions}>
            <TabLink tab="overview" className={cx(fin.btn, fin.primary)}>
              {t('fin.start.end.openFinance')}
            </TabLink>
            <TabLink tab="todo" className={fin.btn}>
              {t('fin.start.end.openTodo')}
            </TabLink>
          </div>
        </section>
      ) : null}

      {/* Until what the steps read is in, a step can't say whether it is done. */}
      {!guide.loaded ? (
        <div className={s.steps} aria-busy="true" data-start-loading="" />
      ) : (
        <ol className={s.steps}>
          {guide.steps.map((step, index) => {
            const isOpen = !showEnd && guide.active === step.id;
            const displayState = step.done ? 'done' : showEnd ? 'later' : step.state;
            return (
              <li
                key={step.id}
                className={cx(s.stepCard, displayState === 'now' && s.stepNow)}
                data-start-step={step.id}
                data-start-state={displayState}
              >
                <button
                  type="button"
                  className={s.stepHead}
                  disabled={!step.unlocked}
                  aria-expanded={isOpen}
                  data-start-step-toggle={step.id}
                  onClick={() => openStep(step.id)}
                >
                  <span
                    className={cx(
                      s.num,
                      displayState === 'done' && s.numDone,
                      displayState === 'now' && s.numNow,
                    )}
                    aria-hidden="true"
                  >
                    {displayState === 'done' ? <Icon icon={Check} size={15} /> : index + 1}
                  </span>
                  <span className={s.stepTitles}>
                    <b>
                      {step.id === 'accountant' && ownBooks
                        ? t('fin.start.s4.titleOwn')
                        : t(`fin.start.s${index + 1}.title` as never)}
                    </b>
                    <small>{stepSummary(step)}</small>
                  </span>
                  <StatusChip tone={chipTone(displayState)}>
                    {t(`fin.start.state.${displayState}`)}
                  </StatusChip>
                </button>
                {isOpen ? (
                  <div className={s.stepBody}>
                    {step.id === 'business' ? (
                      <StepBusiness
                        burrow={burrow}
                        admins={admins}
                        fmt={fmt}
                        onCreated={() => {
                          setSelected('mail');
                          void navigate({
                            to: '/finance/$tab',
                            params: { tab: 'setup' },
                            replace: true,
                          } as never);
                        }}
                        onNext={() => setSelected('mail')}
                        onFiler={setDraftFiler}
                      />
                    ) : step.id === 'mail' ? (
                      <StepMail
                        burrow={burrow}
                        admins={admins}
                        sources={guide.sources}
                        mailSelf={guide.mailSelf}
                        fmt={fmt}
                        onChooseSelf={() => {
                          guide.setMailSelf(true);
                          setSelected('bank');
                        }}
                        onNext={() => setSelected('bank')}
                      />
                    ) : step.id === 'bank' && primary ? (
                      <StepBank
                        burrow={burrow}
                        admins={admins}
                        primary={primary}
                        bankLinksData={guide.bankLinksData}
                        bankLinkOn={guide.bankLinkOn}
                        firstInvoice={guide.mailSelf && guide.sources.length === 0}
                        fmt={fmt}
                        onNext={() => setSelected('accountant')}
                      />
                    ) : step.id === 'accountant' && primary ? (
                      <StepAccountant
                        admins={admins}
                        primary={primary}
                        todoSetup={guide.todoSetup}
                        done={step.done}
                        fmt={fmt}
                        onFinish={() => setFinished(true)}
                      />
                    ) : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

/* Step 1 · Your business ------------------------------------------------------------------------------------------ */

function StepBusiness({
  burrow,
  admins,
  fmt,
  onCreated,
  onNext,
  onFiler,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
  onCreated: () => void;
  onNext: () => void;
  /** Who files, as chosen while the business isn't saved yet. */
  onFiler: (filer: OfficialFiler) => void;
}) {
  const { t } = fmt;
  const protocol = useSessionProtocol();
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const eenmanszaakOn = protocolAtLeast(protocol, FINANCE_EENMANSZAAK_MINOR);
  const [adding, setAdding] = useState(admins.length === 0);
  const day = today();
  const presets = accountantCutoffPresets(day);
  const [cutoff, setCutoff] = useState<string>('');
  const [customStart, setCustomStart] = useState<string | null>(null);
  const [vatChoice, setVatChoice] = useState<VatFiling | 'ask'>('returns');
  const [moreOpen, setMoreOpen] = useState(false);
  const [missingName, setMissingName] = useState(false);
  const [draft, setDraft] = useState<FinanceAdministrationInput>(() => ({
    ...newBusinessDraft(day),
    ...(formsOn ? { formKind: 'bv', vatFiling: 'returns', vatCashScheme: false } : {}),
  }));
  const create = useFinanceChange(burrow, f.administrationsCreate);
  const nameId = useId();
  const formId = useId();
  const cutoffId = useId();
  const shortId = useId();
  const kvkId = useId();
  const vatIdInput = useId();
  const vatTaxId = useId();
  const yearStartId = useId();
  const startDateId = useId();

  if (admins.length > 0 && !adding) {
    return (
      <>
        <ul className={s.quietList}>
          {admins.map((a) => (
            <li key={a.id} className={s.quietItem}>
              <b>{a.legalName}</b>
              <small>
                {[a.legalForm, t('fin.set.since', { date: fmt.day(a.startDate) })]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </li>
          ))}
        </ul>
        <div className={s.actions}>
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onNext}>
            {t('fin.start.s2.continue')}
          </button>
          <button type="button" className={fin.btn} onClick={() => setAdding(true)}>
            {t('fin.start.s1.addAnother')}
          </button>
          <Link to="/settings" search={{ tab: 'finance' } as never} className={fin.linkish}>
            {t('fin.start.s1.editInSettings')}
          </Link>
        </div>
      </>
    );
  }

  const effectiveStartDate = customStart ?? startDateFromAccountantDay(cutoff || null, day);
  const formKind = draft.formKind ?? formKindOf(draft.legalForm);
  const chart = eenmanszaakOn ? templateForForm(formKind) : 'nl_small_business';
  const showVatPeriod = vatChoice !== 'ask' && !isNoVatReturns(vatChoice);

  const pickCutoff = (next: string) => {
    setCutoff(next);
    setCustomStart(null);
  };

  const presetLabel = (preset: { kind: 'last_quarter' | 'last_year'; date: string }) => {
    if (preset.kind === 'last_year') {
      return t('fin.start.s1.cutoffPresetLastYear', { year: preset.date.slice(0, 4) });
    }
    const m = Number(preset.date.slice(5, 7));
    const q = Math.ceil(m / 3);
    return t('fin.start.s1.cutoffPresetQuarter', {
      period: fmt.period(`${preset.date.slice(0, 4)}-Q${q}`),
    });
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!draft.legalName.trim()) {
      setMissingName(true);
      return;
    }
    setMissingName(false);
    const payload = savedDraft({
      ...draft,
      startDate: effectiveStartDate,
      ...(formsOn ? { formKind, vatFiling: vatChoice === 'ask' ? null : vatChoice } : {}),
    });
    if (!formsOn) {
      delete payload.formKind;
      delete payload.vatFiling;
      delete payload.vatCashScheme;
      delete payload.skippedRoles;
    }
    create.mutate(
      { body: { ...payload, chart } },
      {
        onSuccess: () => {
          setAdding(false);
          onCreated();
        },
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate className={s.stepBody} style={{ padding: 0, border: 0 }}>
      <div className={s.fieldGrid}>
        <div className={cx(fin.fld, s.full)}>
          <label htmlFor={nameId}>{t('fin.biz.legalName')}</label>
          <input
            id={nameId}
            className={fin.inp}
            value={draft.legalName}
            maxLength={200}
            required
            aria-invalid={missingName || undefined}
            data-start-legal-name=""
            onChange={(e) => {
              setMissingName(false);
              setDraft((d) => ({ ...d, legalName: e.target.value }));
            }}
          />
          <div className={fin.hint}>{t('fin.biz.legalNameHint')}</div>
        </div>

        <div className={fin.fld}>
          <label htmlFor={formId}>{t('fin.biz.legalForm')}</label>
          <select
            id={formId}
            className={fin.inp}
            value={draft.legalForm ?? 'B.V.'}
            data-start-legal-form=""
            onChange={(e) => {
              const legalForm = e.target.value;
              const kind = formKindOf(legalForm);
              setDraft((d) => ({ ...d, legalForm, ...(formsOn && kind ? { formKind: kind } : {}) }));
            }}
          >
            {LEGAL_FORMS.map((x) => (
              <option key={x} value={x}>
                {x}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className={s.choiceGroup}>
        <span className={fin.fldLabel}>{t('fin.start.s1.who')}</span>
        <ChoiceList label={t('fin.start.s1.who')} flush>
          {(['accountant', 'whombat'] as const satisfies readonly OfficialFiler[]).map((who) => (
            <ChoiceOption
              key={who}
              name="start-official-filer"
              checked={draft.officialFiler === who}
              onChoose={() => {
                setDraft((d) => ({ ...d, officialFiler: who }));
                onFiler(who);
                // Nobody to ask once the owner keeps the books: back to the plain default.
                if (who === 'whombat' && vatChoice === 'ask') setVatChoice('returns');
              }}
            >
              {t(`fin.start.s1.who.${who}`)}
              <small>{t(`fin.start.s1.who.${who}Hint`)}</small>
            </ChoiceOption>
          ))}
        </ChoiceList>
      </div>

      <div className={fin.fld}>
        <label htmlFor={cutoffId}>
          {t(draft.officialFiler === 'whombat' ? 'fin.start.s1.cutoffMe' : 'fin.start.s1.cutoff')}
        </label>
        <div className={s.cutoffRow}>
          <input
            id={cutoffId}
            type="date"
            className={cx(fin.inp, fin.dateNarrow)}
            value={cutoff}
            data-start-cutoff=""
            onChange={(e) => pickCutoff(e.target.value)}
          />
          {presets.map((preset) => (
            <button
              key={preset.date}
              type="button"
              className={s.preset}
              aria-pressed={!customStart && cutoff === preset.date}
              data-start-cutoff-preset={preset.date}
              onClick={() => pickCutoff(preset.date)}
            >
              {presetLabel(preset)}
            </button>
          ))}
          <button
            type="button"
            className={s.preset}
            aria-pressed={!customStart && cutoff === ''}
            data-start-cutoff-unknown=""
            onClick={() => pickCutoff('')}
          >
            {t('fin.start.s1.cutoffUnknown')}
          </button>
        </div>
        <p className={s.startPreview} data-start-books-date={effectiveStartDate}>
          {t('fin.start.s1.startsOn', { day: fmt.day(effectiveStartDate) })}
        </p>
        <div className={fin.hint}>{t('fin.start.s1.cutoffHint')}</div>
      </div>

      {formsOn ? (
        <div className={fin.fld}>
          <span className={fin.fldLabel}>{t('fin.biz.vatFiling')}</span>
          {/* The same pressed look and phone size as the form's other choices (the day the books start). */}
          {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
          <div className={stripCss.choices} role="group" aria-label={t('fin.biz.vatFiling')}>
            {VAT_FILINGS.map((filing) => (
              <button
                key={filing}
                type="button"
                className={s.preset}
                aria-pressed={vatChoice === filing}
                data-start-vat={filing}
                onClick={() => setVatChoice(filing)}
              >
                {t(`fin.biz.vatFiling.${filing}`)}
              </button>
            ))}
            {draft.officialFiler === 'whombat' ? null : (
              <button
                type="button"
                className={s.preset}
                aria-pressed={vatChoice === 'ask'}
                data-start-vat="ask"
                onClick={() => setVatChoice('ask')}
              >
                {t('fin.start.s1.vatAsk')}
              </button>
            )}
          </div>
          {vatChoice === 'ask' ? (
            <div className={fin.hint}>{t('fin.start.s1.vatAskHint')}</div>
          ) : (
            <div className={fin.hint}>{t('fin.biz.vatFilingHint')}</div>
          )}
        </div>
      ) : null}

      {showVatPeriod ? (
        <div className={fin.fld}>
          <span className={fin.fldLabel}>{t('fin.biz.vatEvery')}</span>
          {/* biome-ignore lint/a11y/useSemanticElements: segmented button group */}
          <div className={fin.seg} role="group" aria-label={t('fin.biz.vatEvery')}>
            {VAT_PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={draft.vatPeriod === p}
                data-start-vat-period={p}
                onClick={() => setDraft((d) => ({ ...d, vatPeriod: p }))}
              >
                {t(`fin.biz.every.${p}`)}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      <div className={s.fold} data-start-more-tax="">
        <button
          type="button"
          className={s.foldToggle}
          aria-expanded={moreOpen}
          data-start-more-tax-toggle=""
          onClick={() => setMoreOpen((o) => !o)}
        >
          <span>
            <b>{t('fin.start.s1.moreTax')}</b>
            <small>{t('fin.start.s1.moreTaxHint')}</small>
          </span>
          <Icon icon={moreOpen ? ChevronDown : ChevronRight} size={16} />
        </button>
        {moreOpen ? (
          <div className={s.foldBody}>
            <div className={fin.fld}>
              <label htmlFor={shortId}>{t('fin.biz.shortName')}</label>
              <input
                id={shortId}
                className={fin.inp}
                value={draft.name}
                maxLength={SHORT_NAME_MAX}
                placeholder={shortNameOf(draft.legalName) ?? ''}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor={kvkId}>{t('fin.biz.kvk')}</label>
              <input
                id={kvkId}
                className={cx(fin.inp, fin.inpMono)}
                inputMode="numeric"
                value={draft.registrationId ?? ''}
                maxLength={40}
                onChange={(e) => setDraft((d) => ({ ...d, registrationId: e.target.value || null }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor={vatIdInput}>{t('fin.biz.vatId')}</label>
              <input
                id={vatIdInput}
                className={cx(fin.inp, fin.inpMono)}
                value={draft.vatId ?? ''}
                maxLength={20}
                onChange={(e) => setDraft((d) => ({ ...d, vatId: e.target.value.toUpperCase() || null }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor={vatTaxId}>{t('fin.biz.vatTax')}</label>
              <input
                id={vatTaxId}
                className={cx(fin.inp, fin.inpMono)}
                value={draft.vatTaxNumber ?? ''}
                maxLength={20}
                onChange={(e) => setDraft((d) => ({ ...d, vatTaxNumber: e.target.value || null }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor={yearStartId}>{t('fin.biz.yearStarts')}</label>
              <select
                id={yearStartId}
                className={fin.inp}
                value={draft.fiscalYearStartMonth}
                onChange={(e) => setDraft((d) => ({ ...d, fiscalYearStartMonth: Number(e.target.value) }))}
              >
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>
                    {fmt.monthOnly(`2027-${String(m).padStart(2, '0')}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className={fin.fld}>
              <label htmlFor={startDateId}>{t('fin.biz.startDate')}</label>
              <input
                id={startDateId}
                type="date"
                className={fin.inp}
                value={effectiveStartDate}
                onChange={(e) => setCustomStart(e.target.value || null)}
              />
            </div>
          </div>
        ) : null}
      </div>

      <p className={fin.hint}>{t('fin.start.s1.standardAccounts')}</p>
      {missingName ? <p className={fin.formError}>{t('fin.biz.missingLegalName')}</p> : null}
      <Refusal error={create.error} />
      <div className={s.actions}>
        <button
          type="submit"
          className={cx(fin.btn, fin.primary)}
          disabled={create.isPending}
          data-start-save-business=""
        >
          {create.isPending ? t('fin.saving') : t('fin.start.s1.save')}
        </button>
        {admins.length > 0 ? (
          <button type="button" className={fin.btn} onClick={() => setAdding(false)}>
            {t('fin.cancel')}
          </button>
        ) : null}
      </div>
    </form>
  );
}

/* Step 2 · Where invoices arrive ---------------------------------------------------------------------------------- */

function StepMail({
  burrow,
  admins,
  sources,
  mailSelf,
  fmt,
  onChooseSelf,
  onNext,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  sources: ReturnType<typeof useGuidedStart>['sources'];
  mailSelf: boolean;
  fmt: FinanceFormat;
  onChooseSelf: () => void;
  onNext: () => void;
}) {
  const { t } = fmt;
  const connectors = useConnectors({}, { retry: false, staleTime: 60_000 });
  const mailboxes = (connectors.data?.connections ?? []).filter((c) => c.services.includes('mail'));
  const [modalOpen, setModalOpen] = useState(false);
  const emailOf = (id: string) => mailboxes.find((c) => c.id === id)?.email;
  const defaultFrom = earliestStartDate(admins);

  return (
    <>
      <p className={fin.txt}>{t('fin.start.s2.readOnly')}</p>
      {sources.length > 0 ? (
        <ul className={s.quietList}>
          {sources.map((src) => (
            <li key={src.id} className={s.quietItem}>
              <b>
                {emailOf(src.connectionId) ??
                  mailFolderName(t, src.provider, { id: src.folderId, name: src.folderName })}
              </b>
              <small>{t('fin.set.since', { date: fmt.day(src.activeFrom) })}</small>
            </li>
          ))}
        </ul>
      ) : null}

      {connectors.data && mailboxes.length === 0 ? <Notice>{t('fin.start.s2.noConnection')}</Notice> : null}

      <div className={s.actions}>
        {mailboxes.length > 0 || !connectors.data ? (
          <button
            type="button"
            className={cx(fin.btn, sources.length === 0 && fin.primary)}
            data-start-connect-mail=""
            onClick={() => setModalOpen(true)}
          >
            {sources.length > 0 ? t('fin.start.s2.addAnotherMail') : t('fin.start.s2.connectMail')}
          </button>
        ) : (
          <Link to="/settings" search={{ tab: 'connections' } as never} className={cx(fin.btn, fin.primary)}>
            {t('fin.start.s2.openConnections')}
          </Link>
        )}
        {sources.length > 0 ? (
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onNext}>
            {t('fin.start.s2.continue')}
          </button>
        ) : (
          <button
            type="button"
            className={fin.btn}
            aria-pressed={mailSelf}
            data-start-mail-self=""
            onClick={onChooseSelf}
          >
            {t('fin.start.s2.manual')}
          </button>
        )}
      </div>
      <p className={fin.hint}>{t('fin.start.s2.manualHint')}</p>

      {modalOpen ? (
        <MailSourceModal
          burrow={burrow}
          admins={admins}
          source={null}
          sources={sources}
          defaultFrom={defaultFrom}
          onClose={() => setModalOpen(false)}
        />
      ) : null}
    </>
  );
}

/* Step 3 · Your bank ---------------------------------------------------------------------------------------------- */

function StepBank({
  burrow,
  admins,
  primary,
  bankLinksData,
  bankLinkOn,
  firstInvoice,
  fmt,
  onNext,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  primary: FinanceAdministration;
  bankLinksData: ReturnType<typeof useGuidedStart>['bankLinksData'];
  bankLinkOn: boolean;
  /** The owner adds files themselves: offer their first invoice here, to see what Whombat makes of it. */
  firstInvoice: boolean;
  fmt: FinanceFormat;
  onNext: () => void;
}) {
  const { t } = fmt;
  const banks = useFinanceBankAccounts({ params: { burrow }, query: {} });
  const list = banks.data?.bankAccounts ?? [];
  const [selectedBank, setSelectedBank] = useState<DutchBank>('ing');
  const [addAccountOpen, setAddAccountOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const canLink = bankLinkOn && settingsShows(bankLinksData).add;

  return (
    <>
      {firstInvoice ? <FirstInvoice burrow={burrow} admins={admins} fmt={fmt} /> : null}
      {list.length === 0 ? (
        <p className={fin.txt}>{t('fin.start.s3.noAccount')}</p>
      ) : (
        <ul className={s.quietList}>
          {list.map((b) => (
            <li key={b.id} className={s.quietItem}>
              <b>{ibanGroups(b.iban)}</b>
              <small>{b.name}</small>
            </li>
          ))}
        </ul>
      )}

      <div className={s.bankBox} data-start-bank-help="">
        <h4>{t('fin.start.s3.howTitle')}</h4>
        {/* biome-ignore lint/a11y/useSemanticElements: bank picker buttons */}
        <div className={s.cutoffRow} role="group" aria-label={t('fin.start.s3.howTitle')}>
          {DUTCH_BANKS.map((bank) => (
            <button
              key={bank}
              type="button"
              className={s.preset}
              aria-pressed={selectedBank === bank}
              data-start-bank-guide={bank}
              onClick={() => setSelectedBank(bank)}
            >
              {t(`fin.start.s3.bank.${bank}`)}
            </button>
          ))}
        </div>
        <p className={s.bankText} data-start-bank-guide-text={selectedBank}>
          {t(`fin.start.s3.bank.${selectedBank}Text`, { day: fmt.day(primary.startDate) })}
        </p>
      </div>

      <div className={s.actions}>
        {list.length === 0 ? (
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            data-start-add-bank=""
            onClick={() => setAddAccountOpen(true)}
          >
            {t('fin.start.s3.addAccount')}
          </button>
        ) : (
          <TabLink
            tab="import"
            search={{ admin: primary.id, kind: 'camt053' }}
            className={cx(fin.btn, fin.primary)}
            data-start-import-statement=""
          >
            {t('fin.start.s3.importStatement')}
          </TabLink>
        )}
        {list.length > 0 ? (
          <button
            type="button"
            className={fin.btn}
            data-start-add-bank=""
            onClick={() => setAddAccountOpen(true)}
          >
            {t('fin.start.s3.addAccount')}
          </button>
        ) : null}
        {canLink ? (
          <button type="button" className={fin.btn} data-start-bank-link="" onClick={() => setLinkOpen(true)}>
            {t('fin.start.s3.linkBank')}
          </button>
        ) : null}
        <button type="button" className={fin.btn} data-start-bank-later="" onClick={onNext}>
          {t('fin.start.s3.later')}
        </button>
      </div>
      {canLink ? <p className={fin.hint}>{t('fin.start.s3.linkBankHint')}</p> : null}

      {addAccountOpen ? (
        <BankAccountModal
          burrow={burrow}
          admins={admins}
          account={null}
          defaultAdminId={primary.id}
          onClose={() => setAddAccountOpen(false)}
        />
      ) : null}
      {linkOpen ? (
        <BankLinkSetupModal
          burrow={burrow}
          links={bankLinksData}
          fmt={fmt}
          onClose={() => setLinkOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * An optional first invoice, for an owner who adds files themselves: the same file choice as Finance's Add menu, then
 * what Whombat read from it, the business it is in and what is left for the owner, with a link to its page. Nothing is
 * booked here: its page keeps every check before booking. Skipping it is just going on with the step.
 */
function FirstInvoice({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const input = useRef<HTMLInputElement>(null);
  const { upload } = useFinanceUpload(burrow);
  const refusal = useRefusalWords();
  const receiptsOn = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [sent, setSent] = useState<FinanceUploaded | null>(null);
  const { dossier, waiting: reading, delayed } = useUploadedInvoice(burrow, sent);
  const send = (file: File | undefined) => {
    if (!file) return;
    setFailed(null);
    if (file.size > FINANCE_DOCUMENT_MAX_BYTES) {
      setFailed(t('fin.add.failed', { name: file.name, why: t('fin.err.too_large') }));
      return;
    }
    setSending(true);
    // With one business it goes there; with more, Whombat picks the business from what the invoice says.
    const only = admins.length === 1 ? admins[0]?.id : undefined;
    financeFileSource(file)
      .then((source) =>
        upload(source, { purpose: addedFilePurpose(file, receiptsOn), administrationId: only }),
      )
      .then(
        (done) => setSent(done),
        (error) => setFailed(t('fin.add.failed', { name: file.name, why: refusal(error) })),
      )
      .finally(() => setSending(false));
  };

  // An older box may not say which document it stored: then this only says it was added.
  const fields = dossier && !reading ? dossier.fields : null;
  const party = fields
    ? dossier?.kind === 'sales_invoice' || dossier?.kind === 'sales_credit_note'
      ? fields.buyer.name
      : fields.supplier.name
    : null;
  const readLine = fields
    ? [
        party,
        fields.invoiceNumber,
        fields.totalGross !== null ? fmt.money(fields.totalGross, fields.currency) : null,
        fields.issueDate ? fmt.day(fields.issueDate) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const business = dossier?.administrationId
    ? (admins.find((a) => a.id === dossier.administrationId)?.name ?? null)
    : null;
  const open = dossier ? dossier.questions.filter((q) => q.status === 'open').length : 0;
  const left = !dossier
    ? null
    : dossier.problem
      ? t('fin.start.first.unreadable')
      : dossier.status === 'duplicate' || sent?.duplicate
        ? t('fin.start.first.duplicate')
        : dossier.status === 'not_invoice'
          ? t('fin.start.first.notInvoice')
          : dossier.status === 'booked'
            ? t('fin.start.first.booked')
            : !dossier.administrationId
              ? t('fin.start.first.whichBusiness')
              : open > 0
                ? tp('fin.start.first.questions', open)
                : t('fin.start.first.check');

  return (
    <div
      className={s.bankBox}
      data-start-first-invoice={reading ? 'reading' : dossier ? 'read' : sent ? 'sent' : 'offer'}
    >
      <h4>{t('fin.start.first.title')}</h4>
      {sent === null ? (
        <>
          <p className={s.bankText}>{t('fin.start.first.line')}</p>
          <div className={s.actions}>
            <button
              type="button"
              className={fin.btn}
              disabled={sending}
              data-start-first-add=""
              onClick={() => input.current?.click()}
            >
              {sending ? tp('fin.add.sending', 1) : t('fin.start.first.add')}
            </button>
          </div>
          <input
            ref={input}
            type="file"
            accept="application/pdf,.pdf,application/xml,text/xml,.xml,image/*"
            className={fin.hiddenInput}
            tabIndex={-1}
            aria-hidden="true"
            data-start-first-input=""
            onChange={(e) => {
              send(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </>
      ) : reading ? (
        <p className={s.bankText} role="status">
          {t(delayed ? 'fin.inv.readLater' : 'fin.start.first.reading')}
        </p>
      ) : dossier ? (
        <>
          <ul className={s.quietList} role="status">
            <li className={s.quietItem} data-start-first-read="">
              <b>{readLine || t(`fin.kind.${dossier.kind}`)}</b>
              <small>{t(`fin.kind.${dossier.kind}`)}</small>
            </li>
            <li className={s.quietItem} data-start-first-business={dossier.administrationId ?? ''}>
              <b>{business ?? t('fin.start.first.noBusiness')}</b>
              <small>{t('fin.start.first.business')}</small>
            </li>
          </ul>
          <p className={s.bankText} data-start-first-left="">
            {left}{' '}
            <DossierLink id={dossier.id} className={fin.linkish}>
              {t('fin.start.first.open')}
            </DossierLink>
          </p>
        </>
      ) : (
        <p className={s.bankText} role="status">
          {tp('fin.add.sent', 1)}
        </p>
      )}
      {failed ? (
        <p className={fin.rowError} role="alert">
          {failed}
        </p>
      ) : null}
    </div>
  );
}

/* Step 4 · Your accountant ---------------------------------------------------------------------------------------- */

function StepAccountant({
  admins,
  primary,
  todoSetup,
  done,
  fmt,
  onFinish,
}: {
  admins: FinanceAdministration[];
  primary: FinanceAdministration;
  todoSetup: readonly FinanceSetupFact[] | undefined;
  done: boolean;
  fmt: FinanceFormat;
  onFinish: () => void;
}) {
  const { t } = fmt;
  const [adminId, setAdminId] = useState(primary.id);
  const admin = admins.find((a) => a.id === adminId) ?? primary;
  const earlierPeriods: PeriodKey[] = [];
  for (const fact of todoSetup ?? []) {
    if (fact.administrationId === admin.id && fact.kind === 'earlier_returns') {
      earlierPeriods.push(fact.first, fact.last);
    }
  }
  const spec = accountantEmailSpec({
    businessName: admin.legalName,
    startDate: admin.startDate,
    fiscalYearStartMonth: admin.fiscalYearStartMonth,
    // Null is “I'll ask my accountant”, so the email asks; an older box that doesn't send it leaves it out.
    vatFiling: admin.vatFiling,
    earlierPeriods,
  });
  // An owner who keeps the official books has no accountant to write to: their own figures, in their words.
  const ownBooks = admin.officialFiler === 'whombat';

  return (
    <>
      {admins.length > 1 ? (
        <div className={s.cutoffRow}>
          {admins.map((a) => (
            <button
              key={a.id}
              type="button"
              className={s.preset}
              aria-pressed={admin.id === a.id}
              onClick={() => setAdminId(a.id)}
            >
              {a.name}
            </button>
          ))}
        </div>
      ) : null}
      {ownBooks ? (
        <p className={fin.muted} data-start-own-books="">
          {t(spec.isYearStart ? 'fin.start.s4.ownYearStart' : 'fin.start.s4.ownMidYear', {
            day: fmt.day(spec.startDate),
            year: spec.startDate.slice(0, 4),
          })}
        </p>
      ) : (
        <AccountantEmailBox spec={spec} fmt={fmt} includeVatReturns />
      )}
      <div className={s.actions}>
        <TabLink
          tab="import"
          search={{ admin: admin.id, kind: openingImportKind(spec) }}
          className={cx(fin.btn, !done && fin.primary)}
          data-start-import-accountant={openingImportKind(spec)}
        >
          {/* Books that start within the year take their starting figures as a CSV, whoever sends them. */}
          {t(ownBooks || !spec.isYearStart ? 'fin.start.s4.importOwn' : 'fin.start.s4.importFile')}
        </TabLink>
        <button
          type="button"
          className={cx(fin.btn, done && fin.primary)}
          data-start-accountant-later=""
          onClick={onFinish}
        >
          {done ? t('fin.start.s4.finish') : t('fin.start.s4.later')}
        </button>
      </div>
    </>
  );
}
