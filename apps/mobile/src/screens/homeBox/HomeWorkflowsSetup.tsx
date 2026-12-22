/**
 * The owner's setup of one family on the phone (Home API 2.33): a draft on the Home box, edited one typed item at a
 * time in a form drawn from the item's own fields, checked by a dry run that changes and sends nothing, saved switched
 * off for exactly what was checked, started only by the digest the owner checked, and undone while it is still off. A
 * lost save or start keeps its request for Ask again; nothing is sent again by itself. From 2.57 (climate) and 2.58
 * (water) it can start from what Home found, and everything in a form is chosen by name (`HomeWorkflowPicker.tsx`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeWorkflowField,
  type HomeWorkflowFormLeaf,
  type HomeWorkflowFormProblem,
  type HomeWorkflowFormValue,
  type HomeWorkflowNames,
  type HomeWorkflowSection,
  type HomeWorkflowSetupItem,
  type HomeWorkflowsAccess,
  type HomeWorkflowsWords,
  homeAppErrorText,
  homeRoleView,
  homeWorkflowFieldRange,
  homeWorkflowFields,
  homeWorkflowFormBuild,
  homeWorkflowFormGet,
  homeWorkflowFormMinor,
  homeWorkflowFormOf,
  homeWorkflowFormSet,
  homeWorkflowFormStart,
  homeWorkflowGroupStart,
  homeWorkflowIdLabel,
  homeWorkflowItemEditable,
  homeWorkflowItemId,
  homeWorkflowItemName,
  homeWorkflowPickFound,
  homeWorkflowPickNear,
  homeWorkflowPlainSections,
  homeWorkflowPreviewView,
  homeWorkflowReady,
  homeWorkflowReadyWords,
  homeWorkflowRemoveOf,
  homeWorkflowSectionIsList,
  homeWorkflowSectionLine,
  homeWorkflowSectionRemovable,
  homeWorkflowSections,
  homeWorkflowVariantStart,
  homeWorkflowWeekdays,
  type WorkflowKind,
  type WorkflowsSummary,
} from '@whombat/client/home-box-app';
import type { HomeWorkflowSetupNote, useHomeWorkflowSetup } from '@whombat/client/home-box-app/react';
import { type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import type { HomeWorkflowsPlace } from '../../homeBoxApp/workflowsHere';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { CircleAlert, CircleCheck, Pencil, Plus, RefreshCw, ShieldCheck, Trash } from '../../ui/icons';
import { Fold } from './HomeWorkflowChecks';
import { MonthDayView, PickContext, PickView } from './HomeWorkflowPicker';
import { ChoiceRow, Group, NoteLine, PartHeading } from './HomeWorkflowsParts';
import {
  announce,
  HouseholdActions,
  HouseholdButton,
  HouseholdCard,
  HouseholdNoticeView,
  HouseholdSheet,
  HouseholdTag,
  HouseholdText,
  useShownSheet,
} from './householdParts';

type Setup = ReturnType<typeof useHomeWorkflowSetup>;

const ROLES = ['owner', 'admin', 'member'] as const;

/* Words ---------------------------------------------------------------------------------------------------------- */

function fieldLabel(w: HomeWorkflowsWords, field: { key: string; label?: string; per?: number }): string {
  const words = w.field as Readonly<Record<string, string>>;
  const text = words[field.label ?? field.key] ?? homeWorkflowIdLabel(field.key);
  return field.per ? text.replace(/\(s\)$/, '(min)') : text;
}

function choiceLabel(w: HomeWorkflowsWords, set: string, option: string): string {
  const words = (w.choice as Readonly<Record<string, Readonly<Record<string, string>>>>)[set];
  const key = option === 'mm/h' ? 'mmh' : option;
  return words?.[key] ?? option;
}

/** What an option of an explained choice does, or null. */
function choiceHint(w: HomeWorkflowsWords, set: string, option: string): string | null {
  const words = (w.choiceHint as Readonly<Record<string, Readonly<Record<string, string>>>>)[set];
  return words?.[option] ?? null;
}

function problemText(
  w: HomeWorkflowsWords,
  p: HomeWorkflowFormProblem,
  locale: string | null | undefined,
): string {
  const f = w.setup.form;
  const n = (v: number | undefined) =>
    v === undefined ? '' : new Intl.NumberFormat(locale ?? undefined, { maximumFractionDigits: 3 }).format(v);
  switch (p.code) {
    case 'required':
      return f.required;
    case 'number':
      return f.number;
    case 'whole':
      return f.whole;
    case 'range':
      return fillWords(f.range, { min: n(p.min), max: n(p.max) });
    case 'count':
      return fillWords(f.count, { min: n(p.min), max: n(p.max) });
    case 'pattern':
      return f.pattern;
    default: {
      const hints = w.hint as Readonly<Record<string, string>>;
      return p.hint && hints[p.hint] ? `${f.fit} ${hints[p.hint]}` : f.fit;
    }
  }
}

