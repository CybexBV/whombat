/**
 * A Whombat assistant on the Home machine itself, on the home's assistant page on the phone (Home API 2.47,
 * `assistant.host`): how it stands, why the machine can't run it, and the owner's approval of one step (set it up,
 * start, stop, keep it off, or clear a first setup that didn't finish), answered with a short code they type at the
 * machine's console. Clearing says what it erases, what it never touches and that it can't be undone before the code. Once it runs, the page walks
 * through an ordinary Whombat's setup on the account site; once it is installed, how to move it to a Whombat of its own
 * later with Whombat's own whole backup and Bring back.
 *
 * Only the owner sees it, from 2.47, and approves only on the home network. Nothing is read again by itself: the status
 * is read when the page opens and when the owner presses Check again; coming back from the website reads nothing. The
 * code shows only in the approval's panel, big for the eye and digit by digit for a screen reader; it is never put in a
 * link, storage or a log, and it goes when it runs out, when the panel closes and when the session changes. The links
 * name pages only and open in the app's own browser.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AssistantHostPurpose,
  fillWords,
  type HomeAssistantHostLinks,
  type HomeAssistantHostTone,
  type HomeAssistantHostWords,
  type HomeConnection,
  homeAssistantHostApproval,
  homeAssistantHostConsoleSteps,
  homeAssistantHostGroups,
  homeAssistantHostLeft,
  homeAssistantHostLinks,
  homeAssistantHostMayMoveOff,
  homeAssistantHostMove,
  homeAssistantHostSaidText,
  homeAssistantHostSetup,
  homeAssistantHostSpelled,
  homeAssistantHostView,
  homeAssistantHostWords,
} from '@whombat/client/home-box-app';
import { type HomeAssistantHostFlow, useHomeAssistantHost } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { UI_ORIGINS } from '../managed/config';
import { Card } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import {
  CircleAlert,
  CircleCheck,
  Clock,
  ExternalLink,
  House,
  KeyRound,
  ShieldCheck,
  TriangleAlert,
  Usb,
  WifiOff,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Tick } from './HomeChoices';
import { Note } from './onlineParts';
import { openHomeWeb } from './questionHostWeb';

type Theme = ReturnType<typeof useTheme>;

function toneColor(theme: Theme, tone: HomeAssistantHostTone): string {
  return tone === 'ok'
    ? theme.colors.ok
    : tone === 'warn'
      ? theme.colors.warn
      : tone === 'bad'
        ? theme.colors.bad
        : theme.colors.mut;
}

/** Opens one of the website's pages in the app's own browser; nothing comes back from it. */
function openPage(url: string) {
  void openHomeWeb(url).catch(() => {});
}

/** One numbered step: its number is decorative, as the order on screen says it. */
function Step({
  n,
  title,
  children,
  testID,
}: {
  n: number;
  title: string;
  children?: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 10 }} testID={testID}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 24,
          height: 24,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text size={12.5} weight={600} color={theme.colors.ink2}>
          {String(n)}
        </Text>
      </View>
      <View style={{ flex: 1, gap: 8, minWidth: 0 }}>
        <Text size={14} weight={600} lh={1.4}>
          {title}
        </Text>
        {children}
      </View>
    </View>
  );
}

function Hint({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text size={12.5} lh={1.4} color={theme.colors.mut} testID={testID}>
      {children}
    </Text>
  );
}

