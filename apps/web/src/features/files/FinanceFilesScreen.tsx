/**
 * Finance's documents in Files (`/files/finance/<business|staging>/<year>/<folder>`; Whombat finance.md, “Documents in
 * Files”): Files only shows the archive, which stays Finance's. “Files / Finance / Holding / 2026 / Purchase invoices”
 * with each step a link; the top lists the businesses (staging, “Waiting for a business”, last), a business its years
 * newest first, a year its folders that hold documents, a folder its documents a page at a time. A document row: kind
 * icon, name (opens a PDF or a photo in Finance's original viewer, downloads the rest), who it is from or to with its
 * number and day, size, day and its menu — Open, Download, Open in Finance. Upload and drag and drop add documents
 * everywhere except Imported files (those come through Finance → Import): in Other documents they are kept as they are,
 * anywhere else Finance reads them and files them itself. Nothing is renamed, moved or removed here: Finance never
 * deletes an original.
 */
import {
  type FilesUpload,
  type FilesUploadAction,
  filesCopy,
  filesUploadsReducer,
  tooLargeText,
} from '@whombat/client';
import { financeDossierHref, financeTabPath } from '@whombat/client/finance';
import {
  type FinanceShelfPlace,
  financeDocumentsCount,
  financeFilesCopy,
  financeFilesPath,
  financeFolderName,
  parseFinanceFilesPath,
  shelfBusiness,
  shelfBusinessKey,
  shelfBusinessName,
  shelfEntryLine,
  shelfFolders,
  shelfUploadBusiness,
  shelfUploadPurpose,
  shelfYears,
} from '@whombat/client/finance/files';
import { financeFileSource, financePhotoType } from '@whombat/client/finance/photo';
import {
  useFinanceArchive,
  useFinanceArchiveFolder,
  useFinanceOriginal,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useMyRole, useSessionProtocol } from '@whombat/client/react';
