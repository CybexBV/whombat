/**
 * Your homes on Whombat Home's first screen (docs/decisions/multi-box.md, docs/decisions/product-apps.md): every Whombat
 * Home the person has, once, whether the account's Whombat Link lists it, this phone keeps it, or both. Each row has
 * its house with a dot for what was just seen, its name, its line (“Online” only while the screen's own session to it
 * answers) and the devices that need a look; under it Settings, Open (or Claim, or Unlock) and ⋯ with Rename (its
 * owners and admins), Forget on this phone and Remove from Whombat Link, each that can't be undone here asked first.
 */
import {
  type HomeRow,
  homeHealthWords,
  homeText,
  type ManageHome,
  manageHomeActions,
  manageHomeLine,
  whombatLinkText,
} from '@whombat/client/managed';
import type { HomeReach } from '@whombat/client/managed/react';
import { unifiedWords } from '@whombat/client/unified';
import Settings2 from 'lucide-react-native/icons/settings-2';
import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { HealthLine, MoreButton, NameEdit, squareButton } from '../managed/ManageWhombatsParts';
import { RowButton } from '../managed/ManageWhombatsPasskey';
import { rowMenuSpec, rowPickOf } from '../managed/manageWhombats';
import { ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { KeyRound } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { HomeMark } from './parts';

export interface PhoneYourHomesProps {
  homes: readonly ManageHome[];
  /** The section's label shows (the Whombats are listed above); without it the page's title says “Your home”. */
  labelled: boolean;
  /** What the page's own session to a home says now. */
  reach?: ((box: string) => HomeReach | undefined) | undefined;
  /** Opens a home's own pages (`page`: its Settings). */
  onOpenHome: (box: string, page?: 'settings') => void;
  /** A home only the account's Link lists: unlocking it with the person's passkey. */
  onUnlock: (row: HomeRow) => void;
  /** An unclaimed home in the account, with the claim link control gave for it. */
  onClaim: (claim: { device: string; claimUrl: string; peerId?: string }) => void;
  /** Names it over the page's session to it: why it failed, or null. */
  onRename?: ((home: ManageHome, name: string) => Promise<string | null>) | undefined;
  /** This phone forgets it. */
  onForget?: ((home: ManageHome) => void) | undefined;
  /** Takes it out of the account's Whombat Link: why it failed, or null. */
  onRemove?: ((home: ManageHome) => Promise<string | null>) | undefined;
}

type Asking = { kind: 'forget' | 'remove'; home: ManageHome };

export function PhoneYourHomes(props: PhoneYourHomesProps) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const [editing, setEditing] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const { homes } = props;
  if (homes.length === 0) return null;
  return (
    <View style={{ gap: 10 }} testID="your-homes">
      {props.labelled ? (
        <Text
          size={11}
          weight={500}
          mono
          tracking={0.05}
          color={theme.colors.mut}
          accessibilityRole="header"
          style={{ paddingHorizontal: 2 }}
        >
          {w.titleHomes(2).toUpperCase()}
        </Text>
      ) : null}
      <View
        accessibilityLabel={w.titleHomes(homes.length)}
        style={{
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {homes.map((home, i) => (
          <HomeRowItem
            key={home.id}
            {...props}
            home={home}
            first={i === 0}
            editing={editing === home.id}
            onEdit={(on) => setEditing(on ? home.id : null)}
            onAsk={(kind) => setAsking({ kind, home })}
          />
        ))}
      </View>
      <HomeAskSheet
        asking={asking}
        onClose={() => setAsking(null)}
        {...(props.onForget && { onForget: props.onForget })}
        {...(props.onRemove && { onRemove: props.onRemove })}
      />
    </View>
  );
}

function HomeRowItem(
  props: PhoneYourHomesProps & {
    home: ManageHome;
    first: boolean;
    editing: boolean;
    onEdit: (on: boolean) => void;
    onAsk: (kind: Asking['kind']) => void;
  },
) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const { home } = props;
  const live = home.box ? props.reach?.(home.box) : undefined;
  const offers = manageHomeActions(home, { app: 'phone', seen: live?.seen, role: live?.role ?? null });
  const actions = {
    ...offers,
    rename: offers.rename && props.onRename !== undefined,
    forget: offers.forget && props.onForget !== undefined,
    remove: offers.remove && props.onRemove !== undefined,
  };
  const line = manageHomeLine(home, live?.seen, { app: 'phone', locale: rawLocale });
  const health = live?.seen === 'open' ? homeHealthWords(live.health, rawLocale) : [];
  const mark = <HomeMark size={44} dot={line.tone === 'ok' ? 'on' : 'off'} ring={theme.colors.sf} />;
  const menu = rowMenuSpec(home.name, { ...actions, look: false }, rawLocale);
  const box = home.box;
  const open = actions.open;
  const signIn = unifiedWords(rawLocale).signIn;
  return (
    <View
      testID={`manage-home-${home.id}`}
      style={{
        padding: 14,
        gap: 14,
        borderTopWidth: props.first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {props.editing && props.onRename ? (
        <NameEdit
          mark={mark}
          name={home.name}
          onSave={(typed) => props.onRename?.(home, typed) ?? Promise.resolve(null)}
          onClose={() => props.onEdit(false)}
        />
      ) : (
        <>
          <View
            accessible
            accessibilityLabel={[home.name, line.text, ...health.map((h) => h.text)]
              .filter(Boolean)
              .join(', ')}
            style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}
          >
            {mark}
            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
              <Text size={15.5} weight={600} numberOfLines={1}>
                {home.name}
              </Text>
              {line.text ? (
                <Text size={13.5} color={theme.colors.mut} numberOfLines={1}>
                  {line.text}
                </Text>
              ) : null}
              <HealthLine words={health} />
            </View>
          </View>
          {actions.settings || open || menu ? (
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
              {actions.settings && box ? (
                <Touchable
                  onPress={() => props.onOpenHome(box, 'settings')}
                  feedback="wash"
                  ringRadius={10}
                  accessibilityRole="button"
                  accessibilityLabel={w.settingsName(home.name)}
                  style={squareButton(theme)}
                >
                  <Settings2 size={17} color={theme.colors.ink} strokeWidth={2} />
                </Touchable>
              ) : null}
              {open?.kind === 'home' ? (
                <RowButton
                  label={w.open}
                  spoken={w.openName(home.name)}
                  grow
                  arrow
                  onPress={() => props.onOpenHome(open.box)}
                  testID={`manage-home-open-${home.id}`}
                />
              ) : open?.kind === 'claim' ? (
                <RowButton
                  label={w.homeBox.claim}
                  grow
                  arrow
                  onPress={() =>
                    props.onClaim({
                      device: open.device,
                      claimUrl: open.claimUrl,
                      ...(open.peerId ? { peerId: open.peerId } : {}),
                    })
                  }
                  testID={`manage-claim-${home.id}`}
                />
              ) : open?.kind === 'unlock' ? (
                <RowButton
                  label={signIn.unlock}
                  spoken={signIn.unlockName(home.name)}
                  icon={KeyRound}
                  grow
                  onPress={() => props.onUnlock(open.row)}
                  testID={`manage-unlock-${home.id}`}
                />
              ) : null}
              {menu ? (
                <MoreButton
                  spec={menu}
                  label={w.more(home.name)}
                  onPick={(id) => {
                    const picked = rowPickOf(id);
                    if (picked === 'rename') props.onEdit(true);
                    else if (picked === 'forget' || picked === 'remove') props.onAsk(picked);
                  }}
                />
              ) : null}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}

/** Asked first: this phone forgetting a home, or taking it out of Whombat Link. */
function HomeAskSheet({
  asking,
  onClose,
  onForget,
  onRemove,
}: {
  asking: Asking | null;
  onClose: () => void;
  onForget?: (home: ManageHome) => void;
  onRemove?: (home: ManageHome) => Promise<string | null>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeText(rawLocale);
  const link = whombatLinkText(rawLocale);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const close = () => {
    if (busy) return;
    setProblem(null);
    onClose();
  };
  const home = asking?.home ?? null;
  const forget = asking?.kind === 'forget';
  const yes = async () => {
    if (!home) return;
    if (forget) {
      onForget?.(home);
      return close();
    }
    if (!onRemove) return;
    setBusy(true);
    setProblem(null);
    const failed = await onRemove(home);
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };
  const question = home
    ? forget
      ? w.homeRow.forgetConfirm('phone', home.name)
      : w.homeRow.removeConfirm(home.name)
    : '';
  return (
    <Sheet visible={asking !== null} onClose={close} label={question} surface="sf" maxHeight="60%">
      <View style={{ paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12, gap: 12 }}>
        <Text size={15.5} lh={1.5} color={theme.colors.ink2}>
          {question}
        </Text>
        <ErrorLine text={problem} />
        <View style={{ gap: 10, marginTop: 6 }}>
          <Button
            label={forget ? w.forgetIt : busy ? link.removing : link.removeIt}
            size="lg"
            busy={busy}
            onPress={() => void yes()}
          />
          <Button label={link.cancel} variant="quiet" size="lg" onPress={close} />
        </View>
      </View>
    </Sheet>
  );
}