/** What happened to the owner's last setup step, in words; null while nothing was asked. */
export function setupNoteText(
  note: HomeWorkflowSetupNote,
  w: HomeWorkflowsWords,
  o: HomeViewOptions,
): string | null {
  const u = w.setup;
  switch (note.status) {
    case 'busy':
      return {
        opening: u.opening,
        reading: u.reading,
        putting: u.form.putting,
        removing: u.reading,
        previewing: u.check.running,
        saving: u.saving,
        enabling: u.enabling,
        undoing: u.undoing,
        discarding: u.discarding,
      }[note.step];
    case 'refused':
      return u.refused[note.why];
    case 'lost':
      return u.lost;
    case 'failed':
      return homeAppErrorText(note.error, o);
    case 'done':
      switch (note.step) {
        case 'saving':
          return note.again ? u.savedAgain : u.saved;
        case 'enabling':
          return note.again ? u.enabledAgain : u.enabled;
        case 'undoing':
          return note.restored === 'none' ? u.undone.none : u.undone.previous;
        case 'discarding':
          return u.discarded;
        default:
          return null;
      }
    default:
      return null;
  }
}

/** The names of a setup's parts: plainer from 2.57 and 2.58. */
function sectionWords(
  w: HomeWorkflowsWords,
  kind: WorkflowKind,
  minor: number,
  o: HomeViewOptions,
): Readonly<Record<string, string>> {
  return {
    ...w.setup.sections,
    ...(homeWorkflowReady(kind, { minor }) && homeWorkflowPlainSections(kind, o)),
  };
}

function itemTitle(w: HomeWorkflowsWords, section: string, item: unknown, n: number): string {
  const name = homeWorkflowItemName(item);
  const id = homeWorkflowItemId(item);
  if (name) return name;
  if (id) return homeWorkflowIdLabel(id);
  const sections = w.setup.sections as Readonly<Record<string, string>>;
  return fillWords(w.setup.check.item, { section: sections[section] ?? section, n: String(n + 1) });
}

function clock(iso: string, o: HomeViewOptions): string {
  return new Intl.DateTimeFormat(o.locale ?? undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(new Date(iso));
}

/** A bulleted line of a list in a card. */
function Bullet({ text, detail, tags }: { text: string; detail?: string | null; tags?: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ paddingVertical: 8, borderTopWidth: 1, borderTopColor: theme.colors.line, gap: 4 }}>
      {tags ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{tags}</View> : null}
      <Text size={15} lh={1.45}>
        {text}
      </Text>
      {detail ? (
        <Text size={14} lh={1.4} color={theme.colors.mut}>
          {detail}
        </Text>
      ) : null}
    </View>
  );
}

/* Setup --------------------------------------------------------------------------------------------------------- */

