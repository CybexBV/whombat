/**
 * Add a Whombat Home, on the phone (docs/decisions/home.md): pick one of your own Whombats on the home's network (when
 * you have more than one), and it looks for the Home box showing letters there; type the six letters on its screen and
 * your name, and join. The first to join claims it as owner; anyone after waits up to ten minutes for the owner's yes,
 * and reads the owner the code on this screen so they know it's them. Once in, the Home box goes in the phone's own
 * list and opens. Someone already on it adds this phone with the owner's invite link instead.
 */
import { homeLettersInput, homeLettersReady, homeSince, PAIR_LETTERS_LENGTH } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxName,
  type JoinThroughOutcome,
  readHomeInviteLink,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { fingerprint as fingerprintOf } from '@whombat/secure-channel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Card, ErrorLine, Field, Note } from '../managed/ui';
import { SettingsPage } from '../settings/SettingsPages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { useHomeDevice } from './device';
import { type HomeWhombat, useHomeBoxes } from './entries';
import { demoJoinDeps, type FoundHomeBox, type HomeJoinDeps, phoneJoinDeps } from './joinDeps';

type Stage =
  | { stage: 'form' }
  | { stage: 'joining' }
  | { stage: 'waiting'; until: string; code: string; home: string }
  | { stage: 'done'; box: string; text: string; home: string };

