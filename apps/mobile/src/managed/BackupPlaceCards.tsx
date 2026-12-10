/**
 * Where the backups are, on the phone's Backups screen (Whombat docs/design-handoff/backup-places): WHERE YOUR BACKUPS
 * ARE with one card per place stacked, the main place (“At home”: the NAS, the server or the disk; a bucket or a server
 * is only the “Main place”) and the copy away from home (a bucket the person owns, or Whombat Link) with a down arrow on
 * the seam between them and how often a copy goes, or without that copy an open slot that offers both. Each card: its
 * kicker, the maker's mark, name and where on it, how it stands, how often and how long, its space as a bar, how many it
 * holds and its buttons. Under the page MORE PLACES ON YOUR NETWORK folds the other places into one row until Show.
 * The cards' words come from `@whombat/client` (`backupHomeCard`, `backupAwayCard`, `backupOfferCard`, `backupOthers`),
 * what they do from `useBackupPlaceActions` and `useBackupAway`.
 */
import { WORDMARKS } from '@whombat/brand';
import {
  type AwayMenuItem,
  awayCardButtons,
  type BackupAwayCard,
  type BackupCardFact,
  type BackupCardMark,
  type BackupCardMeter,
  type BackupCardTone,
  type BackupHomeCard,
  type BackupOfferCard,
  backupCardsText,
  backupFixText,
  backupOthers,
  homeCardChange,
  offsiteText,
} from '@whombat/client/managed';
import { type ReactNode, useState } from 'react';
import {
  ActivityIndicator,
  type LayoutChangeEvent,
  type StyleProp,
  View,
  type ViewStyle,
} from 'react-native';
import { connectionLogo } from '../data/connections';
import type { NativeMenuItem, NativeMenuSpec } from '../data/nativeMenu';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { tint } from '../ui/glanceColors';
import {
  ArrowDown,
  CloudUpload,
  Database,
  Ellipsis,
  HardDrive,
  History,
  House,
  type LucideIcon,
  Repeat,
  Server,
} from '../ui/icons';
import { hasNativeMenu, MenuSheet, NativeMenu } from '../ui/nativeMenu';
import { SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';
import { backupErrorText } from './BackupDestination';
import type { BackupAwayActions } from './BackupOffsite';
import { type BackupPlaceActions, KitRow, PlaceRows } from './BackupPlaces';
import { dotColor, ErrorLine, Note } from './ui';

/* Parts --------------------------------------------------------------------------------------------------------- */

/**
 * A card's button (the reference's 34px button, 44dp to touch): outlined on the surface, filled in ink (`ink`), or only
 * its word (`quiet`: Change on the main place).
 */
export function CardButton({
  label,
  onPress,
  tone = 'plain',
  spoken,
  busy = false,
  disabled = false,
  expanded,
  grow = false,
  style,
}: {
  label: string;
  onPress: () => void;
  tone?: 'plain' | 'ink' | 'quiet';
  /** What TalkBack reads when the word needs its card (“Set up: Your own storage”). */
  spoken?: string;
  busy?: boolean;
  disabled?: boolean;
  /** Show and Hide: whether what it unfolds is open. */
  expanded?: boolean;
  grow?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const theme = useTheme();
  const ink = tone === 'ink';
  const color = ink ? theme.colors.btnfg : tone === 'quiet' ? theme.colors.mut : theme.colors.ink;
  return (
    <Touchable
      onPress={onPress}
      disabled={disabled || busy}
      feedback={ink ? 'fade' : 'wash'}
      ringRadius={10}
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ busy, ...(expanded !== undefined ? { expanded } : null) }}
      style={[
        {
          minHeight: 44,
          paddingHorizontal: 13,
          borderRadius: 10,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: ink ? theme.colors.btn : tone === 'quiet' ? 'transparent' : theme.colors.sf,
          borderWidth: tone === 'quiet' ? 0 : 1,
          borderColor: ink ? theme.colors.btn : theme.colors.line2,
          opacity: disabled ? 0.45 : 1,
        },
        grow ? { flex: 1 } : null,
        style,
      ]}
    >
      {busy ? (
        <ActivityIndicator color={color} />
      ) : (
        <Text size={13.5} weight={600} color={color} numberOfLines={1}>
          {label}
        </Text>
      )}
    </Touchable>
  );
}

