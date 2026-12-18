/**
 * Step 2 of Migrate from Home Assistant on the phone: Bring in, on one page. Home reads Home Assistant by itself as the
 * page opens (with its configuration folder where a Whombat reads it, once the person picked their Home Assistant through
 * one) and shows what comes in and what stays. Under it, quietly, the person can add the folder as a zip from this
 * phone: Home reads it beside its own connection and shows it, and nothing comes in until Bring in. Bring in
 * reads again first when the read got too old. Brought in shows the rooms by floor with Home's guesses in place: each
 * counts as right, with Change beside it. Until Take over, Home only reads. Under the routines, what the read counted of
 * calls without an exact Home operation (a Home box that says so).
 */
import { homeWhereFrom } from '@whombat/client/home-box';
import { useHomeDevices, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type HomeMoveCard,
  type HomeMoveFileSource,
  type HomeMoveFloorView,
  type HomeMoveGuessView,
  homeMoveBringInView,
  homeMoveBroughtInView,
  homeMoveFavouritesLine,
  homeMoveFileShown,
  homeMoveFileView,
  homeMoveFreshLine,
  homeMoveHead,
} from '@whombat/client/home-box-app';
import {
  type HomeMigrateWhombat,
  useHomeDevicePlace,
  useHomeImportReview,
  useHomeMigrationSet,
  useHomeMoveBringIn,
  useHomeMoveBroughtIn,
  useHomeMoveFavourites,
  useHomeMoveLook,
  useHomeReviewCheck,
} from '@whombat/client/home-box-app/react';
import { Fragment, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeImportOperationsNote } from '../screens/homeBox/operationReview';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { Check, Eye, Folder, FolderCheck, FolderInput, Info, RefreshCw, TriangleAlert, X } from '../ui/icons';
import { Button } from '../ui/primitives';
import { MoveFrame } from './moveFrame';
import {
  MoveCard,
  type MoveCtx,
  MoveHead,
  MoveIcon,
  MoveLink,
  MoveNote,
  MoveQuiet,
  MoveReading,
  MoveRow,
  MoveTile,
  SplitText,
  useMoveWhombats,
} from './moveParts';
import { Choices, SelectField } from './parts';

/* Bring in ---------------------------------------------------------------------------------------------------------- */

/** None of the person's Whombats, the same list every time, while the move may not ask them. */
const NO_WHOMBATS: readonly HomeMigrateWhombat[] = [];

export function BringInScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  // The person's Whombats are asked for the folder only once the person picked a Home Assistant through one.
  const look = useHomeMoveLook(here.box);
  const found = useMoveWhombats();
  const whombats = look.asked ? found.whombats : NO_WHOMBATS;
  const looking = look.asked && found.looking;
  const overview = useHomeOverview(here.api);
  const bring = useHomeMoveBringIn(here.app, { whombats, looking, migration: mig, locale: o.locale ?? null });
  const p = bring.preview;
  const view = p ? homeMoveBringInView(p, overview.data, o) : null;
  const again = mig.takeOver !== null;
  const version = here.state.phase === 'open' ? here.state.api : (here.version ?? null);
  const file = homeMoveFileShown({
    api: version,
    role: ctx.role,
    bytes: !!here.app?.callWithBytes,
    preview: p,
    held: bring.file.held,
  });
  const submit = () =>
    bring.commit.mutate(undefined, {
      onSuccess: (out) => {
        if (out.brought) ctx.go({ step: 'brought_in' });
      },
      onError: ctx.fail,
    });
  const sub = view ? [view.read, view.yaml].filter(Boolean).join(' · ') : null;

  return (
    <MoveFrame
      w={w}
      bar={{ back: w.steps.connect, onBack: () => ctx.go({ step: 'connect' }), later: ctx.later }}
      testID="home-move-bring-in"
      foot={
        view ? (
          <Button
            label={bring.commit.isPending ? w.bringIn.bringing : view.submit}
            size="lg"
            busy={bring.commit.isPending || bring.reading || bring.file.busy}
            onPress={submit}
          />
        ) : null
      }
    >
      <MoveHead
        head={homeMoveHead(2, o)}
        kick={w.kick}
        title={w.bringIn.title}
        sub={sub}
        lead={view?.lead ?? w.bringIn.lead}
      />
      {bring.reading && !p ? <MoveReading text={w.bringIn.reading} /> : null}
      {bring.readFailed ? (
        <View style={{ gap: 10 }} testID="home-move-read-failed">
          <MoveNote warn icon={TriangleAlert} text={w.bringIn.readFailed} />
          <Button label={w.bringIn.readAgain} variant="secondary" icon={RefreshCw} onPress={bring.again} />
        </View>
      ) : null}
      {p && bring.fresh ? <MoveNote icon={RefreshCw} text={homeMoveFreshLine(p, o)} /> : null}
      {view && again && view.adds === 0 ? <MoveNote icon={Check} text={view.nothingNew} /> : null}
      {view ? (
        <>
          <MoveCard icon="home" title={view.rooms.title} sub={view.rooms.sub} testID="home-move-rooms">
            {view.rooms.floors.length ? (
              <Floors floors={view.rooms.floors} />
            ) : view.rooms.note ? (
              <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
                <MoveQuiet icon={Info} text={view.rooms.note} />
              </View>
            ) : null}
          </MoveCard>
          <RowsCard icon="cable" card={view.devices} testID="home-move-devices" />
          {view.look ? <RowsCard icon="help" tone="warn" card={view.look} testID="home-move-look" /> : null}
          {view.routines ? <RowsCard icon="zap" card={view.routines} testID="home-move-routines" /> : null}
          <HomeImportOperationsNote answer={p} locale={o.locale ?? null} />
          <RowsCard icon="dash" card={view.leftOut} testID="home-move-left-out" />
          {file ? (
            <FilePart
              file={bring.file}
              locale={o.locale ?? null}
              still={bring.commit.isPending || bring.reading}
            />
          ) : null}
        </>
      ) : null}
    </MoveFrame>
  );
}

