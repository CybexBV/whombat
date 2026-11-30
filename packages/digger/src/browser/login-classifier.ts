/**
 * Login and one-time-code form control classifier plus guarded page-side scripts for Vault autofill.
 *
 * Every script that inspects, focuses, writes, or verifies a credential runs in strict mode,
 * pierces open shadow roots, resolves target fields exclusively by per-operation nonce stamps,
 * re-asserts `window.location.origin` synchronously before touching any value, and returns
 * null-prototype verdicts (`{ __proto__: null, ... }`) containing only counts and status codes —
 * never secret values.
 */

export const INSPECTION_STAMP_ATTR = 'data-digger-vault-slot';

export const LOGIN_AUTOFILL_TOKENS = ['username', 'email', 'tel', 'current-password'] as const;
export type LoginToken = (typeof LOGIN_AUTOFILL_TOKENS)[number];

const EXCLUDED_AUTOCOMPLETE = new Set(['new-password', 'one-time-code']);
const RE_EXCLUDED_PASSWORD = /\b(?:new|confirm|create|repeat)\s*password\b/;
const RE_EMAIL = /\b(?:e[\s-]?mail|email address)\b/;
const RE_TEL = /\b(?:phone|telephone|mobile)\b/;
const RE_USERNAME = /\b(?:user\s*name|username|login|account|member|membership|mileageplus)\b/;
const RE_OTP =
  /\b(?:one[\s-]?time|verification|security|auth(?:entication|enticator)?|2fa|two[\s-]?factor|mfa|totp|otp|passcode|sms)\b.*\b(?:code|pin|token)\b|\b(?:otp|totp|2fa|mfa|verification\s*code|passcode)\b/;
const RE_PHONE = /^(?:\(\s*)?\+?[\d\s().-]+$/;

export interface LoginControl {
  readonly autocomplete: string;
  readonly formIndex: number | null;
  readonly index: number;
  readonly label: string;
  readonly name: string;
  readonly type: string;
  readonly maxLength: number | null;
}

export interface ClassifiedControl {
  readonly control: LoginControl;
  readonly score: number;
  readonly token: LoginToken | 'one-time-code';
}

export interface FillTarget {
  readonly index: number;
  readonly token: LoginToken | 'one-time-code';
  readonly value: string;
}

function normalizeText(value: string): string {
  return value
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function searchable(control: LoginControl): string {
  return normalizeText([control.name, control.label].filter(Boolean).join(' '));
}

export function parseLoginControl(raw: Record<string, unknown>): LoginControl {
  const formIndexRaw = raw.formIndex ?? raw.form_index;
  const maxLengthRaw = raw.maxLength ?? raw.max_length;
  return {
    autocomplete: String(raw.autocomplete ?? ''),
    formIndex: typeof formIndexRaw === 'number' && Number.isFinite(formIndexRaw) ? formIndexRaw : null,
    index: typeof raw.index === 'number' && Number.isFinite(raw.index) ? raw.index : 0,
    label: String(raw.label ?? ''),
    name: String(raw.name ?? ''),
    type: String(raw.type ?? ''),
    maxLength: typeof maxLengthRaw === 'number' && Number.isFinite(maxLengthRaw) ? maxLengthRaw : null,
  };
}

export function looksLikePhone(identifier: string): boolean {
  if (!RE_PHONE.test(identifier)) return false;
  let digits = 0;
  for (const ch of identifier) {
    if (ch >= '0' && ch <= '9') digits += 1;
  }
  return digits >= 7;
}

/** Hard exclusions: fields that are never login targets (`new-password`, `one-time-code`, confirm password). */
export function isExcludedLoginControl(control: LoginControl): boolean {
  const tokens = control.autocomplete.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.some((t) => EXCLUDED_AUTOCOMPLETE.has(t))) return true;
  return RE_EXCLUDED_PASSWORD.test(searchable(control));
}

/** Classifies a single visible input as a login target, or `null` if it is not one. */
export function classifyLoginControl(control: LoginControl): ClassifiedControl | null {
  const tokens = control.autocomplete.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.some((t) => EXCLUDED_AUTOCOMPLETE.has(t))) return null;
  for (const token of LOGIN_AUTOFILL_TOKENS) {
    if (tokens.includes(token)) {
      return { control, score: 100, token };
    }
  }
  if (isExcludedLoginControl(control)) return null;

  const text = searchable(control);
  if (control.type === 'password') return { control, score: 90, token: 'current-password' };
  if (control.type === 'email') return { control, score: 85, token: 'email' };
  if (control.type === 'tel') return { control, score: 85, token: 'tel' };
  if (RE_EMAIL.test(text)) return { control, score: 75, token: 'email' };
  if (RE_TEL.test(text)) return { control, score: 75, token: 'tel' };
  if (RE_USERNAME.test(text)) return { control, score: 70, token: 'username' };
  return null;
}