export function HomeBoxAddPage({
  invite: givenInvite,
  defaultName = '',
  deps: givenDeps,
  onOpen,
  back,
}: {
  /** An invite link (or its part after `#`) the page opened with. */
  invite?: string;
  defaultName?: string;
  /** How it finds and joins; the phone's own unless a test brings its own. */
  deps?: HomeJoinDeps;
  /** Opens the Home box once the phone is on it. */
  onOpen: (box: string) => void;
  back?: string;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const words = homeBoxAppWords(rawLocale);
  const w = words.join;
  const device = useHomeDevice();
  const boxes = useHomeBoxes();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const deps = useMemo(
    () =>
      givenDeps ??
      (device?.demo
        ? demoJoinDeps()
        : device
          ? phoneJoinDeps({ device, sessionOf: boxes.sessionOf, locale: () => locale.current })
          : null),
    [givenDeps, device, boxes.sessionOf],
  );

  // The person's own Whombats that may carry a join: theirs, at Home API 2, answering now.
  const candidates = boxes.whombats.filter((x) => x.owner && x.speaks && x.online);
  const old = boxes.whombats.find((x) => x.owner && !x.speaks) ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  const whombat: HomeWhombat | null = candidates.find((x) => x.device === picked) ?? candidates[0] ?? null;

  const [found, setFound] = useState<FoundHomeBox[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [handle, setHandle] = useState<string | null>(null);
  const [letters, setLetters] = useState('');
  const [name, setName] = useState(defaultName);
  const [inviteText, setInviteText] = useState(givenInvite ?? '');
  const [byInvite, setByInvite] = useState(Boolean(givenInvite));
  const [stage, setStage] = useState<Stage>({ stage: 'form' });
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<AbortController | null>(null);
  useEffect(() => () => stop.current?.abort(), []);

  const look = async (from: HomeWhombat | null) => {
    if (!from || !deps) return;
    setLooking(true);
    setError(null);
    try {
      const list = await deps.find(from);
      setFound(list);
      setHandle(list.length === 1 ? (list[0]?.box ?? null) : null);
    } catch (e) {
      setFound([]);
      setError(homeAppErrorText(e, { locale: rawLocale }));
    } finally {
      setLooking(false);
    }
  };
  const device_ = whombat?.device ?? null;
  // Look again whenever the Whombat that looks changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the Whombat's device stands for it
  useEffect(() => {
    setFound(null);
    setHandle(null);
    void look(whombat);
  }, [device_, deps]);

  const target = found?.find((f) => f.box === handle) ?? null;
  const ready = homeLettersReady(letters);
  const typedName = name.trim();

  const keep = (box: string, fingerprint: string, home: string, at: FoundHomeBox | null) => {
    device?.own.put({
      box,
      fingerprint,
      name: home,
      handle: at?.box ?? '',
      address: at?.address ?? null,
      ownLink: false,
      joined: new Date().toISOString(),
    } as never);
    boxes.refresh();
  };

  const finish = (outcome: JoinThroughOutcome) => {
    if (outcome.ok === true) {
      keep(outcome.box, outcome.fingerprint, outcome.home, target);
      const text =
        outcome.role === 'owner'
          ? fillWords(w.claimed, { home: outcome.home })
          : fillWords(w.joined, { home: outcome.home, role: words.roles.asWord[outcome.role] });
      setStage({ stage: 'done', box: outcome.box, text, home: outcome.home });
    } else if (outcome.ok === 'waiting') {
      setStage((cur) =>
        cur.stage === 'waiting'
          ? cur
          : { stage: 'waiting', until: outcome.until, code: '', home: outcome.home },
      );
    } else {
      setStage({ stage: 'form' });
      setError(homeAppErrorText(new HomeBoxV2Error(outcome.error), { locale: rawLocale }));
    }
  };

  const join = async () => {
    if (!deps || !whombat || !target || !ready || !typedName) return;
    setError(null);
    setStage({ stage: 'joining' });
    stop.current?.abort();
    const controller = new AbortController();
    stop.current = controller;
    try {
      const outcome = await deps.join({
        whombat,
        handle: target.box,
        letters: ready,
        name: typedName,
        onWaiting: (waiting) => setStage({ stage: 'waiting', ...waiting }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) finish(outcome);
    } catch (e) {
      setStage({ stage: 'form' });
      setError(homeAppErrorText(e, { locale: rawLocale }));
    }
  };

  const takeInvite = async () => {
    const invite = readHomeInviteLink(inviteText);
    if (!invite) {
      setError(w.inviteBad);
      return;
    }
    if (!deps || !whombat || !found || found.length === 0) {
      setError(w.inviteNoRoute);
      return;
    }
    setError(null);
    setStage({ stage: 'joining' });
    // The invite names the Home box by its key; each one showing letters is tried until its key is the invite's.
    for (const f of found) {
      const outcome = await deps.invite({ whombat, handle: f.box, invite }).catch(() => null);
      if (!outcome) continue;
      if (!outcome.ok && outcome.error.code === 'invite' && outcome.error.problem === 'other_box') continue;
      if (!outcome.ok) {
        setStage({ stage: 'form' });
        setError(homeAppErrorText(new HomeBoxV2Error(outcome.error), { locale: rawLocale }));
        return;
      }
      const fingerprint = fingerprintOf(outcome.box);
      const home =
        outcome.linked?.state === 'linked' ? outcome.linked.name : homeBoxName({ name: null, fingerprint });
      keep(outcome.box, fingerprint, home, f);
      setStage({
        stage: 'done',
        box: outcome.box,
        text: t('homeBoxApp.inviteDone', { home }),
        home,
      });
      return;
    }
    setStage({ stage: 'form' });
    setError(w.inviteNoRoute);
  };

  const frame = (children: React.ReactNode) => (
    <SettingsPage title={byInvite ? w.inviteTitle : w.title} back={back}>
      {children}
    </SettingsPage>
  );

  if (!deps) return frame(null);
  if (candidates.length === 0)
    return frame(
      <Card>
        <View style={{ padding: 16 }}>
          <Text size={14.5} lh={1.5}>
            {old ? fillWords(w.oldWhombat, { whombat: old.name }) : w.needsWhombat}
          </Text>
        </View>
      </Card>,
    );

  if (stage.stage === 'waiting')
    return frame(
      <Card>
        <View style={{ padding: 16, gap: 12 }} accessibilityLiveRegion="polite">
          <Text size={17} weight={600} accessibilityRole="header">
            {w.waitingTitle}
          </Text>
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {w.waitingLine}
          </Text>
          {stage.code ? (
            <Text size={22} weight={700} mono tracking={0.04} selectable>
              {stage.code}
            </Text>
          ) : null}
          <Text size={14} lh={1.45} color={theme.colors.mut}>
            {fillWords(w.waitingUntil, { time: homeSince(stage.until, { locale: rawLocale }) })}
          </Text>
          <Note text={w.waitingLeave} />
          <Button
            label={w.close}
            variant="secondary"
            onPress={() => {
              stop.current?.abort();
              setStage({ stage: 'form' });
            }}
          />
        </View>
      </Card>,
    );

  if (stage.stage === 'done')
    return frame(
      <Card>
        <View style={{ padding: 16, gap: 14 }} accessibilityLiveRegion="polite">
          <Text size={16} weight={600} lh={1.4}>
            {stage.text}
          </Text>
          <Button
            label={fillWords(w.open, { home: stage.home })}
            size="lg"
            onPress={() => onOpen(stage.box)}
          />
        </View>
      </Card>,
    );

  const busy = stage.stage === 'joining';
  return frame(
    <>
      {candidates.length > 1 ? (
        <RadioCards
          label={w.through}
          options={candidates.map((c) => ({ value: c.device, title: c.name }))}
          value={whombat?.device ?? ''}
          onChange={setPicked}
        />
      ) : null}
      {whombat ? <Note text={fillWords(w.throughLine, { whombat: whombat.name })} /> : null}

      {looking || found === null ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <ActivityIndicator color={theme.colors.mut} />
          <Text size={14} color={theme.colors.mut}>
            {w.looking}
          </Text>
        </View>
      ) : found.length === 0 ? (
        <Card>
          <View style={{ padding: 16, gap: 12 }}>
            <Text size={14.5} lh={1.5}>
              {fillWords(w.none, { whombat: whombat?.name ?? '' })}
            </Text>
            <Button label={w.lookAgain} variant="secondary" onPress={() => void look(whombat)} />
          </View>
        </Card>
      ) : found.length > 1 && !byInvite ? (
        <RadioCards
          label={w.which}
          options={found.map((f) => ({
            value: f.box,
            title: fillWords(w.boxAt, { address: f.address }),
            line: f.claimed ? w.hasOwner : w.isNew,
          }))}
          value={handle ?? ''}
          onChange={setHandle}
        />
      ) : null}

      {byInvite ? (
        <View style={{ gap: 12 }}>
          <Note text={w.inviteLead} />
          <Field
            label={w.inviteLink}
            value={inviteText}
            onChangeText={setInviteText}
            autoCapitalize="none"
            autoCorrect={false}
            mono
          />
          <ErrorLine text={error} />
          <Button
            label={busy ? w.busy : w.inviteSubmit}
            size="lg"
            busy={busy}
            disabled={inviteText.trim().length === 0}
            onPress={() => void takeInvite()}
          />
          <Button
            label={w.title}
            variant="quiet"
            onPress={() => {
              setByInvite(false);
              setError(null);
            }}
          />
        </View>
      ) : (
        <View style={{ gap: 12 }}>
          <Field
            label={w.letters}
            value={letters}
            onChangeText={(v) => setLetters(homeLettersInput(v))}
            autoCapitalize="characters"
            autoCorrect={false}
            maxLength={PAIR_LETTERS_LENGTH + 2}
            mono
            {...(device?.demo ? { hint: fillWords(w.demoLetters, { letters: FAKE_HOME_LETTERS }) } : {})}
          />
          <Field
            label={w.yourName}
            value={name}
            onChangeText={setName}
            maxLength={80}
            autoCapitalize="words"
            hint={w.yourNameHint}
          />
          {whombat ? <Note text={fillWords(w.note, { whombat: whombat.name })} /> : null}
          <ErrorLine text={error} />
          <Button
            label={busy ? w.busy : w.submit}
            size="lg"
            busy={busy}
            disabled={!target || !ready || !typedName}
            onPress={() => void join()}
          />
          <Button
            label={w.invite}
            variant="quiet"
            onPress={() => {
              setByInvite(true);
              setError(null);
            }}
          />
        </View>
      )}
    </>,
  );
}
