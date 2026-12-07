/**
 * Opens one of Finance's originals on the phone (docs/decisions/finance.md, “Documents in Files”): streamed through the
 * session into this Whombat's scoped cache (gone at sign-out), then the share sheet, as a conversation's file opens.
 * Files' Finance folder and a Finance question in Chat open a document the same way.
 */
import * as Sharing from 'expo-sharing';
import { useState } from 'react';
import { Alert } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import { useFileAccess } from '../../data/fileAccess';
import { useI18n, useMobileT } from '../../i18n';
import { expoFileApi } from '../../managed/expoFiles';
import { resourceToCacheFile } from '../../managed/files';

/** The file a document came as: its id in Finance's archive, its name and its type. */
export interface FinanceOriginal {
  id: string;
  name: string;
  mediaType: string;
}

/** `open` a document; `opening` is the one on its way, one at a time. The demo world has no files to open. */
export function useOpenFinanceDocument() {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const access = useFileAccess();
  const [opening, setOpening] = useState<string | null>(null);
  const open = (document: FinanceOriginal) => {
    if (!access || opening) return;
    setOpening(document.id);
    resourceToCacheFile(
      expoFileApi,
      access.session,
      { kind: 'finance-document', burrow: slug, documentId: document.id },
      { scope: access.scope, name: document.name, locale: rawLocale },
    )
      .then((uri) => Sharing.shareAsync(uri, { mimeType: document.mediaType, dialogTitle: document.name }))
      .catch(() =>
        Alert.alert(t('screens.couldnt-open-it'), t('screens2.files.didntDownload', { name: document.name })),
      )
      .finally(() => setOpening(null));
  };
  return { opening, open };
}
