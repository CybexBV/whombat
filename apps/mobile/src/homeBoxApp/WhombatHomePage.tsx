/**
 * Settings → This Whombat → Whombat Home on a Whombat that speaks Home API 2 (docs/decisions/home.md). Such a Whombat no
 * longer pairs one Home box for everyone: it links the Home boxes its owner is on, each for that person. Its owner sees
 * them here, each with how the link is, what the owner of the Home box allows it to do, Open, and Remove from this
 * Whombat (which says first that the person stays on the Home box), and the sealed backups it keeps of each. Add a
 * Whombat Home joins one. Only the Whombat's owner sees what it carries.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { homeBackupsView, homeSetupWords, homeSince } from '@whombat/client/home-box';
import { type WhombatHomeApi, whombatHomeApi, whombatSpeaksHomeV2 } from '@whombat/client/home-box/v2';
import {
  fillWords,
  homeAppErrorText,
  homeBoxAppWords,
  homeBoxName,
  jobsLine,
} from '@whombat/client/home-box-app';
import { useSessionProtocol } from '@whombat/client/react';
import { useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useBurrowName } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { Card, ErrorLine, IconTile } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Archive, House } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { useHomeDevice } from './device';
import type { LinkedHomeBox } from './here';
import { useOpenHomePages } from './over';

/** The query key of what a Whombat links, for this page and the switcher alike. */
const linksKey = (whombat: string) => ['homeBoxApp', 'boxes', whombat] as const;

export function WhombatHomeV2Page({
  api,
  whombat,
  whombatName,
  owner,
  onOpen,
  onAdd,
}: {
  /** The Whombat's own Home calls. */
  api: WhombatHomeApi;
  /** Its device, which keys what it links. */
  whombat: string;
  whombatName: string;
  owner: boolean;
  onOpen: (box: string) => void;
  onAdd: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).whombat;
  const qc = useQueryClient();
  const boxes = useQuery({
    queryKey: linksKey(whombat),
    queryFn: async () => (await api.call('boxes', {})).boxes,
    enabled: owner,
    retry: false,
  });
  const [unlinking, setUnlinking] = useState<LinkedHomeBox | null>(null);
  const unlink = useMutation({
    mutationFn: (box: string) => api.call('unlink', { box: box as never }),
    onSuccess: () => {
      setUnlinking(null);
      void qc.invalidateQueries({ queryKey: linksKey(whombat) });
    },
  });

  if (!owner)
    return (
      <Text size={14} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 6 }}>
        {fillWords(w.ownersOnly, { whombat: whombatName })}
      </Text>
    );

  return (
    <>
      <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ paddingHorizontal: 6, marginTop: -8 }}>
        {fillWords(w.lead, { whombat: whombatName })}
      </Text>
      {boxes.isError ? (
        <Card>
          <View style={{ padding: 16, gap: 12 }}>
            <ErrorLine text={w.loadError} />
            <Button label={w.retry} variant="secondary" onPress={() => void boxes.refetch()} />
          </View>
        </Card>
      ) : !boxes.data ? (
        <ActivityIndicator color={theme.colors.mut} />
      ) : boxes.data.length === 0 ? (
        <Card>
          <View style={{ padding: 16 }}>
            <Text size={14.5} lh={1.5}>
              {fillWords(w.none, { whombat: whombatName })}
            </Text>
          </View>
        </Card>
      ) : (
        boxes.data.map((linked) => (
          <LinkedCard
            key={linked.box}
            api={api}
            whombat={whombat}
            whombatName={whombatName}
            linked={linked}
            onOpen={() => onOpen(linked.box)}
            onUnlink={() => setUnlinking(linked)}
          />
        ))
      )}
      <Button label={w.add} size="lg" onPress={onAdd} />
      <UnlinkSheet
        linked={unlinking}
        whombatName={whombatName}
        busy={unlink.isPending}
        error={unlink.error ? homeAppErrorText(unlink.error, { locale: rawLocale }) : null}
        onConfirm={() => unlinking && unlink.mutate(unlinking.box)}
        onClose={() => {
          setUnlinking(null);
          unlink.reset();
        }}
      />
    </>
  );
}

