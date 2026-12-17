/**
 * One of the accountant's documents (Whombat finance.md, “The accountant's documents”): what it is, its period, how it
 * was read and its state, every figure Finance took from it with where it stands in the file (a filing's concept and
 * context, the gateway's element, a page and the words around it, or the owner's own word), the other files of its
 * filing, what Finance found, and the owner's answers about it. Every answer carries the version the owner saw, so two
 * screens never overwrite each other unseen. A VAT box figure says “To check” while Whombat infers which box it is.
 */
import {
  ACCOUNTANT_ROLE_ORDER,
  businessesFor,
  canReadWithAi,
  describedRole,
  factToCheck,
  isOwnPapers,
} from '@whombat/client/finance';
import {
  useFinanceAccountantFile,
  useFinanceAccountantFileAct,
} from '@whombat/client/finance/accountant-react';
import {
  AccountantDocKind,
  type AccountantFact,
  type AccountantFileRole,
  type FinanceAccountantFile,
  type FinanceAdministration,
} from '@whombat/core';
import type { FinanceAccountantFileActBody } from '@whombat/core/contracts';
import { ChevronLeft, Ellipsis, Sparkles } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './Accountant.module.css';
import { AccountantFindingsCard, ToCheck } from './AccountantFindings';
import { FileButton } from './AccountantParts';
import {
  accountantFormat,
  evidenceWords,
  factCode,
  factName,
  factValue,
  kindWords,
  periodWords,
  readStateTone,
} from './accountantWords';
import type { FinanceFormat } from './format';
import {
  ChoiceList,
  ChoiceOption,
  EmptyCard,
  FinanceModal,
  fin,
  Notice,
  PlainSelect,
  Refusal,
  StatusChip,
  useRefusalWords,
} from './parts';

type Dialog = 'assign' | 'describe' | 'period' | 'private' | 'remove' | 'current';
type Action = FinanceAccountantFileActBody['action'];