function Facts({ items, testID }: { items: readonly string[]; testID?: string }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }} testID={testID}>
      {items.map((item) => (
        <View key={item} style={{ flexDirection: 'row', gap: 8 }}>
          <Text size={13.5} lh={1.45} color={theme.colors.mut} accessibilityElementsHidden>
            •
          </Text>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {item}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** What the last approval came to, said once; a problem as an alert. */
function Said({ flow, o }: { flow: HomeAssistantHostFlow; o: HomeViewOptions }) {
  if (flow.step.step !== 'idle' || !flow.step.said) return null;
  const shown = homeAssistantHostSaidText(flow.step.said, o);
  return (
    <View
      accessibilityRole={shown.alert ? 'alert' : undefined}
      accessibilityLiveRegion="polite"
      testID={`assistant-host-${flow.step.said.kind}`}
    >
      <Note
        icon={shown.alert ? CircleAlert : CircleCheck}
        {...(shown.alert ? { tone: 'warn' as const } : {})}
      >
        {shown.text}
      </Note>
    </View>
  );
}

/** The panel for one step, under the status: what it does (an install's disclosure), then the code to type at the machine. */
function Approval({
  flow,
  purpose,
  seen,
  changed,
  w,
  o,
  onClose,
}: {
  flow: HomeAssistantHostFlow;
  purpose: AssistantHostPurpose;
  seen: string | null;
  changed: boolean;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onClose: () => void;
}) {
  const theme = useTheme();
  const status = flow.status;
  const step = flow.step;
  const code = step.step === 'code' && step.code.purpose === purpose ? step.code : null;
  const asking = step.step === 'asking';
  const approval = status ? homeAssistantHostApproval(status, purpose, o) : null;
  const keys = homeAssistantHostConsoleSteps(o, purpose);
  // Closing while a code shows puts it away; an approval on its way finishes first.
  const close = () => {
    if (asking) return;
    if (code) flow.hide();
    onClose();
  };
  return (
    <View
      style={{ gap: 12, paddingTop: 14, borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID="assistant-host-approval"
    >
      <Text size={15} weight={700} accessibilityRole="header">
        {approval?.title ?? w.title}
      </Text>
      {code ? (
        <View style={{ gap: 14 }} testID="assistant-host-code">
          <Step n={1} title={keys.console}>
            <Hint>{keys.keys}</Hint>
          </Step>
          <Step n={2} title={keys.type}>
            {/* Big and grouped for the eye; a screen reader hears it digit by digit. */}
            <View
              style={{
                alignSelf: 'flex-start',
                maxWidth: '100%',
                paddingHorizontal: 16,
                paddingVertical: 8,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text
                size={30}
                weight={500}
                mono
                tracking={3}
                accessible
                accessibilityLabel={homeAssistantHostSpelled(code.code, o)}
                testID="assistant-host-digits"
              >
                {homeAssistantHostGroups(code.code)}
              </Text>
            </View>
            <Hint testID="assistant-host-ends">
              {`${fillWords(w.code.ends, { left: homeAssistantHostLeft(code.expires, flow.now) })} · ${fillWords(
                w.code.tries,
                { attempts: String(code.attempts) },
              )}`}
            </Hint>
          </Step>
          <Step n={3} title={keys.after} />
          <Note icon={ShieldCheck}>{w.code.private}</Note>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Button label={w.act.done} wrap onPress={close} />
          </View>
        </View>
      ) : (
        <View style={{ gap: 10 }} testID={`assistant-host-approve-${purpose}`}>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {approval?.lead ?? ''}
          </Text>
          <Facts items={approval?.facts ?? []} testID="assistant-host-facts" />
          {approval?.final ? (
            <Note icon={TriangleAlert} tone="warn" testID="assistant-host-final">
              {approval.final}
            </Note>
          ) : null}
          {approval?.usb ? (
            <View
              style={{
                flexDirection: 'row',
                gap: 10,
                padding: 12,
                borderRadius: 12,
                backgroundColor: theme.colors.sf2,
              }}
              testID="assistant-host-usb"
            >
              <Usb size={16} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 2 }} />
              <View style={{ flex: 1, gap: 6, alignItems: 'flex-start' }}>
                <Text size={13.5} weight={600}>
                  {approval.usb.title}
                </Text>
                <Hint>{approval.usb.line}</Hint>
                <Button
                  label={approval.usb.link}
                  icon={ExternalLink}
                  variant="secondary"
                  wrap
                  onPress={() => openPage(approval.usb?.href ?? '')}
                />
              </View>
            </View>
          ) : null}
          {asking ? (
            <View accessibilityLiveRegion="polite">
              <Note icon={KeyRound}>{w.act.asking}</Note>
            </View>
          ) : flow.step.step === 'idle' && flow.step.said ? (
            <Said flow={flow} o={o} />
          ) : changed ? (
            <View accessibilityRole="alert" accessibilityLiveRegion="polite" testID="assistant-host-changed">
              <Note icon={CircleAlert} tone="warn">
                {w.said.stale}
              </Note>
            </View>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 }}>
            <Button
              label={asking ? w.act.asking : w.act.code}
              icon={KeyRound}
              busy={asking}
              disabled={!flow.mayApprove(purpose)}
              wrap
              onPress={() => void flow.authorize(purpose, seen)}
            />
            <Button label={w.act.cancel} variant="secondary" disabled={asking} wrap onPress={close} />
          </View>
        </View>
      )}
    </View>
  );
}

function SetupPart({
  links,
  w,
  o,
  onPickAssistant,
}: {
  links: HomeAssistantHostLinks;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onPickAssistant?: () => void;
}) {
  const theme = useTheme();
  const setup = homeAssistantHostSetup(links, o);
  return (
    <Card label={setup.title}>
      <View style={{ padding: 16, gap: 14 }} testID="assistant-host-setup">
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {setup.lead}
        </Text>
        {setup.steps.map((s, i) => (
          <Step key={s.key} n={i + 1} title={s.text} testID={`assistant-host-setup-${s.key}`}>
            {'link' in s ? (
              <Button
                label={s.link.label}
                icon={ExternalLink}
                variant="secondary"
                wrap
                onPress={() => openPage(s.link.href)}
              />
            ) : null}
            {s.key === 'pick' && onPickAssistant ? (
              <Button label={w.act.pick} variant="secondary" wrap onPress={onPickAssistant} />
            ) : null}
          </Step>
        ))}
        {onPickAssistant ? null : <Hint>{w.pickLater}</Hint>}
      </View>
    </Card>
  );
}

function MovePart({
  flow,
  links,
  w,
  o,
  onKeepOff,
  onPickAssistant,
}: {
  flow: HomeAssistantHostFlow;
  links: HomeAssistantHostLinks;
  w: HomeAssistantHostWords;
  o: HomeViewOptions;
  onKeepOff: () => void;
  onPickAssistant?: () => void;
}) {
  const theme = useTheme();
  const move = homeAssistantHostMove(links, o);
  const [shown, setShown] = useState(false);
  const [ready, setReady] = useState({ backup: false, key: false });
  const off = flow.status?.state === 'disabled';
  const mayOff = flow.place === 'approve' && homeAssistantHostMayMoveOff(flow.status, ready);
  return (
    <Card label={move.title}>
      <View style={{ padding: 16, gap: 14 }} testID="assistant-host-move">
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {move.lead}
        </Text>
        <Button
          label={move.show}
          variant="quiet"
          wrap
          accessibilityState={{ expanded: shown }}
          onPress={() => setShown((v) => !v)}
        />
        {shown ? (
          <>
            <Step n={1} title={move.backup.text} testID="assistant-host-move-backup">
              <Button
                label={move.backup.link.label}
                icon={ExternalLink}
                variant="secondary"
                wrap
                onPress={() => openPage(move.backup.link.href)}
              />
            </Step>
            <Step n={2} title={move.check.text} testID="assistant-host-move-check">
              <Tick
                label={move.check.haveBackup}
                checked={ready.backup}
                onChange={(v) => setReady((r) => ({ ...r, backup: v }))}
                testID="assistant-host-have-backup"
              />
              <Tick
                label={move.check.haveKey}
                checked={ready.key}
                onChange={(v) => setReady((r) => ({ ...r, key: v }))}
                testID="assistant-host-have-key"
              />
            </Step>
            <Step n={3} title={move.off.text} testID="assistant-host-move-off">
              {off ? (
                <Hint>{move.off.already}</Hint>
              ) : flow.place === 'approve' ? (
                <>
                  <Button
                    label={move.off.act}
                    variant="secondary"
                    wrap
                    disabled={!mayOff || !flow.mayApprove('disable')}
                    onPress={onKeepOff}
                  />
                  {ready.backup && ready.key ? null : <Hint>{move.off.first}</Hint>}
                </>
              ) : (
                <Hint>{w.away}</Hint>
              )}
            </Step>
            <Step n={4} title={move.restore.text} testID="assistant-host-move-restore">
              <Button
                label={move.restore.link.label}
                icon={ExternalLink}
                variant="secondary"
                wrap
                onPress={() => openPage(move.restore.link.href)}
              />
            </Step>
            <Step n={5} title={move.verify} testID="assistant-host-move-verify">
              {onPickAssistant ? (
                <Button label={w.act.pick} variant="secondary" wrap onPress={onPickAssistant} />
              ) : null}
            </Step>
            <Note icon={ShieldCheck}>{move.safe}</Note>
          </>
        ) : null}
      </View>
    </Card>
  );
}

/** The step whose panel is open, and the revision of the words it shows. */
interface Approving {
  purpose: AssistantHostPurpose;
  seen: string | null;
  changed: boolean;
}

/**
 * The assistant on this Home machine, for the home's assistant page. Shows nothing to anyone but the owner, nor on a
 * Home box older than 2.47. `onPickAssistant` takes the owner to the assistant picker on the same page.
 */
export function HomeAssistantHost({
  connection,
  onPickAssistant,
}: {
  connection: HomeConnection;
  onPickAssistant?: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  const w = useMemo(() => homeAssistantHostWords(rawLocale), [rawLocale]);
  const flow = useHomeAssistantHost(connection);
  const links = useMemo(() => homeAssistantHostLinks(UI_ORIGINS[0] ?? null), []);
  const [open, setOpen] = useState<Approving | null>(null);
  const status = flow.status;
  const view = useMemo(
    () => (status ? homeAssistantHostView(status, { ...o, now: new Date(flow.now) }) : null),
    [status, o, flow.now],
  );
  // A step the machine no longer offers closes its panel, unless its code still shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the offers and the place matter
  useEffect(() => {
    if (!open || flow.step.step === 'code' || flow.step.step === 'asking') return;
    if (flow.place !== 'approve' || !status?.offers.includes(open.purpose)) setOpen(null);
  }, [status?.offers.join(','), flow.place]);
  // What the machine says changed while the panel is open: it shows the new words and says so, and an approval names
  // the revision of the words now shown.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the revision matters
  useEffect(() => {
    const revision = status?.revision ?? null;
    if (!open || flow.step.step !== 'idle' || revision === open.seen) return;
    setOpen({ ...open, seen: revision, changed: true });
  }, [status?.revision, flow.step.step]);

  if (flow.place === 'older' || flow.place === 'unavailable') return null;
  const ask = (purpose: AssistantHostPurpose) => {
    flow.dismiss();
    setOpen({ purpose, seen: status?.revision ?? null, changed: false });
  };
  const approving = flow.place === 'approve' && flow.open;
  return (
    <View style={{ gap: 18 }} testID="home-assistant-host">
      <Card label={w.title}>
        <View style={{ padding: 16, gap: 12 }} testID="assistant-host">
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {w.lead}
          </Text>
          {view ? (
            <View style={{ gap: 8 }} testID={`assistant-host-state-${view.state}`}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View
                  accessibilityElementsHidden
                  importantForAccessibility="no-hide-descendants"
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: toneColor(theme, view.tone),
                  }}
                />
                <Text size={11} weight={500} mono color={theme.colors.mut} tracking={0.5}>
                  {view.badge.toUpperCase()}
                </Text>
              </View>
              <Text size={16} weight={700} lh={1.3} accessibilityRole="header">
                {view.title}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {view.line}
              </Text>
              {view.reasons.length > 0 ? (
                <Facts items={view.reasons} testID="assistant-host-reasons" />
              ) : null}
              {view.failure ? (
                <Note icon={CircleAlert} tone="warn" testID="assistant-host-failure">
                  {view.failure}
                </Note>
              ) : null}
              {view.internet || view.downloadsLine ? (
                <Facts
                  items={[view.internet, view.downloadsLine].filter((t): t is string => !!t)}
                  testID="assistant-host-uses"
                />
              ) : null}
              {view.pending ? (
                <Note icon={Clock} testID="assistant-host-pending">
                  {`${view.pending.text} ${w.pendingReplaced}`}
                </Note>
              ) : null}
              {flow.place === 'status' && flow.open && view.actions.length > 0 ? (
                <Note icon={House} tone="warn" testID="assistant-host-away">
                  {w.away}
                </Note>
              ) : null}
            </View>
          ) : flow.readFailed ? (
            <View
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
              testID="assistant-host-read-failed"
            >
              <Note icon={CircleAlert} tone="warn">
                {w.said.readFailed}
              </Note>
            </View>
          ) : flow.reading ? (
            <Hint>{w.act.checking}</Hint>
          ) : null}
          {flow.open ? null : (
            <Note icon={WifiOff} tone="warn" testID="assistant-host-not-open">
              {w.notOpen}
            </Note>
          )}
          {open ? null : <Said flow={flow} o={o} />}
          {view?.reported ? <Hint>{view.reported}</Hint> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {approving && view && !open
              ? view.actions.map((a) => (
                  <Button
                    key={a.purpose}
                    label={a.label}
                    variant={a.primary ? 'primary' : 'secondary'}
                    wrap
                    disabled={!flow.mayApprove(a.purpose)}
                    onPress={() => ask(a.purpose)}
                  />
                ))
              : null}
            {view?.state === 'unsupported' && onPickAssistant ? (
              <Button label={w.act.pick} variant="secondary" wrap onPress={onPickAssistant} />
            ) : null}
            <Button
              label={flow.reading ? w.act.checking : w.act.check}
              variant="quiet"
              wrap
              disabled={!flow.open || flow.reading}
              onPress={flow.check}
            />
          </View>
          {open ? (
            <Approval
              flow={flow}
              purpose={open.purpose}
              seen={open.seen}
              changed={open.changed}
              w={w}
              o={o}
              onClose={() => setOpen(null)}
            />
          ) : null}
        </View>
      </Card>
      {view?.state === 'running' ? (
        <SetupPart links={links} w={w} o={o} {...(onPickAssistant ? { onPickAssistant } : {})} />
      ) : null}
      {view?.installed ? (
        <MovePart
          flow={flow}
          links={links}
          w={w}
          o={o}
          onKeepOff={() => ask('disable')}
          {...(onPickAssistant ? { onPickAssistant } : {})}
        />
      ) : null}
    </View>
  );
}