/** Identifies second-factor / one-time-code inputs, including single-character split boxes. */
export function classifyOtpControls(controls: readonly LoginControl[]): ClassifiedControl[] {
  const out: ClassifiedControl[] = [];
  for (const c of controls) {
    const tokens = c.autocomplete.toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.includes('one-time-code')) {
      out.push({ control: c, score: 100, token: 'one-time-code' });
      continue;
    }
    if (!['text', 'tel', 'number', 'password', ''].includes(c.type)) continue;
    if (RE_OTP.test(searchable(c))) {
      out.push({ control: c, score: 70, token: 'one-time-code' });
    }
  }
  return out;
}

/** Selects the highest-scoring `current-password` control (DOM order breaks ties). */
export function selectPasswordFill(classified: readonly ClassifiedControl[], password: string): FillTarget[] {
  if (!password) return [];
  const passwords = classified.filter((c) => c.token === 'current-password');
  if (passwords.length === 0) return [];
  passwords.sort((a, b) => b.score - a.score || a.control.index - b.control.index);
  const best = passwords[0] as ClassifiedControl;
  return [{ index: best.control.index, token: 'current-password', value: password }];
}

/**
 * Picks the username/email/phone control matching a login's password form (or the best classified
 * identifier control on an identifier-only first step).
 */
export function selectIdentifierFill(
  classified: readonly ClassifiedControl[],
  controls: readonly LoginControl[],
  passwordFill: readonly FillTarget[],
  identifier: string,
  identifierType?: 'email' | 'username' | 'phone' | null,
): FillTarget[] {
  if (!identifier) return [];
  const phone = identifierType === 'phone';
  const anchor = passwordFill[0]?.index ?? null;
  const form =
    anchor !== null ? (classified.find((c) => c.control.index === anchor)?.control.formIndex ?? null) : null;

  const fields = classified.filter(
    (c) =>
      (c.token === 'username' || c.token === 'email' || c.token === 'tel') &&
      (anchor === null || c.control.formIndex === form) &&
      (c.score === 100 || classifyOtpControls([c.control]).length === 0),
  );
  if (fields.length > 0) {
    fields.sort(
      (a, b) =>
        Number(a.control.formIndex !== form) - Number(b.control.formIndex !== form) ||
        b.score - a.score ||
        a.control.index - b.control.index,
    );
    const best = fields[0] as ClassifiedControl;
    return [
      { index: best.control.index, token: phone ? 'tel' : (best.token as LoginToken), value: identifier },
    ];
  }
  if (anchor === null) return [];

  // Fallback: single unclassified non-excluded text/email/tel input in the password's form.
  const taken = new Set(passwordFill.map((f) => f.index));
  const candidates = controls.filter(
    (c) =>
      !taken.has(c.index) &&
      (c.type === 'text' || c.type === 'tel' || c.type === 'email') &&
      c.formIndex === form &&
      !isExcludedLoginControl(c) &&
      classifyOtpControls([c]).length === 0,
  );
  if (candidates.length !== 1) return [];
  return [
    { index: (candidates[0] as LoginControl).index, token: phone ? 'tel' : 'username', value: identifier },
  ];
}

/**
 * Builds OTP fill instructions: spreads across adjacent `maxlength=1` boxes in the same form when
 * their count matches `code.length`, otherwise writes the whole code into the highest-scoring box.
 */
export function buildOtpFills(otpControls: readonly ClassifiedControl[], code: string): FillTarget[] {
  if (otpControls.length === 0 || !code) return [];
  const best = [...otpControls].sort(
    (a, b) => b.score - a.score || a.control.index - b.control.index,
  )[0] as ClassifiedControl;
  const boxes = otpControls
    .filter((c) => c.control.maxLength === 1)
    .sort((a, b) => a.control.index - b.control.index);
  const sameForm = new Set(boxes.map((b) => b.control.formIndex)).size === 1;
  const adjacent = boxes.every(
    (b, idx) => idx === 0 || b.control.index - (boxes[idx - 1] as ClassifiedControl).control.index === 1,
  );
  if (boxes.length === code.length && sameForm && adjacent) {
    return boxes.map((b, idx) => ({
      index: b.control.index,
      token: 'one-time-code',
      value: code[idx] as string,
    }));
  }
  return [{ index: best.control.index, token: 'one-time-code', value: code }];
}