export function HomeWorkflowsSetup({
  w,
  place,
  kind,
  access,
  summary,
  setup,
  names,
  o,
  open,
  onOpen,
}: {
  w: HomeWorkflowsWords;
  place: HomeWorkflowsPlace;
  kind: WorkflowKind;
  access: HomeWorkflowsAccess;
  summary: WorkflowsSummary | null;
  setup: Setup;
  names: HomeWorkflowNames;
  o: HomeViewOptions;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const may = access.view === 'shown' && access.setup;
  // Forms are drawn for the minor agreed with the Home box, so they hold only what it can take.
  const minor = homeWorkflowFormMinor(place.version);
  const [editing, setEditing] = useState<{ section: HomeWorkflowSection; index: number | null } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  // Opening the card looks for a draft already open on Home: reading changes nothing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the card opens or the family changes
  useEffect(() => {
    if (open && may && !setup.draft && !setup.none && setup.note.status === 'idle') void setup.find();
  }, [open, may, kind]);
  const noteText = setupNoteText(setup.note, w, o);
  useEffect(() => {
    if (noteText && setup.note.status !== 'busy') announce(noteText);
    setNow(Date.now());
  }, [noteText, setup.note.status]);

  const preview = useMemo(
    () =>
      setup.preview
        ? homeWorkflowPreviewView(
            setup.preview,
            setup.items,
            names,
            now,
            o,
            homeWorkflowReady(kind, { minor }) ? homeWorkflowPlainSections(kind, o) : null,
          )
        : null,
    [setup.preview, setup.items, names, now, o, kind, minor],
  );
  const ready = homeWorkflowReady(kind, { minor });
  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const busy = setup.busy || !place.connected;
  const sections = homeWorkflowSections(kind, { minor });
  const savedDigest = setup.saved?.digest ?? summary?.digest ?? null;
  const canStart =
    setup.reviewed !== null &&
    setup.reviewed === savedDigest &&
    (setup.saved !== null || summary?.setup === 'off' || summary?.setup === 'invalid');
  const startRevision = setup.saved?.revision ?? setup.preview?.revision ?? summary?.revision ?? 0;
  const undoOpen = setup.saved !== null && now < Date.parse(setup.saved.undoUntil);
  const note = setup.note;

  return (
    <HouseholdCard
      title={w.setup.title}
      right={
        <HouseholdButton
          label={open ? w.hide : w.show}
          spoken={`${open ? w.hide : w.show} · ${w.setup.title}`}
          kind="bare"
          onPress={() => onOpen(!open)}
        />
      }
    >
      {open ? (
        <View testID="workflows-setup" style={{ gap: 8 }}>
          <HouseholdText text={w.setup.lead} />
          {!may ? (
            <HouseholdNoticeView icon={CircleAlert} text={w.setup.ownerOnly} />
          ) : (
            <>
              {noteText ? (
                <View style={{ gap: 6 }}>
                  <HouseholdNoticeView
                    icon={
                      note.status === 'busy' ? RefreshCw : note.status === 'done' ? CircleCheck : CircleAlert
                    }
                    tone={note.status === 'done' || note.status === 'busy' ? 'plain' : 'warn'}
                    text={noteText}
                    action={
                      note.status === 'busy'
                        ? null
                        : note.status === 'lost'
                          ? { label: w.control.check, icon: RefreshCw, onPress: () => void setup.readAll() }
                          : { label: w.control.cancel, onPress: setup.dismiss }
                    }
                  />
                  {note.status === 'lost' && note.again ? (
                    <HouseholdActions top={0}>
                      <HouseholdButton
                        label={w.setup.askAgain}
                        kind="primary"
                        onPress={() => void setup.askAgain()}
                      />
                    </HouseholdActions>
                  ) : null}
                  {note.status === 'refused'
                    ? note.issues.map((i) => (
                        <NoteLine key={`${i.path}|${i.code}`} text={w.setup.issue[i.code]} warn />
                      ))
                    : null}
                </View>
              ) : null}
              {setup.saved ? (
                <HouseholdNoticeView
                  icon={ShieldCheck}
                  text={w.setup.saved}
                  detail={
                    undoOpen ? fillWords(w.setup.undoUntil, { time: clock(setup.saved.undoUntil, o) }) : null
                  }
                />
              ) : null}
              {!setup.draft && ready ? (
                <View style={{ gap: 6 }}>
                  <NoteLine text={r.setup.foundLine} />
                  <HouseholdActions top={0}>
                    <HouseholdButton
                      label={r.setup.found}
                      kind={!summary || summary.setup === 'none' ? 'primary' : 'plain'}
                      disabled={busy}
                      onPress={() => void setup.open('found')}
                    />
                  </HouseholdActions>
                </View>
              ) : null}
              {!setup.draft ? (
                <HouseholdActions top={4}>
                  {summary && summary.setup !== 'none' ? (
                    <HouseholdButton
                      label={w.setup.start.saved}
                      kind="primary"
                      disabled={busy}
                      onPress={() => void setup.open('saved')}
                    />
                  ) : null}
                  <HouseholdButton
                    label={w.setup.start.empty}
                    disabled={busy}
                    onPress={() => void setup.open('empty')}
                  />
                  {summary && (summary.setup === 'off' || summary.setup === 'invalid') ? (
                    <HouseholdButton
                      label={w.setup.review}
                      disabled={busy}
                      onPress={() => void setup.review(summary.digest)}
                    />
                  ) : null}
                </HouseholdActions>
              ) : (
                <>
                  <HouseholdText
                    text={fillWords(w.setup.draft, { version: String(setup.draft.draft) })}
                    strong
                  />
                  {setup.draft.base ? (
                    <NoteLine
                      text={
                        setup.draft.found
                          ? r.setup.fromFound
                          : setup.draft.base.digest
                            ? w.setup.from.saved
                            : w.setup.from.empty
                      }
                    />
                  ) : null}
                  {setup.draft.replaced ? <NoteLine text={w.setup.replaced} warn /> : null}
                  {sections.map((section) => (
                    <SectionBlock
                      key={section}
                      w={w}
                      kind={kind}
                      section={section}
                      items={setup.items[section] ?? null}
                      count={setup.draft?.counts[section] ?? null}
                      minor={minor}
                      busy={busy}
                      o={o}
                      onEdit={(index) => setEditing({ section, index })}
                      onRemove={(item) => {
                        const remove = homeWorkflowRemoveOf(kind, section, homeWorkflowItemId(item) ?? '');
                        if (remove) void setup.remove(remove);
                      }}
                    />
                  ))}
                  <HouseholdActions top={8}>
                    <HouseholdButton
                      label={
                        note.status === 'busy' && note.step === 'previewing'
                          ? w.setup.check.running
                          : w.setup.check.run
                      }
                      kind="primary"
                      disabled={busy}
                      onPress={() => void setup.dryRun()}
                    />
                    <HouseholdButton
                      label={w.setup.discard}
                      disabled={busy}
                      onPress={() => void setup.discard()}
                    />
                  </HouseholdActions>
                </>
              )}
              {preview ? (
                <PreviewBlock
                  w={w}
                  preview={preview}
                  canSave={setup.canSave && preview.canSave}
                  busy={busy}
                  onSave={() => void setup.save()}
                />
              ) : null}
              {summary?.setup === 'off' && !setup.saved && !canStart ? (
                <NoteLine text={w.setup.reviewLead} />
              ) : null}
              {canStart && savedDigest ? (
                <View testID="workflows-enable">
                  <HouseholdText text={w.setup.enableLead} top={6} />
                  <HouseholdActions top={8}>
                    <HouseholdButton
                      label={w.setup.enable}
                      kind="primary"
                      disabled={busy}
                      onPress={() => void setup.enable(startRevision, savedDigest)}
                    />
                    {undoOpen ? (
                      <HouseholdButton
                        label={w.setup.undo}
                        disabled={busy}
                        onPress={() => void setup.undo()}
                      />
                    ) : null}
                  </HouseholdActions>
                </View>
              ) : undoOpen ? (
                <HouseholdActions top={8}>
                  <HouseholdButton label={w.setup.undo} disabled={busy} onPress={() => void setup.undo()} />
                </HouseholdActions>
              ) : null}
            </>
          )}
        </View>
      ) : null}
      <ItemSheet
        w={w}
        kind={kind}
        editing={editing}
        item={
          editing && editing.index !== null
            ? (setup.items[editing.section]?.[editing.index]?.item ?? null)
            : null
        }
        setup={setup}
        minor={minor}
        app={place.app}
        o={o}
        onClose={() => setEditing(null)}
      />
    </HouseholdCard>
  );
}

function SectionBlock({
  w,
  kind,
  section,
  items,
  count,
  minor,
  busy,
  o,
  onEdit,
  onRemove,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  section: HomeWorkflowSection;
  items: readonly HomeWorkflowSetupItem[] | null;
  count: number | null;
  minor: number;
  busy: boolean;
  o: HomeViewOptions;
  onEdit: (index: number | null) => void;
  onRemove: (item: unknown) => void;
}) {
  const theme = useTheme();
  const name = sectionWords(w, kind, minor, o)[section] ?? section;
  const ready = homeWorkflowReady(kind, { minor });
  const line = ready ? homeWorkflowSectionLine(kind, section, o) : null;
  const list = homeWorkflowSectionIsList(kind, section);
  const have = items?.length ?? count ?? 0;
  const state = list ? w.setup.count(have, { count: String(have) }) : have ? w.setup.set : w.setup.notSet;
  return (
    <View
      testID={`workflows-section-${section}`}
      style={{ paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <View style={{ flex: 1, flexBasis: 160, minWidth: 0 }}>
          <Text size={16} weight={700} lh={1.3} accessibilityRole="header">
            {name}
          </Text>
          <Text size={14} lh={1.4} color={theme.colors.mut}>
            {state}
          </Text>
          {line ? <NoteLine text={line} /> : null}
        </View>
        {list ? (
          <HouseholdButton
            label={w.setup.add}
            spoken={fillWords(w.setup.addTo, { section: name })}
            icon={Plus}
            disabled={busy}
            onPress={() => onEdit(null)}
          />
        ) : (
          <HouseholdButton
            label={have ? w.setup.edit : w.setup.set}
            spoken={`${have ? w.setup.edit : w.setup.set} · ${name}`}
            icon={Pencil}
            disabled={busy}
            onPress={() => onEdit(have ? 0 : null)}
          />
        )}
        {!list && ready && have && homeWorkflowSectionRemovable(kind, section) ? (
          <HouseholdButton
            label={w.setup.remove}
            spoken={fillWords(w.setup.removeOf, { item: name })}
            icon={Trash}
            disabled={busy}
            onPress={() => onRemove(null)}
          />
        ) : null}
      </View>
      {list && items
        ? items.map((it, n) => {
            const title = itemTitle(w, section, it.item, n);
            const id = homeWorkflowItemId(it.item);
            const editable = homeWorkflowItemEditable(kind, section, it.item, { minor });
            return (
              <View
                key={id ?? n}
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 8,
                  paddingVertical: 6,
                }}
              >
                <View style={{ flex: 1, flexBasis: 140, minWidth: 0 }}>
                  <Text size={15} lh={1.4}>
                    {title}
                  </Text>
                  {editable ? null : (
                    <Text size={14} lh={1.4} color={theme.colors.mut}>
                      {w.setup.newerBox}
                    </Text>
                  )}
                </View>
                {editable ? (
                  <HouseholdButton
                    label={w.setup.edit}
                    spoken={fillWords(w.setup.editOf, { item: title })}
                    disabled={busy}
                    onPress={() => onEdit(n)}
                  />
                ) : null}
                {id ? (
                  <HouseholdButton
                    label={w.setup.remove}
                    spoken={fillWords(w.setup.removeOf, { item: title })}
                    icon={Trash}
                    disabled={busy}
                    onPress={() => onRemove(it.item)}
                  />
                ) : null}
              </View>
            );
          })
        : null}
      {list && items && items.length === 0 ? <NoteLine text={w.setup.empty} /> : null}
    </View>
  );
}

function PreviewBlock({
  w,
  preview,
  canSave,
  busy,
  onSave,
}: {
  w: HomeWorkflowsWords;
  preview: ReturnType<typeof homeWorkflowPreviewView>;
  canSave: boolean;
  busy: boolean;
  onSave: () => void;
}) {
  const c = w.setup.check;
  return (
    <View testID="workflows-preview" style={{ marginTop: 8 }}>
      <PartHeading text={c.title} />
      <NoteLine text={c.lead} />
      <View
        style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginVertical: 8 }}
      >
        <HouseholdTag text={w.rehearsal.tag} />
        <Text size={14} lh={1.4} style={{ flexShrink: 1 }}>
          {preview.live}
        </Text>
      </View>
      <PartHeading text={c.issues} top={6} />
      {preview.issues.length ? (
        preview.issues.map((i) => (
          <Bullet
            key={i.key}
            text={i.text}
            detail={i.where}
            tags={
              <HouseholdTag text={i.blocking ? c.blocking : c.warning} tone={i.blocking ? 'amber' : null} />
            }
          />
        ))
      ) : (
        <NoteLine text={c.none} />
      )}
      {preview.issuesMore ? <NoteLine text={preview.issuesMore} /> : null}
      {preview.changes.length ? (
        <>
          <PartHeading text={c.changes} />
          {preview.changes.map((line) => (
            <Bullet key={line} text={line} />
          ))}
        </>
      ) : null}
      {preview.writes.length ? (
        <>
          <PartHeading text={c.writes} />
          {preview.writes.map((x) => (
            <Bullet key={x.key} text={x.title} detail={x.detail} />
          ))}
          {preview.writesMore ? <NoteLine text={preview.writesMore} /> : null}
        </>
      ) : null}
      {preview.dryRun.length ? (
        <>
          <PartHeading text={c.dryRun} />
          {preview.dryRun.map((d) => (
            <Bullet
              key={d.key}
              text={d.title}
              detail={d.detail}
              tags={
                <>
                  <HouseholdTag text={w.rehearsal.simulated} />
                  {d.protective ? <HouseholdTag text={w.record.protective} tone="sage" /> : null}
                </>
              }
            />
          ))}
          {preview.dryRunMore ? <NoteLine text={preview.dryRunMore} /> : null}
        </>
      ) : null}
      <HouseholdText text={preview.holds} top={8} />
      <HouseholdActions top={10}>
        <HouseholdButton label={w.setup.save} kind="primary" disabled={busy || !canSave} onPress={onSave} />
      </HouseholdActions>
    </View>
  );
}

