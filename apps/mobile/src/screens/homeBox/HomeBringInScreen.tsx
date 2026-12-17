/**
 * Bring in from Home Assistant on the phone (Whombat Home's design reference, import; docs/decisions/home.md), owners
 * only: where from (this Whombat's Home Assistant, a GitHub repository, or a zip of the configuration uploaded from the
 * phone), Read it, then what it would bring in before anything changes (the floors, rooms and devices by maker, what
 * needs a look, what is left out for now) and one Bring in N devices. Home Assistant is only read. A shared Home box
 * reads Home Assistant itself, so there it offers its own connection, and Home Assistant's folder through each of the
 * owner's Whombats that reaches it over SSH (HOM-275: the Whombat reads the folder, the phone hands the zip to the Home
 * box), and while it has no connection, the move from Home Assistant, which connects one. The words, the rules and the
 * calls are the shared `@whombat/client/home-box`'s; every refusal is said by `homeBoxErrorText`.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  formatHomeBytes,
  type HomeImportColumnView,
  type HomeImportDraft,
  type HomeImportKind,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeBoxWords,
  homeImportCheck,
  homeImportDoneText,
  homeImportDraft,
  homeImportPreviewView,
  homeSetupWords,
  homeZipChosen,
  type ImportFrom,
} from '@whombat/client/home-box';
import { useHomeBoxSettings, useHomeBringIn } from '@whombat/client/home-box/react';
import {
  type HomeFolderChoice,
  homeFolderProblemText,
  homeFolderStageText,
  homeMigrateWords,
} from '@whombat/client/home-box-app';
import { useHomeBringInFolder } from '@whombat/client/home-box-app/react';
import * as DocumentPicker from 'expo-document-picker';
import { useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { toasts } from '../../data/toast';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useMigrateWhombats } from '../../homeBoxApp/migrateParts';
import { useI18n } from '../../i18n';
import { expoFileApi } from '../../managed/expoFiles';
import { fileChunkSource } from '../../managed/files';
import { ErrorLine } from '../../managed/ui';
import { useHomeHere, useHomeMaySetUp } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { BackBar, Screen } from '../../ui/headers';
import { Eye, Info, Layers, X } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { useBottomRoom } from '../../ui/screenBottom';
import { HomeImportOperationsNote } from './operationReview';
import {
  HOME_SIDE,
  HomeCard,
  HomeCardHead,
  HomeNotPaired,
  HomeQuietLine,
  HomeReading,
  HomeSmallButton,
  HomeTitle,
  useHomeOptions,
} from './parts';

type Props = NativeStackScreenProps<RootStackParamList, 'HomeBringIn'>;

interface ChosenZip {
  name: string;
  size: number;
}

export function HomeBringInScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const o = useHomeOptions();
  const owner = useHomeMaySetUp();
  const here = useHomeHere();
  const scope = useHomeBoxScope();
  const shared = scope !== null;
  const box = here.box;
  const section = homeBoxWords(rawLocale).section;
  const w = homeSetupWords(rawLocale).bringIn;
  const settings = useHomeBoxSettings(here.api, box !== null && owner);
  const { slug } = useBurrowBase();
  const { upload, preview, commit } = useHomeBringIn(here.api, slug);
  // This Home Assistant is chosen at first when this Whombat has a connection to one; what the owner picks wins.
  const [picked, setPicked] = useState<HomeImportDraft | null>(null);
  const hasHa = settings.data ? settings.data.homeAssistant !== null : false;
  const draft = picked ?? homeImportDraft(hasHa);
  const [tried, setTried] = useState(false);
  const [zip, setZip] = useState<ChosenZip | null>(null);
  const [zipProblem, setZipProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const readFrom = useRef<ImportFrom | { kind: 'folder' } | null>(null);
  // Home Assistant's folder through one of the owner's Whombats (a shared Home box only): its choice's key when picked.
  const whombats = useMigrateWhombats();
  const folder = useHomeBringInFolder(
    scope?.app ?? null,
    whombats,
    settings.data?.homeAssistant?.url ?? null,
    {
      enabled: shared && owner && box !== null,
      locale: rawLocale,
    },
  );
  const [folderKey, setFolderKey] = useState<string | null>(null);
  // The folder read last: Read again reads it again, whatever the list says now.
  const [readChoice, setReadChoice] = useState<HomeFolderChoice | null>(null);
  const folderChoice = folderKey
    ? (folder.choices.find((c) => c.key === folderKey && c.ready) ?? null)
    : null;
  const shown = readFrom.current?.kind === 'folder' ? folder.read.data : preview.data;
  const reading = preview.isPending || folder.read.isPending;

  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Home'));
  const change = (next: Partial<HomeImportDraft>) => {
    setPicked({ ...draft, ...next });
    setFolderKey(null);
    setProblem(null);
  };
  const check = homeImportCheck(draft, o);

  const chooseZip = async () => {
    setZipProblem(null);
    setProblem(null);
    const result = await DocumentPicker.getDocumentAsync({
      type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
      copyToCacheDirectory: true,
      multiple: false,
    });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return;
    if (!homeZipChosen(asset.name)) {
      setZipProblem(w.badZip);
      return;
    }
    const file = {
      uri: asset.uri,
      name: asset.name,
      type: asset.mimeType ?? 'application/zip',
      size: asset.size ?? 0,
    };
    setZip({ name: file.name, size: file.size });
    change({ upload: null });
    const source = fileChunkSource(expoFileApi, file, rawLocale);
    setSent(0);
    upload.mutate(
      { source, options: { onProgress: (p) => setSent(p.total > 0 ? p.sent / p.total : 0) } },
      {
        onSuccess: ({ upload: id }) => setPicked((d) => ({ ...(d ?? draft), kind: 'upload', upload: id })),
        onError: (error) => setZipProblem(homeBoxErrorText(error, { locale: rawLocale })),
        onSettled: () => {
          source.close();
          setSent(null);
        },
      },
    );
  };

  const readFolder = (choice: HomeFolderChoice) => {
    readFrom.current = { kind: 'folder' };
    setReadChoice(choice);
    folder.read.mutate(choice, {
      onError: (error) => setProblem(homeFolderProblemText(error, choice, rawLocale)),
    });
  };

  const read = () => {
    setTried(true);
    setProblem(null);
    if (reading) return;
    if (folderChoice) {
      readFolder(folderChoice);
      return;
    }
    if (!check.from) return;
    readFrom.current = check.from;
    preview.mutate(check.from, {
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: rawLocale })),
    });
  };

  /** What a Read button says while it reads: where a folder's read is, or Reading. */
  const readingText =
    folder.stage && readChoice
      ? homeFolderStageText(folder.stage, readChoice.whombat, rawLocale)
      : reading
        ? w.reading
        : null;

  /** Reads where the preview came from again: the same folder, or what is picked. */
  const readAgain = () => {
    if (readFrom.current?.kind === 'folder' && readChoice) {
      setProblem(null);
      if (!reading) readFolder(readChoice);
    } else read();
  };

  const bring = () => {
    const p = shown;
    if (!p || commit.isPending) return;
    setProblem(null);
    commit.mutate(p.preview, {
      onSuccess: (done) => {
        toasts.show(homeImportDoneText(done, o));
        goBack();
      },
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: rawLocale })),
    });
  };

  const view =
    shown && readFrom.current
      ? homeImportPreviewView(shown, readFrom.current, { ...o, switching: box?.mode === 'switching' })
      : null;
  const expired = commit.isError && homeBoxErrorCode(commit.error) === 'expired';

  return (
    <Screen>
      <BackBar
        label={route.params?.back ?? section.backToHome}
        onPress={goBack}
        right={<PlacesButton current="home" here={w.title} />}
      />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: 28 + bottomRoom,
          gap: 14,
        }}
      >
        {!box ? (
          here.status.isLoading || here.status.isError ? (
            <HomeReading failed={here.status.isError} onRetry={() => void here.status.refetch()} />
          ) : (
            <HomeNotPaired />
          )
        ) : (
          <>
            <View style={{ gap: 6 }}>
              <HomeTitle title={w.title} small />
              <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
                {w.lead}
              </Text>
            </View>
            {!owner ? (
              <Text size={14.5} lh={1.5} color={theme.colors.mut}>
                {w.ownersOnly}
              </Text>
            ) : view && shown ? (
              <>
                <HomeCard>
                  <HomeCardHead icon={Layers} title={view.title} sub={view.sub} />
                  {view.columns.map((column) => (
                    <PreviewColumn key={column.key} column={column} />
                  ))}
                </HomeCard>
                {view.needsLook.length ? (
                  <HomeCard>
                    <HomeCardHead icon={Info} title={w.needsLook} />
                    {view.needsLook.map((row) => (
                      <PreviewRow key={row.title} title={row.title} line={row.line} />
                    ))}
                  </HomeCard>
                ) : null}
                {view.leftOut.length ? (
                  <HomeCard>
                    <HomeCardHead icon={X} title={w.leftOut} sub={w.leftOutLine} />
                    {view.leftOut.map((row) => (
                      <PreviewRow key={row.title} title={row.title} line={row.line} />
                    ))}
                  </HomeCard>
                ) : null}
                <HomeImportOperationsNote answer={shown} locale={rawLocale} />
                <HomeCard>
                  <View style={{ padding: 16, gap: 10 }}>
                    <ErrorLine text={problem} />
                    {expired ? (
                      <Button
                        label={readingText ?? w.readAgain}
                        busy={reading}
                        onPress={() => {
                          commit.reset();
                          readAgain();
                        }}
                      />
                    ) : (
                      <Button
                        label={commit.isPending ? w.bringing : (view.submit ?? view.nothingNew)}
                        size="lg"
                        busy={commit.isPending}
                        disabled={view.submit === null}
                        onPress={bring}
                      />
                    )}
                    <Button
                      label={w.cancel}
                      variant="secondary"
                      onPress={() => {
                        preview.reset();
                        folder.stop();
                        commit.reset();
                        setProblem(null);
                      }}
                    />
                    <Text size={13} lh={1.45} color={theme.colors.mut}>
                      {view.afterNote}
                    </Text>
                    <Text size={13} lh={1.45} color={theme.colors.mut}>
                      {view.until}
                    </Text>
                  </View>
                </HomeCard>
              </>
            ) : (
              <>
                <View style={{ gap: 8 }}>
                  <Text size={13} weight={500} color={theme.colors.ink2}>
                    {w.from}
                  </Text>
                  <RadioCards<HomeImportKind | 'none' | `folder ${string}`>
                    label={w.from}
                    disabled={reading}
                    value={folderChoice ? `folder ${folderChoice.key}` : (draft.kind ?? 'none')}
                    onChange={(kind) => {
                      if (kind.startsWith('folder ')) {
                        setFolderKey(kind.slice('folder '.length));
                        setProblem(null);
                      } else if (kind !== 'none') change({ kind: kind as HomeImportKind });
                    }}
                    options={[
                      {
                        value: 'home_assistant',
                        title: w.fromHa,
                        line: shared
                          ? hasHa
                            ? w.fromHaBoxLine
                            : w.fromHaBoxNone
                          : hasHa
                            ? w.fromHaLine
                            : w.fromHaNone,
                        disabled: !hasHa,
                      },
                      // A shared Home box reads Home Assistant itself, or its folder through one of the owner's Whombats;
                      // a file or a repository would come through a Whombat too.
                      ...(shared
                        ? folder.choices.map((c) => ({
                            value: `folder ${c.key}` as const,
                            title: c.title,
                            line: c.line,
                            disabled: !c.ready,
                          }))
                        : [
                            { value: 'github' as const, title: w.fromGithub, line: w.fromGithubLine },
                            { value: 'upload' as const, title: w.fromUpload, line: w.fromUploadLine },
                          ]),
                    ]}
                  />
                </View>
                {scope && settings.data && !hasHa ? (
                  <Button
                    label={homeMigrateWords(rawLocale).kick}
                    variant="secondary"
                    onPress={() => navigation.navigate('HomeBoxMigrate', { box: scope.box, back: w.title })}
                  />
                ) : null}
                {draft.kind === 'github' ? (
                  <>
                    <FormField
                      label={w.repo}
                      value={draft.repo}
                      onChangeText={(repo) => change({ repo })}
                      placeholder={w.repoPlaceholder}
                      error={tried ? check.problems.repo : null}
                      mono
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="url"
                    />
                    <FormField
                      label={w.branch}
                      value={draft.ref}
                      onChangeText={(ref) => change({ ref })}
                      placeholder={w.branchPlaceholder}
                      hint={w.branchLine}
                      error={tried ? check.problems.ref : null}
                      mono
                      autoCapitalize="none"
                      autoCorrect={false}
                      returnKeyType="go"
                      onSubmitEditing={read}
                    />
                  </>
                ) : null}
                {draft.kind === 'upload' ? (
                  <View style={{ gap: 8 }}>
                    {zip ? (
                      <Text size={13.5} accessibilityLiveRegion="polite" color={theme.colors.ink2}>
                        <Text size={13} mono color={theme.colors.ink2}>
                          {w.zipChosen
                            .replace('{name}', zip.name)
                            .replace('{size}', formatHomeBytes(zip.size, rawLocale))}
                        </Text>
                        {sent !== null ? ` · ${w.uploading} ${Math.round(sent * 100)} %` : ''}
                      </Text>
                    ) : null}
                    <View style={{ alignSelf: 'flex-start' }}>
                      <HomeSmallButton
                        label={zip ? w.chooseOther : w.chooseZip}
                        disabled={upload.isPending}
                        onPress={() => void chooseZip()}
                      />
                    </View>
                    <ErrorLine text={zipProblem} />
                  </View>
                ) : null}
                <HomeQuietLine icon={Eye} text={w.onlyReads} />
                <ErrorLine text={problem} />
                <Button
                  label={readingText ?? w.read}
                  size="lg"
                  busy={reading}
                  disabled={folderChoice ? false : !check.from || upload.isPending}
                  onPress={read}
                />
              </>
            )}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** A maker's column of the preview, stacked: its name in small mono capitals, how many, what kinds, KNX's interface. */
function PreviewColumn({ column }: { column: HomeImportColumnView }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={[column.label, column.count, ...column.lines, column.note]
        .filter(Boolean)
        .join(', ')}
      style={{
        paddingHorizontal: 16,
        paddingVertical: 12,
        gap: 2,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={10.5} weight={500} mono uppercase tracking={0.06} color={theme.colors.mut}>
        {column.label}
      </Text>
      <Text size={19} weight={500} mono tracking={-0.02} style={{ marginBottom: 2 }}>
        {column.count}
      </Text>
      {column.lines.map((line) => (
        <Text key={line} size={13} lh={1.45} color={theme.colors.ink2}>
          {line}
        </Text>
      ))}
      {column.note ? (
        <Text size={12} mono lh={1.45} color={theme.colors.mut}>
          {column.note}
        </Text>
      ) : null}
    </View>
  );
}

/** A row of Needs a look or Left out for now: what, and a small line. */
function PreviewRow({ title, line }: { title: string; line: string | null }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={[title, line].filter(Boolean).join(', ')}
      style={{
        paddingHorizontal: 16,
        paddingVertical: 11,
        gap: 2,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <Text size={14.5} weight={600}>
        {title}
      </Text>
      {line ? (
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {line}
        </Text>
      ) : null}
    </View>
  );
}
