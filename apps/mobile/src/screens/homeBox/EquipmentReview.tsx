/**
 * The owner's equipment review on Energy on the phone (Home API 2.37, `equipment.review`,
 * `docs/contracts/home-equipment.md`): where the Victron GX, the car charger and the ventilation stand, and for one whose
 * writes wait for a pin, the review that stores it. A new Home box, a restore, or a source switched off and on leaves
 * such a device without writes until the owner reviews it here.
 *
 * Only the owner sees it, on the home network, on a Home box from 2.37; for anyone else, by any other route or on an
 * older Home box it isn't there and nothing is asked. The owner chooses one of the built-in profiles the Home box
 * offers, types the model, serial and firmware exactly as the unit shows them (or says it shows none, where the profile
 * allows), and decides each write. Nothing is defaulted and no register, address or limit is ever entered. The preview
 * shows exactly what would be stored, the serial only as its last two characters and length, with every write's bounds
 * and whether Home reads it back on its own; the owner ticks each part before Confirm is offered. Nothing is sent again
 * by itself: after any answer, or none, the list is read again and shown as it is.
 */
import { type HomeViewOptions, homeList } from '@whombat/client/home-box';
import {
  type EquipmentEntry,
  type EquipmentReviewDevice,
  fillWords,
  type HomeEquipmentCheckKey,
  type HomeEquipmentForm,
  type HomeEquipmentFormCheck,
  type HomeEquipmentReviewWords,
  homeEquipmentChoiceView,
  homeEquipmentChoose,
  homeEquipmentDeviceName,
  homeEquipmentEntryView,
  homeEquipmentErrorText,
  homeEquipmentFixFirstText,
  homeEquipmentForm,
  homeEquipmentFormCheck,
  homeEquipmentPreviewView,
  homeEquipmentRefusalText,
  homeEquipmentReviewWords,
  homeEquipmentSavedText,
  homeEquipmentToTickText,
  homeEquipmentWriteLabel,
} from '@whombat/client/home-box-app';
import {
  type HomeEquipmentStep,
  useHomeEquipmentReview,
  useHomeEquipmentSteps,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { BadgeCheck, Check } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';

type Route = Extract<HomeBoxHere['state'], { phase: 'open' }>['route'];
type Missing = Extract<EquipmentEntry, { status: 'missing' }>;
type Steps = ReturnType<typeof useHomeEquipmentSteps>;
type Said = { tone: 'ok' | 'warn'; text: string };

/** The review on Energy for the Home box open now; nothing outside one. */
export function EquipmentReviewCard({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxScope();
  if (!here) return null;
  return <EquipmentReview key={here.box} here={here} o={o} />;
}

/** What the last answer said, once: stored, refused and why, or what to do now. */
function saidOf(step: HomeEquipmentStep, w: HomeEquipmentReviewWords, o: HomeViewOptions): Said | null {
  switch (step.status) {
    case 'saved':
      return { tone: 'ok', text: homeEquipmentSavedText(step.entry, o) };
    case 'refused':
      return { tone: 'warn', text: homeEquipmentRefusalText(step.why, o) };
    case 'changed':
      return { tone: 'warn', text: step.why === 'offline' ? w.preview.offline : w.preview.changed };
    case 'expired':
      return { tone: 'warn', text: w.preview.expired };
    case 'unmatched':
      return { tone: 'warn', text: w.done.unmatched };
    case 'lost':
      return { tone: 'warn', text: step.at === 'confirm' ? w.done.lost : w.done.lostPreview };
    case 'failed':
      return { tone: 'warn', text: homeEquipmentErrorText(step.error, o) };
    default:
      return null;
  }
}

function Notice({ said, testID }: { said: Said; testID?: string }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole={said.tone === 'warn' ? 'alert' : 'text'}
      accessibilityLiveRegion="polite"
      style={{
        marginHorizontal: 16,
        marginTop: 10,
        padding: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={14} lh={1.45} color={said.tone === 'ok' ? theme.colors.okText : theme.colors.warnText}>
        {said.text}
      </Text>
    </View>
  );
}

/** The review for one Home box: to its owner on the home network from 2.37, else nothing. */
export function EquipmentReview({ here, o }: { here: HomeBoxHere; o: HomeViewOptions }) {
  const theme = useTheme();
  const w = useMemo(() => homeEquipmentReviewWords(o.locale), [o.locale]);
  const connected = here.state.phase === 'open';
  // The route of the last session that opened, kept through a short drop: the owner reads on and sends nothing.
  const last = useRef<Route | null>(null);
  if (here.state.phase === 'open') last.current = here.state.route;
  const version = here.version ?? (here.state.phase === 'open' ? here.state.api : null);
  const review = useHomeEquipmentReview(here.app, {
    version,
    role: here.role,
    route: last.current,
    connected,
    live: here.connection,
  });
  const shown = review.access.view === 'shown';
  const steps = useHomeEquipmentSteps(here.app, {
    box: here.box,
    shown,
    connected,
    revision: review.revision,
    reading: review.reading,
  });
  const [open, setOpen] = useState<EquipmentReviewDevice | null>(null);
  const [form, setForm] = useState<HomeEquipmentForm | null>(null);
  const [tried, setTried] = useState(false);

  const entry = open ? (review.list?.devices.find((d) => d.device === open) ?? null) : null;
  const missing: Missing | null = entry?.status === 'missing' ? entry : null;
  // What the owner typed lives only here, and goes when the panel closes or the person is no longer offered it.
  const listed = review.list !== null;
  useEffect(() => {
    if (!shown || (open && listed && !missing && steps.step.status !== 'confirming')) {
      setOpen(null);
      setForm(null);
      setTried(false);
    }
  }, [shown, open, listed, missing, steps.step.status]);
  const said = shown ? saidOf(steps.step, w, o) : null;
  const saidText = said?.text ?? null;
  // A screen reader hears each answer once.
  useEffect(() => {
    if (saidText) AccessibilityInfo.announceForAccessibility(saidText);
  }, [saidText]);

  if (!shown) return null;
  const list = review.list;
  if (list && list.devices.length === 0) return null;
  const blocked = !connected || review.reading || steps.busy;

  const start = (device: EquipmentReviewDevice) => {
    steps.reset();
    setOpen(device);
    setForm(homeEquipmentForm(device));
    setTried(false);
  };
  const close = () => {
    steps.reset();
    setOpen(null);
    setForm(null);
    setTried(false);
  };

  return (
    <View testID="home-equipment-card">
      <HomeCard>
        <HomeCardHead
          icon={BadgeCheck}
          title={w.title}
          sub={w.sub}
          right={
            <HomeSmallButton
              label={w.readAgain}
              onPress={review.readAgain}
              disabled={!connected || review.reading || steps.busy}
            />
          }
        />
        {!connected ? (
          <Notice said={{ tone: 'warn', text: w.offline }} testID="home-equipment-offline" />
        ) : null}
        {review.refused ? (
          <Notice
            said={{ tone: 'warn', text: homeEquipmentRefusalText(review.refused, o) }}
            testID={`home-equipment-refused-${review.refused}`}
          />
        ) : null}
        {!list && connected && review.error ? (
          <Notice
            said={{ tone: 'warn', text: homeEquipmentErrorText(review.error, o) }}
            testID="home-equipment-error"
          />
        ) : null}
        {!list && connected && !review.error && !review.refused ? (
          <Text size={14} color={theme.colors.mut} style={{ marginHorizontal: 16, marginVertical: 12 }}>
            {w.loading}
          </Text>
        ) : null}
        {said && !open ? <Notice said={said} testID={`home-equipment-said-${steps.step.status}`} /> : null}
        {list?.devices.map((d) => {
          const v = homeEquipmentEntryView(d, o);
          const reviewing = open === d.device && d.status === 'missing' && form ? form : null;
          return (
            <View key={d.device} testID={`home-equipment-row-${d.device}`}>
              <View
                style={{
                  flexDirection: 'row',
                  flexWrap: 'wrap',
                  alignItems: 'flex-start',
                  gap: 10,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <View style={{ flex: 1, minWidth: 180, gap: 3 }}>
                  <Text size={15} weight={600}>
                    {v.name}
                  </Text>
                  {v.lines.map((line) => (
                    <Text key={line} size={13.5} lh={1.45} color={theme.colors.mut}>
                      {line}
                    </Text>
                  ))}
                  {v.help ? (
                    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                      {v.help}
                    </Text>
                  ) : null}
                </View>
                <View style={{ alignItems: 'flex-end', gap: 8 }}>
                  <View
                    testID={`home-equipment-status-${d.device}-${d.status}`}
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 4,
                      borderRadius: 999,
                      backgroundColor: theme.colors.sf2,
                      borderWidth: 1,
                      borderColor: theme.colors.line,
                    }}
                  >
                    <Text
                      size={12.5}
                      weight={600}
                      color={
                        v.tone === 'ok'
                          ? theme.colors.okText
                          : v.tone === 'warn'
                            ? theme.colors.warnText
                            : theme.colors.ink2
                      }
                    >
                      {v.chip}
                    </Text>
                  </View>
                  {v.reviewable && open !== d.device ? (
                    <HomeSmallButton
                      label={w.act.review}
                      accessibilityLabel={fillWords(w.act.reviewOf, { device: v.name })}
                      onPress={() => start(d.device)}
                      disabled={blocked}
                    />
                  ) : null}
                </View>
              </View>
              {reviewing && d.status === 'missing' ? (
                steps.preview && steps.preview.device === d.device ? (
                  <PreviewPanel steps={steps} o={o} w={w} said={said} onClose={close} connected={connected} />
                ) : (
                  <FormPanel
                    entry={d}
                    form={reviewing}
                    setForm={setForm}
                    check={
                      review.revision !== null
                        ? homeEquipmentFormCheck(reviewing, d, review.revision, o)
                        : null
                    }
                    tried={tried}
                    blocked={blocked}
                    previewing={steps.step.status === 'previewing'}
                    said={said}
                    status={steps.step.status}
                    onPreview={(check) => {
                      setTried(true);
                      if (check?.request && !blocked) void steps.askPreview(check.request);
                    }}
                    onClose={close}
                    o={o}
                    w={w}
                  />
                )
              ) : null}
            </View>
          );
        })}
      </HomeCard>
    </View>
  );
}

/* Choices ------------------------------------------------------------------------------------------------------- */

function Choice({
  label,
  hint,
  checked,
  onPress,
  role,
  invalid = false,
  disabled = false,
  testID,
  children,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onPress: () => void;
  role: 'radio' | 'checkbox';
  invalid?: boolean;
  disabled?: boolean;
  testID?: string;
  children: ReactNode;
}) {
  const theme = useTheme();
  const round = role === 'radio';
  return (
    <Touchable
      testID={testID}
      accessibilityRole={role}
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ checked, disabled }}
      disabled={disabled}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 44,
        paddingVertical: 8,
        paddingHorizontal: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: invalid ? theme.colors.warn : checked ? theme.colors.ink : theme.colors.line2,
        backgroundColor: checked ? theme.colors.sf2 : theme.colors.sf,
      }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: round ? 11 : 6,
          borderWidth: 1.5,
          borderColor: checked ? theme.colors.btn : theme.colors.line2,
          backgroundColor: checked && !round ? theme.colors.btn : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {checked ? (
          round ? (
            <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: theme.colors.btn }} />
          ) : (
            <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} />
          )
        ) : null}
      </View>
      <View style={{ flex: 1, gap: 2 }}>{children}</View>
    </Touchable>
  );
}

