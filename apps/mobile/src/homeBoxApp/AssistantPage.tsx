/**
 * A home's assistant on the phone (docs/decisions/product-apps.md): which of the person's Whombats answers their
 * questions about this home. On a tap the phone checks one Whombat with the person's
 * passkey, then closes the session. The Home box keeps the choice from Home API 2.47. Older boxes use this device.
 * The browser remains available where a native passkey is unavailable.
 *
 * Opened with `setup` right after claiming a home, it is the optional last step: Skip goes to the home and isn't offered
 * again. The owner also sees the assistant the Home box itself can run, for a home with no Whombat.
 *
 * Someone Home doesn't let ask about this home (a member) sees why once their role is known, and the way back to the
 * home: nothing to pick, connect or allow, so their passkey list isn't read and nothing is kept for them here.
 */
import {
  fillWords,
  HOME_AGENT_RIGHTS,
  type HomeAgentAvailability,
  type HomeAgentCandidate,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  homeAssistantPageWords,
  homeMayAsk,
  homeTakesFromWhombat,
  memoryHomeAgentLinkStore,
} from '@whombat/client/home-box-app';
import {
  type HomeAgentLinkView,
  homeAgentLinkWords,
  useHomeAgentLink,
} from '@whombat/client/home-box-app/react';
import { useMemo, useRef, useState } from 'react';
import { Platform, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { usePhoneFrame } from '../managed/phoneFrame';
import { Card, type Dot, ErrorLine, LinkRow, Row } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { SettingSwitch } from '../settings/SettingSwitch';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { useSettingsScroll } from '../settings/settingsScroll';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { MessageCircleQuestion } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { phoneHomeAgentInputs, phoneHomeAgentLinks } from './agentLinks';
import { homeVersionOf } from './appSensorsHere';
import { listedName, useAssistantNames, useRefreshNames, whombatName } from './assistantNames';
import { useHomeDevice } from './device';
import { HomeAssistantHost } from './HomeAssistantHost';
import { HomeFromWhombat } from './HomeFromWhombat';
import { HomeWebHandoffSheet } from './HomeQuestionHandoff';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { type HomeWebHandoffState, useHomeWebHandoff } from './questionHost';

const DOT: Record<HomeAgentAvailability, Dot> = {
  ready: 'ok',
  checking: 'mut',
  connecting: 'mut',
  closed: 'mut',
  unreachable: 'warn',
  not_owner: 'mut',
  unsupported: 'warn',
};

const NO_DEVICE = {
  own: { subscribe: () => () => {}, list: () => [] },
  passkeys: null,
} as unknown as Parameters<typeof phoneHomeAgentInputs>[0];

const NO_SOURCES = () => [];
const NO_SUBSCRIBE = () => () => {};

export function HomeBoxAssistantPage({ back, setup = false }: { back?: string; setup?: boolean }) {
  const here = useHomeBoxScope();
  const { rawLocale } = useI18n();
  const frame = usePhoneFrame();
  const who = useWho(here);
  if (!here) return null;
  // The role the session says, or the last one it said while it opens again.
  const role = here.role ?? here.away?.role ?? null;
  if (!role)
    return (
      <SettingsPage
        title={homeAgentLinkWords(rawLocale).title}
        lead={here.view.line}
        {...(back !== undefined && { back })}
      >
        {null}
      </SettingsPage>
    );
  if (!homeMayAsk(role))
    return <NotAllowed key={here.box} here={here} {...(back !== undefined && { back })} />;
  // Drop both the directory and checked names when the account or the person at home changes.
  return (
    <Assistant
      key={JSON.stringify([here.box, who?.person, frame?.account?.email])}
      who={who}
      here={here}
      setup={setup}
      {...(back !== undefined && { back })}
    />
  );
}

/**
 * The page for someone Home doesn't let ask about this home: why, and the way back to the home. No hook here reads
 * their passkey list or Whombats, and nothing writes a choice for them.
 */
function NotAllowed({ here, back }: { here: HomeBoxHere; back?: string }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const p = useMemo(() => homeAssistantPageWords(rawLocale), [rawLocale]);
  const w = useMemo(() => homeAgentLinkWords(rawLocale), [rawLocale]);
  const goHome = () =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box }, merge: true } as never);
  return (
    <SettingsPage
      title={w.title}
      lead={fillWords(p.member.lead, { home: here.name })}
      {...(back !== undefined && { back })}
    >
      <Card label={p.ask.title}>
        <Row first title={p.ask.role} body={p.member.help} />
      </Card>
      <View testID="home-assistant-role">
        <Button
          label={fillWords(p.setup.next, { home: here.name })}
          size="lg"
          variant="secondary"
          onPress={goHome}
        />
      </View>
    </SettingsPage>
  );
}

