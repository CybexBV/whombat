/**
 * `browser_vault`: model-blind Vault login autofill over Digger's pinned browser session and the
 * pod's logins socket (bound to the turn's attempt reference).
 *
 * Actions:
 * - `list`: lists the turn's Vault login handles (`wb:<entryId>`) and metadata without secrets.
 * - `fill`: verifies exact page origin, inspects form controls with a per-operation nonce, fetches
 *   the password over the logins socket, registers the secret with the session redactor BEFORE
 *   touching the page, fills over CDP, verifies read-back, removes stamps, and reports counts only.
 * - `enter_code`: fills a one-time code (minted from a saved TOTP seed on its bound origin, or
 *   asked of the person on a card), registering the code with the redactor before touching the page.
 * - `save_login`: asks the person on a card to save a login for the current origin, registers the
 *   secret, adds it to the turn's logins, and fills the form immediately.
 * - `unlock`: refuses cleanly because external password managers stay disabled in Whombat.
 */
import { randomBytes } from 'node:crypto';
import {
  buildFillJs,
  buildFocusJs,
  buildInspectionJs,
  buildOriginCheckJs,
  buildOtpFills,
  buildUnstampJs,
  buildVerifyJs,
  type ClassifiedControl,
  classifyLoginControl,
  classifyOtpControls,
  type FillTarget,
  FRAME_PROBE_JS,
  LOGIN_TAB_PROBE_JS,
  type LoginControl,
  looksLikePhone,
  OTP_TAB_PROBE_JS,
  parseLoginControl,
  selectIdentifierFill,
  selectPasswordFill,
} from './login-classifier.js';
import {
  askPersonForCode,
  askPersonForLogin,
  fetchLoginSecret,
  type LoginsSocketOptions,
  LoginUnavailableError,
  resolveLoginsSocket,
} from './logins-client.js';
import type { BrowserSession } from './session.js';
import type { BrowserDriver, BrowserTurnAccess, BrowserTurnLogin, DriverCallOptions } from './types.js';
import { normalizeOrigin } from './url-safety.js';

const HANDLE_PREFIX = 'wb:';
const VAULT_EVAL_TIMEOUT_MS = 15_000;
const DEFAULT_VERIFY_INTERVAL_MS = 10;
const DEFAULT_VERIFY_CEILING_MS = 500;
const DEFAULT_VERIFY_STABLE_MS = 200;

const MOVED_ERROR =
  'The browser moved to another tab or reconnected since the page origin was checked. Nothing was written; retry in a moment.';

export interface VaultRunResult {
  readonly ok: boolean;
  readonly payload: Record<string, unknown>;
}

function identifierTypeOf(username: string): 'email' | 'phone' | 'username' | null {
  if (!username) return null;
  if (username.includes('@')) return 'email';
  if (looksLikePhone(username)) return 'phone';
  return 'username';
}

function parseEvalJson(value: unknown): unknown {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }
  return value;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function loginNextStep(login: BrowserTurnLogin, identifierFilled: boolean): string {
  const first =
    login.username && !identifierFilled
      ? 'Type the identifier into the username field if the form has one, then submit.'
      : 'Submit.';
  return `${first} If the site then asks for a verification code, call browser_vault action=enter_code with this handle${login.otp ? ' (a code will be generated automatically).' : '.'}`;
}

async function resolveBoundOrigin(
  driver: BrowserDriver,
  expectedOrigin: string,
  probeJs: string,
  callOpts: DriverCallOptions,
): Promise<{ ok: true; origin: string } | { ok: false; payload: Record<string, unknown> }> {
  const bound = normalizeOrigin(expectedOrigin);
  if (!bound) {
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'no_origin',
        error:
          'This Vault login has no bound origin; logins are filled only on the site they were saved for.',
      },
    };
  }
  let pageOrigin: string | null = null;
  if (driver.focusOrigin) {
    pageOrigin = await driver.focusOrigin(bound, probeJs, callOpts);
  }
  if (!pageOrigin) {
    pageOrigin = normalizeOrigin(await driver.currentUrl(callOpts));
  }
  if (!pageOrigin) {
    return {
      ok: false,
      payload: {
        success: false,
        error: 'Could not determine the current page origin. Navigate to the login page first.',
      },
    };
  }
  if (pageOrigin !== bound) {
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'origin_mismatch',
        error: `Refused: current page origin (${pageOrigin}) does not match the vault item’s bound origin (${bound}). Vault fills only run on the exact origin the credential was saved for.`,
      },
    };
  }
  return { ok: true, origin: pageOrigin };
}