function Lead({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.5} color={theme.colors.mut}>
      {text}
    </Text>
  );
}

function Problem({ text, testID }: { text: string | undefined; testID: string }) {
  const theme = useTheme();
  if (!text) return null;
  return (
    <Text testID={testID} size={13.5} lh={1.45} weight={600} color={theme.colors.warnText}>
      {text}
    </Text>
  );
}

function Panel({ testID, children }: { testID: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        marginHorizontal: 12,
        marginBottom: 12,
        padding: 14,
        gap: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
    >
      {children}
    </View>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text size={14.5} weight={700} accessibilityRole="header">
        {title}
      </Text>
      {children}
    </View>
  );
}

/* The form ------------------------------------------------------------------------------------------------------- */

function FormPanel({
  entry,
  form,
  setForm,
  check,
  tried,
  blocked,
  previewing,
  said,
  status,
  onPreview,
  onClose,
  o,
  w,
}: {
  entry: Missing;
  form: HomeEquipmentForm;
  setForm: (form: HomeEquipmentForm) => void;
  check: HomeEquipmentFormCheck | null;
  tried: boolean;
  blocked: boolean;
  previewing: boolean;
  said: Said | null;
  status: string;
  onPreview: (check: HomeEquipmentFormCheck | null) => void;
  onClose: () => void;
  o: HomeViewOptions;
  w: HomeEquipmentReviewWords;
}) {
  const name = homeEquipmentDeviceName(entry.device, o);
  const issues = tried && check ? check.issues : {};
  const choice = check?.choice ?? null;
  const fixFirst = tried && check ? homeEquipmentFixFirstText(check, o) : null;
  return (
    <Panel testID={`home-equipment-panel-form-${entry.device}`}>
      <View style={{ gap: 6 }}>
        <Text size={16} weight={700} accessibilityRole="header">
          {fillWords(w.form.title, { device: name })}
        </Text>
        <Lead text={w.form.lead} />
        <Lead text={w.form.noRaw} />
      </View>
      {said ? <Notice said={said} testID={`home-equipment-said-${status}`} /> : null}
      <Section title={w.form.profile}>
        {entry.choices.map((c) => {
          const cv = homeEquipmentChoiceView(c, o);
          return (
            <Choice
              key={c.profile}
              testID={`home-equipment-profile-${c.profile}`}
              role="radio"
              label={cv.name}
              hint={`${cv.takes}. ${cv.offers}`}
              checked={form.profile === c.profile}
              invalid={!!issues.profile}
              onPress={() => setForm(homeEquipmentChoose(form, c.profile))}
            >
              <Text size={14.5} weight={600}>
                {cv.name}
              </Text>
              <Lead text={cv.takes} />
              <Lead text={cv.offers} />
            </Choice>
          );
        })}
        <Problem text={issues.profile} testID="home-equipment-issue-profile" />
      </Section>
      {choice ? (
        <>
          <Section title={w.form.identity}>
            <Lead text={w.form.identityLead} />
            <IdentityField
              field="model"
              label={w.form.model}
              hint={w.form.modelHint}
              value={form.model}
              onValue={(model) => setForm({ ...form, model })}
              issue={issues.model}
              w={w}
            />
            <IdentityField
              field="serial"
              label={w.form.serial}
              hint={check?.needs.serial ? w.form.required : null}
              value={form.serial}
              onValue={(serial) => setForm({ ...form, serial })}
              none={check?.needs.serial ? undefined : form.serialNone}
              onNone={(serialNone) => setForm({ ...form, serialNone, serial: serialNone ? '' : form.serial })}
              issue={issues.serial}
              w={w}
            />
            <IdentityField
              field="firmware"
              label={w.form.firmware}
              hint={check?.needs.firmware ? w.form.required : null}
              value={form.firmware}
              onValue={(firmware) => setForm({ ...form, firmware })}
              none={check?.needs.firmware ? undefined : form.firmwareNone}
              onNone={(firmwareNone) =>
                setForm({ ...form, firmwareNone, firmware: firmwareNone ? '' : form.firmware })
              }
              issue={issues.firmware}
              w={w}
            />
          </Section>
          <Section title={w.form.writes}>
            {choice.writes.length ? (
              <>
                <Lead text={w.form.writesLead} />
                {choice.writes.map((word) => {
                  const label = homeEquipmentWriteLabel(word, o);
                  const mark = form.writes[word];
                  const invalid = !!issues.writes && (mark === undefined || !check?.undecided.length);
                  const set = (to: 'allow' | 'off') =>
                    setForm({ ...form, writes: { ...form.writes, [word]: to } });
                  return (
                    <View key={word} style={{ gap: 6 }} testID={`home-equipment-write-${word}`}>
                      <Text size={14.5} weight={600}>
                        {label}
                      </Text>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexGrow: 1, flexBasis: 130 }}>
                          <Choice
                            testID={`home-equipment-mark-${word}-allow`}
                            role="radio"
                            label={fillWords(w.form.allowOf, {
                              write: label.toLocaleLowerCase(o.locale ?? undefined),
                            })}
                            checked={mark === 'allow'}
                            invalid={invalid}
                            onPress={() => set('allow')}
                          >
                            <Text size={14}>{w.form.allow}</Text>
                          </Choice>
                        </View>
                        <View style={{ flexGrow: 1, flexBasis: 130 }}>
                          <Choice
                            testID={`home-equipment-mark-${word}-off`}
                            role="radio"
                            label={fillWords(w.form.keepOffOf, {
                              write: label.toLocaleLowerCase(o.locale ?? undefined),
                            })}
                            checked={mark === 'off'}
                            invalid={invalid}
                            onPress={() => set('off')}
                          >
                            <Text size={14}>{w.form.keepOff}</Text>
                          </Choice>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </>
            ) : (
              <Lead text={w.form.offersNone} />
            )}
            <Problem text={issues.writes} testID="home-equipment-issue-writes" />
          </Section>
        </>
      ) : (
        <Lead text={w.form.chooseFirst} />
      )}
      {fixFirst ? <Notice said={{ tone: 'warn', text: fixFirst }} testID="home-equipment-fix" /> : null}
      <View style={{ gap: 8 }}>
        <Button
          label={previewing ? w.act.previewing : w.act.preview}
          onPress={() => onPreview(check)}
          disabled={blocked || check === null}
          busy={previewing}
          wrap
        />
        <Button label={w.act.cancel} variant="secondary" onPress={onClose} disabled={previewing} wrap />
      </View>
    </Panel>
  );
}

function IdentityField({
  field,
  label,
  hint,
  value,
  onValue,
  none,
  onNone,
  issue,
  w,
}: {
  field: 'model' | 'serial' | 'firmware';
  label: string;
  hint: string | null;
  value: string;
  onValue: (value: string) => void;
  /** Whether the owner said the unit shows none; undefined where the profile needs it. */
  none?: boolean;
  onNone?: (none: boolean) => void;
  issue: string | undefined;
  w: HomeEquipmentReviewWords;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }} testID={`home-equipment-field-${field}`}>
      <Text size={14} weight={600}>
        {label}
      </Text>
      {hint ? <Lead text={hint} /> : null}
      <TextInput
        testID={`home-equipment-input-${field}`}
        value={value}
        onChangeText={onValue}
        editable={none !== true}
        accessibilityLabel={label}
        accessibilityHint={[hint, issue].filter(Boolean).join('. ') || undefined}
        accessibilityState={{ disabled: none === true }}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        maxLength={64}
        cursorColor={theme.colors.ink}
        selectionColor={theme.colors.brand}
        style={{
          minHeight: 44,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: issue ? theme.colors.warn : theme.colors.line2,
          backgroundColor: none ? theme.colors.sf2 : theme.colors.sf,
          color: theme.colors.ink,
          ...textMetrics({ size: 15, family: 'mono' }),
          includeFontPadding: false,
        }}
      />
      {none !== undefined && onNone ? (
        <Choice
          testID={`home-equipment-none-${field}`}
          role="checkbox"
          label={fillWords(w.form.shownNoneOf, { field: label.toLocaleLowerCase() })}
          checked={none}
          onPress={() => onNone(!none)}
        >
          <Text size={14}>{w.form.shownNone}</Text>
        </Choice>
      ) : null}
      <Problem text={issue} testID={`home-equipment-issue-${field}`} />
    </View>
  );
}

