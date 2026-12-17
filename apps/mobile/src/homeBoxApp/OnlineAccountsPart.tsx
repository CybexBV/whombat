/**
 * The owner's online accounts in a Home box's Settings on the phone (Home API 2.35, `online`, `online.set`): the
 * box-wide switch, each account with what it may read, its consent, its last failure, its reads today and its
 * appliances, and the owner's changes: switch an account on or off, renew its consent for a length they pick, revoke it,
 * forget a revoked one, and add one with nothing chosen for them. It only ever reads, and it says plainly that this
 * Home box can't sign in to an account yet.
 *
 * Only the owner sees the part, and the accounts only on the home network or the box's own Link; elsewhere it says why
 * and asks nothing. Every change names the revision the owner saw: a refusal or a lost answer reads the accounts again,
 * and nothing is ever sent again by itself.
 */
import {
  fillWords,
  HOME_ONLINE_BUDGET_KEYS,
  HOME_ONLINE_DAYS,
  HOME_ONLINE_EMPTY_DRAFT,
  type HomeOnlineAccountView,
  type HomeOnlineChange,
  type HomeOnlineCreate,
  type HomeOnlineDays,
  type HomeOnlineDraft,
  type HomeOnlineMissing,
  type HomeOnlineView,
  type HomeOnlineWords,
  homeOnlineAwayText,
  homeOnlineDaysText,
  homeOnlineDoneText,
  homeOnlineDraftChoice,
  homeOnlineErrorText,
  homeOnlineMissingText,
  homeOnlineRefusalText,
  homeOnlineSpoken,
  homeOnlineView,
  homeOnlineWords,
  type OnlineScope,
} from '@whombat/client/home-box-app';
import {
  type HomeOnlineChangeState,
  useHomeOnline,
  useHomeOnlineChange,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { tint } from '../ui/glanceColors';
import {
  CircleAlert,
  CircleCheck,
  CirclePause,
  KeyRound,
  type LucideIcon,
  ShieldCheck,
  TriangleAlert,
  WifiOff,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import { useHomeCamerasPlace } from './camerasHere';
import { Pill, Tick } from './HomeChoices';
import type { HomeBoxHere } from './here';
import { MoveChip } from './migrateParts';

type O = { locale: string };
type Said = { alert: boolean; text: string };
type Open = { kind: 'add' } | { kind: 'renew' | 'revoke'; account: string };

/** Whether Settings has the part: a Home box from 2.35, for its owner. */
export function homeOnlineAccountsPartShown(here: Pick<HomeBoxHere, 'version' | 'role'>): boolean {
  return homeOnlineSpoken(here.version) && here.role === 'owner';
}

/** The owner's online accounts in the open Home box's Settings, from 2.35. */
export function HomeOnlineAccountsPart({ here }: { here: HomeBoxHere }) {
  const place = useHomeCamerasPlace(here);
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  const w = useMemo(() => homeOnlineWords(rawLocale), [rawLocale]);
  const online = useHomeOnline(place?.app ?? null, {
    version: place?.version ?? null,
    role: place?.role ?? null,
    route: place?.route ?? null,
    connected: place?.connected ?? false,
  });
  const change = useHomeOnlineChange(place?.app ?? null, place?.box ?? '');
  const [open, setOpen] = useState<Open | null>(null);
  const page = online.data?.status === 'accounts' ? online.data : null;
  const view = useMemo(() => (page ? homeOnlineView(page, online.now, o) : null), [page, online.now, o]);
  const { access } = online;
  if (!place || access.view === 'older' || access.view === 'hidden') return null;
  const said = changeText(change.state, online.now, o);
  // Changes wait while one is sent or the accounts are read, so each names the revision as it is now.
  const busy = change.sending || online.reading || view === null;
  const send = (next: HomeOnlineChange) =>
    view ? change.send(next, view.revision) : Promise.resolve<HomeOnlineChangeState>({ status: 'idle' });
  const close = () => {
    change.dismiss();
    setOpen(null);
  };
  // A form closes once its change went through, or when nobody knows: the part shows the accounts as they are now.
  const sendFrom = async (next: HomeOnlineChange) => {
    const done = await send(next);
    if (done.status === 'done' || done.status === 'lost') setOpen(null);
  };
  const away = homeOnlineAwayText(access, o);
  const failed = online.data?.status === 'unreadable' ? w.access.unreadable : null;
  const routeRefused = online.data?.status === 'refused' ? w.access.route : null;
  return (
    <Card label={w.title}>
      <View style={{ padding: 16, gap: 10 }} testID="online-accounts">
        <Note icon={ShieldCheck} testID="online-lead">{`${w.lead} ${w.local}`}</Note>
        {away ? (
          <Note icon={WifiOff} tone="warn" testID={`online-away-${access.view === 'away' ? access.why : ''}`}>
            {away}
          </Note>
        ) : failed || routeRefused ? (
          <Note icon={CircleAlert} tone="warn" testID={failed ? 'online-unreadable' : 'online-route'}>
            {failed ?? routeRefused ?? ''}
          </Note>
        ) : online.error ? (
          <>
            <ErrorLine text={homeOnlineErrorText(online.error, o)} />
            <Button label={w.access.readAgain} variant="secondary" onPress={online.readAgain} />
          </>
        ) : !view ? (
          <MoveChip tone="plain" text={w.access.loading} busy />
        ) : null}
        {view?.signInMissing ? (
          <Note icon={KeyRound} testID="online-sign-in">{`${w.signIn.title}. ${w.signIn.line}`}</Note>
        ) : null}
        {said && !open ? (
          <View
            accessibilityRole={said.alert ? 'alert' : undefined}
            accessibilityLiveRegion="polite"
            testID={`online-${change.state.status}`}
          >
            <Note icon={said.alert ? TriangleAlert : CircleCheck} tone={said.alert ? 'warn' : undefined}>
              {said.text}
            </Note>
          </View>
        ) : null}
      </View>
      {view ? (
        <Accounts
          view={view}
          w={w}
          o={o}
          busy={busy}
          open={open}
          said={said}
          sending={change.state.status === 'sending' ? change.state.change : null}
          onChange={(next) => void send(next)}
          onSend={sendFrom}
          onOpen={(next) => {
            change.dismiss();
            setOpen(next);
          }}
          onClose={close}
          reading={online.reading}
          onReadAgain={online.readAgain}
        />
      ) : null}
      <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
        <Text size={12.5} lh={1.4} color={theme.colors.mut} testID="online-owner-only">
          {w.ownerOnly}
        </Text>
      </View>
    </Card>
  );
}

/** What the last change says, once: done, refused, lost or failed. */
function changeText(s: HomeOnlineChangeState, now: number, o: O): Said | null {
  switch (s.status) {
    case 'done':
      return {
        alert: false,
        text: homeOnlineDoneText(
          s.change,
          { status: 'done', revision: s.revision, account: s.account },
          now,
          o,
        ),
      };
    case 'refused':
      return { alert: true, text: homeOnlineRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: homeOnlineWords(o.locale).lost };
    case 'failed':
      return { alert: true, text: homeOnlineErrorText(s.error, o) };
    default:
      return null;
  }
}

function Accounts({
  view,
  w,
  o,
  busy,
  open,
  said,
  sending,
  onChange,
  onSend,
  onOpen,
  onClose,
  reading,
  onReadAgain,
}: {
  view: HomeOnlineView;
  w: HomeOnlineWords;
  o: O;
  busy: boolean;
  open: Open | null;
  said: Said | null;
  sending: HomeOnlineChange | null;
  onChange: (next: HomeOnlineChange) => void;
  onSend: (next: HomeOnlineChange) => Promise<void>;
  onOpen: (open: Open) => void;
  onClose: () => void;
  reading: boolean;
  onReadAgain: () => void;
}) {
  const theme = useTheme();
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <>
      <View
        style={[
          { paddingHorizontal: 16, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
          line,
        ]}
        testID={`online-switch-${view.on ? 'on' : 'off'}`}
      >
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={14.5} weight={600}>
            {w.box.label}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {view.onLine}
          </Text>
        </View>
        <Switch
          value={view.on}
          onValueChange={(on) => onChange({ kind: 'switch', on })}
          disabled={busy}
          accessibilityLabel={w.box.label}
          accessibilityHint={view.onLine}
          accessibilityRole="switch"
          testID="online-switch"
          {...switchColors(theme, view.on)}
          style={{ minHeight: 44 }}
        />
      </View>
      {view.boxOff ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
          <Note icon={CirclePause} testID="online-box-off">
            {view.boxOff}
          </Note>
        </View>
      ) : null}
      {view.none ? (
        <View style={[{ padding: 16 }, line]}>
          <Text size={13.5} lh={1.45} color={theme.colors.mut} testID="online-none">
            {view.none}
          </Text>
        </View>
      ) : null}
      {view.accounts.map((a) => (
        <View key={a.account} style={[{ padding: 16, gap: 8 }, line]} testID={`online-account-${a.account}`}>
          <Account a={a} w={w} />
          {open?.kind === 'renew' && open.account === a.account ? (
            <RenewForm a={a} w={w} o={o} busy={busy} said={said} onSend={onSend} onClose={onClose} />
          ) : open?.kind === 'revoke' && open.account === a.account ? (
            <RevokeForm a={a} w={w} busy={busy} said={said} onSend={onSend} onClose={onClose} />
          ) : (
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
              {a.may.on || a.may.off ? (
                <Button
                  label={
                    sending?.kind === 'enable' && sending.account === a.account
                      ? w.act.sending
                      : a.may.on
                        ? w.act.on
                        : w.act.off
                  }
                  accessibilityLabel={fillWords(w.act.of, {
                    action: a.may.on ? w.act.on : w.act.off,
                    label: a.label,
                  })}
                  variant="secondary"
                  disabled={busy}
                  onPress={() =>
                    onChange({ kind: 'enable', account: a.account, label: a.label, on: a.may.on })
                  }
                />
              ) : null}
              {a.may.renew ? (
                <Button
                  label={w.act.renew}
                  accessibilityLabel={fillWords(w.act.of, { action: w.act.renew, label: a.label })}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onOpen({ kind: 'renew', account: a.account })}
                />
              ) : null}
              {a.may.revoke ? (
                <Button
                  label={w.act.revoke}
                  accessibilityLabel={fillWords(w.act.of, { action: w.act.revoke, label: a.label })}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onOpen({ kind: 'revoke', account: a.account })}
                />
              ) : null}
              {a.may.forget ? (
                <Button
                  label={
                    sending?.kind === 'forget' && sending.account === a.account ? w.act.sending : w.act.forget
                  }
                  accessibilityLabel={fillWords(w.act.of, { action: w.act.forget, label: a.label })}
                  variant="secondary"
                  disabled={busy}
                  onPress={() => onChange({ kind: 'forget', account: a.account, label: a.label })}
                />
              ) : null}
            </View>
          )}
        </View>
      ))}
      {view.full ? (
        <View style={[{ padding: 16 }, line]}>
          <Text size={13.5} lh={1.45} color={theme.colors.mut} testID="online-full">
            {view.full}
          </Text>
        </View>
      ) : null}
      {open?.kind === 'add' ? (
        <AddForm view={view} w={w} o={o} busy={busy} said={said} onSend={onSend} onClose={onClose} />
      ) : (
        <View style={[{ padding: 16, flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, line]}>
          {!view.full ? (
            <Button
              label={w.act.add}
              variant="secondary"
              disabled={busy}
              onPress={() => onOpen({ kind: 'add' })}
            />
          ) : null}
          <Button label={w.access.readAgain} variant="quiet" disabled={reading} onPress={onReadAgain} />
        </View>
      )}
    </>
  );
}