/**
 * Home Assistant's configuration folder as a zip from this phone, quietly under what comes in: chosen with the
 * system's file chooser, read by Home beside its own connection and shown. Nothing is brought in by choosing it.
 */
function FilePart({
  file,
  locale,
  still,
}: {
  file: ReturnType<typeof useHomeMoveBringIn>['file'];
  locale: string | null;
  /** Bring in or a read is under way: nothing to choose meanwhile. */
  still: boolean;
}) {
  const view = homeMoveFileView(file.state, locale);
  const choose = async () => {
    let source: HomeMoveFileSource | null = null;
    try {
      source = await (await import('./moveFilePick')).pickHomeMoveZip();
    } catch {
      // The chooser didn't open: nothing was chosen, and the page stays as it was.
    }
    if (source) file.choose(source);
  };
  const links = still ? null : (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 20 }}>
      {view.choose ? (
        <MoveLink
          label={view.choose}
          icon={FolderInput}
          before
          onPress={() => void choose()}
          testID="home-move-file-choose"
        />
      ) : null}
      {view.leaveOut ? (
        <MoveLink
          label={view.leaveOut}
          icon={X}
          before
          onPress={file.leaveOut}
          testID="home-move-file-leave-out"
        />
      ) : null}
    </View>
  );
  return (
    <View testID="home-move-file" style={{ gap: 6 }}>
      <MoveQuiet icon={file.held ? FolderCheck : Folder} text={view.line} />
      {view.busy ? <MoveReading text={view.busy} /> : null}
      {view.problem ? <MoveNote warn icon={TriangleAlert} text={view.problem} /> : null}
      {links}
    </View>
  );
}

function RowsCard({
  icon,
  tone,
  card,
  testID,
}: {
  icon: 'cable' | 'help' | 'zap' | 'dash';
  tone?: 'warn' | null;
  card: HomeMoveCard;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <MoveCard icon={icon} tone={tone ?? null} title={card.title} sub={card.sub} testID={testID}>
      {card.rows.map((r, i) => (
        <MoveRow
          key={r.key}
          first={i === 0}
          icon={r.icon}
          tone={r.tone}
          title={r.title}
          line={
            r.line || r.mono ? (
              <View style={{ gap: 2 }}>
                {r.line ? (
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {r.line}
                  </Text>
                ) : null}
                {r.mono ? <SplitText s={r.mono} /> : null}
              </View>
            ) : null
          }
          count={r.count}
        />
      ))}
    </MoveCard>
  );
}

