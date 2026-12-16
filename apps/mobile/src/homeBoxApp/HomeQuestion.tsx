import { chatWords } from '@whombat/client';
import {
  dismissHomeOffer,
  type HomeAskStart,
  type HomeBoxEntry,
  type HomeConnection,
  type HomeOffer,
  type HomeThread,
  homeMayAsk,
  homeOffer,
  homeQuestionWords,
} from '@whombat/client/home-box-app';
import {
  type HomeAskProps,
  type HomePicker,
  useHomeAsk,
  useHomeReview,
} from '@whombat/client/home-box-app/react';
import type { ApplianceSession } from '@whombat/client/session';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Switch, View } from 'react-native';
import { runHop, useAllWhombats } from '../all/host';
import { threadHop } from '../all/model';
import { plainMenu } from '../data/nativeMenu';
import { useI18n } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { PickerRow } from '../ui/pickerRow';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { useHomeDevice } from './device';
import { useHomeBoxes } from './entries';
import { holdHomeBox } from './held';
import { useHomeBoxScope } from './here';
import { homePagesOver } from './over';
import { useHomeChats } from './questionHost';

/** Hold only the selected Home while reading it from private Chat. Do not change the phone's last box. */
function WithHome({
  entry,
  loading,
  children,
}: {
  entry: HomeBoxEntry;
  loading?: ReactNode;
  children: (connection: HomeConnection) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  const device = useHomeDevice();
  const latest = useRef({ entry, locale: rawLocale });
  latest.current = { entry, locale: rawLocale };
  const [connection, set] = useState<HomeConnection | null>(null);
  const box = entry.box;
  useEffect(() => {
    if (!device) return;
    const { connectHomeBox } = require('./scope') as typeof import('./scope');
    const held = holdHomeBox(box, () => connectHomeBox(box, device, latest));
    set(held.connection);
    return () => held.release();
  }, [device, box]);
  return connection?.box === box
    ? children(connection)
    : (loading ?? <Text>{homeQuestionWords(rawLocale).loading}</Text>);
}

/** One of a Home question's choices as a picker row. */
export function HomeQuestionPicker({ picker, disabled }: { picker: HomePicker; disabled?: boolean }) {
  const { rawLocale } = useI18n();
  const { choices, label, selected, select } = picker;
  const value = choices.find((o) => o.id === selected)?.name ?? homeQuestionWords(rawLocale).choose;
  return (
    <PickerRow
      label={label}
      value={value}
      spoken={`${label}, ${value}`}
      enabled={!disabled && !!choices.length}
      menu={plainMenu([choices.map((o) => ({ id: o.id, title: o.name, checked: o.id === selected }))])}
      onPick={select}
    />
  );
}
function Consent({ close, ...props }: HomeAskProps & { close: () => void }) {
  const theme = useTheme();
  const form = useHomeAsk(props);
  const { w } = form;
  return (
    <>
      {form.title ? <Text weight={600}>{form.title}</Text> : null}
      <HomeCard>
        {form.pickers.map((p) => (
          <HomeQuestionPicker key={p.label} picker={p} disabled={form.busy} />
        ))}
      </HomeCard>
      {form.scope ? (
        <Text size={14} color={theme.colors.mut}>
          {form.scope}
        </Text>
      ) : null}
      {form.toggle ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
          <Text style={{ flex: 1 }}>{form.toggle}</Text>
          <Switch
            style={{ minHeight: 44 }}
            disabled={form.busy}
            accessibilityLabel={form.toggle}
            value={form.extra}
            onValueChange={form.include}
            {...switchColors(theme, form.extra)}
          />
        </View>
      ) : null}
      <FormField
        multiline
        label={w.question}
        editable={!form.busy}
        autoComplete="off"
        maxLength={400}
        value={form.question}
        onChangeText={form.write}
        placeholder={form.hint}
      />
      {form.preview ? (
        <View style={{ gap: 6 }}>
          <Text weight={600}>{form.previewTitle}</Text>
          <Text size={14}>{form.preview}</Text>
        </View>
      ) : null}
      <Text size={14} color={theme.colors.mut}>
        {w.privacy}
      </Text>
      {form.loading ? <Text accessibilityLiveRegion="polite">{w.loading}</Text> : null}
      {form.error ? (
        <Text accessibilityLiveRegion="polite" color={theme.colors.warnText}>
          {form.error}
        </Text>
      ) : null}
      <Button label={w.send} busy={form.busy} disabled={!form.canSend} onPress={() => void form.send()} />
      <Button variant="secondary" label={w.cancel} disabled={form.busy} onPress={close} />
    </>
  );
}
/** A Home question's sheet: it can't be swiped away while something is being sent. */
export function HomeQuestionPanel({
  title,
  children,
  close,
  busy,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  busy?: boolean;
}) {
  return (
    <Sheet visible dismissible={!busy} onClose={close} label={title} title={title}>
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}
      >
        {children}
      </SheetScrollView>
    </Sheet>
  );
}

