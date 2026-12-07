/**
 * The bank link on the web (Whombat finance.md, “The bank link”; from session minor 65): its group in Settings → Finance
 * with each link and the accounts it gives, the dialog that links a bank (Ponto's own steps first, the client ID and
 * secret after them), one link's dialog (read now, a new secret, remove), To do's rows for a link that needs the owner
 * and the Bank tab's line on an account the link brings in. Owner only, like all of Finance. A new link is offered only
 * on a box in the pilot; links made already show either way.
 */
import { Link } from '@tanstack/react-router';
import { BrandMark } from '@whombat/brand/react';
import { useFinanceBankLinks, useFinanceChange } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceBankLink,
  FinanceBankLinkAccount,
  FinanceBankLinks,
  FinanceTodoBankLink,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_BANK_LINK_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { ExternalLink as ExternalIcon, Landmark, Plus } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useNow } from '../messaging/useRoom';
import s from './BankLink.module.css';
import {
  accountKeys,
  accountTone,
  accountWords,
  consentWords,
  diskWarning,
  fromWords,
  linkedAccount,
  linkTodoRows,
  PONTO_DASHBOARD,
  PONTO_NEW_INTEGRATION,
  settingsShows,
} from './bankLinkModel';
import { type FinanceFormat, ibanGroups } from './format';
import { Chevron, Dot, FinanceModal, fin, Notice, Refusal, StatusChip, TabLink } from './parts';

const f = api.finance;

/** Whether the box speaks the bank link. */
export function useBankLinkOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_BANK_LINK_MINOR);
}

/** The links, read only from a box that has them. */
export function useBankLinks(burrow: string) {
  const on = useBankLinkOn();
  return useFinanceBankLinks(on ? { params: { burrow } } : null);
}

/** A link to Ponto's own site, in a new tab. */
function PontoLink({ href, children }: { href: string; children: ReactNode }) {
  const { t } = useWebI18n();
  return (
    <a className={s.external} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <Icon icon={ExternalIcon} size={13} />
      <span className={fin.srOnly}> {t('fin.link.newTab')}</span>
    </a>
  );
}

/** The warning about the disk that holds the link's sealed key: unless it is known to be encrypted, nothing for a box
 * that is. */
function DiskWarning({ links, t }: { links: FinanceBankLinks | undefined; t: FinanceFormat['t'] }) {
  const words = diskWarning(links?.diskEncrypted);
  if (!words) return null;
  return (
    <Notice warn>
      <span data-bank-link-disk={words === 'fin.link.disk' ? 'plain' : 'unknown'}>{t(words)}</span>
    </Notice>
  );
}

/* Settings → Finance ---------------------------------------------------------------------------------------------- */

/**
 * Settings → Finance's Bank link group: each link and its accounts, and Link your bank on a box in the pilot. Nothing on
 * an older box, nor on one outside the pilot without a link.
 */