import {
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceArchiveEntry,
  type FinanceArchiveTree,
  formatFileSize,
  formatRecent,
} from '@whombat/core';
import { FINANCE_RECEIPTS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import {
  FileCode,
  File as FileIcon,
  FileImage,
  FileSpreadsheet,
  FileText,
  type LucideIcon,
} from 'lucide-react';
import {
  type DragEvent,
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { LoadErrorNote } from '../../app/runtime';
import { type ContextMenuItem, useRowMenu } from '../../app/shell/ContextMenu';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { EmptyNote, SkeletonRows } from '../../components/ListState';
import { Modal, ModalClose, ModalTitle } from '../../components/Modal';
import { SectionLabel } from '../../components/SectionLabel';
import { useToast } from '../../components/Toast';
import { liveT, liveTranslator } from '../../i18n/live';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { saveBlob } from '../../lib/saveBlob';
import { day as formatDay } from '../finance/format';
import { useNow } from '../messaging/useRoom';
import { useBurrowViewer } from '../runs/useBurrowViewer';
import { AppLink } from './AppLink';
import styles from './Files.module.css';
import { UploadChips } from './FilesSpaceScreen';

// Finance's original viewer (pdf.js and Finance's sheet) loads only when a document is opened.
const Original = lazy(() => import('../finance/Original').then((m) => ({ default: m.Original })));

export interface FinanceFilesScreenProps {
  burrow: string;
  /** The address's parts after `/files/finance`: the business, the year, the folder. */
  parts: readonly string[];
}

/** How long a saved upload's chip stays before it leaves, as in Files. */
const SAVED_CHIP_MS = 4000;

/** Files that Finance reads as an invoice or receipt; a document only to keep may be anything. */
const READ_ACCEPT = 'application/pdf,.pdf,application/xml,text/xml,.xml,image/*';

export function FinanceFilesScreen({ burrow, parts }: FinanceFilesScreenProps) {
  const copy = useLocaleWords(financeFilesCopy);
  const status = useFinanceStatus(burrow);
  const role = useMyRole(burrow);
  const thisYear = useThisYear(burrow);
  const key = parts.join('/');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the parts are read again only when the address changes.
  const place = useMemo(() => parseFinanceFilesPath(parts), [key]);
  const tree = useFinanceArchive(status.files && place ? { params: { burrow } } : null);
  // Known once the box said whether Finance is on, or once it is plain this viewer can't have it (not the owner).
  const statusKnown = status.data !== undefined || !!status.error || (role.known && !status.available);

  if (!statusKnown || (status.files && place && !tree.data && !tree.error))
    return (
      <Frame title={<Crumbs place={place ?? {}} tree={undefined} />}>
        <SkeletonRows count={5} avatarSize={28} lines={2} />
      </Frame>
    );
  if (!status.files || !place) return <NotHere />;
  if (!tree.data)
    return (
      <Frame title={<Crumbs place={place} tree={undefined} />}>
        <LoadErrorNote error={tree.error} message={copy.loadError} onRetry={() => void tree.refetch()} />
      </Frame>
    );
  if (!inTree(tree.data, place, thisYear)) return <NotHere />;
  return <Shelf burrow={burrow} place={place} tree={tree.data} thisYear={thisYear} />;
}

/** The viewer's year now, in the Whombat's time zone: a business always shows it, so a first document can go there. */
function useThisYear(burrow: string): number {
  const { timeZone } = useBurrowViewer(burrow);
  const now = useNow(60_000);
  return useMemo(() => {
    try {
      return Number(new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric' }).format(now));
    } catch {
      return new Date(now).getFullYear();
    }
  }, [timeZone, now]);
}

/** Whether the place is in the Finance folder: its business, one of the business's years, one of the year's folders. */
function inTree(tree: FinanceArchiveTree, place: FinanceShelfPlace, thisYear: number): boolean {
  if (!place.business) return true;
  const business = shelfBusiness(tree, place.business);
  if (!business) return false;
  if (!place.year) return true;
  if (!shelfYears(business, thisYear).some((y) => y.year === place.year)) return false;
  return !place.folder || shelfFolders(business, place.year).some((f) => f.folder === place.folder);
}

function NotHere() {
  const copy = useLocaleWords(financeFilesCopy);
  return (
    <Frame title={<Crumbs place={{}} tree={undefined} />}>
      <EmptyNote className={styles.empty}>{copy.notHere}</EmptyNote>
    </Frame>
  );
}

/** The page: Files' header (breadcrumbs, a line under them, the tools), then what is here. */
function Frame({
  title,
  subtitle,
  hint,
  tools,
  children,
  dropping,
  dropProps,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  hint?: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
  dropping?: boolean;
  dropProps?: Record<string, (e: DragEvent<HTMLElement>) => void> | undefined;
}) {
  const FILES_COPY = useLocaleWords(filesCopy);
  return (
    <section
      className={cx(styles.scroll, dropping && styles.dropping)}
      data-screen="files-finance"
      aria-labelledby="files-title"
      {...dropProps}
    >
      <div className={styles.page}>
        {dropping && <p className={styles.dropHint}>{FILES_COPY.dropHere}</p>}
        <div className={styles.header}>
          <div className={styles.heading}>
            <h1 id="files-title" className={styles.title}>
              {title}
            </h1>
            {subtitle && <p className={styles.subtitle}>{subtitle}</p>}
            {hint && (
              <p className={styles.shelfHint} data-finance-files-hint="">
                {hint}
              </p>
            )}
          </div>
          {tools && <div className={styles.tools}>{tools}</div>}
        </div>
        {children}
      </div>
    </section>
  );
}

const Slash = () => (
  <span className={styles.slash} aria-hidden="true">
    /
  </span>
);

/** “Files / Finance / Holding / 2026 / Purchase invoices”: every step a link but the place itself. */
function Crumbs({ place, tree }: { place: FinanceShelfPlace; tree: FinanceArchiveTree | undefined }) {
  const FILES_COPY = useLocaleWords(filesCopy);
  const copy = useLocaleWords(financeFilesCopy);
  const { tag } = useWebI18n();
  const business = shelfBusiness(tree, place.business);
  const steps: { href: string; name: string }[] = [{ href: financeFilesPath(), name: copy.title }];
  if (place.business && business)
    steps.push({
      href: financeFilesPath({ business: place.business }),
      name: shelfBusinessName(business, tag),
    });
  if (place.business && business && place.year) {
    steps.push({
      href: financeFilesPath({ business: place.business, year: place.year }),
      name: String(place.year),
    });
    if (place.folder)
      steps.push({ href: financeFilesPath(place), name: financeFolderName(place.folder, tag) });
  }
  return (
    <>
      <AppLink href="/files" className={styles.crumb}>
        {FILES_COPY.title}
      </AppLink>
      {steps.map((s, i) => (
        <Fragment key={s.href}>
          <Slash />
          {i === steps.length - 1 ? (
            <span className={styles.here}>{s.name}</span>
          ) : (
            <AppLink href={s.href} className={styles.crumb}>
              {s.name}
            </AppLink>
          )}
        </Fragment>
      ))}
    </>
  );
}

/** A folder of the Finance folder: a business, a year or one of a year's folders. */
interface ShelfFolder {
  key: string;
  href: string;
  name: string;
  count: number;
  bytes: number;
  lastAddedAt: string | null;
}

/** The folders at a place above the documents: the businesses, a business's years or a year's folders. */
function foldersAt(
  tree: FinanceArchiveTree,
  place: FinanceShelfPlace,
  thisYear: number,
  locale?: string,
): ShelfFolder[] {
  const counts = (c: { count: number; bytes: number; lastAddedAt: string | null }) => ({
    count: c.count,
    bytes: c.bytes,
    lastAddedAt: c.lastAddedAt,
  });
  if (!place.business)
    return tree.businesses.map((b) => {
      const business = shelfBusinessKey(b);
      return {
        key: business,
        href: financeFilesPath({ business }),
        name: shelfBusinessName(b, locale),
        ...counts(b),
      };
    });
  const business = shelfBusiness(tree, place.business);
  if (!business) return [];
  if (!place.year)
    return shelfYears(business, thisYear).map((y) => ({
      key: String(y.year),
      href: financeFilesPath({ business: place.business, year: y.year }),
      name: String(y.year),
      ...counts(y),
    }));
  if (place.folder) return [];
  return shelfFolders(business, place.year).map((f) => ({
    key: f.folder,
    href: financeFilesPath({ ...place, folder: f.folder }),
    name: financeFolderName(f.folder, locale),
    ...counts(f),
  }));
}

/** The documents and their size at a place (the whole folder at its top; none in a place still empty). */
function totalsAt(tree: FinanceArchiveTree, place: FinanceShelfPlace): { count: number; bytes: number } {
  const business = shelfBusiness(tree, place.business);
  const year = business?.years.find((y) => y.year === place.year);
  const folder = year?.folders.find((f) => f.folder === place.folder);
  if (place.folder) return folder ?? { count: 0, bytes: 0 };
  if (place.year) return year ?? { count: 0, bytes: 0 };
  if (business) return business;
  return tree.businesses.reduce((t, b) => ({ count: t.count + b.count, bytes: t.bytes + b.bytes }), {
    count: 0,
    bytes: 0,
  });
}

/** The file's kind, from its media type and name. */
function kindIcon(entry: FinanceArchiveEntry): LucideIcon {
  const { mediaType, name } = entry.document;
  if (mediaType.startsWith('image/')) return FileImage;
  if (mediaType === 'application/pdf') return FileText;
  if (/csv|spreadsheet|excel/.test(mediaType) || /\.(csv|xlsx?|ods)$/i.test(name)) return FileSpreadsheet;
  if (/xml|json/.test(mediaType) || /\.(xml|xaf|json)$/i.test(name)) return FileCode;
  return FileIcon;
}

/** A PDF or a photo opens in Finance's viewer; anything else downloads. */
function opens(entry: FinanceArchiveEntry): boolean {
  const type = entry.document.mediaType;
  return type === 'application/pdf' || type.startsWith('image/');
}

function Shelf({
  burrow,
  place,
  tree,
  thisYear,
}: {
  burrow: string;
  place: FinanceShelfPlace;
  tree: FinanceArchiveTree;
  thisYear: number;
}) {
  const copy = useLocaleWords(financeFilesCopy);
  const { tag: uiLocale, locale: formatLocale } = useWebI18n();
  const viewer = useBurrowViewer(burrow);
  const now = useNow(60_000);
  const navigateHref = useNavigateHref();
  const toast = useToast();
  const menu = useRowMenu();
  const original = useFinanceOriginal(burrow);
  const { upload } = useFinanceUpload(burrow);
  const input = useRef<HTMLInputElement>(null);
  const depth = useRef(0);
  const [dropping, setDropping] = useState(false);
  const [viewing, setViewing] = useState<FinanceArchiveEntry | null>(null);
  const [uploads, dispatch] = useReducer(
    (items: FilesUpload[], action: FilesUploadAction) => filesUploadsReducer(items, action),
    [],
  );
  const counter = useRef(0);

  const business = shelfBusiness(tree, place.business);
  const folders = foldersAt(tree, place, thisYear, uiLocale);
  const totals = totalsAt(tree, place);
  const purpose = shelfUploadPurpose(place);
  const receipts = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  const administrationId = shelfUploadBusiness(place);
  const list = useFinanceArchiveFolder(
    burrow,
    place.folder && place.year && business
      ? { administrationId: business.administrationId, year: place.year, folder: place.folder }
      : null,
  );
  const documents = useMemo(() => list.pages.flatMap((p) => p.documents), [list.pages]);
  const here = place.folder
    ? financeFolderName(place.folder, uiLocale)
    : place.year
      ? String(place.year)
      : business
        ? shelfBusinessName(business, uiLocale)
        : copy.title;

  const add = useCallback(
    (files: readonly File[]) => {
      if (!purpose) return;
      for (const file of files) {
        const localId = `ffu_${(counter.current++).toString(36)}`;
        const item = { localId, name: file.name || 'document', size: file.size, folder: '' };
        if (file.size > FINANCE_DOCUMENT_MAX_BYTES) {
          dispatch({
            type: 'refuse',
            item,
            error: tooLargeText(item.name, FINANCE_DOCUMENT_MAX_BYTES, currentLocale()),
          });
          continue;
        }
        dispatch({ type: 'add', item });
        // A photo is nearly always a receipt (in Purchases or Sales a paper invoice), and goes without its metadata.
        const photo = file.type.startsWith('image/') || financePhotoType(file.name, file.type) !== null;
        const filePurpose = shelfUploadPurpose(place, { photo, receipts }) ?? purpose;
        financeFileSource(file)
          .then((source) =>
            upload(source, {
              purpose: filePurpose,
              administrationId,
              onProgress: (p) =>
                dispatch({ type: 'progress', localId, progress: p.total ? p.sent / p.total : 0 }),
            }),
          )
          .then(
            () => {
              dispatch({ type: 'saved', localId });
              toast.show(filePurpose === 'keep' ? copy.addedKept : copy.addedRead);
              setTimeout(() => dispatch({ type: 'dismiss', localId }), SAVED_CHIP_MS);
            },
            () => {
              dispatch({ type: 'dismiss', localId });
              toast.show(copy.addFailed(item.name));
            },
          );
      }
    },
    [purpose, place, receipts, administrationId, upload, toast, copy],
  );

  const dropProps = purpose
    ? {
        onDragEnter: (e: DragEvent<HTMLElement>) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          depth.current += 1;
          setDropping(true);
        },
        onDragOver: (e: DragEvent<HTMLElement>) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        },
        onDragLeave: () => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDropping(false);
        },
        onDrop: (e: DragEvent<HTMLElement>) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          depth.current = 0;
          setDropping(false);
          add([...e.dataTransfer.files]);
        },
      }
    : undefined;

  const download = (entry: FinanceArchiveEntry) => {
    const doc = entry.document;
    original(doc.id).then(
      ({ bytes, type }) => saveBlob(new Blob([bytes.slice()], { type: type || doc.mediaType }), doc.name),
      () => toast.show(copy.loadError),
    );
  };

  /** Where Finance shows it: its dossier, or the Import tab for an import's file. */
  const inFinance = (entry: FinanceArchiveEntry): string | null => {
    if (entry.dossierId) return financeDossierHref(entry.dossierId);
    if (entry.importId)
      return `${financeTabPath('import')}${administrationId ? `?admin=${encodeURIComponent(administrationId)}` : ''}`;
    return null;
  };

  const items = (entry: FinanceArchiveEntry): ContextMenuItem[] => {
    const href = inFinance(entry);
    return [
      ...(opens(entry) ? [{ label: copy.open, onSelect: () => setViewing(entry) }] : []),
      { label: copy.download, onSelect: () => download(entry) },
      ...(href ? [{ label: copy.openInFinance, onSelect: () => navigateHref(href), separated: true }] : []),
    ];
  };

  const count = place.folder ? totals.count : folders.length;
  const label = place.folder
    ? financeDocumentsCount(count, currentLocale()).toUpperCase()
    : liveTranslator().tp('files.foldersCount', count);

  return (
    <Frame
      title={<Crumbs place={place} tree={tree} />}
      subtitle={
        place.business
          ? `${financeDocumentsCount(totals.count, currentLocale())}${totals.count ? ` · ${formatFileSize(totals.bytes)}` : ''}`
          : copy.intro
      }
      hint={place.folder === 'imports' ? copy.importsHint : place.folder === 'other' ? copy.otherHint : null}
      tools={
        purpose ? (
          <>
            <Button variant="primary" size="sm" onClick={() => input.current?.click()} data-files-upload="">
              {purpose === 'keep' ? copy.addOther : copy.add}
            </Button>
            <input
              ref={input}
              type="file"
              multiple
              hidden
              accept={purpose === 'keep' ? undefined : READ_ACCEPT}
              aria-label={liveT('files.uploadTo', { where: here })}
              onChange={(e) => {
                add([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </>
        ) : null
      }
      dropping={dropping}
      dropProps={dropProps}
    >
      {uploads.length > 0 && (
        <UploadChips
          items={uploads}
          retryable={() => false}
          onRetry={() => {}}
          onDismiss={(localId) => dispatch({ type: 'dismiss', localId })}
        />
      )}
      {place.folder && !list.loaded ? (
        list.error ? (
          <LoadErrorNote error={list.error} message={copy.loadError} />
        ) : (
          <SkeletonRows count={5} avatarSize={28} lines={2} />
        )
      ) : (place.folder ? documents.length : folders.length) === 0 ? (
        <EmptyNote className={styles.empty}>{copy.empty}</EmptyNote>
      ) : (
        <div>
          <SectionLabel as="h2" className={styles.groupLabel}>
            {label}
          </SectionLabel>
          <ul className={styles.list} aria-label={liveT('files.inFolder', { folder: here })}>
            {folders.map((f) => (
              <li key={f.key} className={cx(styles.row, styles.fileRow, styles.folderRow)}>
                <span className={styles.icon} aria-hidden="true">
                  <Icon name="folder" size={15} />
                </span>
                <div className={styles.what}>
                  <AppLink href={f.href} className={styles.rowLink} data-files-folder="">
                    {f.name}
                  </AppLink>
                  <span className={styles.meta}>{financeDocumentsCount(f.count, currentLocale())}</span>
                </div>
                <span className={cx(styles.cell, styles.cellEnd)}>
                  {f.count ? formatFileSize(f.bytes) : ''}
                </span>
                <span className={cx(styles.cell, styles.fileWho)} />
                <span className={cx(styles.cell, styles.cellEnd, styles.fileWhen)}>
                  {f.lastAddedAt ? formatRecent(f.lastAddedAt, now, viewer.timeZone, uiLocale) : ''}
                </span>
                <span />
              </li>
            ))}
            {documents.map((entry) => {
              const doc = entry.document;
              const key = `doc:${doc.id}`;
              const KindIcon = kindIcon(entry);
              const shownDay = formatDay(entry.day, formatLocale);
              const viewable = opens(entry);
              const wideLine = shelfEntryLine(entry, undefined, formatLocale);
              return (
                <li
                  key={key}
                  className={cx(styles.row, styles.fileRow, menu.openKey === key && styles.rowMenuOpen)}
                  onContextMenu={(e) => menu.open(e, key, doc.name, items(entry))}
                  data-finance-files-document={doc.id}
                  data-before-start={entry.beforeStart ? '' : undefined}
                >
                  <span className={styles.icon} aria-hidden="true">
                    <Icon icon={KindIcon} size={15} />
                  </span>
                  <div className={styles.what}>
                    <button
                      type="button"
                      className={styles.nameButton}
                      title={doc.name}
                      aria-label={`${viewable ? copy.open : copy.download} ${doc.name}`}
                      onClick={() => (viewable ? setViewing(entry) : download(entry))}
                    >
                      {doc.name}
                    </button>
                    {/* Wide: the day has a column of its own; narrow, where that column is hidden, it ends the line. */}
                    {wideLine && <span className={cx(styles.meta, styles.wideOnly)}>{wideLine}</span>}
                    <span className={cx(styles.meta, styles.narrowOnly)}>
                      {shelfEntryLine(entry, shownDay, formatLocale)}
                    </span>
                  </div>
                  <span className={cx(styles.cell, styles.cellEnd)}>{formatFileSize(doc.size)}</span>
                  <span className={cx(styles.cell, styles.fileWho)} />
                  <span className={cx(styles.cell, styles.cellEnd, styles.fileWhen)} title={entry.day}>
                    {shownDay}
                  </span>
                  <button
                    type="button"
                    className={cx(styles.more, menu.openKey === key && styles.moreOpen)}
                    aria-label={liveT('files.moreFor', { name: doc.name })}
                    title={liveT('common.more')}
                    aria-haspopup="menu"
                    aria-expanded={menu.openKey === key}
                    onClick={(e) => menu.openFrom(e.currentTarget, key, doc.name, items(entry), 'end')}
                  >
                    <Icon name="more" size={16} />
                  </button>
                </li>
              );
            })}
          </ul>
          {place.folder && list.hasMore && (
            <div className={styles.showMore}>
              <Button
                ref={pressWhenSeen}
                variant="secondary"
                size="sm"
                disabled={list.busy}
                onClick={list.more}
              >
                {liveT('common.showMore')}
              </Button>
            </div>
          )}
        </div>
      )}
      <p className={styles.note} data-finance-files-kept="">
        {copy.kept}
      </p>
      {menu.element}
      <Modal open={!!viewing} onOpenChange={(open) => !open && setViewing(null)} width="lg">
        {viewing && (
          <div className={styles.viewer}>
            <div className={styles.viewerHead}>
              <ModalTitle className={styles.viewerTitle}>{viewing.document.name}</ModalTitle>
              <ModalClose asChild>
                <button type="button" className={styles.more} aria-label={liveT('common.close')}>
                  <Icon name="close" size={16} />
                </button>
              </ModalClose>
            </div>
            <Suspense fallback={<SkeletonRows count={3} lines={2} />}>
              <Original burrow={burrow} document={viewing.document} evidence={null} />
            </Suspense>
          </div>
        )}
      </Modal>
    </Frame>
  );
}