export function AccountantFilePage({
  burrow,
  admins,
  fileId,
  fmt,
  onBack,
  onOpenFile,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  fileId: string;
  fmt: FinanceFormat;
  onBack: () => void;
  onOpenFile: (fileId: string) => void;
}) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const view = useFinanceAccountantFile(burrow, fileId);
  const act = useFinanceAccountantFileAct(burrow);
  const refused = useRefusalWords();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [menu, setMenu] = useState(false);
  const back = (
    <button type="button" className={fin.back} onClick={onBack} data-accountant-back="">
      <Icon icon={ChevronLeft} size={16} />
      {t('fin.acd.back')}
    </button>
  );
  if (view.error && !view.data)
    return (
      <div>
        {back}
        <EmptyCard title={refused(view.error)} />
      </div>
    );
  if (!view.data) return <div>{back}</div>;
  const { file, facts, related, findings } = view.data;
  const admin = admins.find((a) => a.id === file.administrationId) ?? null;
  const aiOn = admin?.aiReading?.enabled === true;
  const readable = canReadWithAi(file, aiOn);
  // Marked private by the owner or found to be a person's own: the box says so with the same problem either way.
  const own = isOwnPapers(file);
  const newer = file.supersededBy ? (related.find((r) => r.id === file.supersededBy) ?? null) : null;
  const send = (action: Action, after?: () => void) => {
    setMenu(false);
    act.mutate(
      { params: { fileId: file.id }, body: { expectedVersion: file.version, action } },
      {
        onSuccess: () => {
          setDialog(null);
          after?.();
        },
      },
    );
  };
  const choose = (d: Dialog) => {
    setMenu(false);
    act.reset();
    setDialog(d);
  };
  const period = periodWords(file, words);
  const sub = [kindWords(file.kind, words), period, admin?.legalName ?? t('fin.acd.noBusiness')]
    .filter(Boolean)
    .join(' · ');

  return (
    <div data-accountant-file-page={file.id}>
      {back}
      <div className={fin.top}>
        <div className={css.titleRow}>
          <h1 className={cx(fin.title, fin.titleSmall)}>{file.name}</h1>
          <StatusChip tone={readStateTone(file.readState)}>{t(`fin.acd.state.${file.readState}`)}</StatusChip>
        </div>
        <div className={fin.acts}>
          {readable ? (
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={act.isPending}
              onClick={() => send({ type: 'read_with_ai' })}
              data-accountant-act="read_with_ai"
            >
              <Icon icon={Sparkles} size={16} />
              {t('fin.acd.act.readAi')}
            </button>
          ) : null}
          {!file.administrationId && !own ? (
            <button type="button" className={fin.btn} onClick={() => choose('assign')}>
              {t('fin.acd.act.assign')}
            </button>
          ) : null}
          <span className={fin.menuWrap}>
            <button
              type="button"
              className={fin.btn}
              aria-label={t('fin.acd.act.more')}
              aria-expanded={menu}
              aria-haspopup="menu"
              onClick={() => setMenu((m) => !m)}
              data-accountant-menu=""
            >
              <Icon icon={Ellipsis} size={18} />
            </button>
            {menu ? (
              <span className={fin.menu} role="menu">
                <MenuItem onClick={() => choose('assign')} act="assign">
                  {t('fin.acd.act.assign')}
                </MenuItem>
                <MenuItem onClick={() => choose('describe')} act="describe">
                  {t('fin.acd.act.describe')}
                </MenuItem>
                <MenuItem onClick={() => choose('period')} act="set_period">
                  {t('fin.acd.act.setPeriod')}
                </MenuItem>
                {file.supersededBy ? (
                  <MenuItem onClick={() => choose('current')} act="make_current">
                    {t('fin.acd.act.makeCurrent')}
                  </MenuItem>
                ) : null}
                {!own ? (
                  <MenuItem onClick={() => choose('private')} act="private">
                    {t('fin.acd.act.private')}
                  </MenuItem>
                ) : null}
                <MenuItem onClick={() => choose('remove')} act="remove">
                  {t('fin.acd.act.remove')}
                </MenuItem>
              </span>
            ) : null}
          </span>
        </div>
      </div>
      <p className={fin.sub}>{sub}</p>
      {file.problems.length ? (
        <p className={cx(css.chips, css.problemChips)} data-accountant-problems="">
          {file.problems.map((p, i) => (
            <StatusChip key={`${p.code}:${p.at ?? i}`} tone="warn">
              {t(`fin.acd.problem.${p.code}`)}
            </StatusChip>
          ))}
        </p>
      ) : null}
      {dialog ? null : <Refusal error={act.error} />}
      <div className={fin.body}>
        {file.readState === 'reading' ? <Notice>{t('fin.acd.readingNote')}</Notice> : null}
        {file.readState === 'refused' ? <Notice warn>{t('fin.acd.refusedNote')}</Notice> : null}
        {own ? <Notice>{t('fin.acd.privateNote')}</Notice> : null}
        {newer ? (
          <Notice>
            <span className={css.noteRow}>
              <span>{t('fin.acd.newer', { name: newer.name })}</span>
              <button type="button" className={cx(fin.btn, fin.small)} onClick={() => onOpenFile(newer.id)}>
                {t('fin.acd.showDoc')}
              </button>
            </span>
          </Notice>
        ) : null}
        {findings.length ? (
          <AccountantFindingsCard
            burrow={burrow}
            findings={findings}
            fmt={fmt}
            openFileId={file.id}
            onOpenFile={onOpenFile}
          />
        ) : null}
        {file.explanation ? (
          <section className={fin.card} data-accountant-explanation="">
            <div className={fin.ch}>
              <h3>{t('fin.acd.aiSays')}</h3>
              <span className={fin.chRight}>
                <span className={cx(fin.src, fin.srcAi)} title={t('fin.acd.srcTitle.ai')}>
                  {t('fin.acd.src.ai')}
                </span>
              </span>
            </div>
            <p className={css.explain}>{file.explanation}</p>
          </section>
        ) : null}
        <div className={fin.two}>
          <Details file={file} admin={admin} fmt={fmt} />
          <Related file={file} related={related} fmt={fmt} onOpenFile={onOpenFile} />
        </div>
        <Facts facts={facts} fmt={fmt} />
      </div>
      {dialog === 'assign' ? (
        <AssignDialog
          file={file}
          admins={admins}
          fmt={fmt}
          busy={act.isPending}
          error={act.error}
          onClose={() => setDialog(null)}
          onSave={(administrationId) => send({ type: 'assign', administrationId })}
        />
      ) : dialog === 'describe' ? (
        <DescribeDialog
          file={file}
          fmt={fmt}
          busy={act.isPending}
          error={act.error}
          onClose={() => setDialog(null)}
          onSave={(kind, role) => send({ type: 'describe', kind, role })}
        />
      ) : dialog === 'period' ? (
        <PeriodDialog
          file={file}
          fmt={fmt}
          busy={act.isPending}
          error={act.error}
          onClose={() => setDialog(null)}
          onSave={(from, to) => send({ type: 'set_period', period: { from, to } })}
        />
      ) : dialog ? (
        <Confirm
          title={t(
            dialog === 'private'
              ? 'fin.acd.privateTitle'
              : dialog === 'remove'
                ? 'fin.acd.removeTitle'
                : 'fin.acd.currentTitle',
          )}
          line={
            dialog === 'private'
              ? t('fin.acd.privateLine')
              : dialog === 'remove'
                ? t('fin.acd.removeLine')
                : t('fin.acd.currentLine', { name: newer?.name ?? '' })
          }
          yes={t(
            dialog === 'private'
              ? 'fin.acd.privateYes'
              : dialog === 'remove'
                ? 'fin.acd.act.remove'
                : 'fin.acd.currentYes',
          )}
          fmt={fmt}
          busy={act.isPending}
          error={act.error}
          onClose={() => setDialog(null)}
          onYes={() =>
            dialog === 'private'
              ? send({ type: 'private' })
              : dialog === 'remove'
                ? send({ type: 'remove' }, onBack)
                : send({ type: 'make_current' })
          }
        />
      ) : null}
    </div>
  );
}