/** A floor's heading, with its rooms and devices at the right. */
function FloorHead({ name, line, first }: { name: string; line: string; first: boolean }) {
  const theme = useTheme();
  return (
    <View
      accessibilityRole="header"
      style={{
        flexDirection: 'row',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: 10,
        paddingHorizontal: 16,
        paddingTop: first ? 4 : 14,
        paddingBottom: 6,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={13.5} weight={700}>
        {name}
      </Text>
      <Text size={12.5} color={theme.colors.mut}>
        {line}
      </Text>
    </View>
  );
}

/** A room and its devices, in mono at the right. */
function RoomRow({ name, devices }: { name: string; devices: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={`${name}: ${devices}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 44,
        paddingHorizontal: 16,
        paddingVertical: 9,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14.5} style={{ flex: 1 }}>
        {name}
      </Text>
      <Text size={13} mono color={theme.colors.mut}>
        {devices}
      </Text>
    </View>
  );
}

function Floors({ floors }: { floors: HomeMoveFloorView[] }) {
  return (
    <View style={{ paddingBottom: 4 }}>
      {floors.map((f, i) => (
        <Fragment key={f.key}>
          <FloorHead name={f.name} line={f.line} first={i === 0} />
          {f.rooms.map((r) => (
            <RoomRow key={r.room} name={r.name} devices={r.devices} />
          ))}
        </Fragment>
      ))}
    </View>
  );
}

/* Brought in -------------------------------------------------------------------------------------------------------- */

export function BroughtInScreen({ ctx }: { ctx: MoveCtx }) {
  const { here, o, w, m: mig } = ctx;
  const theme = useTheme();
  const overview = useHomeOverview(here.api);
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const at = useHomeMoveBroughtIn(here.app).data ?? null;
  const favourites = useHomeMoveFavourites();
  const set = useHomeMigrationSet(here.app);
  const [before, setBefore] = useState<Record<string, string>>({});
  const you = here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const view = homeMoveBroughtInView(overview.data, review.data, at, {
    ...o,
    you,
    where: (id) => {
      const d = rows.get(id);
      return d ? homeWhereFrom(d, o.locale) : null;
    },
    before: (item) => before[item] ?? null,
    state: mig.state,
  });
  const fav = favourites ? homeMoveFavouritesLine(favourites.before, favourites.after, o) : null;
  const rooms = useMemo(
    () => (overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ value: r.id, label: r.name }))),
    [overview.data],
  );
  const roomName = (id: string | null) => (id ? (rooms.find((r) => r.value === id)?.label ?? null) : null);
  const next = () => {
    // An older app left the move after Bring in without pausing control: Home only reads from here on.
    if (mig.state === 'setting_up')
      return set.mutate({ do: 'shadow' }, { onSuccess: () => ctx.go({}), onError: ctx.fail });
    ctx.go({});
  };
  const guesses = (list: HomeMoveGuessView[]) =>
    list.map((g) => (
      <Guess
        key={g.item}
        ctx={ctx}
        g={g}
        rooms={rooms}
        onMoved={(from) => {
          const name = roomName(from);
          if (name) setBefore((b) => ({ ...b, [g.item]: name }));
        }}
      />
    ));

  return (
    <MoveFrame
      w={w}
      bar={{ back: w.steps.connect, onBack: () => ctx.go({ step: 'connect' }), later: ctx.later }}
      testID="home-move-brought-in"
      foot={<Button label={w.continue} size="lg" busy={set.isPending} onPress={next} />}
    >
      <MoveHead head={homeMoveHead(2, o)} kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      {fav ? (
        <HomeCard>
          <View
            testID="home-move-favourites"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 }}
          >
            <MoveTile icon="star" tone="lit" />
            <Text size={14.5} lh={1.5} style={{ flex: 1 }}>
              {fav}
            </Text>
          </View>
        </HomeCard>
      ) : null}
      <MoveCard icon="home" title={view.rooms} sub={view.roomsSub} testID="home-move-guesses">
        <View style={{ paddingBottom: 6 }}>
          {view.floors.map((f, i) => (
            <Fragment key={f.key}>
              <FloorHead name={f.name} line={f.line} first={i === 0} />
              {f.rooms.map((r) => (
                <Fragment key={r.room}>
                  <RoomRow name={r.name} devices={r.devices} />
                  {guesses(r.guesses)}
                </Fragment>
              ))}
            </Fragment>
          ))}
          {view.loose ? (
            <>
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingTop: 14,
                  paddingBottom: 8,
                  borderTopWidth: view.floors.length ? 1 : 0,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Text size={13.5} weight={700} accessibilityRole="header">
                  {view.loose.title}
                </Text>
              </View>
              {guesses(view.loose.guesses)}
            </>
          ) : null}
        </View>
      </MoveCard>
      {view.quiet ? <MoveQuiet icon={Eye} text={view.quiet} /> : null}
    </MoveFrame>
  );
}

/**
 * One of Home's guesses, in place under its room. Change: another room for a device (Move), the device's or the room's
 * own page for its kind or floor, or Keep apart for two rooms Home made one.
 */
function Guess({
  ctx,
  g,
  rooms,
  onMoved,
}: {
  ctx: MoveCtx;
  g: HomeMoveGuessView;
  rooms: { value: string; label: string }[];
  onMoved: (from: string | null) => void;
}) {
  const { here, w } = ctx;
  const theme = useTheme();
  const navigation = useAppNavigation();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [to, setTo] = useState(g.room ?? '');
  const place = useHomeDevicePlace(here.app);
  const check = useHomeReviewCheck(here.app);
  const change = () => {
    if (g.change === 'device' && g.device)
      return navigation.navigate('HomeDevice', {
        device: g.device,
        back: w.steps.bringIn,
        homeBox: here.box,
      });
    if (g.change === 'room' && g.room)
      return navigation.navigate('HomeRoom', { room: g.room, back: w.steps.bringIn, homeBox: here.box });
    setOpen((x) => !x);
  };
  return (
    <View
      testID={`home-move-guess-${g.item}`}
      style={{
        marginHorizontal: 16,
        marginBottom: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: g.checked ? tint(theme.colors.ok, 0.13) : theme.colors.sf,
          }}
        >
          <MoveIcon icon={g.icon} size={15} color={g.checked ? theme.colors.okText : theme.colors.ink2} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={14} weight={600} lh={1.4}>
            {g.title}
            {g.src ? (
              <Text size={12} mono color={theme.colors.mut}>
                {`  ${g.src}`}
              </Text>
            ) : null}
          </Text>
          {g.by ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Check size={14} color={theme.colors.okText} strokeWidth={2} />
              <Text size={13} weight={600} color={theme.colors.okText}>
                {g.by}
              </Text>
            </View>
          ) : null}
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {g.says}
          </Text>
          {g.change ? (
            <Button
              label={w.change}
              variant="secondary"
              accessibilityLabel={`${w.change}: ${g.title}`}
              accessibilityState={{ expanded: open }}
              onPress={change}
              style={{ alignSelf: 'flex-start', marginTop: 6, minHeight: 44, paddingHorizontal: 14 }}
            />
          ) : null}
        </View>
      </View>
      {open && g.change === 'place' && g.device ? (
        <View style={{ gap: 8 }} testID="home-move-room-pick">
          <Text size={13} color={theme.colors.mut}>
            {w.guess.moveTo}
          </Text>
          <SelectField
            value={rooms.find((r) => r.value === to)?.label ?? ''}
            label={w.guess.moveTo}
            open={picking}
            onPress={() => setPicking((x) => !x)}
          />
          {picking ? (
            <Choices
              options={rooms}
              value={to}
              label={w.guess.moveTo}
              onChange={(v) => {
                setTo(v);
                setPicking(false);
              }}
            />
          ) : null}
          <Button
            label={w.guess.move}
            busy={place.isPending}
            disabled={!to || to === g.room}
            onPress={() =>
              place.mutate(
                { device: g.device as string, room: to, item: g.item },
                {
                  onSuccess: () => {
                    onMoved(g.room);
                    setOpen(false);
                  },
                  onError: ctx.fail,
                },
              )
            }
          />
        </View>
      ) : null}
      {open && g.change === 'apart' ? (
        <View style={{ gap: 8 }}>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {w.guess.keepApartLine}
          </Text>
          <Button
            label={w.guess.keepApart}
            busy={check.isPending}
            onPress={() =>
              check.mutate(
                { item: g.item, answer: 'keep_apart' },
                { onSuccess: () => setOpen(false), onError: ctx.fail },
              )
            }
          />
        </View>
      ) : null}
    </View>
  );
}