/* Page-side JS builders ------------------------------------------------------------------------------------------- */

/** Deep shadow-piercing probe to detect whether a tab holds a matching selector. */
export function buildDeepProbeJs(selector: string): string {
  return `((s) => { const w = (r) => r.querySelector(s) || Array.from(r.querySelectorAll('*')).some((e) => e.shadowRoot && w(e.shadowRoot)); return !!w(document); })(${JSON.stringify(selector)})`;
}

export const LOGIN_TAB_PROBE_JS = buildDeepProbeJs('input[type=password]');
export const OTP_TAB_PROBE_JS = buildDeepProbeJs(
  'input[autocomplete=one-time-code], input[name*=otp i], input[name*=code i], input[id*=otp i], input[id*=code i], input[name*=totp i], input[aria-label*=code i]',
);
export const FRAME_PROBE_JS = buildDeepProbeJs('iframe, frame, object, embed');

const WALK_ROOTS_JS = `
  const roots = [];
  (function walk(root) {
    roots.push(root);
    for (const e of root.querySelectorAll("*")) if (e.shadowRoot) walk(e.shadowRoot);
  })(document);
  const find = (selector) => roots.flatMap((r) => Array.from(r.querySelectorAll(selector)));
`;

function originGuardJs(expectedOrigin: string): string {
  return `
  "use strict";
  if (window.location.origin !== ${JSON.stringify(expectedOrigin)}) {
    return { __proto__: null, refused: "origin_changed", found: window.location.origin };
  }`;
}

/** Inspects visible inputs/selects across open shadow roots and stamps each with `nonce`. */
export function buildInspectionJs(nonce: string): string {
  const attr = `${INSPECTION_STAMP_ATTR}-${nonce}`;
  return `(() => {
  "use strict";
  const attr = ${JSON.stringify(attr)};
  const elements = [];
  const forms = [];
  (function walk(root) {
    for (const e of root.querySelectorAll("*")) {
      if (e.tagName === "INPUT" || e.tagName === "SELECT") elements.push(e);
      else if (e.tagName === "FORM") forms.push(e);
      if (e.shadowRoot) walk(e.shadowRoot);
    }
  })(document);
  elements.forEach((element, index) => element.setAttribute(attr, String(index)));
  const out = elements.flatMap((element, index) => {
    if (element.disabled || element.readOnly) return [];
    if (["hidden", "submit", "button", "reset", "file", "image", "checkbox", "radio"].includes(element.type)) return [];
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || element.getClientRects().length === 0) return [];
    const labels = element.labels ? Array.from(element.labels, (l) => l.textContent || "") : [];
    const ariaText = (element.getAttribute("aria-labelledby") || "")
      .split(/\\s+/).filter(Boolean)
      .map((id) => { const r = element.getRootNode(); const n = (r.getElementById ? r.getElementById(id) : null) || document.getElementById(id); return n ? (n.textContent || "") : ""; })
      .join(" ");
    const resolvedFormIndex = element.form ? forms.indexOf(element.form) : -1;
    return [{
      autocomplete: element.getAttribute("autocomplete") || "",
      formIndex: resolvedFormIndex >= 0 ? resolvedFormIndex : null,
      index,
      maxLength: element.maxLength > 0 ? element.maxLength : null,
      label: [
        ...labels,
        element.getAttribute("aria-label") || "",
        ariaText,
        element.getAttribute("placeholder") || "",
        element.getAttribute("title") || "",
      ].join(" "),
      name: [element.name, element.id].join(" "),
      type: element.tagName === "SELECT" ? "select" : (element.type || ""),
    }];
  });
  return JSON.stringify(out);
})()`;
}

/** Asserts the page is still on `expectedOrigin`. */
export function buildOriginCheckJs(expectedOrigin: string): string {
  return `(() => {${originGuardJs(expectedOrigin)}
  return { __proto__: null, ok: true };
})()`;
}