function MenuItem({ onClick, act, children }: { onClick: () => void; act: string; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" onClick={onClick} data-accountant-act={act}>
      {children}
    </button>
  );
}

/** What the file is and where it came from. */
function Details({
  file,
  admin,
  fmt,
}: {
  file: FinanceAccountantFile;
  admin: FinanceAdministration | null;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const ids = file.identifiers;
  const numbers = [...ids.vatNumbers, ...ids.rsins, ...ids.kvks];
  const day = (at: string | null) => (at && /^\d{4}-\d{2}-\d{2}/.test(at) ? fmt.day(at.slice(0, 10)) : null);
  const made = day(file.madeAt);
  return (
    <section className={fin.card} data-accountant-details="">
      <div className={fin.ch}>
        <h3>{t('fin.acd.details')}</h3>
      </div>
      <table className={css.meta}>
        <tbody>
          <MetaRow label={t('fin.acd.f.kind')}>
            {kindWords(file.kind, words)}
            {file.role !== 'main' ? <small>{t(`fin.acd.role.${file.role}`)}</small> : null}
          </MetaRow>
          <MetaRow label={t('fin.acd.f.period')}>{periodWords(file, words) || t('fin.none')}</MetaRow>
          <MetaRow label={t('fin.acd.f.read')}>
            {t(`fin.acd.state.${file.readState}`)}
            {file.readSource ? <small>{t(`fin.acd.srcTitle.${file.readSource}`)}</small> : null}
          </MetaRow>
          <MetaRow label={t('fin.acd.f.business')}>{admin?.legalName ?? t('fin.acd.noBusiness')}</MetaRow>
          {file.reference ? (
            <MetaRow label={t('fin.acd.f.reference')}>
              <span className={fin.mono}>{file.reference}</span>
            </MetaRow>
          ) : null}
          {made ? <MetaRow label={t('fin.acd.f.made')}>{made}</MetaRow> : null}
          <MetaRow label={t('fin.acd.f.added')}>{day(file.addedAt) ?? t('fin.none')}</MetaRow>
          {numbers.length || ids.privatePerson ? (
            <MetaRow label={t('fin.acd.f.numbers')}>
              {numbers.length ? <span className={fin.mono}>{numbers.join(', ')}</span> : null}
              {ids.privatePerson ? <small>{t('fin.acd.privateNumber')}</small> : null}
            </MetaRow>
          ) : null}
          <MetaRow label={t('fin.acd.f.file')}>{`${file.mediaType} · ${fmt.size(file.size)}`}</MetaRow>
          {file.path ? (
            <MetaRow label={t('fin.acd.f.where')}>
              <span className={css.evidence}>{file.path}</span>
            </MetaRow>
          ) : null}
        </tbody>
      </table>
    </section>
  );
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      <td>{children}</td>
    </tr>
  );
}