/**
 * The Assistant row in a home's Settings, for those Home lets ask about it: what the person picked for this home (kept by
 * the Home box from Home API 2.47, else by this phone: pick each time, or off), and the way to the assistant page. No
 * Whombat is read for it.
 */
export function HomeAssistantSettingsCard({ back }: { back: string }) {
  const here = useHomeBoxScope();
  const person = useRef<string | null>(null);
  if (here?.state.phase === 'open') person.current = here.state.you.person;
  const who = here && person.current ? { home: here.box, person: person.current } : null;
  // Someone Home doesn't let ask gets no card, and nothing reads a choice for them.
  if (!here || !who || !homeMayAsk(here.role ?? here.away?.role ?? null)) return null;
  return <ChoiceCard here={here} who={who} back={back} />;
}

function ChoiceCard({ here, who, back }: { here: HomeBoxHere; who: HomeAgentLinkKey; back: string }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const device = useHomeDevice();
  const kept = { connection: here.connection };
  // The choice alone: no Whombat, passkey list or home is read for the row.
  const { link, w } = useHomeAgentLink({
    ...kept,
    who,
    store: device && !device.demo ? phoneHomeAgentLinks() : demoStore(),
    sources: NO_SOURCES,
    subscribe: NO_SUBSCRIBE,
    locale: rawLocale,
  });
  const p = homeAssistantPageWords(rawLocale);
  const line = link ? choiceLine(link, w, p) : w.availability.checking;
  return (
    <Card>
      <LinkRow
        first
        icon={MessageCircleQuestion}
        title={p.settings.label}
        body={line}
        label={`${p.settings.label}: ${line}. ${p.settings.changeLabel}`}
        onPress={() => navigation.navigate('HomeBoxAssistant', { box: here.box, back })}
      />
    </Card>
  );
}

/** The choice for this home in a line: the assistant and its Whombat, none picked, or off. */
function choiceLine(link: HomeAgentLink, w: HomeAgentLinkView['w'], p: PageWords): string {
  if (link.kind === 'off') return p.now.off;
  if (link.kind !== 'chosen') return p.now.manual;
  const name = whombatName(link.pin.appliance, link.pin.name);
  if (!name) return link.pin.assistantName ?? p.inUse;
  return fillWords(w.chosen, { assistant: link.pin.assistantName ?? name, name });
}

/** Whose choice this is: the home and the person its session names, kept while the session drops for a moment. */
function useWho(here: HomeBoxHere | null): HomeAgentLinkKey | null {
  const last = useRef<HomeAgentLinkKey | null>(null);
  if (!here) return null;
  if (here.state.phase === 'open') {
    const person = here.state.you.person;
    if (last.current?.home !== here.box || last.current.person !== person)
      last.current = { home: here.box, person };
  }
  return last.current?.home === here.box ? last.current : null;
}