export function BankLinkSettings({ burrow, fmt }: { burrow: string; fmt: FinanceFormat }) {
  const { t } = fmt;
  const on = useBankLinkOn();
  const links = useBankLinks(burrow);
  const now = useNow(60_000);
  const [open, setOpen] = useState<string | 'new' | null>(null);
  if (!on) return null;
  const list = links.data?.links ?? [];
  const shows = settingsShows(links.data);
  if (!shows.group) return null;
  const opened = open && open !== 'new' ? list.find((l) => l.id === open) : null;
  return (
    <div className={fin.sgroup} data-bank-link-settings="">
      <h2>{t('fin.link.title')}</h2>
      <p>{t('fin.link.line')}</p>
      <section className={fin.card}>
        {list.map((link, i) => (
          <LinkRows
            key={link.id}
            burrow={burrow}
            link={link}
            first={i === 0}
            now={now}
            fmt={fmt}
            onOpen={() => setOpen(link.id)}
          />
        ))}
        {shows.add ? (
          <div className={cx(fin.row, list.length === 0 && fin.first)}>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-bank-link-add=""
              onClick={() => setOpen('new')}
            >
              <Icon icon={Plus} size={16} />
              {t('fin.link.add')}
            </button>
          </div>
        ) : null}
      </section>
      {list.length > 0 && diskWarning(links.data?.diskEncrypted) ? (
        <div className={fin.settingsNote}>
          <DiskWarning links={links.data} t={t} />
        </div>
      ) : null}
      {open === 'new' ? (
        <LinkSetup burrow={burrow} links={links.data} linkId={null} fmt={fmt} onClose={() => setOpen(null)} />
      ) : opened ? (
        <LinkManage
          burrow={burrow}
          links={links.data}
          link={opened}
          now={now}
          fmt={fmt}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </div>
  );
}

function linkLine(link: FinanceBankLink, now: number, fmt: FinanceFormat): string {
  const { t } = fmt;
  if (link.problem) return t(`fin.link.problem.${link.problem}`);
  return link.lastReadAt ? t('fin.link.read', { ago: fmt.ago(link.lastReadAt, now) }) : t('fin.link.notRead');
}

function LinkRows({
  burrow,
  link,
  first,
  now,
  fmt,
  onOpen,
}: {
  burrow: string;
  link: FinanceBankLink;
  first: boolean;
  now: number;
  fmt: FinanceFormat;
  onOpen: () => void;
}) {
  const { t } = fmt;
  const keys = accountKeys(link.accounts);
  return (
    <>
      <button
        type="button"
        className={cx(fin.row, fin.rowButton, fin.click, first && fin.first)}
        data-bank-link={link.id}
        onClick={onOpen}
      >
        <span className={fin.ic}>
          <BrandMark mark="ponto" size={17} />
        </span>
        <span className={fin.tx}>
          <b>{t('fin.link.row', { end: link.clientIdEnd })}</b>
          <small
            className={link.problem ? fin.warnText : undefined}
            data-bank-link-problem={link.problem ?? undefined}
          >
            {linkLine(link, now, fmt)}
          </small>
        </span>
        <Chevron />
      </button>
      {link.accounts.length === 0 ? (
        <div className={fin.row}>
          <div className={fin.tx}>
            <small>{t('fin.link.noAccounts')}</small>
          </div>
        </div>
      ) : (
        link.accounts.map((a, i) => (
          <AccountRow key={keys[i]} burrow={burrow} linkId={link.id} account={a} now={now} fmt={fmt} />
        ))
      )}
    </>
  );
}

function AccountRow({
  burrow,
  linkId,
  account,
  now,
  fmt,
}: {
  burrow: string;
  linkId: string;
  account: FinanceBankLinkAccount;
  now: number;
  fmt: FinanceFormat;
}) {
  const words = { t: (k: string, v?: Record<string, string | number>) => fmt.t(k as never, v), day: fmt.day };
  const consent = consentWords(account, words, now);
  const from = fromWords(account, words);
  const tone = accountTone(account);
  return (
    <div className={fin.row} data-bank-link-account={account.status}>
      <span className={fin.ic}>
        <Icon icon={Landmark} size={17} />
      </span>
      <div className={fin.tx}>
        <b>{account.iban ? ibanGroups(account.iban) : account.name}</b>
        <small>
          {[account.iban ? account.name : null, accountWords(account, words)].filter(Boolean).join(' · ')}
        </small>
        {from ? <small data-bank-link-from={account.from}>{from}</small> : null}
        {consent ? (
          <small className={fin.warnText} data-bank-link-consent={account.consent}>
            {consent}
          </small>
        ) : null}
        {account.behind === 'gone' && account.bankAccountId ? (
          <ForgetAccount burrow={burrow} linkId={linkId} bankAccountId={account.bankAccountId} fmt={fmt} />
        ) : null}
      </div>
      <span className={fin.fg}>
        <Dot tone={tone} />
      </span>
    </div>
  );
}

/** Takes an account Ponto no longer gives off its link, so nothing waits for it any more. */
function ForgetAccount({
  burrow,
  linkId,
  bankAccountId,
  fmt,
}: {
  burrow: string;
  linkId: string;
  bankAccountId: string;
  fmt: FinanceFormat;
}) {
  const forget = useFinanceChange(burrow, f.bankLinkAccountRemove);
  return (
    <>
      <span className={s.actions}>
        <button
          type="button"
          className={cx(fin.btn, fin.small)}
          disabled={forget.isPending}
          data-bank-link-forget={bankAccountId}
          onClick={() => forget.mutate({ params: { linkId, bankAccountId } })}
        >
          {fmt.t('fin.link.forget')}
        </button>
      </span>
      <Refusal error={forget.error} />
    </>
  );
}

/* Linking --------------------------------------------------------------------------------------------------------- */

/** Opens the Ponto bank-link setup dialog from outside Settings (e.g. Guided Start). */
export function BankLinkSetupModal({
  burrow,
  links,
  fmt,
  onClose,
}: {
  burrow: string;
  links: FinanceBankLinks | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  return <LinkSetup burrow={burrow} links={links} linkId={null} fmt={fmt} onClose={onClose} />;
}

/** Link a bank, or give a link a new secret: Ponto's own steps first, the client ID and secret after them. */
function LinkSetup({
  burrow,
  links,
  linkId,
  fmt,
  onClose,
}: {
  burrow: string;
  links: FinanceBankLinks | undefined;
  linkId: string | null;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const save = useFinanceChange(burrow, f.bankLinkSave);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const steps = [
    { text: t('fin.link.step1'), link: { href: PONTO_DASHBOARD, label: t('fin.link.openPonto') } },
    { text: t('fin.link.step2'), link: { href: PONTO_NEW_INTEGRATION, label: t('fin.link.openSetup') } },
    { text: t('fin.link.step3'), link: null },
  ];
  return (
    <FinanceModal onClose={onClose} title={t(linkId ? 'fin.link.newSecretTitle' : 'fin.link.setupTitle')}>
      <form
        className={fin.modalBody}
        data-bank-link-setup={linkId ? 'secret' : 'new'}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(
            {
              body: {
                provider: 'ponto',
                clientId: clientId.trim(),
                clientSecret: clientSecret.trim(),
                ...(linkId ? { linkId } : {}),
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        {linkId ? (
          <p className={s.line}>{t('fin.link.newSecretLine')}</p>
        ) : (
          <>
            <p className={s.line}>{t('fin.link.setupLine')}</p>
            <ol className={s.steps} aria-label={t('fin.link.setupTitle')}>
              {steps.map((step, i) => (
                <li key={step.text} className={s.step}>
                  <span className={s.number} aria-hidden="true">
                    {i + 1}
                  </span>
                  <div className={s.stepMain}>
                    <p className={s.stepText}>{step.text}</p>
                    {step.link ? <PontoLink href={step.link.href}>{step.link.label}</PontoLink> : null}
                  </div>
                </li>
              ))}
            </ol>
          </>
        )}
        <DiskWarning links={links} t={t} />
        <div className={s.fields}>
          <div className={fin.fld}>
            <label htmlFor="fin-link-client-id">{t('fin.link.clientId')}</label>
            <input
              id="fin-link-client-id"
              className={cx(fin.inp, fin.inpMono)}
              value={clientId}
              required
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setClientId(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="fin-link-client-secret">{t('fin.link.clientSecret')}</label>
            <input
              id="fin-link-client-secret"
              type="password"
              className={cx(fin.inp, fin.inpMono)}
              value={clientSecret}
              required
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setClientSecret(e.target.value)}
            />
          </div>
        </div>
        <Refusal error={save.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={save.isPending}>
            {save.isPending ? t('fin.link.checking') : t('fin.link.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

/* One link -------------------------------------------------------------------------------------------------------- */

function LinkManage({
  burrow,
  links,
  link,
  now,
  fmt,
  onClose,
}: {
  burrow: string;
  links: FinanceBankLinks | undefined;
  link: FinanceBankLink;
  now: number;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const read = useFinanceChange(burrow, f.bankLinkRead);
  const remove = useFinanceChange(burrow, f.bankLinkRemove);
  const [secret, setSecret] = useState(false);
  const [removing, setRemoving] = useState(false);
  if (secret) return <LinkSetup burrow={burrow} links={links} linkId={link.id} fmt={fmt} onClose={onClose} />;
  return (
    <FinanceModal onClose={onClose} title={t('fin.link.manageTitle')}>
      <div className={fin.modalBody} data-bank-link-manage={link.id}>
        <p className={s.line}>
          <b>{t('fin.link.row', { end: link.clientIdEnd })}</b>
          <br />
          <span className={link.problem ? fin.warnText : undefined}>{linkLine(link, now, fmt)}</span>
          {link.lastStored ? (
            <>
              <br />
              <span data-bank-link-stored={link.lastStored.lines}>
                {fmt.tp('fin.link.lastStored', link.lastStored.lines, {
                  ago: fmt.ago(link.lastStored.at, now),
                })}
              </span>
            </>
          ) : null}
        </p>
        <p className={s.line}>{t('fin.link.readNowLine')}</p>
        <div className={s.actions}>
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            disabled={read.isPending}
            data-bank-link-read=""
            onClick={() => read.mutate({ params: { linkId: link.id } })}
          >
            {read.isPending ? t('fin.link.reading') : t('fin.link.readNow')}
          </button>
          <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setSecret(true)}>
            {t('fin.link.newSecret')}
          </button>
          <PontoLink href={PONTO_DASHBOARD}>{t('fin.link.openPonto')}</PontoLink>
        </div>
        <Refusal error={read.error ?? remove.error} />
        {removing ? (
          <Notice warn>
            <span data-bank-link-remove-line="">{t('fin.link.removeLine')}</span>
          </Notice>
        ) : null}
        <div className={fin.modalActions}>
          {removing ? (
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              disabled={remove.isPending}
              data-bank-link-remove="confirm"
              onClick={() => remove.mutate({ params: { linkId: link.id } }, { onSuccess: onClose })}
            >
              {t('fin.link.remove')}
            </button>
          ) : (
            <button
              type="button"
              className={fin.btn}
              data-bank-link-remove=""
              onClick={() => setRemoving(true)}
            >
              {t('fin.link.remove')}
            </button>
          )}
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}

/* To do ----------------------------------------------------------------------------------------------------------- */

/** To do's Bank link section: one row for each thing a link needs the owner for. Nothing when none does. */
export function BankLinkTodo({
  burrow,
  links,
  fmt,
}: {
  burrow: string;
  links: readonly FinanceTodoBankLink[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const words = {
    t: (k: string, v?: Record<string, string | number>) => fmt.t(k as never, v),
    day: fmt.day,
    iban: ibanGroups,
  };
  const rows = links.flatMap((link) =>
    linkTodoRows(link, words).map((row) => ({
      row,
      // A statement goes to the business whose account it is; a link over one business goes to that one.
      admin:
        row.administrationId ?? (link.administrationIds.length === 1 ? link.administrationIds[0] : undefined),
    })),
  );
  if (rows.length === 0) return null;
  const title = t('fin.todo.link.title');
  return (
    <section aria-label={title} data-todo-group="bank_link" className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{t('fin.todo.link.line')}</span>
      </div>
      <div className={cx(fin.card, fin.todoCard)}>
        {rows.map(({ row, admin }) => (
          <div key={row.key} className={fin.todoRow} data-todo-row={row.key} data-bank-link-todo={row.action}>
            {/* The bank's own chip: these rows are about the link, not a payment. */}
            <span className={fin.kindChip}>{t('fin.tab.bank')}</span>
            <div className={fin.todoMain}>
              <b className={fin.todoTitle}>{row.title}</b>
              <small className={fin.todoLine}>{row.line}</small>
            </div>
            <div className={fin.todoActs}>
              {row.action === 'forget' && row.account ? (
                <ForgetAccount burrow={burrow} {...row.account} fmt={fmt} />
              ) : row.action === 'ponto' ? (
                <PontoLink href={PONTO_DASHBOARD}>{t('fin.link.openPonto')}</PontoLink>
              ) : row.action === 'import' ? (
                <TabLink
                  tab="import"
                  search={{ ...(admin ? { admin } : {}), kind: 'camt053' }}
                  className={cx(fin.btn, fin.small)}
                >
                  {t('fin.bank.add')}
                </TabLink>
              ) : (
                <Link to="/settings" search={{ tab: 'finance' } as never} className={cx(fin.btn, fin.small)}>
                  {t('fin.open')}
                </Link>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* Bank tab -------------------------------------------------------------------------------------------------------- */

/** The Bank tab's line on an account the link brings in: up to which day, or that it is behind and why. */
export function BankLinkLine({
  links,
  bankAccountId,
  fmt,
}: {
  links: readonly FinanceBankLink[] | undefined;
  bankAccountId: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const account = linkedAccount(links, bankAccountId);
  if (!account || account.status === 'not_in_books') return null;
  const words = {
    t: (k: string, v?: Record<string, string | number>) => fmt.t(k as never, v),
    day: fmt.day,
  };
  const from = fromWords(account, words);
  if (account.status === 'behind') {
    return (
      <div className={cx(fin.txt, fin.small13)} data-bank-link-line="behind">
        <StatusChip tone="warn">{t('fin.bank.linkBehind')}</StatusChip> {accountWords(account, words)}
      </div>
    );
  }
  return (
    <p className={cx(fin.txt, fin.small13, fin.muted)} data-bank-link-line={account.status}>
      {account.through ? t('fin.bank.link', { date: fmt.day(account.through) }) : t('fin.bank.linkSoon')}
      {from ? ` ${from}` : null}
    </p>
  );
}
