/**
 * Files → Finance on the phone (Whombat docs/decisions/finance.md, “Documents in Files”): the owner's Finance archive
 * inside Files, one level per screen — the businesses (“Waiting for a business” last), a business's years (newest
 * first, this year always), a year's folders (the four to add to always, Imported files when it holds some), then one
 * folder's documents, a page at a time. A document opens through the share sheet, as a conversation's file does; its ↗
 * opens it in Finance on the web. Add (a photo taken now, one from the gallery or a file) is on every level but
 * Imported files: in Other documents it is kept as it is and Finance asks nothing; anywhere else Finance reads it as an
 * invoice or receipt and files it itself. Nothing is renamed, moved or removed here: Finance never deletes an original.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQueryClient } from '@tanstack/react-query';
import { financeFilesCopy } from '@whombat/client/finance/files';
import { useFinanceArchive, useFinanceArchiveFolder, useFinanceUpload } from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceArchiveEntry, FinanceArchiveFolder } from '@whombat/core/contracts';
import { FINANCE_RECEIPTS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Sharing from 'expo-sharing';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Linking, RefreshControl, ScrollView, View } from 'react-native';
import { fromDocumentAsset, type PickedFile } from '../data/attachments';
import { useBurrow } from '../data/BurrowProvider';
import { useFileAccess } from '../data/fileAccess';
import {
  addToFinance,
  chosenFileHead,
  type FinanceAdd,
  financeAddFor,
  financeEntryPath,
  financeEntryRow,
  financeShelfView,
  prepareChosenFiles,
} from '../data/financeFiles';
import { prepareFinancePhoto, prepareFinancePhotos } from '../data/photoUpload';
import { useFilesSpace } from '../data/useFiles';
import { useI18n, useMobileT } from '../i18n';
import { expoFileApi } from '../managed/expoFiles';
import { fileChunkSource, resourceToCacheFile } from '../managed/files';
import { openHref } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { AddSheet, type AttachChoice, attachChoices } from '../ui/attachments';
import { BackBar, Screen } from '../ui/headers';
import { ExternalLink, FileIcon, FileText, ImageIcon, X } from '../ui/icons';
import { ListRow } from '../ui/ListRow';
import { Button, ErrorState, QuietText, SkeletonRows } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { FilesGroup, FilesTitle, FolderTile, IconTile } from './FilesParts';
import { useDecisionFeedback } from './feedback';

type Props = NativeStackScreenProps<RootStackParamList, 'FinanceFiles'>;

/** One file on its way into Finance: its name, how far it is, and the note once it is in or why it isn't. */
interface Adding {
  id: string;
  name: string;
  progress: number;
  state: 'going' | 'done' | 'failed';
  note: string;
}

let nextId = 0;

/** A file being added: name, the line under it, a bar while it goes; × cancels it or lets the note go. */
function AddingRow({ item, onDismiss }: { item: Adding; onDismiss: () => void }) {
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const going = item.state === 'going';
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingVertical: 8,
        paddingLeft: 16,
        paddingRight: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <View
        style={{ flex: 1, minWidth: 0, gap: 3 }}
        accessible
        accessibilityLabel={`${item.name}, ${item.note}`}
      >
        <Text size={14.5} weight={500} numberOfLines={1}>
          {item.name}
        </Text>
        <Text
          size={12.5}
          lh={1.4}
          color={
            item.state === 'failed'
              ? theme.colors.bad
              : item.state === 'done'
                ? theme.colors.ok
                : theme.colors.mut
          }
          accessibilityLiveRegion={going ? 'none' : 'polite'}
        >
          {item.note}
        </Text>
        {going ? (
          <View style={{ height: 3, borderRadius: 2, backgroundColor: theme.colors.sf2, overflow: 'hidden' }}>
            <View
              style={{
                height: 3,
                width: `${Math.round(item.progress * 100)}%`,
                backgroundColor: theme.colors.brand,
              }}
            />
          </View>
        ) : null}
      </View>
      <Touchable
        onPress={onDismiss}
        feedback="wash"
        ringRadius={22}
        accessibilityLabel={tMobile(going ? 'screens2.attach.cancel' : 'screens2.files.dismiss', {
          name: item.name,
        })}
        style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center' }}
      >
        <X size={18} color={theme.colors.ink2} strokeWidth={2} />
      </Touchable>
    </View>
  );
}