const MARK_ICONS: Record<'disk' | 'bucket' | 'server', LucideIcon> = {
  disk: HardDrive,
  bucket: Database,
  server: Server,
};

/**
 * A place's mark on its `sf2` tile: the maker's logo (Whombat's own for Whombat Link, the catalog's brand marks, a
 * wordmark across the tile), a plain icon where there is no maker (a disk, a bucket, a server). Decorative: the name is
 * always beside it. `ring`: in a stack, a line of the card's surface round it.
 */
export function PlaceMark({
  mark,
  size = 38,
  inner = 22,
  radius = 10,
  ring = false,
}: {
  mark: BackupCardMark | string;
  size?: number;
  /** The drawing's size in the tile. */
  inner?: number;
  radius?: number;
  ring?: boolean;
}) {
  const theme = useTheme();
  const m: BackupCardMark = typeof mark === 'string' ? { logo: mark } : mark;
  let drawn: ReactNode;
  if ('icon' in m) {
    const Icon = MARK_ICONS[m.icon];
    drawn = <Icon size={inner} color={theme.colors.mut} strokeWidth={1.9} />;
  } else if (m.logo === 'whombat') {
    drawn = <WhombatLogo height={Math.round(inner * 0.8)} />;
  } else if (m.logo === 'server') {
    drawn = <Server size={inner} color={theme.colors.mut} strokeWidth={1.9} />;
  } else {
    const logo = connectionLogo(m.logo);
    drawn =
      logo.kind === 'mark' ? (
        <BrandMark mark={logo.mark} size={WORDMARKS.has(logo.mark) ? size - 8 : inner} />
      ) : logo.kind === 'monogram' ? (
        <Text size={Math.round(inner * 0.8)} weight={600} color={theme.colors.ink2}>
          {logo.letter}
        </Text>
      ) : (
        <Server size={inner} color={theme.colors.mut} strokeWidth={1.9} />
      );
  }
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: theme.colors.sf2,
        alignItems: 'center',
        justifyContent: 'center',
        ...(ring ? { borderWidth: 2, borderColor: theme.colors.sf } : null),
      }}
    >
      {drawn}
    </View>
  );
}

/** A card's frame: 16 round, its border warn when the place needs the person, dashed and open for the empty slot. */
function PlaceCard({
  warn = false,
  open = false,
  children,
}: {
  warn?: boolean;
  open?: boolean;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingTop: 16,
        paddingHorizontal: 16,
        paddingBottom: 14,
        borderRadius: 16,
        borderWidth: 1,
        borderStyle: open ? 'dashed' : 'solid',
        borderColor: open ? theme.colors.line2 : warn ? tint(theme.colors.warn, 0.45) : theme.colors.line,
        backgroundColor: open ? 'transparent' : theme.colors.sf,
      }}
    >
      {children}
    </View>
  );
}

/** “AT HOME”, “AWAY FROM HOME”: the card's heading, with its icon. */
function Kicker({ icon: Icon, text }: { icon: LucideIcon; text: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Icon size={13} color={theme.colors.mut} strokeWidth={2} />
      <Text
        size={10.5}
        weight={500}
        mono
        tracking={0.05}
        uppercase
        color={theme.colors.mut}
        accessibilityRole="header"
      >
        {text}
      </Text>
    </View>
  );
}