function Assistant({
  here,
  who,
  back,
  setup,
}: {
  here: HomeBoxHere;
  who: HomeAgentLinkKey | null;
  back?: string;
  setup: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const navigation = useAppNavigation();
  const p = useMemo(() => homeAssistantPageWords(rawLocale), [rawLocale]);
  const device = useHomeDevice();
  const frame = usePhoneFrame();
  const control = device?.demo ? null : frame?.account?.control;
  const scroll = useSettingsScroll();
  const pickerY = useRef(0);
  const { connectForPick, names, review } = useAssistantNames();
  const inputs = useMemo(() => phoneHomeAgentInputs(device ?? NO_DEVICE, control), [device, control]);
  // Spread, so the page reads the same with a client that doesn't take the Home box's connection yet.
  const kept = { connection: here.connection };
  const view = useHomeAgentLink({
    ...kept,
    who,
    ...inputs,
    ...(device?.passkeys && !device.demo && connectForPick && { connectForPick }),
    // The demo's made-up home keeps nothing on the phone.
    ...(device?.demo || !device ? { store: demoStore() } : { store: phoneHomeAgentLinks() }),
    locale: rawLocale,
  });
  const { w, discovery, resolved, link } = view;
  const [told, setTold] = useState<string | null>(null);
  const web = usePhoneAgentHandoff(here, p, w.connect, view.look);
  // On Android the button itself opens the tab. Explain the destination inline before the tap.
  const direct = Platform.OS === 'android';
  const connect = direct ? () => void web.open() : web.start;
  const unnamed = discovery.candidates.some((c) => !listedName(c));
  const signIn = !frame?.account && (unnamed || discovery.state === 'none') ? frame?.onSignIn : null;
  const failed = discovery.directory === 'failed';
  const goHome = () =>
    navigation.navigate({ name: 'HomeBox', params: { box: here.box }, merge: true } as never);
  const owner = here.role === 'owner';
  // Nothing changes while the Home box keeps the choice and hasn't said what it is.
  const waiting = view.sync === 'waiting';
  const refresh = useRefreshNames(frame?.refreshWhombatNames);
  const blocked = view.busy || waiting || !who || refresh.state === 'busy';
  const chosen = link?.kind === 'chosen' ? link : null;
  const now = !link
    ? { title: w.availability.checking, body: null }
    : chosen
      ? { title: choiceLine(chosen, w, p), body: p.phone.chosen }
      : link.kind === 'off'
        ? { title: p.now.off, body: w.resolved.off }
        : { title: p.now.manual, body: w.resolved.manual };
  const native = discovery.candidates.some(view.canConnect);
  const list = unnamed ? inputs.passkey?.() : null;
  const places = list?.places;
  const offerRefresh = frame?.refreshWhombatNames && list && !list.names && native;
  const reading = discovery.directory === 'reading';
  const stateLine = reading
    ? w.state.looking
    : failed
      ? fillWords(p.directoryFailed, { look: w.look })
      : native
        ? unnamed
          ? p.phone.identify
          : p.phone.native
        : signIn
          ? p.signIn.line
          : w.state[discovery.state];
  const [picking, setPicking] = useState<string | null>(null);
  const lead = direct && web.handoff ? web.handoff.lines.join(' ') : p.phone.note;
  const note = view.sync === 'waiting' ? lead : `${lead} ${p.phone.kept[view.sync]}`;

  return (
    <SettingsPage
      scroll={scroll}
      title={setup ? fillWords(p.setup.title, { home: here.name }) : w.title}
      lead={setup ? p.setup.lead : p.lead}
      {...(back !== undefined && { back })}
    >
      {view.problem ? (
        <ErrorLine text={w.problem[view.problem]} />
      ) : told ? (
        <Text
          size={14}
          lh={1.45}
          color={theme.colors.okText}
          accessibilityLiveRegion="polite"
          testID="home-assistant-told"
        >
          {told}
        </Text>
      ) : null}

      <Card label={p.section.now}>
        <Row first title={now.title} body={now.body} />
      </Card>

      {chosen ? (
        <Card
          label={fillWords(w.rights.title, {
            assistant:
              chosen.pin.assistantName ?? whombatName(chosen.pin.appliance, chosen.pin.name) ?? w.title,
          })}
        >
          {HOME_AGENT_RIGHTS.map((right, i) => (
            <SettingSwitch
              key={right}
              first={i === 0}
              title={w.rights[right].title}
              body={w.rights[right].detail}
              value={chosen.rights[right]}
              disabled={blocked}
              onChange={(on) => view.setRight(right, on)}
            />
          ))}
        </Card>
      ) : null}

      <View
        onLayout={(e) => {
          pickerY.current = e.nativeEvent.layout.y;
        }}
      >
        <Card label={p.section.whombats}>
          <View
            style={{
              paddingHorizontal: 16,
              paddingTop: 12,
              paddingBottom: discovery.candidates.length ? 0 : 12,
            }}
          >
            <Text
              size={13.5}
              lh={1.45}
              color={theme.colors.ink2}
              accessibilityLiveRegion="polite"
              testID="home-assistant-state"
            >
              {offerRefresh && !reading && !failed ? p.phone.refreshHint : stateLine}
            </Text>
          </View>
          {!reading && offerRefresh ? (
            <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 8 }}>
              <Button
                label={p.phone.refreshNames}
                variant="secondary"
                wrap
                disabled={blocked}
                busy={refresh.state === 'busy'}
                onPress={() => void refresh.start()}
              />
              {refresh.state === 'failed' ? <ErrorLine text={p.phone.refreshFailed} /> : null}
            </View>
          ) : signIn && unnamed ? (
            <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 8 }}>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {p.phone.namesHint}
              </Text>
              <Button
                label={p.phone.namesSignIn}
                variant="secondary"
                wrap
                disabled={view.busy}
                onPress={signIn}
              />
            </View>
          ) : null}
          {!reading &&
            discovery.candidates.map((c, i) => {
              const peer = c.appliance;
              const selected = chosen !== null && peer !== null && peer === chosen.pin.appliance;
              const known = listedName(c);
              const saved = selected ? whombatName(peer, chosen.pin.name) : null;
              const display =
                known ??
                (peer && names.get(peer)) ??
                saved ??
                places?.find((place) => place.appliance === peer)?.host ??
                fillWords(p.phone.numbered, { number: String(i + 1) });
              return (
                <Candidate
                  key={c.id}
                  c={c}
                  view={view}
                  display={display}
                  check={!known}
                  blocked={blocked}
                  picking={picking === c.id}
                  onPick={() => {
                    setTold(null);
                    setPicking(c.id);
                    void view.connect(c.id).finally(() => setPicking(null));
                  }}
                  inUse={selected && !!(known || saved)}
                  p={p}
                />
              );
            })}
          <View style={{ padding: 16, gap: 10 }}>
            {failed ? <Button label={w.look} variant="secondary" onPress={view.look} /> : null}
            {signIn && !unnamed ? (
              <Button label={p.signIn.button} variant="secondary" onPress={signIn} />
            ) : null}
            {!reading &&
            (!native || view.problem || discovery.candidates.some((c) => !view.canConnect(c))) ? (
              <>
                <Text size={13} lh={1.45} color={theme.colors.mut} testID="home-assistant-note">
                  {note}
                </Text>
                {direct && web.stage === 'failed' && web.handoff ? (
                  <>
                    <ErrorLine text={web.handoff.failed} />
                    <Text selectable size={13}>
                      {web.handoff.url}
                    </Text>
                  </>
                ) : null}
                <Button
                  label={p.phone.connect}
                  variant={!native && discovery.candidates.length ? 'primary' : 'secondary'}
                  disabled={blocked || !web.handoff}
                  busy={direct && web.stage === 'away'}
                  onPress={connect}
                  accessibilityHint={p.phone.title}
                />
              </>
            ) : null}
          </View>
        </Card>
      </View>
      {owner && homeTakesFromWhombat(homeVersionOf(here)) ? (
        <Card>
          <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 }}>
            <HomeFromWhombat here={here} line={t('homeConnect.bringAll')} />
          </View>
        </Card>
      ) : null}
      {owner ? (
        <HomeAssistantHost
          connection={here.connection}
          {...(native
            ? { onPickAssistant: () => scroll.view.current?.scrollTo({ y: pickerY.current, animated: true }) }
            : web.handoff && web.stage !== 'away' && { onPickAssistant: connect })}
        />
      ) : null}

      <Card label={p.section.ways}>
        <Way
          first
          title={w.manual}
          detail={p.ways.manual}
          current={resolved?.kind === 'manual'}
          p={p}
          disabled={blocked}
          onChoose={() => {
            view.manual();
            setTold(p.told.manual);
          }}
        />
        <Way
          title={p.now.off}
          detail={p.ways.off}
          current={resolved?.kind === 'off'}
          p={p}
          disabled={blocked}
          onChoose={() => {
            view.off();
            setTold(p.told.off);
          }}
        />
      </Card>

      <Text size={13.5} lh={1.5} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
        {w.privacy}
      </Text>

      {setup ? (
        <View style={{ gap: 10 }} testID="home-assistant-setup">
          {link?.kind === 'unset' || link === null ? (
            <>
              <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
                {p.ways.skip}
              </Text>
              <Button
                label={w.skip}
                size="lg"
                variant="secondary"
                disabled={!who}
                onPress={() => {
                  // Not known yet: the home opens and the step simply isn't kept as skipped.
                  if (!waiting) view.skip();
                  goHome();
                }}
              />
            </>
          ) : (
            <Button label={fillWords(p.setup.next, { home: here.name })} size="lg" onPress={goHome} />
          )}
        </View>
      ) : null}

      {review ? (
        <Sheet visible onClose={() => review.finish(false)} label={review.pin.name} title={review.pin.name}>
          <SheetScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
            <Text size={15} lh={1.5}>
              {fillWords(p.phone.confirmName, {
                choice: review.pin.assistantName
                  ? fillWords(w.chosen, {
                      assistant: review.pin.assistantName,
                      name: review.pin.name,
                    })
                  : review.pin.name,
                home: here.name,
              })}
            </Text>
            <Button
              label={fillWords(w.use, { assistant: review.pin.name })}
              wrap
              size="lg"
              onPress={() => review.finish(true)}
            />
            <Button
              label={w.another}
              variant="secondary"
              wrap
              size="lg"
              onPress={() => review.finish(false)}
            />
          </SheetScrollView>
        </Sheet>
      ) : null}
      {direct ? null : <HomeWebHandoffSheet web={web} />}
    </SettingsPage>
  );
}