// An account's mark is its status, never Home Connect's logo: its maker allows that only with written consent
// (`@whombat/brand` assets/marks/SOURCES.md, “Not drawn”). The icon is decorative; the words beside it say the status.
const MARK: Record<HomeOnlineAccountView['tone'], LucideIcon> = {
  ok: CircleCheck,
  warn: CircleAlert,
  off: CirclePause,
};

/** One account: its status first, then what it may read, until when, what went wrong, its reads and appliances. */
function Account({ a, w }: { a: HomeOnlineAccountView; w: HomeOnlineWords }) {
  const theme = useTheme();
  const Mark = MARK[a.tone];
  const toneColor =
    a.tone === 'ok' ? theme.colors.okText : a.tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
  const fact = (text: string, testID?: string, warn = false) => (
    <Text size={13} lh={1.4} color={warn ? theme.colors.warnText : theme.colors.ink2} testID={testID}>
      {text}
    </Text>
  );
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
        <Mark
          size={18}
          color={toneColor}
          strokeWidth={1.9}
          style={{ marginTop: 2 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        />
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={14.5} weight={600} accessibilityRole="header">
            {a.label}
          </Text>
          <Text size={13} lh={1.4} color={toneColor} testID={`online-status-${a.status}`}>
            {`${a.provider} · ${a.statusText}`}
          </Text>
        </View>
      </View>
      {fact(a.statusLine)}
      {fact(a.asked)}
      {fact(a.granted)}
      {a.unused ? fact(a.unused, 'online-unused') : null}
      {fact(a.consent, 'online-consent')}
      {a.failure ? fact(a.failure, 'online-failure', true) : null}
      {fact(a.quota, `online-quota-${a.readsLeft}`)}
      {fact(a.lastRead)}
      <Text
        size={13}
        weight={600}
        color={theme.colors.ink}
        accessibilityRole="header"
        style={{ marginTop: 4 }}
      >
        {w.appliances.title}
      </Text>
      {a.appliances.length === 0 ? (
        fact(w.appliances.none)
      ) : (
        <>
          {a.appliances.map((ap) => (
            <View key={ap.appliance} style={{ gap: 1 }} testID={`online-appliance-${ap.appliance}`}>
              <Text size={13.5} weight={600}>
                {ap.title}
              </Text>
              {fact(ap.state)}
              {ap.when ? (
                <Text
                  size={12.5}
                  lh={1.4}
                  color={ap.fresh ? theme.colors.okText : theme.colors.mut}
                  testID={`online-fresh-${ap.fresh}`}
                >
                  {ap.when}
                </Text>
              ) : null}
              {ap.notes.length ? (
                <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                  {ap.notes.join(' · ')}
                </Text>
              ) : null}
            </View>
          ))}
          {fact(w.appliances.readOnly)}
        </>
      )}
    </>
  );
}

function Problem({ said }: { said: Said | null }) {
  return said?.alert ? (
    <View accessibilityRole="alert" testID="online-form-problem">
      <Note icon={TriangleAlert} tone="warn">
        {said.text}
      </Note>
    </View>
  ) : null;
}

function Missing({
  what,
  missing,
  o,
}: {
  what: HomeOnlineMissing;
  missing: readonly HomeOnlineMissing[];
  o: O;
}) {
  const theme = useTheme();
  return missing.includes(what) ? (
    <Text size={12.5} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
      {homeOnlineMissingText(what, o)}
    </Text>
  ) : null;
}

function Days({
  label,
  days,
  onPick,
  o,
}: {
  label: string;
  days: HomeOnlineDays | null;
  onPick: (d: HomeOnlineDays) => void;
  o: O;
}) {
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
    >
      {HOME_ONLINE_DAYS.map((d) => (
        <Pill
          key={d}
          label={homeOnlineDaysText(d, o)}
          role="radio"
          chosen={days === d}
          onPress={() => onPick(d)}
          testID={`online-days-${d}`}
        />
      ))}
    </View>
  );
}