async function inspectControls(
  driver: BrowserDriver,
  nonce: string,
  callOpts: DriverCallOptions,
): Promise<{ ok: true; controls: LoginControl[] } | { ok: false; error: string }> {
  const res = await driver.evaluate(buildInspectionJs(nonce), callOpts);
  if (!res.ok) {
    return { ok: false, error: `Could not inspect page inputs: ${res.error || 'eval failed'}` };
  }
  const raw = parseEvalJson(res.value);
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'Page input inspection returned no usable controls.' };
  }
  const controls: LoginControl[] = [];
  for (const item of raw) {
    if (item && typeof item === 'object' && !Array.isArray(item)) {
      controls.push(parseLoginControl(item as Record<string, unknown>));
    }
  }
  return { ok: true, controls };
}

async function safeUnstamp(
  driver: BrowserDriver,
  pin: string | null,
  nonce: string,
  timeoutMs: number,
): Promise<void> {
  // Never send unstamp to another tab if the page moved during the operation.
  if (pin !== null && driver.currentPagePin && driver.currentPagePin() !== pin) return;
  const ctrl = new AbortController();
  await driver
    .evaluate(buildUnstampJs(nonce), { signal: ctrl.signal, timeoutMs: Math.min(timeoutMs, 3_000) })
    .catch(() => {});
}

async function readBackVerify(
  driver: BrowserDriver,
  fills: readonly FillTarget[],
  expectedOrigin: string,
  nonce: string,
  pin: string | null,
  session: BrowserSession,
  callOpts: DriverCallOptions,
): Promise<{ ok: true; landed: number } | { ok: false; payload: Record<string, unknown> }> {
  const intervalMs = session.verifyTiming.intervalMs ?? DEFAULT_VERIFY_INTERVAL_MS;
  const ceilingMs = session.verifyTiming.ceilingMs ?? DEFAULT_VERIFY_CEILING_MS;
  const stableMs = session.verifyTiming.stableMs ?? DEFAULT_VERIFY_STABLE_MS;
  const expected = fills.length;
  const started = Date.now();
  let heldSince: number | null = null;
  let landed = 0;
  let reverted = 0;

  for (;;) {
    if (callOpts.signal.aborted) {
      return { ok: false, payload: { success: false, error: 'Cancelled.' } };
    }
    if (intervalMs > 0) await sleep(intervalMs, callOpts.signal);
    if (callOpts.signal.aborted) {
      return { ok: false, payload: { success: false, error: 'Cancelled.' } };
    }
    if (pin !== null && driver.currentPagePin && driver.currentPagePin() !== pin) {
      return {
        ok: false,
        payload: { success: false, error_type: 'supervisor_required', filled_fields: 0, error: MOVED_ERROR },
      };
    }

    const verify = await driver.evaluate(buildVerifyJs(fills, expectedOrigin, nonce, false), {
      ...callOpts,
      secret: true,
    });
    if (!verify.ok) {
      return {
        ok: false,
        payload: {
          success: false,
          error_type: 'fill_unverified',
          filled_fields: 0,
          error:
            'The page could not be read back; treating the fill as failed rather than claiming it landed.',
        },
      };
    }
    const parsed = parseEvalJson(verify.value);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        payload: {
          success: false,
          error_type: 'fill_unverified',
          filled_fields: 0,
          error:
            'The page could not be read back; treating the fill as failed rather than claiming it landed.',
        },
      };
    }
    const rec = parsed as Record<string, unknown>;
    if (rec.digger_vault_eval_failed) {
      return {
        ok: false,
        payload: {
          success: false,
          error_type: 'fill_unverified',
          filled_fields: 0,
          error:
            'The page could not be read back; treating the fill as failed rather than claiming it landed.',
        },
      };
    }
    if (rec.refused === 'origin_changed') {
      return {
        ok: false,
        payload: {
          success: false,
          error_type: 'origin_changed',
          filled_fields: 0,
          error: `The page left the bound origin (${expectedOrigin}) before the fill could be read back; treating it as failed.`,
        },
      };
    }
    landed = typeof rec.landed === 'number' ? rec.landed : 0;
    reverted = typeof rec.reverted === 'number' ? rec.reverted : 0;
    const now = Date.now();
    if (landed < expected) {
      heldSince = null;
      if (now - started >= ceilingMs) break;
      continue;
    }
    heldSince ??= now;
    if (now - heldSince >= stableMs) break;
  }

  if (landed < expected) {
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'fill_reverted',
        filled_fields: 0,
        error: `The page did not keep the value: ${reverted} of ${expected} field(s) reverted or were re-rendered. Nothing is filled.`,
      },
    };
  }
  return { ok: true, landed };
}