/* One item's form ------------------------------------------------------------------------------------------------ */

function ItemSheet({
  w,
  kind,
  editing,
  item,
  setup,
  minor,
  app,
  o,
  onClose,
}: {
  w: HomeWorkflowsWords;
  kind: WorkflowKind;
  editing: { section: HomeWorkflowSection; index: number | null } | null;
  item: unknown;
  setup: Setup;
  minor: number;
  app: HomeWorkflowsPlace['app'];
  o: HomeViewOptions;
  onClose: () => void;
}) {
  const shown = useShownSheet(editing);
  const [form, setForm] = useState<HomeWorkflowFormValue>({});
  // An item this form can't hold whole is never put back with a part left out.
  const [whole, setWhole] = useState(true);
  const [problems, setProblems] = useState<readonly HomeWorkflowFormProblem[]>([]);
  // A new sheet starts from the item it edits, or from the section's empty item.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when another item is opened
  useEffect(() => {
    if (!editing) return;
    const start = item
      ? homeWorkflowFormOf(kind, editing.section, item, { minor })
      : homeWorkflowFormStart(kind, editing.section, { timeZone: o.timeZone, minor });
    setForm(start ?? {});
    setWhole(start !== null);
    setProblems([]);
  }, [editing]);
  const section = shown?.section ?? null;
  const fields = section && whole ? homeWorkflowFields(kind, section, { minor }) : [];
  const name = section ? (sectionWords(w, kind, minor, o)[section] ?? section) : '';
  const r = useMemo(() => homeWorkflowReadyWords(o.locale), [o.locale]);
  const near = homeWorkflowPickNear(form, setup.items);
  const pick = useMemo(
    () =>
      homeWorkflowReady(kind, { minor })
        ? {
            app,
            kind,
            items: setup.items,
            near,
            r,
            onFound: (path: Path, candidate: Parameters<typeof homeWorkflowPickFound>[2]) =>
              setForm((prev) => homeWorkflowPickFound(prev, path, candidate)),
          }
        : null,
    [app, kind, minor, setup.items, near, r],
  );
  const title =
    !shown || shown.index === null
      ? fillWords(w.setup.addTo, { section: name })
      : fillWords(w.setup.editOf, { item: itemTitle(w, name, item, shown.index) });
  const put = async () => {
    if (!section || !whole) return;
    const taken = new Set(
      Object.values(setup.items).flatMap((all) => all.flatMap((it) => homeWorkflowItemId(it.item) ?? [])),
    );
    const built = homeWorkflowFormBuild(kind, section, form, { minor, taken });
    if (!built.ok) {
      setProblems(built.problems);
      announce(w.setup.form.problems);
      return;
    }
    setProblems([]);
    const next = await setup.put(built.put);
    if (next.status === 'done') onClose();
  };
  const itemProblems = problems.filter((p) => p.path === '');
  const refused = setup.note.status === 'refused' && setup.note.step === 'putting' ? setup.note : null;
  return (
    <HouseholdSheet
      visible={editing !== null}
      icon={Pencil}
      title={title}
      sub={w.rehearsal.tag}
      close={w.setup.form.cancel}
      onClose={onClose}
      actions={
        <>
          <HouseholdButton label={w.setup.form.cancel} onPress={onClose} grow />
          <HouseholdButton
            label={setup.busy ? w.setup.form.putting : w.setup.form.put}
            kind="primary"
            busy={setup.busy}
            disabled={!whole}
            onPress={() => void put()}
            grow
          />
        </>
      }
    >
      {section ? (
        <View style={{ gap: 12 }} testID="workflows-item-form">
          {problems.length ? <NoteLine text={w.setup.form.problems} warn /> : null}
          {itemProblems.map((p) => (
            <NoteLine key={`${p.code}|${p.hint ?? ''}`} text={problemText(w, p, o.locale)} warn />
          ))}
          {refused ? <NoteLine text={w.setup.refused[refused.why]} warn /> : null}
          {whole ? null : <NoteLine text={w.setup.newerBox} />}
          <PickContext.Provider value={pick}>
            <Fields
              w={w}
              fields={fields}
              form={form}
              path={[]}
              problems={problems}
              o={o}
              onSet={(path, value) => setForm((prev) => homeWorkflowFormSet(prev, path, value))}
              onMerge={(next) => setForm((prev) => ({ ...prev, ...next }))}
            />
          </PickContext.Provider>
        </View>
      ) : null}
    </HouseholdSheet>
  );
}

