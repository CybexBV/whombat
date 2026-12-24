/**
 * What a connection's screen changes on the phone (phone-connect.md PC-09, AP-2911), the web's ConnectionPage at phone
 * width: NAME with Rename, WHAT {AGENT} MAY DO with Change (Look only · Manage; raising a key made at Look only says so,
 * with Sign in again), the choices that can change later (Find My's Mac and Read in the background), the last check
 * with Check again, and SIGN-IN — a new key or password (checked before it replaces
 * the old one; an OAuth client's secret too; a session's two-step code when the service asks, Synology's, AP-3958),
 * Reconnect (a sign-in elsewhere in the browser or Nextcloud's login, on the same connection; nothing that would make a
 * second one, AP-2920), Sign in again on the service's own page (Plex's, AP-3957) or with a new code (T3 Code's pairing
 * code: the steps to make one and its field) and Remove (asked first; the Vault's sync asks in place whether the
 * entries it kept in step stay in the Vault). Before, a button opened the web page.
 */

import { disconnectQuery, onePasswordAppText, onePasswordDisconnectOptions } from '@whombat/client';
import {
  accessChoices,
  type ChoiceSetting,
  type ConnectionWords,
  choiceSavedText,
  choiceSettings,
  codeProblem,
  connectFormText,
  connectionWords,
  connectProblem,
  connectReturnTo,
  guidedSteps,
  reconnectServiceLoginBody,
  setSecretBody,
  signInAgainOf,
  signInAgainText,
  usedByAgents,
  usedByVaultSync,
} from '@whombat/client/connections';
import { useMacChoices } from '@whombat/client/hosts/react';
import { useBoxSpeaks, useConnectionWrite } from '@whombat/client/react';
import {
  type CatalogEntry,
  type ConnectionAccessLevel,
  type ConnectionView,
  catalogSignIn,
  connectionAccessLabels,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import type { OnePasswordDisconnectChoice } from '@whombat/core/vault';
import { useEffect, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import { elsewhereWay, keptChallenge, opensItself, type PendingLogin } from '../../data/connectForm';
import {
  connectionChangeText,
  raisedNote,
  reconnectWay,
  removeAsk,
  replacedText,
  replaceProblem,
  signInView,
  stacksActions,
} from '../../data/connectionChange';
import { connectionsWebPath } from '../../data/connections';
import { useAgentWords } from '../../data/useAgent';
import { useWebUrl } from '../../data/useWebUrl';
import { useI18n, useMobileT } from '../../i18n';
import { holdPhoneConnect } from '../../managed/connectReturn';
import { useManaged } from '../../managed/context';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { Button, Section } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { showNotice } from '../feedback';
import { GuideSteps, LoginWaitView, Note, openOutside, TextLink } from './parts';
import { useLoginWait } from './useLoginWait';

/** NAME: the label, and Rename for those who may change it. */
export function NameBlock({ slug, conn }: { slug: string; conn: ConnectionView }) {
  const { rawLocale } = useI18n();
  const connectionChangeTextHere = connectionChangeText(rawLocale);
  const update = useConnectionWrite(api.connections.update, slug);
  const [editing, setEditing] = useState(false);
  const [label, setLabel] = useState(conn.label);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    const next = label.trim();
    if (!next) return setProblem(connectionChangeTextHere.giveName);
    if (next === conn.label) return setEditing(false);
    try {
      const result = await update.mutateAsync({
        params: { burrow: slug, connectionId: conn.id },
        body: { label: next },
      });
      if (result.status === 'ok') {
        setEditing(false);
        showNotice(connectionChangeTextHere.renamed(result.data.connection.label));
      }
    } catch (err) {
      const p = connectProblem(err, undefined, undefined, rawLocale);
      setProblem(p.fields.label ?? p.message);
    }
  }

  return (
    <Section title={connectionChangeTextHere.name}>
      <View style={{ padding: 14, gap: 10 }}>
        {editing ? (
          <>
            <FormField
              label={
                connectionChangeTextHere.name.charAt(0) + connectionChangeTextHere.name.slice(1).toLowerCase()
              }
              value={label}
              onChangeText={(v) => {
                setLabel(v);
                setProblem(null);
              }}
              error={problem}
              maxLength={80}
              autoFocus
              returnKeyType="done"
              onSubmitEditing={() => void save()}
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                label={connectionChangeTextHere.save}
                busy={update.isPending}
                onPress={() => void save()}
                style={{ flex: 1 }}
              />
              <Button
                label={connectionChangeTextHere.cancel}
                variant="quiet"
                onPress={() => setEditing(false)}
                style={{ flex: 1 }}
              />
            </View>
          </>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text size={15} weight={600} style={{ flex: 1 }}>
              {conn.label}
            </Text>
            <Button
              label={connectionChangeTextHere.rename}
              variant="secondary"
              onPress={() => {
                setLabel(conn.label);
                setProblem(null);
                setEditing(true);
              }}
            />
          </View>
        )}
      </View>
    </Section>
  );
}

/** WHAT {AGENT} MAY DO (CS-10, CS-11; AP-845; the agent by its name, AP-4904): the level and what it means, Change for those who may change it. */
export function LevelBlock({
  slug,
  entry,
  conn,
  onSignInAgain,
}: {
  slug: string;
  entry: CatalogEntry;
  conn: ConnectionView;
  onSignInAgain: () => void;
}) {
  const { rawLocale } = useI18n();
  const connectionChangeTextHere = connectionChangeText(rawLocale);
  const connectionAccessLabelsHere = connectionAccessLabels(rawLocale);

  const assistant = useAgentWords();
  const words: ConnectionWords = connectionWords(assistant.name, { locale: rawLocale });
  const update = useConnectionWrite(api.connections.update, slug);
  const [editing, setEditing] = useState(false);
  const [level, setLevel] = useState<ConnectionAccessLevel>(conn.access);
  const [raised, setRaised] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const choices = accessChoices(entry, rawLocale).map((x) => ({ ...x, text: words.access(x.text) }));
  const current = choices.find((x) => x.value === conn.access);
  const note = raisedNote(entry, raised, conn.access, rawLocale);

  async function save() {
    if (level === conn.access) return setEditing(false);
    setProblem(null);
    try {
      const result = await update.mutateAsync({
        params: { burrow: slug, connectionId: conn.id },
        body: { access: level },
      });
      if (result.status === 'ok') {
        setEditing(false);
        setRaised(level === 'manage');
        showNotice(connectionChangeTextHere.levelSaved(conn.label, level));
      }
    } catch (err) {
      setProblem(connectProblem(err, undefined, undefined, rawLocale).message);
    }
  }

  if (!usedByAgents(entry)) return null;
  return (
    <Section title={words.mayDo}>
      <View style={{ padding: 14, gap: 10 }}>
        {editing ? (
          <>
            <RadioCards
              label={words.mayDoQuestion}
              value={level}
              onChange={setLevel}
              disabled={update.isPending}
              options={choices.map((a) => ({ value: a.value, title: a.label, line: a.text }))}
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                label={connectionChangeTextHere.save}
                busy={update.isPending}
                onPress={() => void save()}
                style={{ flex: 1 }}
              />
              <Button
                label={connectionChangeTextHere.cancel}
                variant="quiet"
                onPress={() => setEditing(false)}
                style={{ flex: 1 }}
              />
            </View>
          </>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={15} weight={600}>
                {connectionAccessLabelsHere[conn.access]}
              </Text>
              {current ? <Note>{current.text}</Note> : null}
            </View>
            <Button
              label={connectionChangeTextHere.change}
              variant="secondary"
              onPress={() => {
                setLevel(conn.access);
                setProblem(null);
                setEditing(true);
              }}
            />
          </View>
        )}
        {note ? (
          <View style={{ gap: 8 }}>
            <Note>{note}</Note>
            <Button
              label={connectionChangeTextHere.signInAgain}
              variant="secondary"
              onPress={onSignInAgain}
            />
          </View>
        ) : null}
        <FormMessage text={problem} />
      </View>
    </Section>
  );
}

/**
 * The connection's choices that can change later (findmy-connection.md §2.1): a select's own options (Find My's Read in
 * the background) and the Mac of an entry checked through a Mac, among the servers that are Macs; each a section with
 * Change, radio cards and Save, as WHAT {AGENT} MAY DO. The server checks the new value as it checks a new connection.
 */
export function ChoiceBlocks({
  slug,
  entry,
  conn,
}: {
  slug: string;
  entry: CatalogEntry;
  conn: ConnectionView;
}) {
  const macs = useMacChoices(slug, entry.check?.kind === 'mac');
  const settings = choiceSettings(entry, conn.fields, macs, useBoxSpeaks());
  return (
    <>
      {settings.map((setting) => (
        <ChoiceBlock key={`${setting.field}-${setting.value}`} slug={slug} conn={conn} setting={setting} />
      ))}
    </>
  );
}

function ChoiceBlock({
  slug,
  conn,
  setting,
}: {
  slug: string;
  conn: ConnectionView;
  setting: ChoiceSetting;
}) {
  const { rawLocale } = useI18n();
  const connectionChangeTextHere = connectionChangeText(rawLocale);
  const update = useConnectionWrite(api.connections.update, slug);
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(setting.value);
  const [problem, setProblem] = useState<string | null>(null);

  async function save() {
    if (value === setting.value) return setEditing(false);
    setProblem(null);
    try {
      const result = await update.mutateAsync({
        params: { burrow: slug, connectionId: conn.id },
        body: { fields: { [setting.field]: value } },
      });
      if (result.status === 'ok') {
        setEditing(false);
        showNotice(choiceSavedText(setting, value));
      }
    } catch (err) {
      const p = connectProblem(err, undefined, undefined, rawLocale);
      setProblem(p.fields[setting.field] ?? p.message);
    }
  }

  return (
    <Section title={setting.label}>
      <View style={{ padding: 14, gap: 10 }}>
        {editing ? (
          <>
            <RadioCards
              label={setting.label}
              value={value}
              onChange={setValue}
              disabled={update.isPending}
              options={setting.options.map((o) => ({ value: o.value, title: o.label }))}
            />
            {setting.help ? <Note>{setting.help}</Note> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                label={connectionChangeTextHere.save}
                busy={update.isPending}
                onPress={() => void save()}
                style={{ flex: 1 }}
              />
              <Button
                label={connectionChangeTextHere.cancel}
                variant="quiet"
                onPress={() => setEditing(false)}
                style={{ flex: 1 }}
              />
            </View>
          </>
        ) : (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text size={15} weight={600} style={{ flex: 1 }}>
              {setting.valueLabel}
            </Text>
            <Button
              label={connectionChangeTextHere.change}
              variant="secondary"
              accessibilityLabel={`${connectionChangeTextHere.change} ${setting.label}`}
              onPress={() => {
                setValue(setting.value);
                setProblem(null);
                setEditing(true);
              }}
            />
          </View>
        )}
        <FormMessage text={problem} />
      </View>
    </Section>
  );
}

/** The last check and Check again (CX-72). */
export function CheckRow({ slug, entry, conn }: { slug: string; entry: CatalogEntry; conn: ConnectionView }) {
  const { rawLocale } = useI18n();
  const connectionChangeTextHere = connectionChangeText(rawLocale);
  const theme = useTheme();
  const recheck = useConnectionWrite(api.connections.recheck, slug);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 10, gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Text size={13} color={theme.colors.mut} style={{ flex: 1 }}>
          {/* The state line above says when it was checked; this says only that it is checking now. */}
          {recheck.isPending ? connectionChangeTextHere.checking(entry.name) : ''}
        </Text>
        <Button
          label={connectionChangeTextHere.checkAgain}
          variant="secondary"
          disabled={recheck.isPending}
          onPress={async () => {
            setProblem(null);
            try {
              await recheck.mutateAsync({ params: { burrow: slug, connectionId: conn.id } });
            } catch (err) {
              setProblem(connectProblem(err, undefined, undefined, rawLocale).message);
            }
          }}
        />
      </View>
      <FormMessage text={problem} />
    </View>
  );
}

/**
 * SIGN-IN (CX-72): the sign-in and what Whombat keeps; Replace token (a session sign-in's password, an OAuth client's
 * secret) checked before it replaces the old one, Sign in again with a new code where a code made the token (T3 Code's
 * pairing code), Reconnect for a sign-in elsewhere (OAuth in the browser over the session, Nextcloud's login) on the
 * same connection, Remove. No Reconnect that would make a second connection (AP-2920).
 */
export function SignInBlock({
  slug,
  entry,
  conn,
  onRemoved,
  againAsked = 0,
  onAgainShown,
}: {
  slug: string;
  entry: CatalogEntry;
  conn: ConnectionView;
  onRemoved: () => void;
  /** Sign in again asked from the level's note (a count): the code's form opens. */
  againAsked?: number;
  /** The form asked that way is laid out: the screen brings it into sight. */
  onAgainShown?: () => void;
}) {
  const { rawLocale } = useI18n();
  const connectionChangeTextHere = connectionChangeText(rawLocale);
  const connectFormTextHere = connectFormText(rawLocale);
  const signInAgainTextHere = signInAgainText(rawLocale);
  const onepasswordAppTextHere = onePasswordAppText(rawLocale);
  const onepasswordDisconnectOptionsHere = onePasswordDisconnectOptions(rawLocale);
  const { t: tMobile } = useMobileT();
  const agent = useAgentWords();
  const managed = useManaged();
  const webUrl = useWebUrl();
  const setSecret = useConnectionWrite(api.connections.setSecret, slug);
  const startOAuth = useConnectionWrite(api.connections.startOAuth, slug);
  const startNextcloud = useConnectionWrite(api.connections.startNextcloud, slug);
  const startService = useConnectionWrite(api.connections.startServiceLogin, slug);
  const disconnect = useConnectionWrite(api.connections.disconnect, slug);
  const [replacing, setReplacing] = useState(false);
  const [account, setAccount] = useState(() => conn.detail ?? '');
  const [accountError, setAccountError] = useState<string | null>(null);
  const [secret, setSecretValue] = useState('');
  /** A session's or provisioner's two-step code (SG-09, Picnic SMS): asked by the service (its words), typed, refused. */
  const [codeAsked, setCodeAsked] = useState<string | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [login, setLogin] = useState<PendingLogin | null>(null);
  // Removing the Vault's sync (1Password) asks in place what becomes of the entries it kept in step.
  const [confirming, setConfirming] = useState(false);
  const [vaultEntries, setVaultEntries] = useState<OnePasswordDisconnectChoice>('keep');
  const view = signInView(entry, conn, true, agent.Name, rawLocale);
  const method = catalogSignIn(entry, conn.signIn);
  // Made with a code or stored-only account sign-in (T3 Code, Picnic): a refusal is in that sign-in's words.
  const withCode = view.action?.kind === 'code';
  const codeAccount = view.action?.kind === 'code' ? (view.action.account ?? null) : null;
  const asksAccount = Boolean(codeAccount && !codeAccount.fixed);
  const tried = (withCode ? signInAgainOf(entry) : method) ?? undefined;
  const showPending = useRef(false);
  const busy =
    setSecret.isPending ||
    startOAuth.isPending ||
    startNextcloud.isPending ||
    startService.isPending ||
    disconnect.isPending;
  const needs = conn.status !== 'active';
  const stacked = stacksActions(view, rawLocale);
  const half = stacked ? undefined : { flex: 1 };
  // The demo world opens no sign-in page by itself (AP-3953).
  const opens = opensItself(elsewhereWay(!!managed, webUrl('/')));

  // Nextcloud's login or the service's own page again: asked until it hands over (CX-11, SG-02); the connection's
  // screen reads it again.
  useLoginWait(slug, login, {
    onConnected: (c) => {
      setLogin(null);
      showNotice(connectFormTextHere.connected(c.label));
    },
    onFailed: (message) => {
      setLogin(null);
      setProblem(message);
    },
  });

  useEffect(() => {
    if (!againAsked || !withCode) return;
    showPending.current = true;
    setReplacing(true);
  }, [againAsked, withCode]);

  function stopReplacing() {
    setReplacing(false);
    setAccount(conn.detail ?? '');
    setAccountError(null);
    setSecretValue('');
    setCodeAsked(null);
    setChallenge(null);
    setCode('');
    setCodeError(null);
    setProblem(null);
  }

  async function replace() {
    if (asksAccount && codeAccount && !account.trim()) {
      return setAccountError(tMobile('data.connectionChange.needed', { label: codeAccount.label }));
    }
    const refused = replaceProblem(view, secret, rawLocale);
    if (refused) return setProblem(refused);
    const codeRefused = codeProblem(code, codeAsked !== null, rawLocale);
    if (codeRefused) return setCodeError(codeRefused);
    setAccountError(null);
    setProblem(null);
    setCodeError(null);
    const acceptsCode = view.action?.kind === 'code' && view.action.secondFactor !== 'never';
    try {
      const result = await setSecret.mutateAsync({
        params: { burrow: slug, connectionId: conn.id },
        // A code is sent as typed but for spaces around it; an account password stays verbatim; the server signs in again.
        body: setSecretBody(
          method,
          withCode && !codeAccount ? secret.trim() : secret,
          code,
          codeAccount || acceptsCode
            ? {
                account: codeAccount ? (codeAccount.fixed ?? account) : null,
                challenge,
                acceptsCode,
              }
            : undefined,
        ),
      });
      if (result.status === 'ok') {
        stopReplacing();
        showNotice(replacedText(entry, conn, view, rawLocale));
      }
    } catch (err) {
      // A session's password keeps the server's words for a refusal (AP-3805).
      const p = connectProblem(err, undefined, tried, rawLocale);
      // The service asks for its two-step code (Synology, Picnic): password stays typed, code + challenge go next.
      if (p.secondFactor) {
        setCodeAsked(p.secondFactor);
        setChallenge((prev) => keptChallenge(p, prev));
        setCode('');
        return;
      }
      if (p.fields.code) {
        setChallenge((prev) => keptChallenge(p, prev));
        return setCodeError(p.fields.code);
      }
      if (p.fields.account) return setAccountError(p.fields.account);
      setProblem(p.fields.secret ?? p.fields.password ?? p.message);
    } finally {
      // The secret went with the request: the mutation forgets its input too.
      setSecret.reset();
    }
  }

  /** Sign in again on the service's own page (Plex's, SG-02): the same connection, its level as it is. */
  async function signInAgain() {
    setProblem(null);
    try {
      const result = await startService.mutateAsync({
        params: { burrow: slug },
        body: reconnectServiceLoginBody(conn),
      });
      if (result.status !== 'ok') return;
      setLogin({ kind: 'service', flow: result.data, name: entry.name });
      if (opens) openOutside(result.data.loginUrl);
    } catch (err) {
      setProblem(connectProblem(err, undefined, undefined, rawLocale).message);
    }
  }

  async function reconnect() {
    setProblem(null);
    const way = reconnectWay(conn.signIn);
    if (!way) return;
    try {
      if (way === 'nextcloud') {
        const result = await startNextcloud.mutateAsync({
          params: { burrow: slug },
          body: { fields: conn.fields, connectionId: conn.id },
        });
        if (result.status !== 'ok') return;
        setLogin({ kind: 'nextcloud', flow: result.data });
        if (opens) openOutside(result.data.loginUrl);
        return;
      }
      if (conn.signIn !== 'ha_oauth' && conn.signIn !== 'mcp_oauth' && conn.signIn !== 'app_oauth') return;
      if (!managed) return openOutside(webUrl(connectionsWebPath(slug, entry.id, conn.id)));
      holdPhoneConnect({ device: managed.applianceId, flow: 'connection' });
      const result = await startOAuth.mutateAsync({
        params: { burrow: slug },
        body: {
          catalogId: entry.id,
          method: conn.signIn,
          fields: conn.fields,
          connectionId: conn.id,
          returnTo: `${connectReturnTo(entry.id, slug)}&id=${conn.id}`,
        },
      });
      if (result.status === 'ok') openOutside(result.data.authorizeUrl);
    } catch (err) {
      setProblem(connectProblem(err, undefined, undefined, rawLocale).message);
    }
  }

  /** Removes it; the Vault's sync carries the person's choice for its entries (`vaultEntries`). */
  function disconnectNow() {
    setProblem(null);
    const query = disconnectQuery(entry, vaultEntries);
    void disconnect
      .mutateAsync({ params: { burrow: slug, connectionId: conn.id }, ...(query ? { query } : {}) })
      .then(
        (result) => {
          if (result.status !== 'ok') return;
          // A Fusebox that didn't answer keeps Whombat's client: the server says so.
          const notice = (result.data as { notice?: string | null }).notice?.trim();
          showNotice(notice || connectionChangeTextHere.removed(conn.label));
          onRemoved();
        },
        (err) => setProblem(connectProblem(err, undefined, undefined, rawLocale).message),
      );
  }

  function remove() {
    if (usedByVaultSync(entry)) {
      setVaultEntries('keep');
      setConfirming(true);
      return;
    }
    Alert.alert(
      connectionChangeTextHere.removeNamed(conn.label),
      removeAsk(entry, conn, agent.Name, rawLocale),
      [
        { text: connectionChangeTextHere.cancel, style: 'cancel' },
        {
          text: connectionChangeTextHere.removeNamed(conn.label),
          style: 'destructive',
          onPress: disconnectNow,
        },
      ],
    );
  }

  return (
    <Section title={connectionChangeTextHere.signIn}>
      <View style={{ padding: 14, gap: 12 }}>
        {login ? (
          <LoginWaitView login={login} onCancel={() => setLogin(null)} />
        ) : (
          <>
            <View style={{ gap: 2 }}>
              <Text size={15} weight={600}>
                {view.title}
              </Text>
              {view.line ? <Note>{view.line}</Note> : null}
            </View>
            {replacing && view.action?.kind === 'code' ? (
              <View
                style={{ gap: 10 }}
                onLayout={() => {
                  if (!showPending.current) return;
                  showPending.current = false;
                  onAgainShown?.();
                }}
              >
                <GuideSteps
                  label={connectFormTextHere.making(view.action.secretLabel)}
                  steps={guidedSteps(entry, view.action, conn.fields)}
                />
                {asksAccount && codeAccount ? (
                  <FormField
                    label={codeAccount.label}
                    value={account}
                    onChangeText={(v) => {
                      setAccount(v);
                      setAccountError(null);
                      setChallenge(null);
                      setProblem(null);
                    }}
                    placeholder={codeAccount.placeholder}
                    hint={codeAccount.help}
                    error={accountError}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    autoFocus={!account.trim()}
                    maxLength={256}
                    returnKeyType="next"
                  />
                ) : null}
                <FormField
                  label={view.action.secretLabel}
                  value={secret}
                  onChangeText={(v) => {
                    setSecretValue(v);
                    setChallenge(null);
                    setProblem(null);
                  }}
                  placeholder={view.action.placeholder}
                  hint={view.action.help}
                  secret
                  autoFocus={(!asksAccount || Boolean(account.trim())) && codeAsked === null}
                  maxLength={1024}
                  returnKeyType="go"
                  onSubmitEditing={() => void replace()}
                />
                {codeAsked !== null ? (
                  <FormField
                    label={connectFormTextHere.code}
                    value={code}
                    onChangeText={(v) => {
                      setCode(v);
                      setCodeError(null);
                    }}
                    placeholder={connectFormTextHere.codePlaceholder}
                    hint={codeAsked}
                    error={codeError}
                    autoFocus
                    keyboardType="number-pad"
                    autoComplete="one-time-code"
                    textContentType="oneTimeCode"
                    maxLength={12}
                    returnKeyType="go"
                    onSubmitEditing={() => void replace()}
                  />
                ) : null}
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Button
                    label={signInAgainTextHere.submit}
                    busy={setSecret.isPending}
                    onPress={() => void replace()}
                    style={{ flex: 1 }}
                  />
                  <Button
                    label={connectionChangeTextHere.cancel}
                    variant="quiet"
                    onPress={stopReplacing}
                    style={{ flex: 1 }}
                  />
                </View>
              </View>
            ) : replacing && view.action?.kind === 'replace' ? (
              <View style={{ gap: 10 }}>
                <FormField
                  label={view.action.secretLabel}
                  value={secret}
                  onChangeText={(v) => {
                    setSecretValue(v);
                    setProblem(null);
                  }}
                  hint={view.action.help}
                  secret
                  autoFocus={codeAsked === null}
                  maxLength={8192}
                />
                {codeAsked !== null ? (
                  // The code the service asked for, under the password it goes with (CS-03's field, SG-09).
                  <FormField
                    label={connectFormTextHere.code}
                    value={code}
                    onChangeText={(v) => {
                      setCode(v);
                      setCodeError(null);
                    }}
                    placeholder={connectFormTextHere.codePlaceholder}
                    hint={codeAsked}
                    error={codeError}
                    autoFocus
                    keyboardType="number-pad"
                    autoComplete="one-time-code"
                    textContentType="oneTimeCode"
                    maxLength={12}
                    returnKeyType="go"
                    onSubmitEditing={() => void replace()}
                  />
                ) : null}
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Button
                    label={connectionChangeTextHere.save}
                    busy={setSecret.isPending}
                    onPress={() => void replace()}
                    style={{ flex: 1 }}
                  />
                  <Button
                    label={connectionChangeTextHere.cancel}
                    variant="quiet"
                    onPress={stopReplacing}
                    style={{ flex: 1 }}
                  />
                </View>
              </View>
            ) : confirming ? (
              // Keep the entries in your Vault (the default) or Remove them too; 1Password itself never changes.
              <View style={{ gap: 10 }}>
                <Note>{removeAsk(entry, conn, agent.Name, rawLocale)}</Note>
                <RadioCards
                  label={onepasswordAppTextHere.removeChoice}
                  value={vaultEntries}
                  onChange={setVaultEntries}
                  disabled={disconnect.isPending}
                  options={onepasswordDisconnectOptionsHere.map((o) => ({ value: o.value, title: o.label }))}
                />
                <Button
                  label={connectionChangeTextHere.removeNamed(conn.label)}
                  variant="secondary"
                  busy={disconnect.isPending}
                  onPress={disconnectNow}
                />
                <Button
                  label={connectionChangeTextHere.cancel}
                  variant="quiet"
                  disabled={disconnect.isPending}
                  onPress={() => setConfirming(false)}
                />
              </View>
            ) : (
              <View style={{ gap: 8 }}>
                {view.again ? (
                  <Button
                    label={view.again.label}
                    variant={needs ? 'primary' : 'secondary'}
                    disabled={busy}
                    accessibilityHint={tMobile('ui.opens-in-your-browser')}
                    onPress={() => void signInAgain()}
                  />
                ) : null}
                {/* Side by side while both fit; stacked when Replace's words are long (Synology's password, AP-3964). */}
                <View style={{ flexDirection: stacked ? 'column' : 'row', gap: 8 }}>
                  {view.action?.kind === 'replace' ? (
                    <Button
                      label={view.action.label}
                      variant={needs && !view.again ? 'primary' : 'secondary'}
                      onPress={() => setReplacing(true)}
                      style={half}
                    />
                  ) : view.action?.kind === 'code' ? (
                    <Button
                      label={view.action.label}
                      variant={view.action.needs ? 'primary' : 'secondary'}
                      disabled={busy}
                      onPress={() => setReplacing(true)}
                      style={half}
                    />
                  ) : view.action?.kind === 'reconnect' ? (
                    <Button
                      label={view.action.label}
                      variant={needs || view.action.primary ? 'primary' : 'secondary'}
                      disabled={busy}
                      onPress={() => void reconnect()}
                      style={half}
                    />
                  ) : null}
                  <Button
                    label={connectionChangeTextHere.remove}
                    variant="secondary"
                    disabled={busy}
                    onPress={remove}
                    style={half}
                  />
                </View>
              </View>
            )}
            <FormMessage text={problem} />
            {entry.docsUrl && !replacing ? (
              <TextLink
                label={connectionChangeTextHere.documentation(entry.name)}
                external
                onPress={() => openOutside(entry.docsUrl)}
              />
            ) : null}
          </>
        )}
      </View>
    </Section>
  );
}
