/**
 * People on a Home box, on the phone (docs/decisions/home.md): who may come into the home and how. You first (your name,
 * your ways in, Leave unless you're the owner), then everyone on it (the owner sees how each gets in, by kind and date,
 * and may make someone admin or member, remove a way in or a person, never the owner), the joins waiting for the
 * owner's yes (with the code the joiner reads out) and the owner's invites (make one for a person and a kind, for 1 to
 * 14 days, shown once to share; cancel one). What the person sees follows their role on the Home box. Words are the
 * shared `homeBoxAppWords`; every change goes into the person's own sealed session.
 */
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeInviteLink,
  type InviteView,
  inviteChoices,
  invitesView,
  type JoinView,
  joinsView,
  type PersonView,
  peopleView,
  type WayRowView,
  youView,
} from '@whombat/client/home-box-app';
import {
  useHomeInviteChanges,
  useHomeInvites,
  useHomeJoins,
  useHomeMe,
  useHomeMeChanges,
  useHomePeople,
  useHomePeopleChanges,
} from '@whombat/client/home-box-app/react';
import { useEffect, useMemo, useState } from 'react';
import { Share, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Card, ErrorLine, Field, Note } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { SettingsPage } from '../settings/SettingsPages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { copyToClipboard } from '../ui/clipboard';
import { Button, SectionLabel } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Sheet } from '../ui/sheet';
import { HomeConnectionLine } from './ConnectionLine';
import { type HomeBoxHere, useHomeBoxScope } from './here';

type Ask =
  | { kind: 'leave' }
  | { kind: 'removePerson'; person: string; name: string }
  /** `person` null: one of your own ways in. */
  | { kind: 'removeWay'; person: string | null; way: string; name: string; last: boolean };

/** People, inside a Home box's scope. */
export function HomeBoxPeoplePage({ back }: { back?: string }) {
  const here = useHomeBoxScope();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  if (!here) return null;
  return (
    <SettingsPage title={w.title} back={back ?? here.name}>
      <People here={here} />
    </SettingsPage>
  );
}

function People({ here }: { here: HomeBoxHere }) {
  const theme = useTheme();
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
        <Card>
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
        </Card>
      </>
    );

  return (
    <>
      <Text size={14} lh={1.45} color={theme.colors.ink2} style={{ paddingHorizontal: 6, marginTop: -8 }}>
        {fillWords(w.lead, { home })}
      </Text>
      <HomeConnectionLine here={here} />
      <ErrorLine text={error} />

      {you ? (
        <YouCard
          you={you}
          home={home}
          renaming={mine.rename}
          onRemoveWay={(way) =>
            setAsk({
              kind: 'removeWay',
              person: null,
              way: way.way,
              name: you.name,
              last: you.ways.length === 1,
            })
          }
          onLeave={() => setAsk({ kind: 'leave' })}
          onFailed={failed}
        />
      ) : null}

      {everyone.length > 0 ? (
        <View style={{ gap: 6 }}>
          <SectionLabel>{fillWords(w.everyone, { home }).toUpperCase()}</SectionLabel>
          <Card>
            {everyone.map((p, i) => (
              <PersonRow
                key={p.person}
                person={p}
                first={i === 0}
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
                    last: (p.ways?.length ?? 0) === 1,
                  })
                }
              />
            ))}
          </Card>
          {decide ? null : <Note text={w.othersHidden} />}
        </View>
      ) : null}

      {waiting.length > 0 ? (
        <View style={{ gap: 6 }}>
          <SectionLabel>{w.waiting.toUpperCase()}</SectionLabel>
          <Note text={w.checkCode} />
          <Card>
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
          </Card>
        </View>
      ) : null}

      {decide ? (
        <View style={{ gap: 6 }}>
          <SectionLabel>{w.invites.toUpperCase()}</SectionLabel>
          <Note text={fillWords(w.invitesLead, { home })} />
          <Card>
            {open.length === 0 ? (
              <View style={{ padding: 16 }}>
                <Text size={14} color={theme.colors.mut}>
                  {w.noInvites}
                </Text>
              </View>
            ) : (
              open.map((inv, i) => (
                <InviteRow
                  key={inv.invite}
                  invite={inv}
                  first={i === 0}
                  onCancel={() => {
                    setError(null);
                    inviting.cancel.mutate({ invite: inv.invite }, { onError: failed });
                  }}
                />
              ))
            )}
          </Card>
          <Button label={w.make} variant="secondary" onPress={() => setMaking(true)} />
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
          people={people.data.people}
          make={inviting.make}
          onClose={() => setMaking(false)}
        />
      ) : null}
    </>
  );
}