/** Writes stamped controls with synchronous in-page origin assertion; reports counts only. */
export function buildFillJs(fills: readonly FillTarget[], expectedOrigin: string, nonce: string): string {
  const attr = `${INSPECTION_STAMP_ATTR}-${nonce}`;
  const payload = JSON.stringify(fills.map((f) => ({ index: f.index, token: f.token, value: f.value })));
  return `(() => {
  try {${originGuardJs(expectedOrigin)}
    const fills = ${payload};
    const slot = ${JSON.stringify(attr)};
    ${WALK_ROOTS_JS}
    let filled = 0;
    for (const f of fills) {
      const el = find("[" + slot + '="' + f.index + '"]')[0];
      if (!el || (f.token === "current-password" && el.type !== "password")) continue;
      try {
        el.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
        if (setter && setter.set) { setter.set.call(el, f.value); } else { el.value = f.value; }
        el.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, data: f.value, inputType: "insertText" }));
        el.dispatchEvent(new Event("change", { bubbles: true, composed: true }));
        if (el.value.length > 0) filled += 1;
      } catch (_) {}
    }
    return { __proto__: null, filled };
  } catch (_) {
    return { __proto__: null, digger_vault_eval_failed: true };
  }
})()`;
}

/** Focuses one stamped non-password control and asserts focus + absence of frames on the page. */
export function buildFocusJs(
  target: Pick<FillTarget, 'index' | 'token'>,
  expectedOrigin: string,
  nonce: string,
  refocus = true,
): string {
  const attr = `${INSPECTION_STAMP_ATTR}-${nonce}`;
  return `(() => {
  try {${originGuardJs(expectedOrigin)}
    const slot = ${JSON.stringify(attr)};
    const idx = ${JSON.stringify(target.index)};
    ${WALK_ROOTS_JS}
    const el = find("[" + slot + '="' + idx + '"]')[0];
    if (!el) return { __proto__: null, refused: "not_found" };
    if (${refocus ? 'true' : 'false'}) { try { el.focus(); el.select(); } catch (_) {} }
    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    if (active !== el) return { __proto__: null, refused: "focus_lost", tag: el.tagName, found: active ? active.tagName : null };
    const frameTags = ["IFRAME", "FRAME", "OBJECT", "EMBED"];
    if (find("*").some((e) => frameTags.includes(e.tagName))) return { __proto__: null, refused: "frame_on_page" };
    return { __proto__: null, focused: idx };
  } catch (_) {
    return { __proto__: null, digger_vault_eval_failed: true };
  }
})()`;
}

/** Reads back stamped controls to confirm the framework kept the filled values; returns counts only. */
export function buildVerifyJs(
  fills: readonly FillTarget[],
  expectedOrigin: string,
  nonce: string,
  unstamp = false,
): string {
  const attr = `${INSPECTION_STAMP_ATTR}-${nonce}`;
  const payload = JSON.stringify(fills.map((f) => ({ index: f.index, token: f.token, value: f.value })));
  return `(() => {
  try {${originGuardJs(expectedOrigin)}
    const fills = ${payload};
    const slot = ${JSON.stringify(attr)};
    ${WALK_ROOTS_JS}
    const digitsAndSeparators = (v) => /^[\\d\\s()+\\-./]*$/.test(v) && /\\d/.test(v);
    const digits = (v) => v.replace(/\\D/g, "");
    const international = (v) => /^\\s*\\(?\\s*\\+/.test(v);
    const plusOnlyLeads = (v) => (v.match(/\\+/g) || []).length === (international(v) ? 1 : 0);
    const holds = (f, shown) => {
      const want = String(f.value);
      if (shown === want) return true;
      if (f.token === "tel" && digitsAndSeparators(want) && digitsAndSeparators(shown)) {
        return plusOnlyLeads(want) && plusOnlyLeads(shown) && international(want) === international(shown) && digits(want) === digits(shown);
      }
      return false;
    };
    let landed = 0;
    let reverted = 0;
    const missing = [];
    for (const f of fills) {
      const el = find("[" + slot + '="' + f.index + '"]')[0];
      if (!el) { missing.push(f.index); continue; }
      if (holds(f, String(el.value))) landed += 1; else reverted += 1;
    }
    if (${unstamp ? 'true' : 'false'}) find("[" + slot + "]").forEach((n) => n.removeAttribute(slot));
    return { __proto__: null, landed, reverted, missing };
  } catch (_) {
    return { __proto__: null, digger_vault_eval_failed: true };
  }
})()`;
}

/** Removes this operation's inspection stamps from the page. */
export function buildUnstampJs(nonce: string): string {
  const attr = `${INSPECTION_STAMP_ATTR}-${nonce}`;
  return `(() => {
  "use strict";
  const slot = ${JSON.stringify(attr)};
  ${WALK_ROOTS_JS}
  find("[" + slot + "]").forEach((n) => n.removeAttribute(slot));
  return { __proto__: null, unstamped: true };
})()`;
}