async function fillPageWithSecret(
  driver: BrowserDriver,
  session: BrowserSession,
  login: BrowserTurnLogin,
  expectedOrigin: string,
  resolvePassword: () => Promise<{ password: string; otp: string | null }>,
  callOpts: DriverCallOptions,
): Promise<VaultRunResult> {
  const pin = driver.currentPagePin ? driver.currentPagePin() : null;
  const nonce = randomBytes(8).toString('hex');

  try {
    const inspected = await inspectControls(driver, nonce, callOpts);
    if (!inspected.ok) {
      return { ok: false, payload: { success: false, error: inspected.error } };
    }

    const classified: ClassifiedControl[] = [];
    for (const control of inspected.controls) {
      const match = classifyLoginControl(control);
      if (match) classified.push(match);
    }
    if (classified.length === 0) {
      return {
        ok: false,
        payload: { success: false, error: 'No login form fields were found on the current page.' },
      };
    }

    const hasPasswordField = classified.some((c) => c.token === 'current-password');
    const idType = identifierTypeOf(login.username);
    let passwordFills: FillTarget[] = [];

    if (hasPasswordField) {
      const secret = await resolvePassword();
      // Register both password and optional OTP BEFORE any byte touches the browser page.
      session.redactor.registerSecret(secret.password, {
        username: login.username || null,
        blockInUrls: true,
      });
      if (secret.otp) {
        session.redactor.registerSecret(secret.otp, { blockInUrls: false });
      }
      passwordFills = selectPasswordFill(classified, secret.password);
    }

    const identifierFills = selectIdentifierFill(
      classified,
      inspected.controls,
      passwordFills,
      login.username,
      idType,
    );
    const allFills = [...passwordFills, ...identifierFills];
    if (allFills.length === 0) {
      return {
        ok: false,
        payload: { success: false, error: 'No fillable login field matched the saved item on this page.' },
      };
    }

    if (pin !== null && driver.currentPagePin && driver.currentPagePin() !== pin) {
      return {
        ok: false,
        payload: { success: false, error_type: 'supervisor_required', filled_fields: 0, error: MOVED_ERROR },
      };
    }

    // Check origin before any write, then write password via guarded JS (never keystrokes).
    const originOk = await driver.evaluate(buildOriginCheckJs(expectedOrigin), { ...callOpts, secret: true });
    const originParsed = parseEvalJson(originOk.value) as Record<string, unknown> | null;
    if (!originOk.ok || originParsed?.refused === 'origin_changed') {
      return {
        ok: false,
        payload: {
          success: false,
          error_type: 'origin_changed',
          filled_fields: 0,
          error: `Refused: the page navigated away from the bound origin (${expectedOrigin}) before the fill could run. Nothing was written.`,
        },
      };
    }

    // Use trusted typing for the non-secret identifier when supported and no frames can steal focus.
    let useTrustedIdentifier = false;
    if (identifierFills.length > 0 && driver.insertText) {
      const frames = await driver.evaluate(FRAME_PROBE_JS, callOpts);
      useTrustedIdentifier = frames.ok && frames.value !== true;
    }

    const jsFills = useTrustedIdentifier ? passwordFills : allFills;
    if (jsFills.length > 0) {
      const fillRes = await driver.evaluate(buildFillJs(jsFills, expectedOrigin, nonce), {
        ...callOpts,
        secret: true,
      });
      const parsed = parseEvalJson(fillRes.value) as Record<string, unknown> | null;
      if (!fillRes.ok || parsed?.digger_vault_eval_failed) {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'eval_failed',
            error: 'The browser could not run the vault script.',
          },
        };
      }
      if (parsed?.refused === 'origin_changed') {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'origin_changed',
            filled_fields: 0,
            error: `Refused: the page navigated away from the bound origin (${expectedOrigin}) before the fill could run. Nothing was written.`,
          },
        };
      }
      if (typeof parsed?.filled !== 'number' || parsed.filled === 0) {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'fill_not_written',
            filled_fields: 0,
            error: 'No field accepted the write: nothing was filled on this page.',
          },
        };
      }
    }

    if (useTrustedIdentifier && driver.insertText) {
      for (const target of identifierFills) {
        if (pin !== null && driver.currentPagePin && driver.currentPagePin() !== pin) {
          return {
            ok: false,
            payload: {
              success: false,
              error_type: 'supervisor_required',
              filled_fields: 0,
              error: MOVED_ERROR,
            },
          };
        }
        const focus = await driver.evaluate(buildFocusJs(target, expectedOrigin, nonce, true), {
          ...callOpts,
          secret: true,
        });
        const focusRec = parseEvalJson(focus.value) as Record<string, unknown> | null;
        if (!focus.ok || focusRec?.focused !== target.index) {
          // Fall back to guarded JS write for the identifier if focus couldn't be guaranteed.
          const fallback = await driver.evaluate(buildFillJs([target], expectedOrigin, nonce), {
            ...callOpts,
            secret: true,
          });
          const fbRec = parseEvalJson(fallback.value) as Record<string, unknown> | null;
          if (!fallback.ok || fbRec?.refused === 'origin_changed' || fbRec?.digger_vault_eval_failed) {
            return {
              ok: false,
              payload: {
                success: false,
                error_type: fbRec?.refused === 'origin_changed' ? 'origin_changed' : 'fill_unverified',
                filled_fields: 0,
                error: 'Could not fill the login identifier safely.',
              },
            };
          }
          continue;
        }
        await driver.insertText(target.value, callOpts);
      }
    }

    const verified = await readBackVerify(driver, allFills, expectedOrigin, nonce, pin, session, callOpts);
    if (!verified.ok) return { ok: false, payload: verified.payload };

    return {
      ok: true,
      payload: {
        success: true,
        filled_fields: verified.landed,
        backend: 'wb',
        kind: 'login',
        origin: expectedOrigin,
        identifier_filled: identifierFills.length > 0,
        next: loginNextStep(login, identifierFills.length > 0),
      },
    };
  } finally {
    await safeUnstamp(driver, pin, nonce, callOpts.timeoutMs);
  }
}