function YouCard({
  you,
  home,
  renaming,
  onRemoveWay,
  onLeave,
  onFailed,
}: {
  you: ReturnType<typeof youView>;
  home: string;
  renaming: ReturnType<typeof useHomeMeChanges>['rename'];
  onRemoveWay: (way: WayRowView) => void;
  onLeave: () => void;
  onFailed: (e: unknown) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  const [name, setName] = useState<string | null>(null);
  const typed = name?.trim() ?? '';
  return (
    <View style={{ gap: 6 }}>
      <SectionLabel>{w.you.toUpperCase()}</SectionLabel>
      <Card>
        <View style={{ padding: 16, gap: 10 }}>
          {name === null ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={16} weight={600}>
                  {you.name}
                </Text>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {`${you.roleLabel} · ${you.roleLine}`}
                </Text>
              </View>
              <Button label={w.rename} variant="secondary" onPress={() => setName(you.name)} />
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
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <Button
                    label={w.save}
                    disabled={typed.length === 0 || typed === you.name}
                    busy={renaming.isPending}
                    onPress={() =>
                      renaming.mutate({ name: typed }, { onSuccess: () => setName(null), onError: onFailed })
                    }
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Button label={w.cancel} variant="secondary" onPress={() => setName(null)} />
                </View>
              </View>
            </View>
          )}
        </View>
        <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
          <Text size={12} mono color={theme.colors.mut}>
            {w.yourWays.toUpperCase()}
          </Text>
        </View>
        {you.ways.map((way) => (
          <WayRow key={way.way} way={way} onRemove={() => onRemoveWay(way)} />
        ))}
        {you.canLeave ? (
          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            <Button label={w.leave} variant="secondary" onPress={onLeave} />
          </View>
        ) : null}
      </Card>
    </View>
  );
}

/** A way in: its kind (and its name, for your own), since when and when last seen, a Whombat's jobs, Remove. */
function WayRow({ way, onRemove }: { way: WayRowView; onRemove?: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).people;
  const title = way.name ? `${way.name} · ${way.kindLabel}` : way.kindLabel;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 2 }}>
        <Text size={14.5} weight={500}>
          {title}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {way.line}
        </Text>
        {way.jobsLine ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {way.jobsLine}
          </Text>
        ) : null}
      </View>
      {way.thisOne ? (
        <Text size={12.5} weight={600} color={theme.colors.ink2}>
          {w.thisOne}
        </Text>
      ) : way.removable && onRemove ? (
        <Button
          label={w.remove}
          variant="quiet"
          onPress={onRemove}
          accessibilityLabel={`${w.removeWay}: ${title}`}
        />
      ) : null}
    </View>
  );
}