type Path = readonly (string | number)[];

interface FieldProps {
  w: HomeWorkflowsWords;
  form: HomeWorkflowFormValue;
  path: Path;
  problems: readonly HomeWorkflowFormProblem[];
  o: HomeViewOptions;
  onSet: (path: Path, value: HomeWorkflowFormLeaf) => void;
  /** Sets several keys at this level at once (an inline variant's option). */
  onMerge: (value: HomeWorkflowFormValue) => void;
}

function Fields({ fields, ...rest }: FieldProps & { fields: readonly HomeWorkflowField[] }) {
  const pick = useContext(PickContext);
  const [fineOpen, setFineOpen] = useState(false);
  const wrong = (field: HomeWorkflowField) => {
    const at = [...rest.path, field.key].join('.');
    return rest.problems.some((p) => p.path === at || p.path.startsWith(`${at}.`));
  };
  // An id made from the name and a device named by its value are never asked for, unless one can't be found.
  const shown = fields.filter((x) => x.kind !== 'text' || (!x.own && (!x.filled || wrong(x))));
  const draw = (all: readonly HomeWorkflowField[]) =>
    all.map((field) => (
      <FieldView
        key={field.kind === 'variant' && field.inline ? `${field.tag}:inline` : field.key}
        field={field}
        {...rest}
      />
    ));
  const fine = shown.filter((x) => x.more);
  const open = fineOpen || fine.some(wrong);
  return (
    <>
      {draw(shown.filter((x) => !x.more))}
      {fine.length && pick ? (
        <View style={{ gap: 12 }}>
          <Fold title={pick.r.setup.more} open={open} onToggle={() => setFineOpen(!open)} />
          {open ? (
            <>
              <NoteLine text={pick.r.setup.moreLine} />
              {draw(fine)}
            </>
          ) : null}
        </View>
      ) : null}
    </>
  );
}