/** The row's part that a tap opens: the room the ↗ leaves. */
const GROWS = { flexGrow: 1, flexShrink: 1, minWidth: 0 } as const;

/** A document: a tap opens it through the share sheet; ↗ opens it in Finance. */
function DocumentRow({
  entry,
  busy,
  onOpen,
  onFinance,
}: {
  entry: FinanceArchiveEntry;
  busy: boolean;
  onOpen: () => void;
  onFinance: () => void;
}) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const theme = useTheme();
  const row = financeEntryRow(entry, rawLocale);
  const kind = row.picture ? ImageIcon : entry.document.mediaType === 'application/pdf' ? FileText : FileIcon;
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <Touchable
        onPress={onOpen}
        feedback="wash"
        accessibilityLabel={row.label}
        accessibilityHint={tMobile('screens.opens-the-share-sheet')}
        accessibilityState={{ busy }}
        style={{
          ...GROWS,
          minHeight: 44,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 12,
          paddingLeft: 16,
          paddingRight: 4,
        }}
      >
        <IconTile icon={kind} />
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <Text size={15.5} weight={600} numberOfLines={1} style={{ flexShrink: 1, flexGrow: 1 }}>
              {row.name}
            </Text>
            {busy ? (
              <ActivityIndicator size="small" color={theme.colors.mut} />
            ) : (
              <Text size={11.5} mono color={theme.colors.mut}>
                {row.size}
              </Text>
            )}
          </View>
          <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1}>
            {row.line}
          </Text>
        </View>
      </Touchable>
      <Touchable
        onPress={onFinance}
        feedback="wash"
        ringRadius={22}
        accessibilityRole="link"
        accessibilityLabel={tMobile('screens2.financeFiles.openInFinanceFor', { name: row.name })}
        style={{
          width: 44,
          height: 44,
          borderRadius: 22,
          marginRight: 6,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <ExternalLink size={18} color={theme.colors.ink2} strokeWidth={1.75} />
      </Touchable>
    </View>
  );
}