/** The other files of the same filing. */
function Related({
  file,
  related,
  fmt,
  onOpenFile,
}: {
  file: FinanceAccountantFile;
  related: readonly FinanceAccountantFile[];
  fmt: FinanceFormat;
  onOpenFile: (fileId: string) => void;
}) {
  const { t } = fmt;
  const others = related.filter((r) => r.id !== file.id);
  return (
    <section className={fin.card} data-accountant-related={others.length}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.acd.related')}</h3>
          <small>{t('fin.acd.relatedLine')}</small>
        </div>
      </div>
      <ul className={css.files}>
        {others.map((r) => (
          <li key={r.id}>
            <FileButton file={r} fmt={fmt} onOpen={onOpenFile} flat role />
          </li>
        ))}
      </ul>
      {others.length ? null : <p className={css.explain}>{t('fin.none')}</p>}
    </section>
  );
}

/** Every figure taken from the file, with where it stands in it. */
function Facts({ facts, fmt }: { facts: readonly AccountantFact[]; fmt: FinanceFormat }) {
  const { t, tp } = fmt;
  const words = accountantFormat(fmt);
  return (
    <section className={fin.card} data-accountant-facts={facts.length}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.acd.facts')}</h3>
          <small>{facts.length ? tp('fin.acd.factsLine', facts.length) : t('fin.acd.factsNone')}</small>
        </div>
      </div>
      {facts.length ? (
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th colSpan={2}>{t('fin.acd.col.figure')}</th>
                <th className={fin.num}>{t('fin.acd.col.value')}</th>
                <th>{t('fin.acd.col.where')}</th>
              </tr>
            </thead>
            <tbody>
              {facts.map((fact) => (
                <tr
                  key={`${fact.key}:${JSON.stringify(fact.value)}`}
                  data-accountant-fact={fact.key}
                  data-fact-source={fact.evidence.source}
                >
                  <td className={cx(fin.code, fin.codeInk)}>{factCode(fact.key)}</td>
                  <td className={fin.nm}>
                    {factName(fact.key, words)}
                    {factToCheck(fact) ? <ToCheck fmt={fmt} /> : null}
                  </td>
                  <td className={cx(fin.num, css.factValue)}>{factValue(fact.value, words)}</td>
                  <td>
                    <Evidence fact={fact} fmt={fmt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function Evidence({ fact, fmt }: { fact: AccountantFact; fmt: FinanceFormat }) {
  const { t } = fmt;
  const ev = evidenceWords(fact.evidence, accountantFormat(fmt));
  if (ev.kind === 'concept')
    return (
      <span className={css.evidence}>
        {ev.concept}
        {ev.context ? ` · ${ev.context}` : ''}
      </span>
    );
  if (ev.kind === 'element') return <span className={css.evidence}>{ev.element}</span>;
  if (ev.kind === 'owner') return <span className={css.quote}>{ev.text}</span>;
  const under = [ev.page, ev.ai ? t('fin.acd.ev.readByAi') : null].filter(Boolean).join(' · ');
  return (
    <span className={css.quote}>
      “{ev.quote}”{under ? <small>{under}</small> : null}
    </span>
  );
}

/** Which business the file belongs to, or none. */
function AssignDialog({
  file,
  admins,
  fmt,
  busy,
  error,
  onClose,
  onSave,
}: DialogProps & {
  admins: readonly FinanceAdministration[];
  onSave: (administrationId: string | null) => void;
}) {
  const { t } = fmt;
  const [chosen, setChosen] = useState<string | null>(file.administrationId);
  return (
    <FinanceModal title={t('fin.acd.assignTitle')} onClose={onClose}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          onSave(chosen);
        }}
      >
        <p className={fin.txt}>{t('fin.acd.assignLine')}</p>
        <ChoiceList label={t('fin.acd.assignTitle')} flush>
          {businessesFor(file, admins).map((a) => (
            <ChoiceOption
              key={a.id}
              name="accountant-business"
              checked={chosen === a.id}
              onChoose={() => setChosen(a.id)}
            >
              {a.legalName}
            </ChoiceOption>
          ))}
          <ChoiceOption name="accountant-business" checked={chosen === null} onChoose={() => setChosen(null)}>
            {t('fin.acd.assignNone')}
          </ChoiceOption>
        </ChoiceList>
        <Actions fmt={fmt} busy={busy} error={error} onClose={onClose} yes={t('fin.save')} />
      </form>
    </FinanceModal>
  );
}

/** What the file is and its part in its filing. */
function DescribeDialog({
  file,
  fmt,
  busy,
  error,
  onClose,
  onSave,
}: DialogProps & { onSave: (kind: AccountantDocKind, role: AccountantFileRole) => void }) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const [kind, setKind] = useState<AccountantDocKind>(file.kind);
  // The part follows the kind until the owner picks one: a paper described as a return becomes the filing.
  const [chosenRole, setRole] = useState<AccountantFileRole | null>(null);
  const role = chosenRole ?? describedRole(file, kind);
  return (
    <FinanceModal title={t('fin.acd.describeTitle')} onClose={onClose}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          onSave(kind, role);
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="acd-kind">{t('fin.acd.describeKind')}</label>
          <PlainSelect
            id="acd-kind"
            label={t('fin.acd.describeKind')}
            value={kind}
            onChange={(v) => setKind(v as AccountantDocKind)}
            options={AccountantDocKind.options.map((k) => ({ value: k, label: kindWords(k, words) }))}
          />
        </div>
        <div className={fin.fld}>
          <label htmlFor="acd-role">{t('fin.acd.describeRole')}</label>
          <PlainSelect
            id="acd-role"
            label={t('fin.acd.describeRole')}
            value={role}
            onChange={(v) => setRole(v as AccountantFileRole)}
            options={ACCOUNTANT_ROLE_ORDER.map((r) => ({ value: r, label: t(`fin.acd.role.${r}`) }))}
          />
        </div>
        <Actions fmt={fmt} busy={busy} error={error} onClose={onClose} yes={t('fin.save')} />
      </form>
    </FinanceModal>
  );
}

/** The days the file is about. */
function PeriodDialog({
  file,
  fmt,
  busy,
  error,
  onClose,
  onSave,
}: DialogProps & { onSave: (from: string, to: string) => void }) {
  const { t } = fmt;
  const [from, setFrom] = useState(file.period?.from ?? '');
  const [to, setTo] = useState(file.period?.to ?? '');
  const bad = !!from && !!to && to < from;
  return (
    <FinanceModal title={t('fin.acd.periodTitle')} onClose={onClose}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (from && to && !bad) onSave(from, to);
        }}
      >
        <p className={fin.txt}>{t('fin.acd.periodLine')}</p>
        <div className={css.periodForm}>
          <div className={fin.fld}>
            <label htmlFor="acd-from">{t('fin.acd.periodFrom')}</label>
            <input
              id="acd-from"
              type="date"
              className={fin.inp}
              value={from}
              required
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="acd-to">{t('fin.acd.periodTo')}</label>
            <input
              id="acd-to"
              type="date"
              className={fin.inp}
              value={to}
              required
              onChange={(e) => setTo(e.target.value)}
            />
          </div>
        </div>
        {bad ? <p className={fin.formError}>{t('fin.acd.periodBad')}</p> : null}
        <Actions
          fmt={fmt}
          busy={busy || bad || !from || !to}
          error={error}
          onClose={onClose}
          yes={t('fin.save')}
        />
      </form>
    </FinanceModal>
  );
}

/** A yes-or-no about one file (making it private, removing it, using a version), with the box's refusal if any. */
export function Confirm({
  title,
  line,
  yes,
  fmt,
  busy,
  error,
  onClose,
  onYes,
}: {
  title: string;
  line: string;
  yes: string;
  fmt: FinanceFormat;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  onYes: () => void;
}) {
  return (
    <FinanceModal title={title} onClose={onClose}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          onYes();
        }}
      >
        <p className={fin.txt}>{line}</p>
        <Actions fmt={fmt} busy={busy} error={error} onClose={onClose} yes={yes} />
      </form>
    </FinanceModal>
  );
}

interface DialogProps {
  file: FinanceAccountantFile;
  fmt: FinanceFormat;
  busy: boolean;
  error: unknown;
  onClose: () => void;
}

function Actions({
  fmt,
  busy,
  error,
  onClose,
  yes,
}: {
  fmt: FinanceFormat;
  busy: boolean;
  error: unknown;
  onClose: () => void;
  yes: string;
}) {
  const { t } = fmt;
  return (
    <>
      <Refusal error={error} />
      <div className={fin.modalActions}>
        <button type="button" className={fin.btn} onClick={onClose}>
          {t('fin.cancel')}
        </button>
        <button type="submit" className={cx(fin.btn, fin.primary)} disabled={busy}>
          {yes}
        </button>
      </div>
    </>
  );
}
