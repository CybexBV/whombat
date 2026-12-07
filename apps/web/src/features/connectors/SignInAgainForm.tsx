/**
 * Inline Sign in again form for stored-only token connections (T3 Code’s pairing code, or Picnic’s email + password +
 * SMS two-step code). Re-runs the entry’s provisioner through `connections.setSecret` while keeping the connection,
 * its tools and its level.
 */
import {
  type CodeSignInAgain,
  guidedSteps,
  setSecretBody,
  signInAgainProblems,
} from '@whombat/client/connections';
import { useConnectionWrite } from '@whombat/client/react';
import { api } from '@whombat/core/contracts';
import type { CatalogEntry, CatalogSignIn, ConnectionView } from '@whombat/core/domain';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { useToast } from '../../components/Toast';
import { CONNECT_FORM_TEXT, SIGN_IN_AGAIN_TEXT } from '../../i18n/clientWords';
import { liveT } from '../../i18n/live';
import { useWebI18n } from '../../i18n/provider';
import k from './Catalog.module.css';
import { Field, GuideSteps } from './CatalogParts';
import c from './Connectors.module.css';
import { connectProblem } from './catalog';

export function SignInAgainForm({
  burrow,
  entry,
  conn,
  method,
  again,
  busy,
  onDone,
  onCancel,
  onProblem,
}: {
  burrow: string;
  entry: CatalogEntry;
  conn: ConnectionView;
  method: CatalogSignIn | null | undefined;
  again: CodeSignInAgain;
  busy: boolean;
  onDone: () => void;
  onCancel: () => void;
  onProblem: (problem: string | null) => void;
}) {
  const { tag } = useWebI18n();
  const ids = useId();
  const toast = useToast();
  const setSecret = useConnectionWrite(api.connections.setSecret, burrow);
  const [account, setAccount] = useState(() => again.account?.fixed ?? conn.detail ?? '');
  const [secret, setSecretValue] = useState('');
  const [code, setCode] = useState('');
  const [codeAsked, setCodeAsked] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [accountTrouble, setAccountTrouble] = useState<string | null>(null);
  const [secretTrouble, setSecretTrouble] = useState<string | null>(null);
  const [codeTrouble, setCodeTrouble] = useState<string | null>(null);
  const accountInput = useRef<HTMLInputElement>(null);
  const secretInput = useRef<HTMLInputElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);

  const asksAccount = Boolean(again.account && !again.account.fixed);
  const showCode =
    again.secondFactor !== 'never' && (codeAsked !== null || again.secondFactor === 'optional');
  const focusAccountOnMount = useRef(asksAccount && !account.trim());

  useEffect(() => {
    (focusAccountOnMount.current ? accountInput : secretInput).current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (codeAsked !== null) codeInput.current?.focus({ preventScroll: true });
  }, [codeAsked]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const probs = signInAgainProblems(again, { account, secret, code, codeAsked: codeAsked !== null }, tag);
    setAccountTrouble(probs.account);
    setSecretTrouble(probs.secret);
    setCodeTrouble(probs.code);
    if (probs.account || probs.secret || probs.code) {
      onProblem(asksAccount ? null : (probs.secret ?? probs.account ?? probs.code));
      return;
    }
    onProblem(null);
    try {
      const result = await setSecret.mutateAsync({
        params: { burrow, connectionId: conn.id },
        body: setSecretBody(method, again.account ? secret : secret.trim(), code, {
          account: again.account ? (again.account.fixed ?? account) : null,
          challenge,
          acceptsCode: again.secondFactor !== 'never',
        }),
      });
      if (result.status === 'ok') {
        toast.show(SIGN_IN_AGAIN_TEXT.done(entry.name));
        onDone();
      }
    } catch (err) {
      const p = connectProblem(err, undefined, again.method, tag);
      if (p.secondFactor) {
        setCodeAsked(p.secondFactor);
        setChallenge(p.challenge ?? null);
        setCode('');
        setCodeTrouble(null);
        onProblem(null);
        return;
      }
      if (p.fields.code) {
        setCodeTrouble(p.fields.code);
        if (p.challenge !== undefined) setChallenge(p.challenge);
        onProblem(null);
        return;
      }
      if (p.fields.account) {
        setAccountTrouble(p.fields.account);
        onProblem(null);
        return;
      }
      const msg = p.fields.secret ?? p.fields.password ?? p.message;
      setSecretTrouble(asksAccount ? msg : null);
      onProblem(asksAccount ? null : msg);
    }
  }

  const pending = busy || setSecret.isPending;

  return (
    <form className={c.appForm} onSubmit={submit} noValidate>
      <GuideSteps
        label={CONNECT_FORM_TEXT.making(again.words.label)}
        steps={guidedSteps(entry, again.words, conn.fields)}
      />
      {asksAccount && again.account && (
        <Field
          id={`${ids}-account`}
          label={again.account.label}
          help={again.account.help}
          problem={accountTrouble ?? undefined}
        >
          <Input
            ref={accountInput}
            id={`${ids}-account`}
            size="md"
            type="text"
            spellCheck={false}
            autoComplete="username"
            placeholder={again.account.placeholder}
            value={account}
            onChange={(e) => {
              setAccount(e.target.value);
              setAccountTrouble(null);
              setChallenge(null);
              onProblem(null);
            }}
            invalid={accountTrouble !== null}
          />
        </Field>
      )}
      {asksAccount ? (
        <Field
          id={`${ids}-secret`}
          label={again.words.label}
          help={again.words.help}
          problem={secretTrouble ?? undefined}
        >
          <Input
            ref={secretInput}
            id={`${ids}-secret`}
            size="md"
            type="password"
            spellCheck={false}
            autoComplete="current-password"
            placeholder={again.words.placeholder}
            value={secret}
            onChange={(e) => {
              setSecretValue(e.target.value);
              setSecretTrouble(null);
              setChallenge(null);
              onProblem(null);
            }}
            invalid={secretTrouble !== null}
          />
        </Field>
      ) : (
        <>
          <label className={k.field} htmlFor={`${ids}-secret`}>
            <span className={c.fieldLabel}>{again.words.label.toUpperCase()}</span>
            <Input
              ref={secretInput}
              id={`${ids}-secret`}
              size="md"
              type="password"
              spellCheck={false}
              autoComplete="off"
              placeholder={again.words.placeholder}
              value={secret}
              onChange={(e) => {
                setSecretValue(e.target.value);
                setSecretTrouble(null);
                onProblem(null);
              }}
              invalid={secretTrouble !== null}
            />
          </label>
          <p className={c.hint}>{again.words.help}</p>
        </>
      )}
      {showCode && (
        <Field
          id={`${ids}-code`}
          label={CONNECT_FORM_TEXT.code}
          help={codeAsked ?? CONNECT_FORM_TEXT.codeHelp}
          problem={codeTrouble ?? undefined}
        >
          <Input
            ref={codeInput}
            id={`${ids}-code`}
            size="md"
            inputMode="numeric"
            spellCheck={false}
            autoComplete="one-time-code"
            placeholder={CONNECT_FORM_TEXT.codePlaceholder}
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setCodeTrouble(null);
              onProblem(null);
            }}
            invalid={codeTrouble !== null}
          />
        </Field>
      )}
      <div className={c.formActions}>
        <Button type="submit" variant="primary" size="md" disabled={pending}>
          {SIGN_IN_AGAIN_TEXT.submit}
        </Button>
        <Button variant="ghost" size="md" onClick={onCancel}>
          {liveT('common.cancel')}
        </Button>
        {setSecret.isPending && (
          <span className={k.busy} role="status">
            <span className={k.spinner} aria-hidden="true" />
            {SIGN_IN_AGAIN_TEXT.signingIn(entry.name)}
          </span>
        )}
      </div>
    </form>
  );
}