type PageWords = ReturnType<typeof homeAssistantPageWords>;

/**
 * The hand-off to the website's assistant page of this home, with words of its own: there the person signs in,
 * connects their Whombat and picks it. The address names only the home and the page.
 */
function usePhoneAgentHandoff(
  here: HomeBoxHere,
  p: PageWords,
  connect: string,
  onBack: () => void,
): HomeWebHandoffState {
  const web = useHomeWebHandoff({
    box: here.box,
    home: here.name,
    page: { kind: 'agent' },
    ask: connect,
    onBack,
  });
  const h = web.handoff;
  if (!h) return web;
  const site = new URL(h.url).host;
  const fill = (s: string) => fillWords(s, { site, home: here.name });
  return { ...web, handoff: { ...h, title: p.phone.title, lines: [fill(p.phone.lead), fill(p.phone.pick)] } };
}

/** One of the person's Whombats as the phone knows it: its name and how it is here (not connected here). */
function Candidate({
  c,
  display,
  check,
  view,
  inUse,
  blocked,
  picking,
  onPick,
  p,
}: {
  c: HomeAgentCandidate;
  display: string;
  check: boolean;
  view: HomeAgentLinkView;
  inUse: boolean;
  blocked: boolean;
  picking: boolean;
  onPick: () => void;
  p: PageWords;
}) {
  if (view.canConnect(c))
    return (
      <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
        {inUse ? (
          <Row title={display} body={p.inUse} />
        ) : (
          <Button
            label={
              picking
                ? view.w.availability.connecting
                : check
                  ? fillWords(p.phone.checkName, { name: display })
                  : fillWords(view.w.use, { assistant: display })
            }
            wrap
            disabled={blocked}
            busy={picking}
            onPress={onPick}
          />
        )}
      </View>
    );
  const state = view.w.availability[c.availability];
  const line = [c.assistantName, state, inUse ? p.inUse : null].filter(Boolean).join(' · ');
  return <Row dot={DOT[c.availability]} dotLabel={state} title={display} body={line} />;
}

function Way({
  title,
  detail,
  current,
  p,
  disabled,
  onChoose,
  first,
}: {
  title: string;
  detail: string;
  current: boolean;
  p: PageWords;
  disabled: boolean;
  onChoose: () => void;
  first?: boolean;
}) {
  const theme = useTheme();
  return (
    <Row
      first={first ?? false}
      title={title}
      body={detail}
      action={
        current ? (
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 999,
              backgroundColor: theme.colors.sf2,
            }}
            accessibilityLabel={`${title} · ${p.inUse}`}
          >
            <Text
              size={12}
              mono
              weight={500}
              tracking={0.05}
              color={theme.colors.okText}
              style={{ textTransform: 'uppercase' }}
            >
              {p.inUse}
            </Text>
          </View>
        ) : (
          <Button
            label={p.ways.choose}
            variant="secondary"
            disabled={disabled}
            onPress={onChoose}
            accessibilityLabel={`${p.ways.choose}: ${title}`}
            style={{ minWidth: 88 }}
          />
        )
      }
    />
  );
}

let demo: ReturnType<typeof memoryHomeAgentLinkStore> | null = null;
/** The demo's choices, in memory for the app's life. */
function demoStore() {
  demo ??= memoryHomeAgentLinkStore();
  return demo;
}