/* The preview ---------------------------------------------------------------------------------------------------- */

function PreviewPanel({
  steps,
  o,
  w,
  said,
  onClose,
  connected,
}: {
  steps: Steps;
  o: HomeViewOptions;
  w: HomeEquipmentReviewWords;
  said: Said | null;
  onClose: () => void;
  connected: boolean;
}) {
  const theme = useTheme();
  const preview = steps.preview;
  if (!preview) return null;
  const v = homeEquipmentPreviewView(preview, o);
  const confirming = steps.step.status === 'confirming';
  const toTick = homeEquipmentToTickText(steps.left, o);
  const tick = (key: HomeEquipmentCheckKey, label: string) => (
    <Choice
      testID={`home-equipment-tick-${key}`}
      role="checkbox"
      label={label}
      checked={steps.ticked.has(key)}
      disabled={confirming}
      onPress={() => steps.tick(key, !steps.ticked.has(key))}
    >
      <Text size={14}>{label}</Text>
    </Choice>
  );
  const fact = (key: string, label: string, value: string) => (
    <View key={key} style={{ gap: 2 }} testID={`home-equipment-identity-${key}`}>
      <Text size={13} color={theme.colors.mut}>
        {label}
      </Text>
      <Text size={15} weight={600}>
        {value}
      </Text>
    </View>
  );
  return (
    <Panel testID={`home-equipment-panel-preview-${preview.device}`}>
      <View style={{ gap: 6 }}>
        <Text size={16} weight={700} accessibilityRole="header">
          {w.preview.title}
        </Text>
        <Lead text={w.preview.lead} />
      </View>
      {said ? <Notice said={said} testID={`home-equipment-said-${steps.step.status}`} /> : null}
      <View style={{ gap: 10 }}>
        {fact('profile', w.preview.profile, v.profile)}
        {v.identity.map((row) => fact(row.key, row.label, row.value))}
      </View>
      <Section title={w.preview.allowed}>
        {v.noWrites ? (
          <View style={{ gap: 6 }} testID="home-equipment-allowed-none">
            <Lead text={v.noWrites} />
            {tick('no-writes', w.preview.checkedNone)}
          </View>
        ) : (
          v.writes.map((x) => (
            <View key={x.word} style={{ gap: 4 }} testID={`home-equipment-allowed-${x.word}`}>
              <Text size={14.5} weight={600}>
                {x.label}
              </Text>
              <Text size={14} lh={1.45}>
                {x.bounds}
              </Text>
              <Lead text={x.readback} />
              {tick(`write:${x.word}`, x.check)}
            </View>
          ))
        )}
      </Section>
      <Section title={w.preview.keptOff}>
        {v.keptOff.length ? (
          <View style={{ gap: 6 }} testID="home-equipment-kept-off">
            <Text size={14.5} weight={600}>
              {homeList(
                v.keptOff.map((x) => x.label),
                o.locale,
              )}
            </Text>
            {tick('kept-off', w.preview.checkedOff)}
          </View>
        ) : (
          <Lead text={v.keptOffNone} />
        )}
      </Section>
      <Lead text={v.holds} />
      {toTick ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2} testID="home-equipment-left">
          {toTick}
        </Text>
      ) : null}
      <View style={{ gap: 8 }}>
        <Button
          label={confirming ? w.act.confirming : w.act.confirm}
          onPress={() => void steps.confirm()}
          disabled={!steps.mayConfirm || confirming || !connected}
          busy={confirming}
          accessibilityHint={toTick ?? undefined}
          wrap
        />
        <Button label={w.act.change} variant="secondary" onPress={steps.reset} disabled={confirming} wrap />
        <Button label={w.act.cancel} variant="quiet" onPress={onClose} disabled={confirming} wrap />
      </View>
    </Panel>
  );
}