function LinkedCard({
  api,
  whombat,
  whombatName,
  linked,
  onOpen,
  onUnlink,
}: {
  api: WhombatHomeApi;
  whombat: string;
  whombatName: string;
  linked: LinkedHomeBox;
  onOpen: () => void;
  onUnlink: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).whombat;
  const o = { locale: rawLocale };
  const name = homeBoxName({
    name: linked.state === 'linked' ? linked.name : null,
    fingerprint: linked.fingerprint,
  });
  const line =
    linked.state === 'linked'
      ? linked.link.state === 'connected'
        ? w.connected
        : fillWords(w.unreachable, { when: homeSince(linked.link.since, o) })
      : fillWords(w.waiting, { time: homeSince(linked.until, o) });
  const does = linked.state === 'linked' ? jobsLine(linked.jobs, rawLocale) : null;
  return (
    <Card>
      <View style={{ padding: 16, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <IconTile
            icon={House}
            tone={linked.state === 'linked' && linked.link.state === 'connected' ? 'ok' : 'mut'}
          />
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={15} weight={600} lh={1.35}>
              {name}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {line}
            </Text>
            {does ? (
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {fillWords(w.does, { jobs: does })}
              </Text>
            ) : null}
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {linked.state === 'linked' ? (
            <View style={{ flex: 1 }}>
              <Button label={w.open} onPress={onOpen} accessibilityLabel={`${w.open}: ${name}`} />
            </View>
          ) : null}
          <View style={{ flex: 1 }}>
            <Button
              label={fillWords(w.unlink, { whombat: whombatName })}
              variant="secondary"
              wrap
              onPress={onUnlink}
            />
          </View>
        </View>
      </View>
      <KeptBackups api={api} whombat={whombat} box={linked.box} />
    </Card>
  );
}

/** The sealed backups this Whombat keeps of one Home box, newest first, each with Delete (asked first). */
function KeptBackups({ api, whombat, box }: { api: WhombatHomeApi; whombat: string; box: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeSetupWords(rawLocale).backups;
  const qc = useQueryClient();
  const key = ['homeBoxApp', 'backups', whombat, box] as const;
  const backups = useQuery({
    queryKey: key,
    queryFn: () => api.call('backups', { box: box as never }),
    retry: false,
  });
  const [deleting, setDeleting] = useState<{ name: string; when: string } | null>(null);
  const remove = useMutation({
    mutationFn: (name: string) => api.call('backups.delete', { box: box as never, name }),
    onSuccess: () => {
      setDeleting(null);
      void qc.invalidateQueries({ queryKey: key });
    },
  });
  const view = backups.data ? homeBackupsView(backups.data as never, { locale: rawLocale }) : null;
  if (!view || view.rows.length === 0) return null;
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, padding: 16, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <IconTile icon={Archive} size={30} />
        <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
          {view.summary}
        </Text>
      </View>
      {view.rows.map((row) => {
        const text = fillWords(w.row, { when: row.when, size: row.size });
        return (
          <View key={row.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
            <Text size={13.5} style={{ flex: 1 }}>
              {row.newest ? `${text} · ${w.newest}` : text}
            </Text>
            <Button
              label={w.delete}
              variant="quiet"
              onPress={() => setDeleting({ name: row.name, when: row.when })}
              accessibilityLabel={fillWords(w.deleteLabel, { when: row.when })}
            />
          </View>
        );
      })}
      <Sheet
        visible={deleting !== null}
        onClose={() => setDeleting(null)}
        label={w.deleteTitle}
        title={w.deleteTitle}
      >
        <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
          <Text size={15} lh={1.5} color={theme.colors.ink2}>
            {fillWords(w.deleteText, { when: deleting?.when ?? '' })}
          </Text>
          <Button
            label={w.delete}
            size="lg"
            busy={remove.isPending}
            onPress={() => deleting && remove.mutate(deleting.name)}
          />
          <Button label={w.cancel} variant="quiet" onPress={() => setDeleting(null)} />
        </View>
      </Sheet>
    </View>
  );
}

function UnlinkSheet({
  linked,
  whombatName,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  linked: LinkedHomeBox | null;
  whombatName: string;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = homeBoxAppWords(rawLocale).whombat;
  const home = linked
    ? homeBoxName({ name: linked.state === 'linked' ? linked.name : null, fingerprint: linked.fingerprint })
    : '';
  const title = fillWords(w.unlinkTitle, { home, whombat: whombatName });
  return (
    <Sheet visible={linked !== null} onClose={onClose} label={title} title={title}>
      <View style={{ gap: 14, paddingHorizontal: 16, paddingBottom: 12 }}>
        <Text size={15} lh={1.5} color={theme.colors.ink2}>
          {fillWords(w.unlinkLine, { home, whombat: whombatName })}
        </Text>
        <ErrorLine text={error} />
        <Button label={w.unlinkConfirm} size="lg" busy={busy} onPress={onConfirm} />
        <Button label={w.cancel} variant="quiet" onPress={onClose} />
      </View>
    </Sheet>
  );
}

/**
 * Settings → Whombat Home on a Whombat at Home API 2: the Home boxes it links for its owner. Its own calls go over its
 * session; the demo's Whombat answers with the made-up Home box.
 */
export function SettingsWhombatHomeV2() {
  const managed = useManaged();
  const device = useHomeDevice();
  const owner = useIsOwner();
  const openPages = useOpenHomePages();
  const { rawLocale } = useI18n();
  const burrowName = useBurrowName();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const session = managed?.session ?? null;
  const api = useMemo(
    () =>
      session ? whombatHomeApi(session, () => locale.current) : demoWhombatHomeApi(device?.demo?.app ?? null),
    [session, device],
  );
  const whombat = managed?.applianceId ?? device?.demo?.whombat.device ?? 'here';
  const name = managed?.applianceName?.trim() || burrowName || device?.demo?.whombat.name || whombat;
  return (
    <WhombatHomeV2Page
      api={api}
      whombat={whombat}
      whombatName={name}
      owner={owner}
      // A Home box it links opens on its own pages, over this Whombat: it works on its own.
      onOpen={(box) => openPages({ screen: 'box', box })}
      onAdd={() => openPages({ screen: 'add' })}
    />
  );
}

/**
 * Whether Settings → Whombat Home is the Home API 2 page here: on a Whombat that speaks it. The demo world keeps its
 * made-up pairing page (and its `?homeBox=` worlds); its Home box at 2 is in the switcher.
 */
export function useWhombatHomeV2(): boolean {
  const protocol = useSessionProtocol();
  return useManaged() !== null && whombatSpeaksHomeV2(protocol);
}
