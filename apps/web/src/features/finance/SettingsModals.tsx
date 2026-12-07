/**
 * Settings → Finance's dialogs (Whombat finance.md): a business's accounts (add or change one by its code, close one
 * from a day, add a template's missing accounts), a bank account, a mailbox Finance reads (its labels or folders, the
 * businesses its invoices may be for, from when, older mail too, stop reading) and reopening a month with a reason.
 * Each is one change through the box's pipeline (a mailbox added with several folders is one change per folder); a
 * refusal says why in its own words.
 */
import { ApiError } from '@whombat/client';
import {
  useFinanceChange,
  useFinanceChart,
  useFinanceMailFolders,
  useFinanceMailTrialCall,
} from '@whombat/client/finance/react';
import { useConnectors, useSessionProtocol } from '@whombat/client/react';
import type {
  AccountRole,
  AccountType,
  FinanceAccount,
  FinanceAdministration,
  FinanceBankAccount,
  FinanceMailSource,
  FinancePeriod,
  RevenueKind,
} from '@whombat/core';
import { RevenueKind as RevenueKinds, AccountRole as Roles, AccountType as Types } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  CURRENCY_EXPONENTS,
  isValidIban,
  mailFolderKind,
  normalizeIban,
  rolesFor,
  templateForForm,
} from '@whombat/core/finance';
import {
  FINANCE_EENMANSZAAK_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_MAIL_TRIAL_MINOR,
  FINANCE_RECEIPTS_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { type FormEvent, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { useAccountLabel, useAccountNumbers } from './accountNames';
import { type FinanceFormat, useFinanceFormat } from './format';
import { MailTrialButton, MailTrialHint, MailTrialPanel } from './MailTrial';
import { ChartCut, FinanceModal, fin, Notice, Refusal, today } from './parts';
import { editorRoles } from './receiptModel';

const f = api.finance;

function Actions({
  pending,
  label,
  onCancel,
  before,
  disabled = false,
}: {
  pending: boolean;
  label?: string;
  onCancel: () => void;
  /** A button of the dialog's own, first in the row (a mailbox's Test run). */
  before?: ReactNode;
  /** Save waits: something it sends isn't known yet. */
  disabled?: boolean;
}) {
  const { t } = useFinanceFormat();
  return (
    <div className={fin.modalActions}>
      {before}
      <button type="button" className={fin.btn} onClick={onCancel}>
        {t('fin.cancel')}
      </button>
      <button type="submit" className={cx(fin.btn, fin.primary)} disabled={pending || disabled}>
        {pending ? t('fin.saving') : (label ?? t('fin.save'))}
      </button>
    </div>
  );
}

/* Accounts -------------------------------------------------------------------------------------------------------- */

interface AccountDraft {
  code: string;
  name: string;
  type: AccountType;
  role: AccountRole | '';
  /** What a revenue account holds, for the VAT limits; empty when not said. */
  revenueKind: RevenueKind | '';
  activeUntil: string;
}

const blankAccount: AccountDraft = {
  code: '',
  name: '',
  type: 'expense',
  role: '',
  revenueKind: '',
  activeUntil: '',
};

/**
 * A chart change refused because a bank account is booked on the account: nothing need be booked there yet, so the
 * usual “something is booked already” would be wrong.
 */
function bankMapped(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    typeof (error.details as { bankAccountId?: unknown } | null | undefined)?.bankAccountId === 'string'
  );
}

/**
 * A change refused because it would make an account the bank while VAT is booked on it: the generic “something is
 * booked already” wouldn't say that the bank role or a bank account is what can't come to it.
 */
function bankVat(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  const details = error.details as { vatBooked?: unknown; reason?: unknown } | null | undefined;
  return details?.vatBooked === true && details?.reason !== 'vat_role_in_use';
}

const RELEASE_B_ROLES: ReadonlySet<AccountRole> = new Set(['transit', 'vat_settlement', 'vpb_payable']);
const PRIVATE_ROLES: ReadonlySet<AccountRole> = new Set(['private_withdrawals', 'private_deposits']);

/** The words of a refusal about the bank: why an account can't stop being the bank or become it. */
function BankRefusal({ error }: { error: unknown }) {
  const { t } = useFinanceFormat();
  const toBank = (error as ApiError).details as { bank?: unknown } | null | undefined;
  const key = !bankVat(error)
    ? 'fin.acc.bankMapped'
    : toBank?.bank === false
      ? 'fin.acc.bankVatStays'
      : 'fin.acc.bankVat';
  return (
    <div role="alert" data-refusal="in_use">
      <p className={fin.formError}>{t(key)}</p>
    </div>
  );
}

export function AccountsModal({
  burrow,
  admin,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const protocol = useSessionProtocol();
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const eenmanszaakOn = protocolAtLeast(protocol, FINANCE_EENMANSZAAK_MINOR);
  const revenueKindOn = protocolAtLeast(protocol, FINANCE_ICP_MINOR);
  const applyTemplateId = eenmanszaakOn ? templateForForm(admin.formKind ?? null) : 'nl_small_business';
  const receiptsOn = protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR);
  const list = useFinanceChart(burrow, admin.id);
  const upsert = useFinanceChange(burrow, f.accountsUpsert);
  const template = useFinanceChange(burrow, f.accountsApplyTemplate);
  const [draft, setDraft] = useState<AccountDraft>(blankAccount);
  const [existing, setExisting] = useState<FinanceAccount | null>(null);
  const [saveNotes, setSaveNotes] = useState<string[]>([]);
  const version = list.data?.administrationVersion;
  // The chart's version the form's values were read at: a picked row's, or what was on screen when a new account's
  // first field was filled. A refetch doesn't move it, so a change another device made meanwhile is refused as stale
  // rather than overwritten with values this form never showed.
  const [readAt, setReadAt] = useState<number | null>(null);
  const edit = (change: (d: AccountDraft) => AccountDraft) => {
    if (readAt === null && version) setReadAt(version);
    setDraft(change);
  };
  const startOver = () => {
    setDraft(blankAccount);
    setExisting(null);
    setReadAt(null);
  };
  const pick = (a: FinanceAccount) => {
    setExisting(a);
    setReadAt(version ?? null);
    setSaveNotes([]);
    setDraft({
      code: a.code,
      name: a.name,
      type: a.type,
      role: a.role ?? '',
      revenueKind: a.revenueKind ?? '',
      activeUntil: a.activeUntil ?? '',
    });
  };
  const baseRoles: readonly AccountRole[] = editorRoles(
    formsOn
      ? rolesFor(admin.formKind ?? null).filter((r) => eenmanszaakOn || !PRIVATE_ROLES.has(r))
      : Roles.options.filter((r) => !RELEASE_B_ROLES.has(r) && !PRIVATE_ROLES.has(r)),
    receiptsOn,
  );
  // Keep an account's stored role choosable even when the form's list omits it (e.g. pre-B 0700 on an eenmanszaak).
  const roleChoices: readonly AccountRole[] =
    draft.role !== '' && !baseRoles.includes(draft.role) ? [...baseRoles, draft.role] : baseRoles;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const expectedVersion = readAt ?? version;
    if (!expectedVersion || !draft.code.trim() || !draft.name.trim()) return;
    setSaveNotes([]);
    upsert.mutate(
      {
        params: { administrationId: admin.id },
        body: {
          expectedVersion,
          accounts: [
            {
              code: draft.code.trim(),
              name: draft.name.trim(),
              type: draft.type,
              rgsCode: existing?.rgsCode ?? null,
              defaultVatCode: existing?.defaultVatCode ?? null,
              role: draft.role || null,
              // Only a box that knows the choice is sent it; any other account says nothing.
              ...(revenueKindOn
                ? { revenueKind: draft.type === 'revenue' ? draft.revenueKind || null : null }
                : {}),
              activeFrom: existing?.activeFrom ?? null,
              activeUntil: draft.activeUntil || null,
            },
          ],
        },
      },
      {
        onSuccess: (data) => {
          const notes: string[] = [];
          for (const lb of data.leftBehindBalances ?? []) {
            notes.push(
              t('fin.acc.leftBehind', {
                code: lb.accountCode,
                name: lb.accountName,
                balance: fmt.money(Math.abs(lb.balance), admin.baseCurrency),
              }),
            );
          }
          if ((data.freedAnswerDrafts ?? 0) > 0) {
            notes.push(fmt.tp('fin.acc.freedDrafts', data.freedAnswerDrafts ?? 0));
          }
          setSaveNotes(notes);
          startOver();
        },
      },
    );
  };
  return (
    <FinanceModal onClose={onClose} title={t('fin.acc.title', { business: admin.name })} width="lg">
      <div className={fin.modalBody}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>{t('fin.acc.code')}</th>
                <th>{t('fin.acc.name')}</th>
                <th>{t('fin.acc.type')}</th>
                <th>{t('fin.acc.role')}</th>
              </tr>
            </thead>
            <tbody>
              {(list.data?.accounts ?? []).map((a) => (
                <tr
                  key={a.code}
                  className={cx(fin.click, existing?.code === a.code && fin.open)}
                  tabIndex={0}
                  onClick={() => pick(a)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') pick(a);
                  }}
                >
                  <td className={fin.code}>{a.code}</td>
                  <td className={a.activeUntil ? fin.struck : undefined}>{a.name}</td>
                  <td>{t(`fin.acc.type.${a.type}`)}</td>
                  <td>{a.role ? t(`fin.acc.role.${a.role}`) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <ChartCut chart={list.data} />
        <form onSubmit={submit}>
          <div className={cx(fin.form, fin.flush)}>
            <div className={fin.fld}>
              <label htmlFor="fin-acc-code">{t('fin.acc.code')}</label>
              <input
                id="fin-acc-code"
                className={cx(fin.inp, fin.inpMono)}
                value={draft.code}
                maxLength={20}
                readOnly={!!existing}
                onChange={(e) => edit((d) => ({ ...d, code: e.target.value }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor="fin-acc-name">{t('fin.acc.name')}</label>
              <input
                id="fin-acc-name"
                className={fin.inp}
                value={draft.name}
                maxLength={200}
                onChange={(e) => edit((d) => ({ ...d, name: e.target.value }))}
              />
            </div>
            <div className={fin.fld}>
              <label htmlFor="fin-acc-type">{t('fin.acc.type')}</label>
              <select
                id="fin-acc-type"
                className={fin.inp}
                value={draft.type}
                onChange={(e) => edit((d) => ({ ...d, type: e.target.value as AccountType }))}
              >
                {Types.options.map((x) => (
                  <option key={x} value={x}>
                    {t(`fin.acc.type.${x}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className={fin.fld}>
              <label htmlFor="fin-acc-role">{t('fin.acc.role')}</label>
              <select
                id="fin-acc-role"
                className={fin.inp}
                value={draft.role}
                onChange={(e) => edit((d) => ({ ...d, role: e.target.value as AccountRole | '' }))}
              >
                <option value="">{t('fin.acc.noRole')}</option>
                {roleChoices.map((x) => (
                  <option key={x} value={x}>
                    {t(`fin.acc.role.${x}`)}
                  </option>
                ))}
              </select>
            </div>
            {revenueKindOn && draft.type === 'revenue' ? (
              <div className={fin.fld}>
                <label htmlFor="fin-acc-holds">{t('fin.acc.revenueKind')}</label>
                <select
                  id="fin-acc-holds"
                  className={fin.inp}
                  value={draft.revenueKind}
                  onChange={(e) => edit((d) => ({ ...d, revenueKind: e.target.value as RevenueKind | '' }))}
                >
                  <option value="">{t('fin.acc.revenueKind.none')}</option>
                  {RevenueKinds.options.map((x) => (
                    <option key={x} value={x}>
                      {t(`fin.acc.revenueKind.${x}`)}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}
            <div className={fin.fld}>
              <label htmlFor="fin-acc-until">{t('fin.acc.closedFrom')}</label>
              <input
                id="fin-acc-until"
                className={fin.inp}
                type="date"
                value={draft.activeUntil}
                onChange={(e) => edit((d) => ({ ...d, activeUntil: e.target.value }))}
              />
            </div>
          </div>
          {saveNotes.length > 0 ? (
            <Notice>
              <span data-accounts-save-note="">{saveNotes.join(' ')}</span>
            </Notice>
          ) : null}
          {bankMapped(upsert.error) || bankVat(upsert.error) ? (
            <BankRefusal error={upsert.error} />
          ) : (
            <Refusal error={upsert.error ?? template.error} />
          )}
          <div className={fin.modalActions}>
            <button
              type="button"
              className={cx(fin.linkish, fin.push)}
              disabled={!version || template.isPending}
              onClick={() =>
                version &&
                template.mutate({
                  params: { administrationId: admin.id },
                  body: { expectedVersion: version, template: applyTemplateId },
                })
              }
            >
              {t('fin.acc.applyTemplate', { template: t(`fin.set.template.${applyTemplateId}`) })}
            </button>
            <button type="button" className={fin.btn} onClick={startOver}>
              {t('fin.acc.add')}
            </button>
            <button
              type="submit"
              className={cx(fin.btn, fin.primary)}
              disabled={upsert.isPending || !version}
            >
              {upsert.isPending ? t('fin.saving') : t('fin.save')}
            </button>
          </div>
        </form>
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}

/* Bank accounts --------------------------------------------------------------------------------------------------- */

export function BankAccountModal({
  burrow,
  admins,
  account,
  defaultAdminId,
  onClose,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  account: FinanceBankAccount | null;
  defaultAdminId?: string | undefined;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  // The account as this form opened it: a change another device made meanwhile is refused as stale, not overwritten.
  const [opened] = useState(account);
  const [adminId, setAdminId] = useState(account?.administrationId ?? defaultAdminId ?? admins[0]?.id ?? '');
  const [iban, setIban] = useState(account?.iban ?? '');
  const [name, setName] = useState(account?.name ?? '');
  const [code, setCode] = useState(account?.accountCode ?? '');
  // An account keeps the currency it has; a new one starts in its business's own.
  const [currency, setCurrency] = useState<string | null>(account?.currency ?? null);
  const base = admins.find((a) => a.id === adminId)?.baseCurrency ?? 'EUR';
  const chosenCurrency = currency ?? base;
  const currencies = [...new Set([chosenCurrency, base, ...Object.keys(CURRENCY_EXPONENTS).sort()])];
  const [bad, setBad] = useState(false);
  const accounts = useFinanceChart(burrow, adminId);
  const upsert = useFinanceChange(burrow, f.bankAccountsUpsert);
  const choices = (accounts.data?.accounts ?? []).filter((a) => a.type === 'asset');
  const bankCode = choices.find((a) => a.role === 'bank')?.code;
  // Which category the account books to is set by itself (the business's bank category): the field shows with this
  // browser's Show account numbers on, or when there is nothing to set it to by itself, and then asks the owner to
  // choose, as no other account is the bank's for sure. Until there is one to send (the chart may still be on its
  // way), Save waits.
  const chosen = code || bankCode || '';
  const numbers = useAccountNumbers();
  const label = useAccountLabel();
  const askAccount = numbers || (accounts.isSuccess && !bankCode);
  return (
    <FinanceModal onClose={onClose} title={t('fin.bka.title')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!chosen) return;
          const normal = normalizeIban(iban);
          if (!normal || !isValidIban(normal)) {
            setBad(true);
            return;
          }
          setBad(false);
          upsert.mutate(
            {
              params: { administrationId: adminId },
              body: {
                ...(opened
                  ? {
                      id: opened.id,
                      expected: {
                        iban: opened.iban,
                        name: opened.name,
                        currency: opened.currency,
                        accountCode: opened.accountCode,
                      },
                    }
                  : {}),
                iban: normal,
                name: name.trim() || t('fin.bka.namePlaceholder'),
                currency: chosenCurrency,
                accountCode: chosen,
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="fin-bka-business">{t('fin.bka.business')}</label>
          <select
            id="fin-bka-business"
            className={fin.inp}
            value={adminId}
            disabled={!!account}
            onChange={(e) => {
              setAdminId(e.target.value);
              setCode('');
            }}
          >
            {admins.map((a) => (
              <option key={a.id} value={a.id}>
                {a.legalName}
              </option>
            ))}
          </select>
        </div>
        <div className={fin.fld}>
          <label htmlFor="fin-bka-iban">{t('fin.bka.iban')}</label>
          <input
            id="fin-bka-iban"
            className={cx(fin.inp, fin.inpMono)}
            value={iban}
            required
            autoComplete="off"
            onChange={(e) => setIban(e.target.value)}
          />
          {bad ? <p className={fin.formError}>{t('fin.bka.badIban')}</p> : null}
        </div>
        <div className={fin.fld}>
          <label htmlFor="fin-bka-name">{t('fin.bka.name')}</label>
          <input
            id="fin-bka-name"
            className={fin.inp}
            value={name}
            maxLength={80}
            placeholder={t('fin.bka.namePlaceholder')}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className={fin.fld}>
          <label htmlFor="fin-bka-currency">{t('fin.bka.currency')}</label>
          <select
            id="fin-bka-currency"
            className={fin.inp}
            value={chosenCurrency}
            onChange={(e) => setCurrency(e.target.value)}
          >
            {currencies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        {askAccount ? (
          <div className={fin.fld}>
            <label htmlFor="fin-bka-account">{t('fin.bka.account')}</label>
            <select
              id="fin-bka-account"
              className={fin.inp}
              value={chosen}
              onChange={(e) => setCode(e.target.value)}
            >
              {chosen ? null : (
                <option value="" disabled>
                  {t('fin.bka.accountPick')}
                </option>
              )}
              {choices.map((a) => (
                <option key={a.code} value={a.code}>
                  {label(a)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <ChartCut chart={accounts.data} />
        {bankVat(upsert.error) ? <BankRefusal error={upsert.error} /> : <Refusal error={upsert.error} />}
        <Actions pending={upsert.isPending} disabled={!chosen} onCancel={onClose} />
      </form>
    </FinanceModal>
  );
}

/* Mailboxes ------------------------------------------------------------------------------------------------------- */

/** A label or folder as the box lists it (`MailFolderChoice`). */
type FolderChoice = { id: string; name: string };

/** A folder as the person reads it: the inbox and all received mail in their own language, their own by its name. */
export function mailFolderName(
  t: FinanceFormat['t'],
  provider: FinanceMailSource['provider'] | undefined,
  folder: FolderChoice,
): string {
  const kind = provider ? mailFolderKind(provider, folder.id) : null;
  if (kind === 'inbox') return t('fin.mail.inbox');
  if (kind === 'received') return t('fin.mail.received');
  return folder.name;
}

/**
 * All received mail first (the choice we suggest: Whombat keeps only what reads like an invoice from it), then the
 * inbox, then the person's own labels or folders as the provider lists them.
 */
function inShownOrder(
  provider: FinanceMailSource['provider'] | undefined,
  folders: readonly FolderChoice[],
): FolderChoice[] {
  const rank = (f: FolderChoice) => {
    const kind = provider ? mailFolderKind(provider, f.id) : null;
    return kind === 'received' ? 0 : kind === 'inbox' ? 1 : 2;
  };
  return [...folders].sort((a, b) => rank(a) - rank(b));
}

export function MailSourceModal({
  burrow,
  admins,
  source,
  sources = [],
  defaultFrom,
  onClose,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  source: FinanceMailSource | null;
  /** Every source there is, so adding shows the folders already read and never changes one of them. */
  sources?: readonly FinanceMailSource[];
  /** Default start date when adding a mailbox (falls back to the earliest business's books start date). */
  defaultFrom?: string | undefined;
  onClose: () => void;
}) {
  const { t, tp } = useFinanceFormat();
  const connectors = useConnectors({}, { retry: false, staleTime: 60_000 });
  const mailboxes = (connectors.data?.connections ?? []).filter((c) => c.services.includes('mail'));
  const [connectionId, setConnectionId] = useState(source?.connectionId ?? '');
  const connection = connectionId || mailboxes[0]?.id || '';
  const provider = source?.provider ?? mailboxes.find((c) => c.id === connection)?.provider;
  const folders = useFinanceMailFolders(
    connection ? { params: { burrow }, query: { connectionId: connection } } : null,
  );
  const choices = inShownOrder(provider, folders.data?.folders ?? []);
  const [folderId, setFolderId] = useState(source?.folderId ?? '');
  const folder = folderId || choices[0]?.id || '';
  // Adding: the folders ticked, and those saved by this dialog (in case the list hasn't come back with them yet).
  const [picked, setPicked] = useState<string[]>([]);
  const [saved, setSaved] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  const taken = new Set([
    ...sources.filter((x) => x.connectionId === connection).map((x) => x.folderId),
    ...saved,
  ]);
  const [ids, setIds] = useState<string[]>(source?.administrationIds ?? admins.map((a) => a.id));
  const earliestAdminStart = admins.reduce<string | undefined>(
    (min, a) => (!min || a.startDate < min ? a.startDate : min),
    undefined,
  );
  const [from, setFrom] = useState(
    source?.activeFrom ?? defaultFrom ?? earliestAdminStart ?? `${today().slice(0, 4)}-01-01`,
  );
  const [enabled, setEnabled] = useState(source?.enabled ?? true);
  const [backfill, setBackfill] = useState('');
  const upsert = useFinanceChange(burrow, f.mailSourcesUpsert);
  const forget = useFinanceChange(burrow, f.mailSourcesUpsert);
  const remove = useFinanceChange(burrow, f.mailSourcesRemove);
  const older = useFinanceChange(burrow, f.mailSourcesBackfill);
  const nameOf = (id: string) =>
    choices.find((x) => x.id === id)?.name ?? (id === source?.folderId ? source.folderName : id);
  // A test run reads the folders as they are set here, saved or not, and keeps nothing.
  const trialOn = protocolAtLeast(useSessionProtocol(), FINANCE_MAIL_TRIAL_MINOR);
  const [trialId, setTrialId] = useState<string | null>(null);
  const startTrial = useFinanceMailTrialCall(burrow, f.mailSourcesTrial);
  const stopTrial = useFinanceMailTrialCall(burrow, f.mailSourcesTrialStop);
  const trialFolders = source
    ? folder
      ? [folder]
      : []
    : choices.filter((x) => picked.includes(x.id) && !taken.has(x.id)).map((x) => x.id);
  const testRun = () =>
    startTrial.mutate(
      {
        body: {
          connectionId: connection,
          folders: trialFolders.map((folderId) => ({ folderId, administrationIds: ids })),
        },
      },
      { onSuccess: (answer) => setTrialId(answer.trialId) },
    );
  // The summary names the inbox and all received mail in a few words: their dialog names are long.
  const trialFolderName = (id: string) => {
    const kind = provider ? mailFolderKind(provider, id) : null;
    if (kind === 'received') return t('fin.trial.allMail');
    if (kind === 'inbox') return t('fin.trial.inbox');
    return nameOf(id);
  };
  const stopRun = () => {
    if (trialId) stopTrial.mutate({ params: { trialId } });
  };

  /** One source per folder ticked, in the order shown; the first refusal stops there and keeps the dialog open. */
  const addPicked = async () => {
    const todo = choices.filter((x) => picked.includes(x.id) && !taken.has(x.id));
    setAdding(true);
    try {
      for (const x of todo) {
        await upsert.mutateAsync({
          body: {
            connectionId: connection,
            folderId: x.id,
            folderName: x.name,
            administrationIds: ids,
            activeFrom: from,
            enabled,
          },
        });
        setSaved((list) => [...list, x.id]);
      }
    } catch {
      // The refusal shows below; the folders saved before it stay saved and show as read already.
      return;
    } finally {
      setAdding(false);
    }
    onClose();
  };

  return (
    <FinanceModal onClose={onClose} title={trialId ? t('fin.trial.title') : t('fin.mail.title')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!connection || ids.length === 0 || upsert.isPending || adding) return;
          if (!source) {
            if (picked.some((id) => !taken.has(id))) void addPicked();
            return;
          }
          if (!folder) return;
          upsert.mutate(
            {
              body: {
                id: source.id,
                connectionId: connection,
                folderId: folder,
                folderName: nameOf(folder),
                administrationIds: ids,
                activeFrom: from,
                enabled,
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        {trialId ? (
          <>
            <Refusal error={upsert.error} />
            <MailTrialPanel
              burrow={burrow}
              trialId={trialId}
              admins={admins}
              folderNames={trialFolders.map((id) => trialFolderName(id))}
              from={from}
              adding={!source}
              pending={upsert.isPending || adding}
              onStop={stopRun}
              onBack={() => {
                stopRun();
                setTrialId(null);
              }}
            />
          </>
        ) : (
          <>
            {mailboxes.length === 0 && connectors.data ? (
              <p className={fin.txt}>{t('fin.mail.noConnection')}</p>
            ) : null}
            <div className={fin.fld}>
              <label htmlFor="fin-mail-connection">{t('fin.mail.connection')}</label>
              <select
                id="fin-mail-connection"
                className={fin.inp}
                value={connection}
                disabled={!!source}
                onChange={(e) => {
                  setConnectionId(e.target.value);
                  setFolderId('');
                  setPicked([]);
                }}
              >
                {mailboxes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.email}
                  </option>
                ))}
              </select>
            </div>
            {source ? (
              <div className={fin.fld}>
                <label htmlFor="fin-mail-folder">{t('fin.mail.folder')}</label>
                <select
                  id="fin-mail-folder"
                  className={fin.inp}
                  value={folder}
                  onChange={(e) => setFolderId(e.target.value)}
                >
                  {folders.isLoading ? <option value="">{t('fin.mail.loadingFolders')}</option> : null}
                  {choices.map((x) => (
                    <option key={x.id} value={x.id}>
                      {mailFolderName(t, provider, x)}
                    </option>
                  ))}
                </select>
              </div>
            ) : (
              <fieldset className={cx(fin.fld, fin.plainSet)}>
                <legend className={fin.fldLabel}>{t('fin.mail.folders')}</legend>
                {folders.isLoading ? <p className={fin.hint}>{t('fin.mail.loadingFolders')}</p> : null}
                <div className={fin.folderList}>
                  {choices.map((x) => {
                    const already = taken.has(x.id);
                    return (
                      <label key={x.id} className={fin.checkLine} data-mail-folder={x.id}>
                        <input
                          type="checkbox"
                          checked={already || picked.includes(x.id)}
                          disabled={already}
                          onChange={(e) =>
                            setPicked((list) =>
                              e.target.checked ? [...list, x.id] : list.filter((id) => id !== x.id),
                            )
                          }
                        />
                        {mailFolderName(t, provider, x)}
                        {!already && provider && mailFolderKind(provider, x.id) === 'received' ? (
                          <>
                            {' '}
                            <small className={fin.muted}>{t('fin.mail.suggested')}</small>
                          </>
                        ) : null}
                        {already ? (
                          <>
                            {' '}
                            <small className={fin.muted}>{t('fin.mail.alreadyRead')}</small>
                          </>
                        ) : null}
                      </label>
                    );
                  })}
                </div>
                <p className={fin.hint}>{t('fin.mail.onlyInvoices')}</p>
              </fieldset>
            )}
            <fieldset className={cx(fin.fld, fin.plainSet)}>
              <legend className={fin.fldLabel}>{t('fin.mail.businesses')}</legend>
              {admins.map((a) => (
                <label key={a.id} className={fin.checkLine}>
                  <input
                    type="checkbox"
                    checked={ids.includes(a.id)}
                    onChange={(e) =>
                      setIds((list) => (e.target.checked ? [...list, a.id] : list.filter((x) => x !== a.id)))
                    }
                  />
                  {a.legalName}
                </label>
              ))}
            </fieldset>
            <div className={fin.fld}>
              <label htmlFor="fin-mail-from">{t('fin.mail.from')}</label>
              <input
                id="fin-mail-from"
                className={fin.inp}
                type="date"
                value={from}
                required
                onChange={(e) => setFrom(e.target.value)}
              />
            </div>
            <label className={fin.checkLine}>
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
              {t('fin.mail.enabled')}
            </label>
            {source?.counts.gone && !forget.isSuccess ? (
              <div className={fin.inline} data-mail-gone={source.counts.gone}>
                <Notice warn>{tp('fin.mail.goneLine', source.counts.gone)}</Notice>
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  disabled={forget.isPending}
                  onClick={() =>
                    // The source as it is saved, so edits not saved yet stay the person's to save or cancel.
                    forget.mutate({
                      body: {
                        id: source.id,
                        connectionId: source.connectionId,
                        folderId: source.folderId,
                        folderName: source.folderName,
                        administrationIds: source.administrationIds,
                        activeFrom: source.activeFrom,
                        enabled: source.enabled,
                        forgetGone: true,
                      },
                    })
                  }
                >
                  {t('fin.mail.goneDone')}
                </button>
              </div>
            ) : null}
            {source ? (
              <div className={fin.inline}>
                <input
                  className={cx(fin.inp, fin.dateNarrow)}
                  type="date"
                  aria-label={t('fin.mail.backfillFrom')}
                  value={backfill}
                  max={from}
                  onChange={(e) => setBackfill(e.target.value)}
                />
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  disabled={!backfill || older.isPending}
                  onClick={() =>
                    older.mutate({ params: { mailSourceId: source.id }, body: { from: backfill } })
                  }
                >
                  {t('fin.mail.backfill')}
                </button>
                <button
                  type="button"
                  className={cx(fin.linkish, fin.push)}
                  title={t('fin.mail.removeLine')}
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate({ params: { mailSourceId: source.id } }, { onSuccess: onClose })
                  }
                >
                  {t('fin.mail.remove')}
                </button>
              </div>
            ) : null}
            <Refusal
              error={upsert.error ?? remove.error ?? older.error ?? forget.error ?? startTrial.error}
            />
            <Actions
              pending={upsert.isPending || adding}
              onCancel={onClose}
              before={
                trialOn ? (
                  <MailTrialButton
                    disabled={
                      !connection || ids.length === 0 || trialFolders.length === 0 || startTrial.isPending
                    }
                    onClick={testRun}
                  />
                ) : null
              }
            />
            {trialOn ? <MailTrialHint /> : null}
          </>
        )}
      </form>
    </FinanceModal>
  );
}

/* Months ---------------------------------------------------------------------------------------------------------- */

export function ReopenModal({
  burrow,
  admin,
  periods,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  periods: FinancePeriod[];
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const closed = periods.filter((p) => p.status === 'closed');
  const [period, setPeriod] = useState(closed[closed.length - 1]?.period ?? '');
  const [reason, setReason] = useState('');
  const reopen = useFinanceChange(burrow, f.periodsReopen);
  return (
    <FinanceModal onClose={onClose} title={t('fin.set.reopenTitle')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!period || !reason.trim()) return;
          reopen.mutate(
            { params: { administrationId: admin.id, period }, body: { reason: reason.trim() } },
            { onSuccess: onClose },
          );
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="fin-reopen-month">{t('fin.set.reopenWhich')}</label>
          <select
            id="fin-reopen-month"
            className={fin.inp}
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
          >
            {closed.map((p) => (
              <option key={p.period} value={p.period}>
                {fmt.month(p.period)}
              </option>
            ))}
          </select>
        </div>
        <div className={fin.fld}>
          <label htmlFor="fin-reopen-why">{t('fin.set.reopenReason')}</label>
          <textarea
            id="fin-reopen-why"
            className={fin.inp}
            value={reason}
            required
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className={fin.hint}>{t('fin.set.reopenNote')}</p>
        </div>
        <Refusal error={reopen.error} />
        <Actions pending={reopen.isPending} label={t('fin.set.reopen')} onCancel={onClose} />
      </form>
    </FinanceModal>
  );
}
