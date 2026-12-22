/**
 * People on a Home box, on the phone (docs/decisions/home.md, the Home box mock's phone People): who may come into the
 * home and how. The 34 title and its lead, then Waiting to join (only while someone waits: the code to check, “Yes, as
 * member” filling the line, “Yes, as admin” and “No” sharing the next), You (your face, name and role, your ways in, each
 * a Whombat saying what it does, a passkey once with the phones and browsers it signed in under it; the owner unfolds a
 * Whombat's four jobs as switches under it), Everyone on the home
 * (the owner sees each person's ways in by kind and date only, with a role select and Remove; others see names and
 * roles) and the owner's Invites (each open one with Cancel invite, then Make an invite). A member ends with Leave this
 * home, which asks first. What the person sees follows their role on the Home box. Words are the shared
 * `homeBoxAppWords`; every change goes into the person's own sealed session.
 */
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxOwnHost,
  homeDashboardWords,
  homeInviteLink,
  type InviteView,
  inviteChoices,
  invitesView,
  inviteWithHost,
  type JoinView,
  joinsView,
  type PersonView,
  peopleMobileWords,
  peopleView,
  type WayRowView,
  youView,
} from '@whombat/client/home-box-app';
import {
  useEventsSetup,
  useHomeInviteChanges,
  useHomeInvites,
  useHomeJoins,
  useHomeMe,
  useHomeMeChanges,
  useHomePeople,
  useHomePeopleChanges,
  useHomePortrait,
} from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Share, Switch, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { ErrorLine, Field } from '../managed/ui';
import { useAppNavigation } from '../navigation/appNavigation';
import { AccessOfPerson } from '../screens/homeBox/access/AccessOfPerson';
import { PortraitPicker, usePortraitDraft } from '../screens/homeBox/dashboards/PeopleSharing';
import { SettingsPage } from '../settings/SettingsPageFrame';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Camera, Copy, LinkIcon, Plus } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { useHomeAlarmPlace } from './alarmHere';
import { HomeConnectionLine } from './ConnectionLine';
import { HomePresenceSetup } from './HomeEventsSetup';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import {
  Choices,
  Face,
  FieldLabel,
  foldIcon,
  Label,
  PlainButton,
  RowCard,
  RowWords,
  Section,
  SelectField,
  ThisOneChip,
  TwoPart,
  WayTile,
} from './parts';

type Ask =
  | { kind: 'leave' }
  | { kind: 'removePerson'; person: string; name: string }
  /** `person` null: one of your own ways in. */
  | { kind: 'removeWay'; person: string | null; way: string; name: string; last: boolean };

type Jobs = ReturnType<typeof useHomePeopleChanges>['jobs'];

/** People, inside a Home box's scope. */
export function HomeBoxPeoplePage({ back }: { back?: string }) {
  const here = useHomeBoxScope();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  if (!here) return null;
  return (
    <SettingsPage
      title={w.title}
      titleSize={34}
      lead={fillWords(w.lead, { home: here.name })}
      back={back ?? here.name}
    >
      <People here={here} />
    </SettingsPage>
  );
}