/** The mark, the name and where on it. */
function Who({ mark, name, sub }: { mark: BackupCardMark; name: string; sub: string | null }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 11, marginTop: 12 }}>
      <PlaceMark mark={mark} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15.5} weight={600} numberOfLines={1}>
          {name}
        </Text>
        {sub ? (
          <Text size={13} lh={1.35} color={theme.colors.mut} numberOfLines={2} style={{ marginTop: 1 }}>
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** How the place stands: its dot and words (the words say it; the dot is only their colour). */
function StateLine({ state }: { state: { text: string; dot: BackupCardTone } }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 16 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dotColor(theme, state.dot) }}
      />
      <Text size={17} weight={700} lh={1.3} tracking={-0.01} style={{ flex: 1 }}>
        {state.text}
      </Text>
    </View>
  );
}

const FACT_ICONS: Record<BackupCardFact['icon'], LucideIcon> = { repeat: Repeat, history: History };

/** How often, and how long they are kept. */
function Facts({ facts }: { facts: readonly BackupCardFact[] }) {
  const theme = useTheme();
  if (!facts.length) return null;
  return (
    <View style={{ gap: 9, marginTop: 14 }}>
      {facts.map((f) => {
        const Icon = FACT_ICONS[f.icon];
        return (
          <View key={f.icon} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 9 }}>
            <Icon size={15} color={theme.colors.mut} strokeWidth={2} style={{ marginTop: 2 }} />
            <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
              {f.text}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** The place's space: a 6dp bar (at least a sliver), what is used on the left and the rest on the right. */
function Meter({ meter, warn }: { meter: BackupCardMeter; warn: boolean }) {
  const theme = useTheme();
  const percent = Math.round(Math.min(1, Math.max(0, meter.fraction)) * 1000) / 10;
  return (
    <View style={{ marginTop: 14 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ height: 6, borderRadius: 99, backgroundColor: theme.colors.sf2, overflow: 'hidden' }}
      >
        <View
          style={{
            height: '100%',
            width: `${percent}%`,
            minWidth: 4,
            borderRadius: 99,
            backgroundColor: warn ? theme.colors.warn : theme.colors.brand,
          }}
        />
      </View>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
        <Text size={12} mono color={theme.colors.mut} style={{ flexShrink: 1 }}>
          {meter.used}
        </Text>
        {meter.right ? (
          <Text size={12} mono color={theme.colors.mut}>
            {meter.right}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/** What an action said, under the facts. */
function Notes({ notes }: { notes: readonly ({ text: string; error: boolean } | null)[] }) {
  const shown = notes.filter((n): n is { text: string; error: boolean } => !!n);
  if (!shown.length) return null;
  return (
    <View style={{ gap: 6, marginTop: 12 }}>
      {shown.map((n) =>
        n.error ? <ErrorLine key={n.text} text={n.text} /> : <Note key={n.text} text={n.text} />,
      )}
    </View>
  );
}

/** The card's foot: how many it holds on the left, its buttons on the right. */
function Foot({ count, children }: { count: string | null; children?: ReactNode }) {
  const theme = useTheme();
  if (!count && !children) return null;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 8,
        paddingTop: 14,
      }}
    >
      {count ? (
        <Text size={12.5} mono color={theme.colors.mut}>
          {count}
        </Text>
      ) : (
        <View />
      )}
      <View style={{ flexDirection: 'row', flexShrink: 1, gap: 6 }}>{children}</View>
    </View>
  );
}

/* The places ---------------------------------------------------------------------------------------------------- */

/** WHERE YOUR BACKUPS ARE: its label, then the cards stacked 18dp apart. */
export function BackupWhere({ children }: { children: ReactNode }) {
  const { rawLocale } = useI18n();
  return (
    <View>
      <SectionLabel>{backupCardsText(rawLocale).where.toUpperCase()}</SectionLabel>
      <View style={{ gap: 18, marginTop: 2 }}>{children}</View>
    </View>
  );
}

/**
 * The main place's card. Change: where on the place in use, chosen again (its sheet), when it has more than one location;
 * else the other places, unfolded (`onOthers`); else none. What runs there and what it said show under the facts.
 */
export function HomePlaceCard({
  card,
  places,
  onOthers,
}: {
  card: BackupHomeCard;
  places: BackupPlaceActions;
  /** Unfolds MORE PLACES ON YOUR NETWORK and goes there; null without other places. */
  onOthers: (() => void) | null;
}) {
  const { rawLocale } = useI18n();
  const C = backupCardsText(rawLocale);
  const current = card.placeId ? places.current : null;
  const change = homeCardChange(current, onOthers !== null);
  const where = change === 'where' && current ? places.button(current) : null;
  const progress = current ? places.progress(current) : null;
  return (
    <PlaceCard>
      <Kicker icon={card.atHome ? House : Server} text={card.kicker} />
      <Who mark={card.mark} name={card.name} sub={card.sub} />
      <StateLine state={card.state} />
      <Facts facts={card.facts} />
      {card.meter ? <Meter meter={card.meter} warn={false} /> : null}
      <Notes
        notes={[progress ? { text: progress, error: false } : null, current ? places.note(current) : null]}
      />
      <Foot count={card.count}>
        {where ? (
          <CardButton
            tone="quiet"
            label={where.label}
            spoken={where.spoken}
            disabled={where.disabled}
            onPress={where.onPress}
          />
        ) : change === 'others' && onOthers ? (
          <CardButton
            tone="quiet"
            label={C.change}
            spoken={`${C.change}: ${C.others.label}`}
            onPress={onOthers}
          />
        ) : null}
      </Foot>
    </PlaceCard>
  );
}

/**
 * The arrow on the seam between the two cards, and how often a copy goes beside it. It floats over the seam from the
 * top of the copy's card, so it is read just before that card, where it is seen.
 */
function Seam({ note }: { note: string | null }) {
  const theme = useTheme();
  return (
    <View
      style={{
        position: 'absolute',
        top: -25,
        left: 0,
        right: 0,
        height: 30,
        flexDirection: 'row',
        alignItems: 'center',
        pointerEvents: 'none',
      }}
    >
      <View style={{ flex: 1 }} />
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 30,
          height: 30,
          borderRadius: 15,
          borderWidth: 1,
          borderColor: theme.colors.line2,
          backgroundColor: theme.colors.bg,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ArrowDown size={15} color={theme.colors.mut} strokeWidth={2} />
      </View>
      <View style={{ flex: 1, alignItems: 'flex-start', paddingLeft: 9 }}>
        {note ? (
          <View
            style={{
              paddingVertical: 1,
              paddingHorizontal: 6,
              borderRadius: 6,
              backgroundColor: theme.colors.bg,
            }}
          >
            <Text size={10.5} weight={500} mono color={theme.colors.mut} numberOfLines={1}>
              {note}
            </Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

/** A ⋯ (44dp): iOS's own menu from the button on iPhone, the same choices in a sheet elsewhere. */
function MoreButton({
  spec,
  label,
  onPick,
}: {
  spec: NativeMenuSpec;
  label: string;
  onPick: (id: string) => void;
}) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const box = {
    width: 44,
    height: 44,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    alignItems: 'center',
    justifyContent: 'center',
  } as const;
  const look = <Ellipsis size={16} color={theme.colors.ink2} strokeWidth={2} />;
  if (hasNativeMenu)
    return (
      <NativeMenu spec={spec} onPick={onPick} trigger="tap" label={label} style={box}>
        <View style={box}>{look}</View>
      </NativeMenu>
    );
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        style={box}
      >
        {look}
      </Touchable>
      <MenuSheet
        spec={open ? spec : null}
        visible={open}
        label={label}
        onClose={() => setOpen(false)}
        onPick={onPick}
      />
    </>
  );
}

/**
 * The copy away from home's card: why it isn't copying (or until when Link keeps it) under how it stands, its border
 * warn while it needs the person; its button (Turn on again, What can I do?, Copy now) and ⋯ (Copy now, Change or Use
 * your own storage instead, Use Whombat Link instead, and stopping it). `seam`: the arrow from the main place above.
 */
export function AwayPlaceCard({
  card,
  away,
  ask,
  asking,
  seam,
}: {
  card: BackupAwayCard;
  away: BackupAwayActions;
  /** Starts a chat with the assistant about it (true once it opened); null where there is none to ask. */
  ask: ((text: string) => Promise<boolean>) | null;
  asking: boolean;
  seam: boolean;
}) {
  const { rawLocale } = useI18n();
  const A = backupCardsText(rawLocale).away;
  const W = offsiteText(rawLocale);
  const { main, menu } = awayCardButtons(card, { canAsk: ask !== null, linkAvailable: away.linkAvailable });
  const whatCanIDo = async () => {
    away.say(null);
    const opened = await ask?.(backupFixText({ title: A.fixTitle, problem: card.problem }, rawLocale));
    if (!opened) away.say({ text: backupErrorText(null, rawLocale), error: true });
  };
  const titles: Record<AwayMenuItem, string> = {
    copyNow: W.copyNow,
    change: card.atLink ? A.useOwn : W.change,
    useLink: A.useLink,
    remove: card.remove.label,
  };
  const item = (id: AwayMenuItem): NativeMenuItem => ({
    id,
    title: titles[id],
    ...(id === 'remove' ? { destructive: true } : {}),
    ...(id === 'copyNow' && away.copying ? { disabled: true } : {}),
  });
  const spec: NativeMenuSpec = {
    title: null,
    reactions: null,
    more: null,
    sections: [menu.filter((id) => id !== 'remove').map(item), [item('remove')]],
  };
  const pick = (id: string) => {
    if (id === 'copyNow') away.copyNow();
    else if (id === 'change') away.openForm();
    else if (id === 'useLink') away.openLink();
    else if (id === 'remove') away.remove(card.remove);
  };
  return (
    <PlaceCard warn={card.trouble}>
      {seam ? <Seam note={card.flow} /> : null}
      <Kicker icon={CloudUpload} text={card.kicker} />
      {away.form ? (
        <View style={{ marginTop: 12 }}>{away.form}</View>
      ) : (
        <>
          <Who mark={card.mark} name={card.name} sub={card.sub} />
          <StateLine state={card.state} />
          <AwayWhy card={card} />
          <Facts facts={card.facts} />
          {card.meter ? <Meter meter={card.meter} warn={card.trouble} /> : null}
          <Notes notes={[away.note]} />
          <Foot count={card.count}>
            {main === 'turnOn' ? (
              <CardButton
                label={W.link.turnOn}
                spoken={`${W.link.turnOn}: ${card.name}`}
                onPress={away.openLink}
              />
            ) : main === 'whatCanIDo' ? (
              <CardButton label={A.whatCanIDo} busy={asking} onPress={() => void whatCanIDo()} />
            ) : main === 'copyNow' ? (
              <CardButton
                label={away.copying || !card.canCopy ? W.copyingNow : W.copyNow}
                busy={away.copying}
                disabled={!card.canCopy}
                onPress={away.copyNow}
              />
            ) : null}
            <MoreButton spec={spec} label={A.more} onPick={pick} />
          </Foot>
        </>
      )}
    </PlaceCard>
  );
}

/** Under how the copy stands: why it isn't copying (warn), or until when Link keeps a copy that only reads. */
function AwayWhy({ card }: { card: BackupAwayCard }) {
  const theme = useTheme();
  const text = card.problem ?? card.kept;
  if (!text) return null;
  return (
    <Text
      size={13.5}
      lh={1.45}
      color={card.problem ? theme.colors.warnText : theme.colors.ink2}
      style={{ marginTop: 6 }}
    >
      {text}
    </Text>
  );
}

/** One choice in the open slot: its mark, what and how, and its button. */
function Choice({
  mark,
  title,
  meta,
  children,
}: {
  mark: BackupCardMark;
  title: string;
  meta: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        marginTop: 12,
        paddingVertical: 11,
        paddingHorizontal: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <PlaceMark mark={mark} size={32} inner={18} radius={9} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={14} weight={600}>
          {title}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {meta}
        </Text>
      </View>
      {children}
    </View>
  );
}

/**
 * No copy away from home yet: an open slot, not an empty card. Why a copy, then Whombat Link (only while it is offered
 * to the owner) and the person's own storage; each opens its form in the slot.
 */
export function OfferPlaceCard({ offer, away }: { offer: BackupOfferCard; away: BackupAwayActions }) {
  const theme = useTheme();
  return (
    <PlaceCard open>
      <Kicker icon={CloudUpload} text={offer.kicker} />
      {away.form ? (
        <View style={{ marginTop: 12 }}>{away.form}</View>
      ) : (
        <>
          <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 12 }}>
            {offer.lead}
          </Text>
          {offer.link ? (
            <Choice mark={{ logo: 'whombat' }} title={offer.link.title} meta={offer.link.meta}>
              <CardButton
                tone="ink"
                label={offer.link.turnOn}
                spoken={`${offer.link.turnOn}: ${offer.link.title}`}
                onPress={away.openLink}
              />
            </Choice>
          ) : null}
          <Choice mark={{ icon: 'bucket' }} title={offer.own.title} meta={offer.own.meta}>
            <CardButton
              label={offer.own.setUp}
              spoken={`${offer.own.setUp}: ${offer.own.title}`}
              onPress={away.openForm}
            />
          </Choice>
          <Notes notes={[away.note]} />
        </>
      )}
    </PlaceCard>
  );
}

/* The other places ---------------------------------------------------------------------------------------------- */

/**
 * MORE PLACES ON YOUR NETWORK: the places that don't keep the backups now, folded into one row (up to three marks
 * stacked, how many, their names) with Show; Show unfolds their rows with what each offers, and becomes Hide. After a
 * place was set up on a Whombat from before the passkey, saving a new recovery kit, here as it was.
 */
export function BackupOthersCard({
  places,
  open,
  onToggle,
  onKit,
  onLayout,
}: {
  places: BackupPlaceActions;
  open: boolean;
  onToggle: () => void;
  onKit?: (() => void) | undefined;
  onLayout?: (e: LayoutChangeEvent) => void;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const C = backupCardsText(rawLocale).others;
  const others = backupOthers(places.rows, rawLocale);
  const kit = places.kitNeeded && onKit ? onKit : null;
  if (!others && !kit) return null;
  return (
    <View onLayout={onLayout}>
      <SectionLabel>{C.label.toUpperCase()}</SectionLabel>
      <View
        style={{
          marginTop: 2,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {others ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              paddingVertical: 13,
              paddingHorizontal: 16,
            }}
          >
            <View style={{ flexDirection: 'row', marginRight: 2 }}>
              {others.marks.map((mark, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: up to three marks in their order, the same one maybe twice
                <View key={i} style={{ marginLeft: i === 0 ? 0 : -8 }}>
                  <PlaceMark mark={mark} size={28} inner={14} radius={8} ring />
                </View>
              ))}
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={14.5} weight={600}>
                {others.title}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
                {others.names}
              </Text>
            </View>
            <CardButton
              label={open ? C.hide : C.show}
              spoken={`${open ? C.hide : C.show}: ${others.title}`}
              expanded={open}
              onPress={onToggle}
              style={{ minWidth: 64 }}
            />
          </View>
        ) : null}
        {others && open ? (
          <PlaceRows actions={places} rows={places.rows.filter((r) => !r.current)} first={false} />
        ) : null}
        {kit ? <KitRow onKit={kit} line={!!others} /> : null}
      </View>
    </View>
  );
}