/** Renewing an account's consent for a length the owner picks, from now. */
function RenewForm({
  a,
  w,
  o,
  busy,
  said,
  onSend,
  onClose,
}: {
  a: HomeOnlineAccountView;
  w: HomeOnlineWords;
  o: O;
  busy: boolean;
  said: Said | null;
  onSend: (next: HomeOnlineChange) => Promise<void>;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [days, setDays] = useState<HomeOnlineDays | null>(null);
  const [tried, setTried] = useState(false);
  return (
    <View style={{ gap: 8, marginTop: 4 }} testID="online-renew">
      <Text size={15} weight={700} accessibilityRole="header">
        {fillWords(w.renew.title, { label: a.label })}
      </Text>
      <Problem said={said} />
      <Legend>{w.days.legend}</Legend>
      <Days label={w.days.legend} days={days} onPick={setDays} o={o} />
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {w.renew.line}
      </Text>
      <Missing what="days" missing={tried && days === null ? ['days'] : []} o={o} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
        <Button
          label={w.renew.confirm}
          busy={busy}
          onPress={() => {
            setTried(true);
            if (days !== null) void onSend({ kind: 'renew', account: a.account, label: a.label, days });
          }}
        />
        <Button label={w.renew.cancel} variant="secondary" onPress={onClose} />
      </View>
    </View>
  );
}

/** Revoking an account at once: it reads nothing more, and only forgetting it is left. */
function RevokeForm({
  a,
  w,
  busy,
  said,
  onSend,
  onClose,
}: {
  a: HomeOnlineAccountView;
  w: HomeOnlineWords;
  busy: boolean;
  said: Said | null;
  onSend: (next: HomeOnlineChange) => Promise<void>;
  onClose: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8, marginTop: 4 }} testID="online-revoke">
      <Text size={15} weight={700} accessibilityRole="header">
        {fillWords(w.revoke.title, { label: a.label })}
      </Text>
      <Problem said={said} />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {w.revoke.line}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 }}>
        <Button
          label={w.revoke.confirm}
          busy={busy}
          onPress={() => void onSend({ kind: 'revoke', account: a.account, label: a.label })}
        />
        <Button label={w.revoke.cancel} variant="secondary" onPress={onClose} />
      </View>
    </View>
  );
}

