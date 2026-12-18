/**
 * Your passkey on the phone's Account screen for someone with only homes (docs/decisions/multi-box.md): no Whombat is
 * open to set it up over, so it is set up over the home's own session, the first home the passkey doesn't open yet,
 * held only while the card shows. Once it opens them all, one row says so. As the web's account page does.
 */
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import { homeBoxName, missingHomeBoxes } from '@whombat/client/home-box-app';
import { useHomeConnectionState, useHomePasskeySetup } from '@whombat/client/home-box-app/react';
import {
  accountPageWords,
  type ControlApi,
  personalPasskeyWords,
  type YourKeyHint,
} from '@whombat/client/managed';
import { HOSTED_APP_RP_ID } from '@whombat/protocol/session';
import { useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, Row } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Button } from '../ui/primitives';
import { type HomeDevice, useHomeDevice } from './device';
import { useHomeBoxes } from './entries';
import { type HeldHomeBox, holdHomeBox } from './held';
import { connectHomeBox } from './scope';

/** The home's session while the card needs it; null while there is no home to set it up over. */
function useHeldHome(
  entry: HomeBoxEntry | null,
  device: HomeDevice | null,
  locale: string,
): HeldHomeBox | null {
  const latest = useRef({ entry, locale });
  latest.current = { entry, locale };
  const box = entry?.box ?? null;
  const [held, setHeld] = useState<HeldHomeBox | null>(null);
  useEffect(() => {
    if (!box || !device) {
      setHeld(null);
      return;
    }
    const h = holdHomeBox(
      box,
      () => connectHomeBox(box, device, latest),
      device.demo ? { device, idleMs: 0 } : { device },
    );
    setHeld(h);
    return () => {
      h.release();
      setHeld((cur) => (cur === h ? null : cur));
    };
  }, [box, device]);
  return held?.box === box ? held : null;
}

export function HomeAccountPasskeyCard({ control }: { control: Pick<ControlApi, 'yourKey'> | null }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const a = accountPageWords(rawLocale).passkey;
  const P = personalPasskeyWords(rawLocale);
  const device = useHomeDevice();
  const { entries } = useHomeBoxes();
  const platform = device?.passkeys?.platform ?? null;
  const list = device?.passkeys?.list ?? null;
  // Whether the account has a passkey already: none, and the card offers to make one rather than pick one.
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (!control?.yourKey) setYourKey(null);
    else
      control.yourKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    return () => {
      live = false;
    };
  }, [control]);
  const [rev, setRev] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` reads the kept list again after a set-up.
  const { ready, next, linked } = useMemo(() => {
    const ready = entries.filter((e) => e.state === 'ready');
    const kept = list?.get() ?? null;
    const missing = kept && list ? missingHomeBoxes(ready, kept, list.unlinked()) : ready.map((e) => e.box);
    return {
      ready,
      next: ready.find((e) => missing.includes(e.box)) ?? null,
      linked: ready.length - missing.length,
    };
  }, [entries, list, rev]);
  const held = useHeldHome(platform ? next : null, device, rawLocale);
  const state = useHomeConnectionState(held?.connection ?? null);
  const home = next ? homeBoxName(next) : '';
  const setup = useHomePasskeySetup({
    connection: held?.connection ?? null,
    platform,
    box: next?.box ?? '',
    home,
    name: device?.phoneName(rawLocale) ?? '',
    list,
    rpId: HOSTED_APP_RP_ID,
    hasExistingKey: yourKey === undefined ? null : yourKey !== null,
    credentialId: yourKey?.credentialId ?? null,
    locale: rawLocale,
    onDone: () => setRev((n) => n + 1),
  });
  if (!device || ready.length === 0 || (!platform && linked === 0)) return null;
  const make = setup.way === 'make';
  const away = state.phase === 'closed' || state.phase === 'refused';
  const note = away ? a.noHome(home) : (setup.problem ?? setup.prompt ?? setup.done);
  return (
    <Card label={a.section}>
      {linked > 0 ? (
        <Row
          first
          dot="ok"
          dotLabel={P.settings.title}
          title={P.settings.title}
          meta={a.opens({ whombats: 0, homes: linked })}
        />
      ) : null}
      {next && platform ? (
        <Row
          first={linked === 0}
          dot="mut"
          dotLabel={P.settings.none}
          title={P.settings.none}
          body={a.noneHomesPhone}
        >
          {note ? (
            <Text size={13} lh={1.4} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {note}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, paddingTop: 6 }}>
            <Button
              label={make ? P.here.make : P.settings.setUp}
              variant={make ? 'primary' : 'secondary'}
              busy={setup.busy}
              disabled={state.phase !== 'open'}
              onPress={() => void setup.run()}
            />
            <Button
              label={make ? P.setup.again : P.setup.makeInstead}
              variant="quiet"
              disabled={setup.busy}
              onPress={make ? setup.again : setup.makeNew}
            />
          </View>
        </Row>
      ) : null}
    </Card>
  );
}