function PersonRow({
  person,
  first,
  onRole,
  onRemove,
  onRemoveWay,
}: {
  person: PersonView;
  first: boolean;
  onRole: (role: 'admin' | 'member') => void;
  onRemove: () => void;
  onRemoveWay: (way: WayRowView) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale);
  const w = words.people;
  const otherRole = person.otherRole;
  return (
    <View style={{ borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.line }}>
      <View style={{ paddingVertical: 12, paddingHorizontal: 16, gap: 10 }}>
        <View style={{ gap: 2 }}>
          <Text size={15} weight={600}>
            {person.isYou ? `${person.name} · ${w.you}` : person.name}
          </Text>
          <Text size={13} color={theme.colors.mut}>
            {person.roleLabel}
          </Text>
        </View>
        {person.canChangeRole || person.canRemove ? (
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {person.canChangeRole && otherRole ? (
              <View style={{ flex: 1 }}>
                <Button
                  label={otherRole === 'admin' ? w.makeAdmin : w.makeMember}
                  variant="secondary"
                  onPress={() => onRole(otherRole)}
                  accessibilityLabel={`${otherRole === 'admin' ? w.makeAdmin : w.makeMember}: ${person.name}`}
                />
              </View>
            ) : null}
            {person.canRemove ? (
              <View style={{ flex: 1 }}>
                <Button
                  label={w.remove}
                  variant="secondary"
                  onPress={onRemove}
                  accessibilityLabel={fillWords(w.removePerson, { name: person.name })}
                />
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {person.ways?.map((way) => (
        <WayRow
          key={way.way}
          way={way}
          {...(person.canRemove || person.isYou ? { onRemove: () => onRemoveWay(way) } : {})}
        />
      ))}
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
    <View
      style={{
        padding: 16,
        gap: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text size={15} weight={600}>
          {join.name}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {join.brings ? `${join.line} · ${join.brings}` : join.line}
        </Text>
        <Text size={14} mono weight={600} style={{ marginTop: 4 }}>
          {join.code}
        </Text>
      </View>
      <Button
        label={w.approveMember}
        disabled={busy}
        onPress={() => onApprove('member')}
        accessibilityLabel={`${w.approveMember}: ${join.name}`}
      />
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Button
            label={w.approveAdmin}
            variant="secondary"
            disabled={busy}
            onPress={() => onApprove('admin')}
            accessibilityLabel={`${w.approveAdmin}: ${join.name}`}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            label={w.refuse}
            variant="secondary"
            disabled={busy}
            onPress={onRefuse}
            accessibilityLabel={`${w.refuse}: ${join.name}`}
          />
        </View>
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
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14} lh={1.4} style={{ flex: 1 }}>
        {invite.line}
      </Text>
      <Button
        label={w.cancelInvite}
        variant="quiet"
        onPress={onCancel}
        accessibilityLabel={`${w.cancelInvite}: ${invite.line}`}
      />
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

/** Make an invite: for whom, to add what, for how long; then the link, shown once, to share or copy. */
function InviteSheet({
  visible,
  here,
  people,
  make,
  onClose,
}: {
  visible: boolean;
  here: HomeBoxHere;
  people: Parameters<typeof inviteChoices>[0];
  make: ReturnType<typeof useHomeInviteChanges>['make'];
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const w = homeBoxAppWords(rawLocale).people;
  const choices = inviteChoices(people, { locale: rawLocale });
  const [person, setPerson] = useState<string>(choices.people[0]?.person ?? '');
  const [kind, setKind] = useState<'whombat' | 'app'>('app');
  const [days, setDays] = useState(choices.defaultDays);
  const [made, setMade] = useState<{ name: string; link: string; line: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!visible) return;
    setMade(null);
    setError(null);
    setKind('app');
    setDays(choices.defaultDays);
  }, [visible, choices.defaultDays]);
  const title = made ? fillWords(w.madeTitle, { name: made.name }) : w.makeTitle;
  const submit = () => {
    if (!person || make.isPending) return;
    setError(null);
    make.mutate(
      { person, kind, days },
      {
        onSuccess: (out) =>
          setMade({
            name: out.invite.personName,
            link: homeInviteLink(out.link),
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
    <Sheet visible={visible} onClose={onClose} label={title} title={title}>
      {made ? (
        <View style={{ gap: 12, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {made.line}
          </Text>
          <Text size={13} mono lh={1.45} selectable>
            {made.link}
          </Text>
          <Button
            label={t('homeBoxApp.share')}
            size="lg"
            onPress={() => void Share.share({ message: made.link, url: made.link })}
          />
          <Button
            label={w.copy}
            variant="secondary"
            size="lg"
            onPress={() => void copyToClipboard(made.link, w.copied, rawLocale)}
          />
          <Button label={w.done} variant="quiet" onPress={onClose} />
        </View>
      ) : (
        <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Text size={14} lh={1.45} color={theme.colors.ink2}>
            {fillWords(w.invitesLead, { home: here.name })}
          </Text>
          <RadioCards
            label={w.makeFor}
            options={choices.people.map((p) => ({ value: p.person, title: p.name }))}
            value={person}
            onChange={setPerson}
          />
          <RadioCards
            label={w.makeKind}
            options={choices.kinds.map((k) => ({ value: k.kind, title: k.label }))}
            value={kind}
            onChange={setKind}
          />
          <RadioCards
            label={w.makeDays}
            options={choices.days.map((d) => ({ value: d.days, title: d.label }))}
            value={days}
            onChange={setDays}
          />
          <ErrorLine text={error} />
          <Button label={w.makeSubmit} size="lg" busy={make.isPending} disabled={!person} onPress={submit} />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      )}
    </Sheet>
  );
}