export async function runBrowserVault(
  input: Record<string, unknown>,
  options: {
    readonly session: BrowserSession;
    readonly access: BrowserTurnAccess;
    readonly attemptRef?: string;
    readonly signal: AbortSignal;
  },
): Promise<VaultRunResult> {
  const { session, access, attemptRef, signal } = options;
  const action = String(input.action ?? '').trim();
  const rawHandle = String(input.handle ?? input.entryId ?? input.entry_id ?? '').trim();
  const label = String(input.label ?? '').trim();
  const target = input.target === undefined ? 'browser' : String(input.target);

  if (action === 'list') {
    const logins = session.listLogins(access.logins);
    const items = logins.map((login) => {
      const idType = identifierTypeOf(login.username);
      return {
        handle: `${HANDLE_PREFIX}${login.entryId}`,
        backend: 'wb',
        label: login.name.slice(0, 80) || login.entryId,
        kind: 'login',
        origin: login.origin || null,
        available: true,
        ...(login.otp ? { two_factor: 'automatic' } : {}),
        ...(login.username ? { identifier: login.username, identifier_type: idType } : {}),
      };
    });
    return {
      ok: true,
      payload: {
        success: true,
        items,
        ...(items.length === 0
          ? {
              hint: 'No saved logins. On a login page, call browser_vault action=save_login to ask the person to save one. Never type a password yourself or ask for one in chat.',
            }
          : {}),
      },
    };
  }

  if (action === 'unlock') {
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'unlock_unavailable',
        error: 'External password managers are disabled in Whombat; logins come from Whombat Vault.',
      },
    };
  }

  if (action !== 'fill' && action !== 'save_login' && action !== 'enter_code') {
    return {
      ok: false,
      payload: {
        success: false,
        error: `Unknown action ${JSON.stringify(action)}; use list, fill, save_login, enter_code or unlock.`,
      },
    };
  }

  if (target !== 'browser') {
    return {
      ok: false,
      payload: { success: false, error_type: 'invalid_target', error: 'target must be "browser".' },
    };
  }

  const driver = session.getDriver(access);
  const callOpts: DriverCallOptions = { signal, timeoutMs: VAULT_EVAL_TIMEOUT_MS };
  const socketOpts: LoginsSocketOptions = {
    socketPath: access.loginsSocket,
    attemptRef: attemptRef ?? session.attemptRef,
    signal,
    env: session.env,
  };

  if (action === 'fill') {
    const login = session.findLogin(rawHandle, access.logins);
    if (!login) {
      return {
        ok: false,
        payload: {
          success: false,
          error: `No vault item with handle ${JSON.stringify(rawHandle)}. Use browser_vault action=list.`,
        },
      };
    }

    const bound = await resolveBoundOrigin(driver, login.origin, LOGIN_TAB_PROBE_JS, callOpts);
    if (!bound.ok) return { ok: false, payload: bound.payload };

    try {
      return await fillPageWithSecret(
        driver,
        session,
        login,
        bound.origin,
        () => fetchLoginSecret(login.entryId, socketOpts),
        callOpts,
      );
    } catch (err) {
      if (err instanceof LoginUnavailableError) {
        return { ok: false, payload: { success: false, error: err.message } };
      }
      throw err;
    }
  }

  if (action === 'enter_code') {
    const login = rawHandle ? session.findLogin(rawHandle, access.logins) : null;
    let pageOrigin: string;
    if (login) {
      const bound = await resolveBoundOrigin(driver, login.origin, OTP_TAB_PROBE_JS, callOpts);
      if (!bound.ok) {
        if (bound.payload.error_type === 'origin_mismatch') {
          bound.payload.next =
            'If this page asks for the code of a different account, call enter_code without a handle so the person is asked.';
        }
        return { ok: false, payload: bound.payload };
      }
      pageOrigin = bound.origin;
    } else {
      const focused = driver.focusOrigin ? await driver.focusOrigin('', OTP_TAB_PROBE_JS, callOpts) : null;
      const current = focused ?? normalizeOrigin(await driver.currentUrl(callOpts));
      if (!current) {
        return { ok: false, payload: { success: false, error: 'No page with a code field is open.' } };
      }
      pageOrigin = current;
    }

    const pin = driver.currentPagePin ? driver.currentPagePin() : null;
    const nonce = randomBytes(8).toString('hex');
    try {
      const inspected = await inspectControls(driver, nonce, callOpts);
      if (!inspected.ok) {
        return { ok: false, payload: { success: false, error: inspected.error } };
      }
      const otpControls = classifyOtpControls(inspected.controls);
      if (otpControls.length === 0) {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'no_code_field',
            error:
              'No one-time-code field on the current page. If the site wants a passkey, hardware key or an approval tap in an app, tell the person to complete it on their device and wait for the page to move on.',
          },
        };
      }

      let code: string | null = null;
      let source: 'wb' | 'user' = 'user';
      if (login?.otp) {
        try {
          const secret = await fetchLoginSecret(login.entryId, socketOpts);
          if (secret.password) {
            session.redactor.registerSecret(secret.password, {
              username: login.username || null,
              blockInUrls: true,
            });
          }
          if (secret.otp) {
            code = secret.otp;
            source = 'wb';
          }
        } catch (err) {
          if (err instanceof LoginUnavailableError && err.cancelled) {
            return { ok: false, payload: { success: false, error: 'Cancelled.' } };
          }
          return {
            ok: false,
            payload: {
              success: false,
              error: err instanceof Error ? err.message : 'Whombat couldn’t get the one-time code.',
            },
          };
        }
      }

      if (!code) {
        if (!resolveLoginsSocket(socketOpts.socketPath, socketOpts.env)) {
          return {
            ok: false,
            payload: {
              success: false,
              error_type: 'prompt_unavailable',
              error: `${pageOrigin} asks for a one-time code and this turn cannot ask the person. Save an authenticator key in Whombat Vault so codes can be generated automatically.`,
            },
          };
        }
        try {
          const asked = await askPersonForCode(pageOrigin, socketOpts);
          if (!asked.ok) {
            return {
              ok: false,
              payload: { success: false, error_type: 'code_declined', error: asked.error },
            };
          }
          // Register raw user input before stripping spaces/dashes too.
          session.redactor.registerSecret(asked.code, { blockInUrls: false });
          code = asked.code.replace(/[\s-]+/g, '');
          source = 'user';
        } catch (err) {
          if (err instanceof LoginUnavailableError && err.cancelled) {
            return { ok: false, payload: { success: false, error: 'Cancelled.' } };
          }
          return {
            ok: false,
            payload: {
              success: false,
              error_type: 'code_declined',
              error: err instanceof Error ? err.message : 'The person did not enter a code.',
            },
          };
        }
      }

      if (!code) {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'code_declined',
            error: 'The person did not enter a code. Do not ask again this turn.',
          },
        };
      }

      // Register the OTP with the redactor BEFORE writing it into the page.
      session.redactor.registerSecret(code, { blockInUrls: false });

      if (pin !== null && driver.currentPagePin && driver.currentPagePin() !== pin) {
        return {
          ok: false,
          payload: { success: false, error_type: 'supervisor_required', error: MOVED_ERROR },
        };
      }

      const otpFills = buildOtpFills(otpControls, code);
      const fillRes = await driver.evaluate(buildFillJs(otpFills, pageOrigin, nonce), {
        ...callOpts,
        secret: true,
      });
      const parsed = parseEvalJson(fillRes.value) as Record<string, unknown> | null;
      if (!fillRes.ok || parsed?.digger_vault_eval_failed) {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'eval_failed',
            error: 'The browser could not fill the code.',
          },
        };
      }
      if (parsed?.refused === 'origin_changed') {
        return {
          ok: false,
          payload: {
            success: false,
            error_type: 'origin_changed',
            error: 'The page navigated before the code could be entered. Nothing was written.',
          },
        };
      }
      const filled = typeof parsed?.filled === 'number' ? parsed.filled : 0;
      return {
        ok: filled > 0,
        payload: {
          success: filled > 0,
          filled_fields: filled,
          origin: pageOrigin,
          source,
          next: 'Submit the form (many sites auto-submit when the last digit lands).',
        },
      };
    } finally {
      await safeUnstamp(driver, pin, nonce, callOpts.timeoutMs);
    }
  }

  // action === 'save_login'
  const focused = driver.focusOrigin ? await driver.focusOrigin('', LOGIN_TAB_PROBE_JS, callOpts) : null;
  const origin = focused ?? normalizeOrigin(await driver.currentUrl(callOpts));
  if (!origin) {
    return {
      ok: false,
      payload: {
        success: false,
        error: 'Open the site’s login page first; the login is saved for that page’s origin.',
      },
    };
  }
  if (!resolveLoginsSocket(socketOpts.socketPath, socketOpts.env)) {
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'prompt_unavailable',
        error: `This turn cannot ask the person for a login for ${origin}. Ask them to add it in Settings → Vault.`,
      },
    };
  }

  let asked: Awaited<ReturnType<typeof askPersonForLogin>>;
  try {
    asked = await askPersonForLogin(origin, socketOpts);
  } catch (err) {
    if (err instanceof LoginUnavailableError && err.cancelled) {
      return { ok: false, payload: { success: false, error: 'Cancelled.' } };
    }
    return {
      ok: false,
      payload: {
        success: false,
        error_type: 'save_declined',
        error: err instanceof Error ? err.message : 'The person chose not to save a login for this site.',
      },
    };
  }
  if (!asked.ok) {
    return {
      ok: false,
      payload: { success: false, error_type: 'save_declined', error: asked.error },
    };
  }

  // Register the newly saved password immediately before touching anything else.
  session.redactor.registerSecret(asked.password, { username: asked.identifier, blockInUrls: true });

  const host = origin.split('://', 2)[1] ?? origin;
  const savedLogin: BrowserTurnLogin = {
    entryId: asked.entryId,
    name: label || host,
    origin,
    username: asked.identifier,
    otp: false,
  };
  session.addLogin(savedLogin);

  const filled = await fillPageWithSecret(
    driver,
    session,
    savedLogin,
    origin,
    async () => ({ password: asked.password, otp: null }),
    callOpts,
  );
  const idType = identifierTypeOf(asked.identifier) ?? 'username';
  const fillNext = typeof filled.payload.next === 'string' ? filled.payload.next : '';
  return {
    ok: true,
    payload: {
      success: true,
      handle: `${HANDLE_PREFIX}${asked.entryId}`,
      origin,
      identifier: asked.identifier,
      identifier_type: idType,
      fill: filled.payload,
      next:
        fillNext ||
        'The login is saved but the fill did not land (see fill); call browser_vault action=fill with this handle once the form is ready.',
    },
  };
}