/** A new account: the owner names it and picks what it may read, for how long and how often; nothing is picked for them. */
function AddForm({
  view,
  w,
  o,
  busy,
  said,
  onSend,
  onClose,
}: {
  view: HomeOnlineView;
  w: HomeOnlineWords;
  o: O;
  busy: boolean;
  said: Said | null;
  onSend: (next: HomeOnlineChange) => Promise<void>;
  onClose: () => void;
}) {
  const theme = useTheme();
  const [draft, setDraft] = useState<HomeOnlineDraft>(HOME_ONLINE_EMPTY_DRAFT);
  const [tried, setTried] = useState(false);
  const choice = homeOnlineDraftChoice(draft, view.providers);
  const missing = tried && !choice.ok ? choice.missing : [];
  const only = view.providers.length === 1 ? view.providers[0] : null;
  const provider = view.providers.find((p) => p.provider === (draft.provider ?? only?.provider)) ?? null;
  const set = (next: Partial<HomeOnlineDraft>) => setDraft((d) => ({ ...d, ...next }));
  const toggle = (scope: OnlineScope, on: boolean) =>
    set({ scopes: on ? [...draft.scopes, scope] : draft.scopes.filter((s) => s !== scope) });
  const add = (create: HomeOnlineCreate) => void onSend({ kind: 'create', create });
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <View style={[{ padding: 16, gap: 8 }, line]} testID="online-add">
      <Text size={15} weight={700} accessibilityRole="header">
        {w.form.title}
      </Text>
      <Problem said={said} />
      {only ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID={`online-provider-${only.provider}`}>
          {`${w.form.provider}: ${only.name}`}
        </Text>
      ) : (
        <>
          <Legend>{w.form.provider}</Legend>
          <View accessibilityRole="radiogroup" accessibilityLabel={w.form.provider} style={{ gap: 2 }}>
            {view.providers.map((p) => (
              <Pill
                key={p.provider}
                label={p.name}
                role="radio"
                chosen={draft.provider === p.provider}
                onPress={() => set({ provider: p.provider, scopes: [] })}
                testID={`online-provider-${p.provider}`}
              />
            ))}
          </View>
          <Missing what="provider" missing={missing} o={o} />
        </>
      )}
      <FormField
        label={w.form.label}
        value={draft.label}
        onChangeText={(label) => set({ label })}
        hint={w.form.labelHint}
        error={missing.includes('label') ? homeOnlineMissingText('label', o) : null}
        maxLength={64}
        autoComplete="off"
        testID="online-add-label"
      />
      <Legend>{w.form.scopes}</Legend>
      {(provider?.scopes ?? []).map((scope) => (
        <Tick
          key={scope}
          label={w.scopes[scope]}
          checked={draft.scopes.includes(scope)}
          onChange={(on) => toggle(scope, on)}
          testID={`online-scope-${scope}`}
        />
      ))}
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {w.form.scopesLine}
      </Text>
      <Missing what="scopes" missing={missing} o={o} />
      <Legend>{w.days.legend}</Legend>
      <Days label={w.days.legend} days={draft.days} onPick={(days) => set({ days })} o={o} />
      <Missing what="days" missing={missing} o={o} />
      <Legend>{w.form.budget}</Legend>
      <View accessibilityRole="radiogroup" accessibilityLabel={w.form.budget} style={{ gap: 2 }}>
        {HOME_ONLINE_BUDGET_KEYS.map((b) => (
          <Pill
            key={b}
            label={w.form.budgets[b]}
            role="radio"
            chosen={draft.budget === b}
            onPress={() => set({ budget: b })}
            testID={`online-budget-${b}`}
          />
        ))}
      </View>
      <Missing what="budget" missing={missing} o={o} />
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {w.form.off}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button
          label={w.form.add}
          busy={busy}
          onPress={() => {
            setTried(true);
            if (choice.ok) add(choice.create);
          }}
        />
        <Button label={w.form.cancel} variant="secondary" onPress={onClose} />
      </View>
    </View>
  );
}

function Legend({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} weight={600} color={theme.colors.ink} accessibilityRole="header" style={{ marginTop: 6 }}>
      {children}
    </Text>
  );
}

function Note({
  children,
  icon: Glyph,
  tone,
  testID,
}: {
  children: string;
  icon: LucideIcon;
  tone?: 'warn';
  testID?: string;
}) {
  const theme = useTheme();
  const warn = tone === 'warn';
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}