function FieldView({
  w,
  field,
  form,
  path,
  problems,
  o,
  onSet,
  onMerge,
}: FieldProps & { field: HomeWorkflowField }) {
  const pick = useContext(PickContext);
  const here = [...path, field.key];
  const at = here.join('.');
  const problem = problems.find((p) => p.path === at) ?? null;
  const problemLine = problem ? problemText(w, problem, o.locale) : null;
  const value = form[field.key];
  const label = fieldLabel(w, field);
  const formats = w.setup.form.format as Readonly<Record<string, string>>;
  const hints = w.hint as Readonly<Record<string, string>>;
  const testID = `workflows-field-${at}`;

  switch (field.kind) {
    case 'text':
    case 'number':
    case 'list': {
      const typed = typeof value === 'string' ? value : '';
      if (field.kind !== 'number' && field.pick)
        return (
          <PickView
            field={field}
            pick={field.pick}
            label={label}
            value={typed}
            path={here}
            problem={problemLine}
            onSet={(v) => onSet(here, v)}
            o={o}
          />
        );
      if (field.kind === 'text' && field.format === 'monthDay' && pick)
        return (
          <MonthDayView
            label={label}
            value={typed}
            problem={problemLine}
            onSet={(v) => onSet(here, v)}
            r={pick.r}
            o={o}
          />
        );
      const number = (n: number) => new Intl.NumberFormat(o.locale ?? undefined).format(n);
      const hint =
        field.kind === 'number'
          ? fillWords(w.setup.form.range, {
              min: number(homeWorkflowFieldRange(field).min),
              max: number(homeWorkflowFieldRange(field).max),
            })
          : field.kind === 'list'
            ? `${w.setup.form.listHint} ${formats[field.format] ?? ''}`.trim()
            : ((field.named ? formats.name : formats[field.format]) ?? null);
      return (
        <FormField
          label={label}
          value={typeof value === 'string' ? value : ''}
          onChangeText={(text) => onSet(here, text)}
          hint={hint}
          error={problemLine}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType={field.kind === 'number' ? 'decimal-pad' : 'default'}
          testID={testID}
        />
      );
    }
    case 'bool':
      return (
        <ChoiceRow
          kind="checkbox"
          label={label}
          checked={value === true}
          first
          onPress={() => onSet(here, value !== true)}
          testID={testID}
        />
      );
    case 'choice': {
      if (field.options.length <= 1)
        return (
          <Group label={label}>
            <HouseholdText text={choiceLabel(w, field.set, String(value ?? field.options[0] ?? ''))} />
          </Group>
        );
      return (
        <Group label={label}>
          {field.options.map((opt, i) => (
            <ChoiceRow
              key={opt}
              kind="radio"
              label={choiceLabel(w, field.set, opt)}
              detail={field.explain ? choiceHint(w, field.set, opt) : null}
              checked={value === opt}
              first={i === 0}
              onPress={() => onSet(here, opt)}
              testID={`${testID}-${opt}`}
            />
          ))}
          {problemLine ? <NoteLine text={problemLine} warn /> : null}
        </Group>
      );
    }
    case 'days':
    case 'marks':
    case 'roles': {
      const chosen = Array.isArray(value) ? (value as readonly string[]) : [];
      const options =
        field.kind === 'days'
          ? homeWorkflowWeekdays(o).map((d) => ({ value: d.day, label: d.long }))
          : field.kind === 'marks'
            ? field.options.map((x) => ({ value: x, label: choiceLabel(w, field.set, x) }))
            : ROLES.map((r) => ({ value: r as string, label: homeRoleView(r, o.locale).label }));
      return (
        <Group label={label}>
          {options.map((opt, i) => {
            const on = chosen.includes(opt.value);
            return (
              <ChoiceRow
                key={opt.value}
                kind="checkbox"
                label={opt.label}
                checked={on}
                first={i === 0}
                onPress={() =>
                  onSet(here, on ? chosen.filter((x) => x !== opt.value) : [...chosen, opt.value])
                }
              />
            );
          })}
          {problemLine ? <NoteLine text={problemLine} warn /> : null}
        </Group>
      );
    }
    case 'fixed':
      return (
        <Group label={label}>
          {field.value === 'simulated' ? (
            <View style={{ flexDirection: 'row' }}>
              <HouseholdTag text={w.rehearsal.simulated} />
            </View>
          ) : (
            <HouseholdText
              text={
                typeof field.value === 'boolean'
                  ? field.value
                    ? w.setup.form.on
                    : w.setup.form.off
                  : String(field.value)
              }
            />
          )}
        </Group>
      );
    case 'group': {
      const on = value !== null && typeof value === 'object' && !Array.isArray(value);
      return (
        <Group label={label}>
          {field.optional ? (
            <ChoiceRow
              kind="checkbox"
              label={fillWords(w.setup.form.include, { group: label })}
              checked={on}
              first
              onPress={() => onSet(here, on ? null : homeWorkflowGroupStart(field, o))}
            />
          ) : null}
          {field.hint && hints[field.hint] ? <NoteLine text={hints[field.hint] ?? ''} /> : null}
          {problemLine ? <NoteLine text={problemLine} warn /> : null}
          {on ? (
            <View style={{ gap: 12, marginTop: 4 }}>
              <Fields
                w={w}
                fields={field.fields}
                form={value as HomeWorkflowFormValue}
                path={here}
                problems={problems}
                o={o}
                onSet={onSet}
                onMerge={(next) => onSet(here, { ...(value as HomeWorkflowFormValue), ...next })}
              />
            </View>
          ) : null}
        </Group>
      );
    }
    case 'variant': {
      const inline = field.inline === true;
      const holder = inline ? form : ((value ?? {}) as HomeWorkflowFormValue);
      const tag = String(homeWorkflowFormGet(holder, [field.tag]) ?? Object.keys(field.options)[0] ?? '');
      const choose = (option: string) => {
        const start = homeWorkflowVariantStart(field, option, o);
        if (inline) onMerge(start);
        else onSet(here, start);
      };
      return (
        <>
          <Group label={label}>
            {Object.keys(field.options).map((opt, i) => (
              <ChoiceRow
                key={opt}
                kind="radio"
                label={choiceLabel(w, field.set, opt)}
                detail={field.explain ? choiceHint(w, field.set, opt) : null}
                checked={tag === opt}
                first={i === 0}
                onPress={() => choose(opt)}
              />
            ))}
          </Group>
          <Fields
            w={w}
            fields={field.options[tag] ?? []}
            form={holder}
            path={inline ? path : here}
            problems={problems}
            o={o}
            onSet={onSet}
            onMerge={inline ? onMerge : (next) => onSet(here, { ...holder, ...next })}
          />
        </>
      );
    }
    case 'rows': {
      const rows = Array.isArray(value) ? (value as readonly HomeWorkflowFormValue[]) : [];
      return (
        <Group label={label}>
          {field.hint && hints[field.hint] ? <NoteLine text={hints[field.hint] ?? ''} /> : null}
          {problemLine ? <NoteLine text={problemLine} warn /> : null}
          {rows.map((row, n) => {
            const rowLabel = fillWords(w.setup.form.row, { n: String(n + 1) });
            const removeLabel = fillWords(w.setup.form.removeRow, { n: String(n + 1) });
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows have no ids of their own; their place is who they are
              <Group key={n} label={rowLabel}>
                <View style={{ gap: 12 }}>
                  <Fields
                    w={w}
                    fields={field.fields}
                    form={row}
                    path={[...here, n]}
                    problems={problems}
                    o={o}
                    onSet={onSet}
                    onMerge={(next) => onSet([...here, n], { ...row, ...next })}
                  />
                </View>
                {rows.length > field.min ? (
                  <HouseholdActions top={6}>
                    <HouseholdButton
                      label={removeLabel}
                      spoken={`${removeLabel} · ${label}`}
                      icon={Trash}
                      onPress={() =>
                        onSet(
                          here,
                          rows.filter((_, i) => i !== n),
                        )
                      }
                    />
                  </HouseholdActions>
                ) : null}
              </Group>
            );
          })}
          {rows.length < field.max ? (
            <HouseholdActions top={6}>
              <HouseholdButton
                label={w.setup.form.addRow}
                spoken={`${w.setup.form.addRow} · ${label}`}
                icon={Plus}
                onPress={() => onSet(here, [...rows, homeWorkflowGroupStart(field, o)])}
              />
            </HouseholdActions>
          ) : null}
        </Group>
      );
    }
  }
}