/** Opens the private thread a question from Home started, in the Whombat it went to; Home's pages close first. */
export function useHomeThreadOpener() {
  const { rawLocale } = useI18n();
  const all = useAllWhombats();
  return (device: string, root: string) => {
    homePagesOver.close();
    const hop = threadHop(root, chatWords(rawLocale).chat);
    if (all) all.hop(device, hop);
    else runHop(hop);
  };
}

/** Home → one private Chat. Never use the active composer, which might belong to a channel. */
export function HomeAsk({ start }: { start: HomeAskStart }) {
  const { rawLocale } = useI18n();
  const w = homeQuestionWords(rawLocale);
  const here = useHomeBoxScope();
  const sources = useHomeChats();
  const openThread = useHomeThreadOpener();
  const [open, show] = useState(false);
  const [busy, working] = useState(false);
  if (!sources.length || here?.state.phase !== 'open' || !homeMayAsk(here.role)) return null;
  const close = () => show(false);
  const sent = (device: string, root: string) => {
    close();
    openThread(device, root);
  };
  return (
    <>
      <Button
        label={start.kind === 'rule' ? w.newRule : w.ask}
        variant="secondary"
        onPress={() => show(true)}
      />
      {open ? (
        <HomeQuestionPanel title={w.ask} close={close} busy={busy}>
          <Text weight={600}>{here.name}</Text>
          <Consent
            busy={busy}
            working={working}
            key={here.box}
            start={start}
            sources={sources}
            locale={rawLocale}
            connection={here.connection}
            homeName={here.name}
            close={close}
            sent={sent}
          />
        </HomeQuestionPanel>
      ) : null}
    </>
  );
}

export function HomeSuggestion({ thread, session }: { thread: HomeThread; session: ApplianceSession }) {
  const { rawLocale } = useI18n();
  const w = homeQuestionWords(rawLocale);
  const homes = useHomeBoxes();
  const [taken, take] = useState<HomeOffer | null>(null);
  const [closed, close] = useState(false);
  if (closed) return null;
  const offer = homeOffer(session, thread);
  const entry = homes.entries.find((e) => e.box === taken?.box && e.state === 'ready');
  if (taken) {
    const dismiss = () => {
      dismissHomeOffer(taken);
      close(true);
    };
    const pending = (
      <HomeQuestionPanel title={w.review} close={dismiss}>
        <Text>{entry ? w.loading : w.changed}</Text>
        <Button label={w.dismiss} variant="secondary" onPress={dismiss} />
      </HomeQuestionPanel>
    );
    return entry ? (
      <WithHome entry={entry} loading={pending}>
        {(connection) => <Review connection={connection} offer={taken} session={session} close={dismiss} />}
      </WithHome>
    ) : (
      pending
    );
  }
  if (!offer) {
    const card = thread.replies.at(-1)?.card;
    return card?.kind === 'pill' && card.homeProposal ? <Text size={14}>{w.expired}</Text> : null;
  }
  return (
    <View style={{ gap: 8 }}>
      <Button label={w.review} onPress={() => take(offer)} />
      <Button
        variant="secondary"
        label={w.dismiss}
        onPress={() => {
          dismissHomeOffer(offer);
          close(true);
        }}
      />
    </View>
  );
}

function Review({
  connection,
  offer,
  session,
  close,
}: {
  connection: HomeConnection;
  offer: HomeOffer;
  session: ApplianceSession;
  close: () => void;
}) {
  const { rawLocale } = useI18n();
  const { review, w, result, busy, confirm } = useHomeReview(offer, session, connection, rawLocale);
  return (
    <HomeQuestionPanel title={w.review} busy={busy} close={close}>
      {result ? (
        <Text accessibilityLiveRegion="polite">{result}</Text>
      ) : review ? (
        <>
          <Text>
            {review.home} · {review.by}
          </Text>
          <Text weight={600}>{review.device}</Text>
          <Text size={14}>{review.now}</Text>
          {review.rule ? (
            <>
              <Text weight={600}>{review.rule}</Text>
              <Text>{review.says}</Text>
            </>
          ) : null}
          <Text weight={600}>{review.change}</Text>
          <Button wrap label={review.confirmLabel} busy={busy} onPress={() => void confirm()} />
        </>
      ) : (
        <Text>{w.checking}</Text>
      )}
      <Button label={result ? w.close : w.dismiss} variant="secondary" disabled={busy} onPress={close} />
    </HomeQuestionPanel>
  );
}