export function FinanceFilesScreen({ route, navigation }: Props) {
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const copy = financeFilesCopy(rawLocale);
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const feedback = useDecisionFeedback();
  const qc = useQueryClient();
  const { slug } = useBurrow();
  const access = useFileAccess();
  const on = useFilesSpace();
  const status = useFinanceStatus(slug);
  const shown = on && status.files;

  const params = route.params;
  const place = useMemo(
    () => ({ business: params?.business, year: params?.year, folder: params?.folder }),
    [params?.business, params?.year, params?.folder],
  );
  const tree = useFinanceArchive(shown ? { params: { burrow: slug } } : null);
  // This year is always a business's first year, where a first document goes.
  const thisYear = new Date().getFullYear();
  const view = useMemo(
    () => (tree.data ? financeShelfView(tree.data, place, thisYear, rawLocale) : null),
    [tree.data, place, thisYear, rawLocale],
  );
  const documents = useFinanceArchiveFolder(slug, view?.kind === 'documents' ? view.at : null);
  const entries = useMemo(() => documents.pages.flatMap((p) => p.documents), [documents.pages]);
  const refresh = () => invalidateFinance(qc);

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Files'));
  const open = (next: { business?: string; year?: number; folder?: FinanceArchiveFolder }, back: string) =>
    navigation.push('FinanceFiles', { ...next, back });

  /* Adding ------------------------------------------------------------------------------------- */
  const add: FinanceAdd | null = financeAddFor(place, rawLocale);
  // A box that knows receipts takes a photo added outside a folder, and anything in Receipts, as a receipt.
  const receipts = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  const finance = useFinanceUpload(slug);
  const [adding, setAdding] = useState<Adding[]>([]);
  const aborts = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const going = aborts.current;
    return () => {
      for (const controller of going.values()) controller.abort();
    };
  }, []);
  const change = (id: string, patch: Partial<Adding>) =>
    setAdding((list) => list.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  const addFiles = (files: readonly PickedFile[], photo = false) => {
    if (!add) return;
    for (const file of files) {
      const id = `add-${++nextId}`;
      const controller = new AbortController();
      aborts.current.set(id, controller);
      setAdding((list) => [
        ...list.filter((a) => a.state === 'going' || a.state === 'failed'),
        { id, name: file.name, progress: 0, state: 'going', note: tMobile('screens2.financeFiles.adding') },
      ]);
      // Read by offset from the picked file, one chunk at a time, as every other upload from the phone.
      const source = fileChunkSource(expoFileApi, file, rawLocale);
      const upload = (s: Parameters<typeof finance.upload>[0], o: Parameters<typeof finance.upload>[1]) =>
        finance.upload(s, { ...o, signal: controller.signal });
      addToFinance(upload, source, place, (p) => change(id, { progress: p.total ? p.sent / p.total : 0 }), {
        photo,
        receipts,
      })
        .then(() => change(id, { state: 'done', progress: 1, note: add.done }))
        .catch(() => {
          if (controller.signal.aborted) return;
          change(id, { state: 'failed', note: copy.addFailed(file.name) });
        })
        .finally(() => {
          source.close();
          aborts.current.delete(id);
        });
    }
  };
  const dismiss = (id: string) => {
    aborts.current.get(id)?.abort();
    aborts.current.delete(id);
    setAdding((list) => list.filter((a) => a.id !== id));
  };

  // A photo is always converted to JPEG first (scaled to 2048px when larger), so no EXIF leaves the phone; one that
  // can't be converted isn't sent, and its row says so.
  const addPhotos = (picked: { files: PickedFile[]; failed: string[] }) => {
    addFiles(picked.files, true);
    for (const name of picked.failed)
      setAdding((list) => [
        ...list,
        {
          id: `add-${++nextId}`,
          name,
          progress: 0,
          state: 'failed',
          note: tMobile('screens2.financeFiles.notConverted', { name }),
        },
      ]);
  };
  const takePhoto = async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        tMobile('screens.camera-is-off-for-whombat'),
        tMobile('screens.allow-the-camera-in-your-phones-settings-to'),
        permission.canAskAgain
          ? [{ text: 'OK' }]
          : [
              { text: tMobile('screens2.common.cancel'), style: 'cancel' },
              { text: tMobile('screens2.chat.openSettings'), onPress: () => void Linking.openSettings() },
            ],
      );
      return;
    }
    const result = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], exif: false, quality: 1 });
    if (result.canceled) return;
    addPhotos(await prepareFinancePhotos(result.assets, new Date(), rawLocale));
  };
  const pickPhotos = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      selectionLimit: 10,
      exif: false,
      quality: 1,
    });
    if (result.canceled) return;
    addPhotos(await prepareFinancePhotos(result.assets, new Date(), rawLocale));
  };
  const pickFiles = async () => {
    const result = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (result.canceled) return;
    // A photo chosen as a file is converted like the camera's, so its metadata stays on the phone too.
    const now = new Date();
    const picked = await prepareChosenFiles(
      result.assets,
      (file, index) =>
        prepareFinancePhoto(
          {
            uri: file.uri,
            fileName: file.name,
            mimeType: file.mimeType ?? null,
            fileSize: file.size ?? null,
          },
          index,
          now,
          rawLocale,
        ),
      fromDocumentAsset,
      // The bytes say what a file is: a photo named `scan.bin` is converted all the same.
      (file) => chosenFileHead(expoFileApi, file),
    );
    addFiles(picked.files);
    addPhotos({ files: picked.photos, failed: picked.failed });
  };
  const [choosing, setChoosing] = useState(false);
  const afterSheet = useAfterSheet();
  const choices = useMemo(
    () =>
      attachChoices(rawLocale).map((c) => ({
        id: c.kind,
        label: c.label,
        hint: c.hint,
        Icon: c.Icon,
        symbol: c.symbol,
      })),
    [rawLocale],
  );
  const choose = (id: string) => {
    setChoosing(false);
    const pickers: Record<AttachChoice, () => Promise<void>> = {
      camera: takePhoto,
      photos: pickPhotos,
      files: pickFiles,
    };
    const pick = pickers[id as AttachChoice];
    // The picker opens once the sheet is down: a screen can't show under a sheet still going away.
    if (pick) afterSheet.later(() => void pick().catch((error: unknown) => feedback.onError(error)));
  };

  /* Opening a document ------------------------------------------------------------------------- */
  const [opening, setOpening] = useState<string | null>(null);
  const openDocument = (entry: FinanceArchiveEntry) => {
    if (!access || opening) return;
    const { document } = entry;
    setOpening(document.id);
    // Streamed through the session into this Whombat's scoped cache (gone at sign-out), then the share sheet.
    resourceToCacheFile(
      expoFileApi,
      access.session,
      { kind: 'finance-document', burrow: slug, documentId: document.id },
      { scope: access.scope, name: document.name, locale: rawLocale },
    )
      .then((uri) => Sharing.shareAsync(uri, { mimeType: document.mediaType, dialogTitle: document.name }))
      .catch(() =>
        Alert.alert(
          tMobile('screens.couldnt-open-it'),
          tMobile('screens2.files.didntDownload', { name: document.name }),
        ),
      )
      .finally(() => setOpening(null));
  };

  // Whether Finance shows here is still being asked: wait for it rather than say the folder isn't here.
  const waiting = on && status.available && status.data === undefined && !status.error;
  const missing = !waiting && (!shown || view?.kind === 'missing');
  const title = view && view.kind !== 'missing' ? view.title : copy.title;
  const kicker = view && view.kind !== 'missing' ? view.kicker : null;
  const ready = !!view && !missing;

  return (
    <Screen>
      <BackBar label={params?.back ?? tMobile('managed.back')} onPress={goBack} />
      <ScrollView
        style={{ flex: 1 }}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 28 + bottomRoom }}
        refreshControl={
          <RefreshControl
            refreshing={tree.isRefetching}
            onRefresh={refresh}
            colors={[theme.colors.ink]}
            progressBackgroundColor={theme.colors.sf}
          />
        }
      >
        <FilesTitle kicker={kicker} title={title}>
          {!place.business ? (
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {copy.intro}
            </Text>
          ) : null}
          {ready && add ? (
            <View style={{ gap: 8, marginTop: 10 }}>
              <Button
                label={add.label}
                onPress={() => setChoosing(true)}
                accessibilityHint={tMobile('screens2.files.uploadsTo', { place: title })}
              />
              {add.hint ? (
                <Text size={13} lh={1.45} color={theme.colors.mut}>
                  {add.hint}
                </Text>
              ) : null}
            </View>
          ) : ready && !add ? (
            <Text size={13} lh={1.45} color={theme.colors.mut} style={{ marginTop: 8 }}>
              {copy.importsHint}
            </Text>
          ) : null}
        </FilesTitle>

        {adding.length > 0 ? (
          <FilesGroup>
            {adding.map((item) => (
              <AddingRow key={item.id} item={item} onDismiss={() => dismiss(item.id)} />
            ))}
          </FilesGroup>
        ) : null}

        {missing ? (
          <QuietText>{copy.notHere}</QuietText>
        ) : tree.error && !tree.data ? (
          <ErrorState text={copy.loadError} onRetry={refresh} />
        ) : !view ? (
          <SkeletonRows count={4} avatarSize={44} label={copy.loading} />
        ) : view.kind === 'rows' ? (
          view.rows.length === 0 ? (
            <QuietText>{copy.empty}</QuietText>
          ) : (
            <FilesGroup>
              {view.rows.map((row) => (
                <ListRow
                  key={row.key}
                  leading={<FolderTile />}
                  title={row.title}
                  meta={row.line}
                  trailing="›"
                  accessibilityLabel={row.label}
                  onPress={() => open(row.place, view.title)}
                />
              ))}
            </FilesGroup>
          )
        ) : view.kind === 'documents' ? (
          documents.error && !documents.loaded ? (
            <ErrorState text={copy.loadError} onRetry={refresh} />
          ) : !documents.loaded ? (
            <SkeletonRows count={5} avatarSize={44} label={copy.loading} />
          ) : entries.length === 0 ? (
            <QuietText>{copy.empty}</QuietText>
          ) : (
            <>
              <FilesGroup>
                {entries.map((entry) => (
                  <DocumentRow
                    key={entry.document.id}
                    entry={entry}
                    busy={opening === entry.document.id}
                    onOpen={() => openDocument(entry)}
                    onFinance={() => openHref(financeEntryPath(entry))}
                  />
                ))}
              </FilesGroup>
              {documents.hasMore ? (
                <View style={{ paddingHorizontal: 16 }}>
                  <Button
                    label={tMobile('screens2.financeFiles.showMore')}
                    variant="secondary"
                    busy={documents.busy}
                    onPress={documents.more}
                  />
                </View>
              ) : null}
            </>
          )
        ) : null}
      </ScrollView>

      <AddSheet
        visible={choosing}
        choices={choices}
        label={tMobile('screens2.financeFiles.addHow')}
        onClose={() => setChoosing(false)}
        onDismissed={afterSheet.onDismissed}
        onPick={choose}
      />
    </Screen>
  );
}