function People({ here }: { here: HomeBoxHere }) {
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.people;
  const navigation = useAppNavigation();
  const o = useMemo(() => ({ locale: rawLocale, now: new Date() }), [rawLocale]);
  const decide = here.powers.decide;
  const me = useHomeMe(here.app);
  const people = useHomePeople(here.app);
  const joins = useHomeJoins(here.app, decide);
  const invites = useHomeInvites(here.app, decide);
  // Which device may say someone is home (2.60). Only the owner's own reads, and nothing on an older box.
  const events = useEventsSetup(decide ? here : null);
  const mine = useHomeMeChanges(here.app);
  const theirs = useHomePeopleChanges(here.app);
  const inviting = useHomeInviteChanges(here.app);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [making, setMaking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const failed = (e: unknown) => setError(homeAppErrorText(e, { locale: rawLocale }));

  const you = me.data ? youView(me.data, o) : null;
  const role = you?.role ?? here.role ?? 'member';
  const everyone = people.data ? peopleView(people.data, role, o) : [];
  const waiting = decide && joins.data ? joinsView(joins.data.joins, o) : [];
  const open = decide && invites.data ? invitesView(invites.data.invites, o) : [];
  const home = here.name;
  const setJobs = (way: string, jobs: WayRowView['jobs'], job: string, on: boolean) => {
    if (!jobs) return;
    setError(null);
    const next = jobs.filter((j) => (j.job === job ? on : j.on)).map((j) => j.job);
    theirs.jobs.mutate({ way, jobs: next as never }, { onError: failed });
  };

  const confirm = () => {
    if (!ask) return;
    setError(null);
    const done = { onSuccess: () => setAsk(null), onError: failed };
    if (ask.kind === 'leave')
      mine.leave.mutate(
        {},
        {
          onSuccess: () => {
            setAsk(null);
            here.forget();
            navigation.navigate('Tabs');
          },
          onError: failed,
        },
      );
    else if (ask.kind === 'removePerson') theirs.remove.mutate({ person: ask.person }, done);
    else if (ask.person === null) mine.removeWay.mutate({ way: ask.way }, done);
    else theirs.removeWay.mutate({ person: ask.person, way: ask.way }, done);
  };
  const busy =
    mine.leave.isPending || theirs.remove.isPending || theirs.removeWay.isPending || mine.removeWay.isPending;

  if (me.isError && people.isError)
    return (
      <>
        <HomeConnectionLine here={here} />
        <RowCard>
          <View style={{ padding: 16, gap: 12 }}>
            <ErrorLine text={w.loadError} />
            <Button
              label={w.retry}
              variant="secondary"
              onPress={() => {
                void me.refetch();
                void people.refetch();
              }}
            />
          </View>
        </RowCard>
      </>
    );

  return (
    <View style={{ gap: 22 }}>
      <HomeConnectionLine here={here} />
      <ErrorLine text={error} />

      {waiting.length > 0 ? (
        <Section label={w.waiting} hint={w.checkCode}>
          <RowCard>
            {waiting.map((j, i) => (
              <JoinRow
                key={j.join}
                join={j}
                first={i === 0}
                busy={inviting.approve.isPending || inviting.refuse.isPending}
                onApprove={(as) => {
                  setError(null);
                  inviting.approve.mutate({ join: j.join, role: as }, { onError: failed });
                }}
                onRefuse={() => {
                  setError(null);
                  inviting.refuse.mutate({ join: j.join }, { onError: failed });
                }}
              />
            ))}
          </RowCard>
        </Section>
      ) : null}

      {you ? (
        <YouCard
          you={you}
          home={home}
          decide={decide}
          renaming={mine.rename}
          jobs={theirs.jobs}
          onJob={setJobs}
          onRemoveWay={(way) =>
            setAsk({
              kind: 'removeWay',
              person: null,
              way: way.way,
              name: you.name,
              last: waysCount(you.ways) === 1,
            })
          }
          onFailed={failed}
        />
      ) : null}

      {everyone.length > 0 ? (
        <Section label={fillWords(w.everyone, { home })} {...(decide ? {} : { hint: w.othersHidden })}>
          <RowCard>
            {everyone.map((p, i) => (
              <PersonRow
                key={p.person}
                person={p}
                first={i === 0}
                presence={
                  events.ready ? (
                    <HomePresenceSetup here={here} setup={events} person={p.person} name={p.name} o={o} />
                  ) : null
                }
                decide={decide}
                jobs={theirs.jobs}
                onJob={setJobs}
                onRole={(next) => {
                  setError(null);
                  theirs.role.mutate({ person: p.person, role: next }, { onError: failed });
                }}
                onRemove={() => setAsk({ kind: 'removePerson', person: p.person, name: p.name })}
                onRemoveWay={(way) =>
                  setAsk({
                    kind: 'removeWay',
                    person: p.person,
                    way: way.way,
                    name: p.name,
                    last: waysCount(p.ways ?? []) === 1,
                  })
                }
              />
            ))}
          </RowCard>
        </Section>
      ) : null}

      {decide ? (
        <Section label={w.invites} hint={fillWords(w.invitesLead, { home })}>
          {open.length > 0 ? (
            <RowCard>
              {open.map((inv, i) => (
                <InviteRow
                  key={inv.invite}
                  invite={inv}
                  first={i === 0}
                  onCancel={() => {
                    setError(null);
                    inviting.cancel.mutate({ invite: inv.invite }, { onError: failed });
                  }}
                />
              ))}
            </RowCard>
          ) : (
            <EmptyCard text={w.noInvites} />
          )}
          <View style={{ flexDirection: 'row' }}>
            <PlainButton label={w.make} icon={Plus} onPress={() => setMaking(true)} />
          </View>
        </Section>
      ) : null}

      {you?.canLeave ? (
        <View style={{ flexDirection: 'row' }}>
          <PlainButton label={w.leave} danger onPress={() => setAsk({ kind: 'leave' })} />
        </View>
      ) : null}

      <ConfirmSheet
        ask={ask}
        home={home}
        busy={busy}
        error={ask ? error : null}
        onConfirm={confirm}
        onClose={() => {
          setAsk(null);
          setError(null);
        }}
      />
      {decide && people.data ? (
        <InviteSheet
          visible={making}
          here={here}
          people={people.data}
          make={inviting.make}
          onClose={() => setMaking(false)}
        />
      ) : null}
    </View>
  );
}

function EmptyCard({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <RowCard>
      <Text size={14} color={theme.colors.mut} style={{ paddingVertical: 16, paddingHorizontal: 18 }}>
        {text}
      </Text>
    </RowCard>
  );
}

/** A row in a card: 14 × 16 inside, a hairline above all but the first. */
/** All of a person's ways in, the phones and browsers listed under a passkey too. */
function waysCount(ways: readonly WayRowView[]): number {
  return ways.reduce((n, way) => n + 1 + way.devices.length, 0);
}

function rowStyle(theme: ReturnType<typeof useTheme>, first: boolean) {
  return {
    paddingVertical: 14,
    paddingHorizontal: 16,
    gap: 10,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
  } as const;
}

function PhotoAction({ profile }: { profile: NonNullable<ReturnType<typeof useHomePortrait>> }) {
  const { rawLocale } = useI18n();
  const m = peopleMobileWords(rawLocale);
  const [open, setOpen] = useState(false);
  const editor = usePortraitDraft();
  const { clearPhoto } = editor;
  const close = () => {
    clearPhoto();
    setOpen(false);
  };
  return (
    <>
      <Button
        label={profile.photo ? m.changePhoto : m.addPhoto}
        icon={Camera}
        variant="secondary"
        onPress={() => setOpen(true)}
      />
      {open ? (
        <Sheet visible label={m.photo} onClose={close} dismissible={!profile.pending}>
          <SheetScrollView>
            <View style={{ gap: 14, padding: 16 }}>
              <PortraitPicker
                data={profile}
                current={profile.photo}
                m={m}
                w={homeDashboardWords(rawLocale).people}
                editor={editor}
                back={close}
              />
            </View>
          </SheetScrollView>
        </Sheet>
      ) : null}
    </>
  );
}

function YouCard({
  you,
  home,
  decide,
  renaming,
  jobs,
  onJob,
  onRemoveWay,
  onFailed,
}: {
  you: ReturnType<typeof youView>;
  home: string;
  decide: boolean;
  renaming: ReturnType<typeof useHomeMeChanges>['rename'];
  jobs: Jobs;
  onJob: (way: string, jobs: WayRowView['jobs'], job: string, on: boolean) => void;
  onRemoveWay: (way: WayRowView) => void;
  onFailed: (e: unknown) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  const [name, setName] = useState<string | null>(null);
  const here = useHomeBoxScope();
  const place = useHomeAlarmPlace(here);
  const portrait = useHomePortrait(!here?.view.notYours && place?.person === you.person ? place : null);
  const typed = name?.trim() ?? '';
  return (
    <Section label={w.you}>
      <RowCard>
        <View style={rowStyle(theme, true)}>
          {name === null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              {portrait?.photo ? (
                <Image
                  source={{ uri: portrait.photo }}
                  cachePolicy="none"
                  contentFit="cover"
                  style={{ width: 36, height: 36, borderRadius: 18 }}
                />
              ) : (
                <Face name={you.name} />
              )}
              <RowWords title={you.name} meta={`${you.roleLabel} · ${you.roleLine}`} />
              <PlainButton
                label={w.rename}
                grow={false}
                onPress={() => setName(you.name)}
                accessibilityLabel={fillWords(w.renameTitle, { home })}
              />
            </View>
          ) : (
            <View style={{ gap: 10 }}>
              <Field
                label={fillWords(w.renameTitle, { home })}
                value={name}
                onChangeText={setName}
                maxLength={80}
                autoFocus
                autoCapitalize="words"
              />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <PlainButton
                  label={w.save}
                  filled
                  disabled={typed.length === 0 || typed === you.name || renaming.isPending}
                  onPress={() =>
                    renaming.mutate({ name: typed }, { onSuccess: () => setName(null), onError: onFailed })
                  }
                />
                <PlainButton label={w.cancel} onPress={() => setName(null)} />
              </View>
            </View>
          )}
          {name === null && portrait ? (
            <PhotoAction key={JSON.stringify([here?.box, you.person, place?.session])} profile={portrait} />
          ) : null}
        </View>
        <View
          style={{
            paddingTop: 14,
            paddingHorizontal: 16,
            paddingBottom: 2,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Label>{w.yourWays}</Label>
        </View>
        <View style={{ paddingTop: 2, paddingHorizontal: 16, paddingBottom: 6 }}>
          {you.ways.map((way, i) => (
            <WayRow
              key={way.way}
              way={way}
              first={i === 0}
              decide={decide}
              jobs={jobs}
              onJob={onJob}
              onRemove={onRemoveWay}
            />
          ))}
        </View>
      </RowCard>
    </Section>
  );
}

/**
 * A way in: its tile, its name (another person's: its kind), its kind and dates, what a Whombat does, the way in use now
 * marked THIS ONE. Under the words, for the owner a Whombat's What it may do, and Remove except on the way in use now.
 * A passkey lists the phones and browsers it signed in under it, each a way in of its own, indented.
 */
function WayRow({
  way,
  first,
  decide,
  jobs,
  onJob,
  onRemove,
}: {
  way: WayRowView;
  first: boolean;
  decide: boolean;
  jobs: Jobs;
  onJob: (way: string, jobs: WayRowView['jobs'], job: string, on: boolean) => void;
  onRemove?: (way: WayRowView) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.people;
  const [unfolded, setUnfolded] = useState(false);
  const mayChange = decide && way.jobs !== null;
  const mayRemove = way.removable && onRemove !== undefined;
  // While a change is on its way, its switches show what was asked.
  const asked = jobs.isPending && jobs.variables?.way === way.way ? (jobs.variables.jobs as string[]) : null;
  return (
    <View style={{ paddingVertical: 10, borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <WayTile kind={way.kind} />
        <RowWords
          title={way.title}
          meta={way.devicesLine ? `${way.meta} · ${way.devicesLine}` : way.meta}
          extra={way.jobsLine}
          beside={way.thisOne ? <ThisOneChip>{w.thisOne}</ThisOneChip> : null}
        />
      </View>
      {mayChange || mayRemove ? (
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 10, marginLeft: 44 }}>
          {mayChange ? (
            <PlainButton
              label={w.jobs}
              after={foldIcon(unfolded)}
              expanded={unfolded}
              onPress={() => setUnfolded((v) => !v)}
              accessibilityLabel={`${w.jobs}: ${way.title}`}
            />
          ) : null}
          {mayRemove ? (
            <PlainButton
              label={w.remove}
              onPress={() => onRemove?.(way)}
              accessibilityLabel={`${w.removeWay}: ${way.title}`}
            />
          ) : null}
        </View>
      ) : null}
      {mayChange && unfolded && way.jobs ? (
        <View
          accessibilityLabel={w.jobs}
          style={{
            marginTop: 10,
            marginLeft: 44,
            paddingVertical: 6,
            paddingHorizontal: 16,
            borderRadius: theme.radii.buttonLarge,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <View style={{ paddingTop: 8, paddingBottom: 2 }}>
            <Label>{w.jobs}</Label>
          </View>
          {way.jobs.map((job, i) => {
            const on = asked ? asked.includes(job.job) : job.on;
            return (
              <View
                key={job.job}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingVertical: 10,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                  <Text size={14} weight={600}>
                    {job.label}
                  </Text>
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {job.line}
                  </Text>
                </View>
                <Switch
                  value={on}
                  disabled={jobs.isPending}
                  onValueChange={(next) => onJob(way.way, way.jobs, job.job, next)}
                  accessibilityRole="switch"
                  accessibilityLabel={`${job.label}: ${way.title}`}
                  accessibilityHint={job.line}
                  {...switchColors(theme, on)}
                  style={{ minHeight: 44 }}
                />
              </View>
            );
          })}
        </View>
      ) : null}
      {way.devices.length > 0 ? (
        <View
          accessibilityLabel={`${words.passkey.devices}: ${way.title}`}
          style={{ marginTop: 6, marginLeft: 44 }}
        >
          <View style={{ paddingTop: 6 }}>
            <Label>{words.passkey.devices}</Label>
          </View>
          {way.devices.map((device, i) => (
            <WayRow
              key={device.way}
              way={device}
              first={i === 0}
              decide={decide}
              jobs={jobs}
              onJob={onJob}
              {...(onRemove && { onRemove })}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function PersonRow({
  person,
  first,
  presence,
  decide,
  jobs,
  onJob,
  onRole,
  onRemove,
  onRemoveWay,
}: {
  person: PersonView;
  first: boolean;
  /** Which device says they are home (2.60); the owner's own. */
  presence: ReactNode;
  decide: boolean;
  jobs: Jobs;
  onJob: (way: string, jobs: WayRowView['jobs'], job: string, on: boolean) => void;
  onRole: (role: 'admin' | 'member') => void;
  onRemove: () => void;
  onRemoveWay: (way: WayRowView) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.people;
  const [choosing, setChoosing] = useState(false);
  const roles = (['member', 'admin'] as const).map((r) => ({ value: r, label: words.roles[r] }));
  const roleLabel = `${w.role}, ${person.name}`;
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line }}>
      <View style={rowStyle(theme, true)}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
          <Face name={person.name} />
          <RowWords title={person.name} meta={person.line} />
        </View>
        {person.canChangeRole || person.canRemove ? (
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {person.canChangeRole && person.role !== 'owner' ? (
              <SelectField
                value={person.roleLabel}
                label={roleLabel}
                open={choosing}
                onPress={() => setChoosing((v) => !v)}
              />
            ) : null}
            {person.canRemove ? (
              <PlainButton
                label={w.remove}
                onPress={onRemove}
                accessibilityLabel={fillWords(w.removePerson, { name: person.name })}
              />
            ) : null}
          </View>
        ) : null}
        {choosing && person.role !== 'owner' ? (
          <Choices
            label={roleLabel}
            options={roles}
            value={person.role}
            onChange={(next) => {
              setChoosing(false);
              if (next !== person.role) onRole(next);
            }}
          />
        ) : null}
      </View>
      {/* Your own ways in are under You. */}
      {!person.isYou && person.ways && person.ways.length > 0 ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
          {person.ways.map((way, i) => (
            <WayRow
              key={way.way}
              way={way}
              first={i === 0}
              decide={decide}
              jobs={jobs}
              onJob={onJob}
              {...(person.canRemove ? { onRemove: onRemoveWay } : {})}
            />
          ))}
        </View>
      ) : null}
      {presence ? <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>{presence}</View> : null}
      <AccessOfPerson person={person.person} />
    </View>
  );
}

function JoinRow({
  join,
  first,
  busy,
  onApprove,
  onRefuse,
}: {
  join: JoinView;
  first: boolean;
  busy: boolean;
  onApprove: (role: 'admin' | 'member') => void;
  onRefuse: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  return (
    <View style={rowStyle(theme, first)}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Face name={join.name} />
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text size={15} weight={600}>
            {join.name}
          </Text>
          <Text size={13.5} lh={1.4} color={theme.colors.mut}>
            {join.line}
          </Text>
          <View
            accessible
            accessibilityLabel={join.code}
            style={{
              alignSelf: 'flex-start',
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              marginTop: 3,
              paddingVertical: 5,
              paddingHorizontal: 10,
              borderRadius: theme.radii.small,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <Text size={12} color={theme.colors.mut}>
              {join.codeLabel}
            </Text>
            <Text size={14} weight={500} mono tracking={0.08} selectable>
              {join.fingerprint}
            </Text>
          </View>
        </View>
      </View>
      <View style={{ flexDirection: 'row' }}>
        <PlainButton
          label={w.approveMember}
          filled
          disabled={busy}
          onPress={() => onApprove('member')}
          accessibilityLabel={`${w.approveMember}: ${join.name}`}
        />
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <PlainButton
          label={w.approveAdmin}
          disabled={busy}
          onPress={() => onApprove('admin')}
          accessibilityLabel={`${w.approveAdmin}: ${join.name}`}
        />
        <PlainButton
          label={w.refuse}
          disabled={busy}
          onPress={onRefuse}
          accessibilityLabel={`${w.refuse}: ${join.name}`}
        />
      </View>
    </View>
  );
}

function InviteRow({
  invite,
  first,
  onCancel,
}: {
  invite: InviteView;
  first: boolean;
  onCancel: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  return (
    <View style={rowStyle(theme, first)}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <WayTile icon={LinkIcon} />
        <RowWords title={invite.title} meta={invite.meta} />
      </View>
      <View style={{ flexDirection: 'row' }}>
        <PlainButton
          label={w.cancelInvite}
          onPress={onCancel}
          accessibilityLabel={`${w.cancelInvite}: ${invite.line}`}
        />
      </View>
    </View>
  );
}

function ConfirmSheet({
  ask,
  home,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  ask: Ask | null;
  home: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  const words =
    ask?.kind === 'leave'
      ? { title: fillWords(w.leaveTitle, { home }), line: w.leaveLine, go: w.leaveConfirm }
      : ask?.kind === 'removePerson'
        ? {
            title: fillWords(w.removePersonTitle, { name: ask.name }),
            line: fillWords(w.removePersonLine, { name: ask.name, home }),
            go: w.remove,
          }
        : ask?.kind === 'removeWay'
          ? {
              title: w.removeWayTitle,
              line: fillWords(ask.last ? w.removeWayLast : w.removeWayLine, { name: ask.name, home }),
              go: w.remove,
            }
          : null;
  return (
    <Sheet visible={words !== null} onClose={onClose} label={words?.title ?? ''} title={words?.title}>
      {words ? (
        <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Text size={15} lh={1.5} color={theme.colors.ink2}>
            {words.line}
          </Text>
          <ErrorLine text={error} />
          <Button label={words.go} size="lg" busy={busy} onPress={onConfirm} />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      ) : null}
    </Sheet>
  );
}

/**
 * Make an invite: For (everyone on the Home box, the owner as “… (you)”), To add (the two-part switch) and Lasts (1 to
 * 14 days, a week unless changed); then the link, shown once and whole, to copy or share.
 */
function InviteSheet({
  visible,
  here,
  people,
  make,
  onClose,
}: {
  visible: boolean;
  here: HomeBoxHere;
  people: NonNullable<ReturnType<typeof useHomePeople>['data']>;
  make: ReturnType<typeof useHomeInviteChanges>['make'];
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const w = homeBoxAppWords(rawLocale).people;
  const choices = inviteChoices(people.people, { locale: rawLocale, you: people.you });
  const [person, setPerson] = useState<string>(choices.defaultPerson ?? '');
  const [kind, setKind] = useState<'whombat' | 'app'>('app');
  const [days, setDays] = useState(choices.defaultDays);
  const [unfolded, setUnfolded] = useState<'for' | 'days' | null>(null);
  const [made, setMade] = useState<{ name: string; link: string; line: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const defaultPerson = choices.defaultPerson ?? '';
  useEffect(() => {
    if (!visible) return;
    setMade(null);
    setError(null);
    setUnfolded(null);
    setKind('app');
    setDays(choices.defaultDays);
    setPerson((cur) => cur || defaultPerson);
  }, [visible, choices.defaultDays, defaultPerson]);
  const title = made ? fillWords(w.madeTitle, { name: made.name }) : w.makeTitle;
  const personName = choices.people.find((p) => p.person === person)?.name ?? '';
  const daysLabel = choices.days.find((d) => d.days === days)?.label ?? '';
  const submit = () => {
    if (!person || make.isPending) return;
    setError(null);
    make.mutate(
      { person, kind, days },
      {
        onSuccess: (out) =>
          setMade({
            name: out.invite.personName,
            // With the Home box's own address, the invite works from anywhere (its Home box may add it itself).
            link: homeInviteLink(inviteWithHost(out.link, homeBoxOwnHost(here.entry))),
            line: fillWords(w.madeLine, {
              name: out.invite.personName,
              date: homeSince(out.invite.until, { locale: rawLocale }),
            }),
          }),
        onError: (e) => setError(homeAppErrorText(e, { locale: rawLocale })),
      },
    );
  };
  return (
    <Sheet visible={visible} onClose={onClose} label={title}>
      <SheetScrollView>
        <Text
          size={21}
          weight={700}
          tracking={-0.01}
          accessibilityRole="header"
          style={{ paddingHorizontal: 16, paddingBottom: 6 }}
        >
          {title}
        </Text>
        {made ? (
          <View style={{ gap: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
            <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
              {made.line}
            </Text>
            <View
              style={{
                paddingVertical: 10,
                paddingHorizontal: 12,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                borderRadius: theme.radii.button,
                backgroundColor: theme.colors.bg,
              }}
            >
              <Text size={13} mono lh={1.5} color={theme.colors.ink2} selectable>
                {made.link}
              </Text>
            </View>
            <Button
              label={w.copy}
              icon={Copy}
              size="lg"
              onPress={() => void copyToClipboard(made.link, w.copied, rawLocale)}
            />
            <Button
              label={t('homeBoxApp.share')}
              variant="secondary"
              size="lg"
              onPress={() => void Share.share({ message: made.link, url: made.link })}
            />
            <Button label={w.done} variant="quiet" onPress={onClose} />
          </View>
        ) : (
          <View style={{ gap: 16, paddingHorizontal: 16, paddingBottom: 12 }}>
            <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
              {fillWords(w.makeLead, { home: here.name })}
            </Text>
            <View style={{ gap: 6 }}>
              <FieldLabel>{w.makeFor}</FieldLabel>
              <View style={{ flexDirection: 'row' }}>
                <SelectField
                  value={personName}
                  label={w.makeFor}
                  open={unfolded === 'for'}
                  surface={theme.colors.bg}
                  onPress={() => setUnfolded((v) => (v === 'for' ? null : 'for'))}
                />
              </View>
              {unfolded === 'for' ? (
                <Choices
                  label={w.makeFor}
                  options={choices.people.map((p) => ({ value: p.person, label: p.name }))}
                  value={person}
                  onChange={(next) => {
                    setPerson(next);
                    setUnfolded(null);
                  }}
                />
              ) : null}
            </View>
            {choices.kinds.length > 1 ? (
              <View style={{ gap: 6 }}>
                <FieldLabel>{w.makeKind}</FieldLabel>
                <TwoPart
                  label={w.makeKind}
                  options={choices.kinds.map((k) => ({ value: k.kind, label: k.label }))}
                  value={kind}
                  onChange={setKind}
                />
              </View>
            ) : null}
            <View style={{ gap: 6 }}>
              <FieldLabel>{w.makeDays}</FieldLabel>
              <View style={{ flexDirection: 'row' }}>
                <SelectField
                  value={daysLabel}
                  label={w.makeDays}
                  open={unfolded === 'days'}
                  surface={theme.colors.bg}
                  onPress={() => setUnfolded((v) => (v === 'days' ? null : 'days'))}
                />
              </View>
              {unfolded === 'days' ? (
                <Choices
                  label={w.makeDays}
                  options={choices.days.map((d) => ({ value: d.days, label: d.label }))}
                  value={days}
                  onChange={(next) => {
                    setDays(next);
                    setUnfolded(null);
                  }}
                />
              ) : null}
            </View>
            <ErrorLine text={error} />
            <Button
              label={w.makeSubmit}
              size="lg"
              busy={make.isPending}
              disabled={!person}
              onPress={submit}
            />
            <Button label={w.cancel} variant="quiet" onPress={onClose} />
          </View>
        )}
      </SheetScrollView>
    </Sheet>
  );
}
