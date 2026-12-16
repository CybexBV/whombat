/**
 * Ask my Whombat about the move from Home Assistant, on the phone: what still needs it, why a thing can't be
 * controlled, or how to make a dashboard Home made more like the old one. The phone reads the counts from Home, shows
 * exactly what goes and sends only when the person shares. A screenshot of the old dashboard is optional: the phone
 * makes it again as a JPEG (no location or camera details) before it is shown or sent. Everything about the move stays
 * usable without it.
 */
import {
  homeQuestionWords,
  type MoveAskStart,
  type MoveLayout,
  moveAskShown,
} from '@whombat/client/home-box-app';
import { type MoveAskProps, type MoveSent, useMoveAsk } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { Image, Switch, View } from 'react-native';
import { useI18n } from '../i18n';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import { HomeQuestionPanel, HomeQuestionPicker, useHomeThreadOpener } from './HomeQuestion';
import { useHomeBoxScope } from './here';
import type { Shot, ShotProblem } from './moveShot';
import { useHomeChats } from './questionHost';

// The picker and the phone's photo files load on the first pick: a page that only offers the question loads no native
// module for it.
const pickShot = async (locale: string | undefined) => (await import('./moveShot')).pickShot(locale);

function Screenshot({
  shot,
  choose,
  busy,
  making,
  setMaking,
}: {
  making: boolean;
  setMaking: (making: boolean) => void;
  shot: Shot | null;
  choose: (shot: Shot | null) => void;
  busy: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const p = homeQuestionWords(rawLocale).move.picture;
  const [problem, setProblem] = useState<ShotProblem | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const pick = () => {
    setMaking(true);
    setProblem(null);
    void pickShot(rawLocale)
      .catch((): ShotProblem => 'failed')
      .then((made) => {
        if (!live.current) {
          if (made && typeof made !== 'string') made.release();
          return;
        }
        setMaking(false);
        if (typeof made === 'string') setProblem(made);
        else if (made) choose(made);
      });
  };
  return (
    <View style={{ gap: 8 }} testID="move-screenshot">
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
        <Text weight={600}>{p.label}</Text>
        <Text size={14} color={theme.colors.mut}>
          {p.optional}
        </Text>
      </View>
      {shot ? (
        <Image
          source={{ uri: shot.preview }}
          accessibilityLabel={p.alt}
          resizeMode="contain"
          style={{
            width: '100%',
            aspectRatio: shot.aspect,
            maxHeight: 220,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf2,
          }}
        />
      ) : null}
      <Button
        variant="secondary"
        label={making ? p.reading : shot ? p.change : p.add}
        busy={making}
        disabled={busy}
        onPress={pick}
      />
      {shot ? (
        <Button
          variant="secondary"
          label={p.remove}
          disabled={busy || making}
          onPress={() => {
            setProblem(null);
            choose(null);
          }}
        />
      ) : null}
      <Text size={14} color={theme.colors.mut}>
        {p.hint}
      </Text>
      {problem ? (
        <Text accessibilityLiveRegion="polite" color={theme.colors.warnText}>
          {p[problem]}
        </Text>
      ) : null}
    </View>
  );
}

function Consent({ close, ...props }: Omit<MoveAskProps, 'screenshot'> & { close: () => void }) {
  const theme = useTheme();
  const [making, setMaking] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  // The phone's copy goes as soon as another replaces it or the sheet closes.
  useEffect(() => () => shot?.release(), [shot]);
  const form = useMoveAsk({ ...props, screenshot: shot });
  const { w } = form;
  return (
    <>
      <HomeCard>
        {form.pickers.map((p) => (
          <HomeQuestionPicker key={p.label} picker={p} disabled={form.busy} />
        ))}
      </HomeCard>
      <Text size={14} color={theme.colors.mut}>
        {form.scope}
      </Text>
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
      />
      <Screenshot shot={shot} choose={setShot} busy={form.busy} making={making} setMaking={setMaking} />
      {form.preview ? (
        <View style={{ gap: 6 }} testID="move-preview">
          <Text weight={600}>{form.previewTitle}</Text>
          <View style={{ padding: 12, borderRadius: 10, backgroundColor: theme.colors.sf2 }}>
            <Text size={14}>{form.preview}</Text>
          </View>
        </View>
      ) : null}
      <Text size={14} color={theme.colors.mut}>
        {form.privacy}
      </Text>
      {form.loading ? <Text accessibilityLiveRegion="polite">{w.loading}</Text> : null}
      {form.error ? (
        <Text accessibilityLiveRegion="polite" color={theme.colors.warnText}>
          {form.error}
        </Text>
      ) : null}
      <Button
        label={w.send}
        busy={form.busy}
        disabled={making || !form.canSend}
        onPress={() => void form.send()}
      />
      <Button variant="secondary" label={w.cancel} disabled={form.busy} onPress={close} />
    </>
  );
}

export interface MoveAskButtonProps {
  /** What the question starts on: `{ kind: 'gap', key }` from a row preselects that thing. */
  start: MoveAskStart;
  /** Home's dashboard made from the old one, to offer “Make this dashboard more familiar”. */
  layout?: MoveLayout | null;
}

/**
 * The entry: a secondary “Ask my Whombat” button that opens the move question in a sheet, for owners and admins on Home
 * API 2.22 with a private Chat they own open on this phone. Renders nothing otherwise.
 */
export function MoveAsk({ start, layout }: MoveAskButtonProps) {
  const { rawLocale } = useI18n();
  const w = homeQuestionWords(rawLocale);
  const here = useHomeBoxScope();
  const sources = useHomeChats();
  const openThread = useHomeThreadOpener();
  const [open, show] = useState(false);
  const [busy, working] = useState(false);
  const [unsentPicture, keep] = useState<{ device: string; root: string } | null>(null);
  if (!sources.length || here?.state.phase !== 'open' || !moveAskShown(here.state.api, here.role))
    return null;
  const close = () => show(false);
  const sent = (device: string, result: MoveSent) => {
    // The question went: say so plainly when the screenshot didn't, then the person opens the thread.
    if (result.picture === 'failed') {
      keep({ device, root: result.root });
      return;
    }
    close();
    openThread(device, result.root);
  };
  return (
    <>
      <Button
        label={w.ask}
        variant="secondary"
        onPress={() => {
          keep(null);
          show(true);
        }}
      />
      {open ? (
        <HomeQuestionPanel title={w.move.title} close={close} busy={busy}>
          <Text weight={600}>{here.name}</Text>
          {unsentPicture ? (
            <>
              <Text accessibilityLiveRegion="polite">{w.move.picture.notSent}</Text>
              <Button
                label={w.move.openChat}
                onPress={() => {
                  close();
                  openThread(unsentPicture.device, unsentPicture.root);
                }}
              />
              <Button variant="secondary" label={w.close} onPress={close} />
            </>
          ) : (
            <Consent
              key={here.box}
              busy={busy}
              working={working}
              start={start}
              sources={sources}
              locale={rawLocale}
              connection={here.connection}
              layout={layout ?? null}
              close={close}
              sent={sent}
            />
          )}
        </HomeQuestionPanel>
      ) : null}
    </>
  );
}
