// Philips Hue local discovery (mDNS `_hue._tcp`) and multi-step pairing (`press_button` + POST `/api`).
import { isIP } from 'node:net';
import type { HouseNativeFound, HouseSetupAnswer, HouseSetupStep } from '@whombat/core';
import { z } from 'zod';
import type { IntegrationContext, MdnsService, SetupResult } from '../integration.js';
import { HueTlsError } from './tls.js';
import type { HueTransportFactory } from './transport.js';
import {
  HUE_DEFAULT_PORT,
  type HueAuthResponseItem,
  type HueBridgeConfigV1,
  type HueBridgeResource,
  type HueClipResponse,
  type HueConfig,
  normalizeBridgeId,
  parseHueHostInput,
} from './types.js';

export const HUE_MDNS_SERVICE_TYPE = '_hue._tcp';
export const HUE_DISCOVERY_WAIT_MS = 3_000;
export const HUE_LINK_BUTTON_SECONDS = 30;
export const HUE_AUTH_POLL_INTERVAL_MS = 2_000;
export const HUE_SETUP_REQUEST_TIMEOUT_MS = 8_000;
export const HUE_DEVICETYPE = 'whombat#house';

/** Every catalog key used by Hue setup steps; phrased in English and Dutch in `TEXT.md`. */
export const HUE_TEXT_KEYS = ['hue.enter_host', 'hue.host', 'hue.host_hint', 'hue.press_link'] as const;

const HOST_FORM_STEP: HouseSetupStep = {
  kind: 'form',
  stepKey: 'hue.enter_host',
  fields: [
    {
      key: 'host',
      kind: 'host',
      labelKey: 'hue.host',
      hintKey: 'hue.host_hint',
      optional: false,
    },
  ],
};

function pressLinkStep(seconds = HUE_LINK_BUTTON_SECONDS): HouseSetupStep {
  return {
    kind: 'press_button',
    stepKey: 'hue.press_link',
    seconds,
  };
}

const HueSetupStateSchema = z.discriminatedUnion('phase', [
  z.object({ phase: z.literal('need_host') }),
  z.object({
    phase: z.literal('press_button'),
    host: z.string().min(1),
    port: z.literal(HUE_DEFAULT_PORT),
    bridgeId: z.string().regex(/^[0-9a-f]{16}$/),
    name: z.string().min(1).max(120),
    modelId: z.string().max(64).nullable(),
    seconds: z.number().int().min(5).max(600),
  }),
]);
type HueSetupState = z.infer<typeof HueSetupStateSchema>;

function clipDetail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

function txtValue(txt: Record<string, string>, key: string): string | null {
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(txt)) {
    if (k.toLowerCase() === lower) {
      const trimmed = v.trim();
      return trimmed || null;
    }
  }
  return null;
}

function isLinkLocal(addr: string): boolean {
  return addr.startsWith('169.254.') || addr.toLowerCase().startsWith('fe80:');
}

function pickBestAddress(svc: MdnsService): { host: string; score: number } | null {
  let best: { host: string; score: number } | null = null;
  for (const raw of svc.addresses) {
    const addr = raw.trim();
    if (!addr) continue;
    const family = isIP(addr);
    let score = 1;
    if (family === 4) score = isLinkLocal(addr) ? 3 : 4;
    else if (family === 6) score = isLinkLocal(addr) ? 1 : 2;
    if (!best || score > best.score) best = { host: addr, score };
  }
  if (best) return best;
  const fallback = svc.host.trim().replace(/\.$/, '');
  return fallback ? { host: fallback, score: 0 } : null;
}

/** Finds Philips Hue bridges on the local network over mDNS `_hue._tcp` (no cloud discovery). */
export async function discoverHueBridges(ctx: IntegrationContext): Promise<HouseNativeFound[]> {
  const services = await ctx.mdns(HUE_MDNS_SERVICE_TYPE, HUE_DISCOVERY_WAIT_MS);
  const byBridgeId = new Map<string, { found: HouseNativeFound; addrScore: number }>();

  for (const svc of services) {
    const bridgeId = normalizeBridgeId(txtValue(svc.txt, 'bridgeid'));
    if (!bridgeId) continue;
    if (svc.port && svc.port !== HUE_DEFAULT_PORT) continue;

    const chosen = pickBestAddress(svc);
    if (!chosen) continue;

    const modelId = txtValue(svc.txt, 'modelid');
    const name = svc.name.trim() || `Philips Hue (${bridgeId.slice(-6).toUpperCase()})`;
    const candidate: HouseNativeFound = {
      integration: 'hue',
      key: bridgeId,
      name: name.slice(0, 120),
      model: modelId ? modelId.slice(0, 120) : null,
      host: chosen.host.slice(0, 255),
      port: HUE_DEFAULT_PORT,
      alreadySetUp: false,
    };

    const existing = byBridgeId.get(bridgeId);
    if (!existing || chosen.score > existing.addrScore) {
      byBridgeId.set(bridgeId, { found: candidate, addrScore: chosen.score });
    }
  }

  return [...byBridgeId.values()]
    .map((entry) => entry.found)
    .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
}

function extractClipErrorDescription(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as HueClipResponse;
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const msgs = parsed.errors
        .map((e) => (typeof e?.description === 'string' ? e.description.trim() : ''))
        .filter(Boolean);
      if (msgs.length > 0) return msgs.join('; ');
    }
  } catch {
    // Non-JSON error body.
  }
  return null;
}

function sleepWithAbort(ctx: IntegrationContext, ms: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (ctx.signal.aborted) {
      resolve(false);
      return;
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      timer.cancel();
      ctx.signal.removeEventListener('abort', onAbort);
      resolve(ok);
    };
    const onAbort = () => finish(false);
    const timer = ctx.setTimeout(() => finish(true), ms);
    ctx.signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function probeAndIdentifyBridge(
  ctx: IntegrationContext,
  transportFactory: HueTransportFactory,
  input: {
    host: string;
    port: typeof HUE_DEFAULT_PORT;
    expectedBridgeId: string | null;
    fallbackName: string | null;
    fallbackModel: string | null;
    retryStep: HouseSetupStep;
    retryState: HueSetupState;
    linkSeconds: number;
  },
): Promise<SetupResult<HueConfig>> {
  let probe: Awaited<ReturnType<HueTransportFactory['probeCertificate']>>;
  try {
    probe = await transportFactory.probeCertificate(input.host, input.port, {
      expectedBridgeId: input.expectedBridgeId,
      timeoutMs: HUE_SETUP_REQUEST_TIMEOUT_MS,
      signal: ctx.signal,
    });
  } catch (err) {
    if (ctx.signal.aborted) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: input.retryStep,
        state: input.retryState,
      };
    }
    if (err instanceof HueTlsError) {
      if (err.code === 'untrusted_ca') {
        return {
          kind: 'error',
          errorCode: 'unsupported_model',
          detail: clipDetail(err.message),
          step: null,
          state: input.retryState,
        };
      }
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: clipDetail(err.message),
        step: input.retryStep,
        state: input.retryState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: clipDetail(err instanceof Error ? err.message : String(err)),
      step: input.retryStep,
      state: input.retryState,
    };
  }

  const transport = transportFactory.createTransport({
    host: input.host,
    port: input.port,
    bridgeId: probe.certBridgeId,
  });

  try {
    const res = await transport.request({
      method: 'GET',
      path: '/api/0/config',
      timeoutMs: HUE_SETUP_REQUEST_TIMEOUT_MS,
      signal: ctx.signal,
    });

    if (res.status === 404) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: 'HTTP 404',
        step: input.retryStep,
        state: input.retryState,
      };
    }
    if (res.status < 200 || res.status >= 300) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: clipDetail(extractClipErrorDescription(res.body) ?? `HTTP ${res.status}`),
        step: input.retryStep,
        state: input.retryState,
      };
    }

    let cfg: HueBridgeConfigV1;
    try {
      cfg = JSON.parse(res.body) as HueBridgeConfigV1;
    } catch {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: 'Bridge did not return Hue configuration JSON.',
        step: input.retryStep,
        state: input.retryState,
      };
    }

    const reportedBridgeId = normalizeBridgeId(cfg.bridgeid);
    if (!reportedBridgeId) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: 'Device did not report a Hue bridge ID.',
        step: input.retryStep,
        state: input.retryState,
      };
    }

    if (reportedBridgeId !== probe.certBridgeId) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: `Bridge ID ${reportedBridgeId} does not match certificate CN ${probe.certBridgeId}.`,
        step: input.retryStep,
        state: input.retryState,
      };
    }

    if (input.expectedBridgeId && reportedBridgeId !== input.expectedBridgeId) {
      return {
        kind: 'error',
        errorCode: 'refused',
        detail: `Found bridge ${reportedBridgeId}, expected ${input.expectedBridgeId}.`,
        step: input.retryStep,
        state: input.retryState,
      };
    }

    const modelId = cfg.modelid?.trim() || input.fallbackModel || null;
    if (modelId?.toUpperCase() === 'BSB001') {
      return {
        kind: 'error',
        errorCode: 'unsupported_model',
        detail: modelId,
        step: null,
        state: input.retryState,
      };
    }

    const name = (cfg.name?.trim() || input.fallbackName?.trim() || 'Philips Hue').slice(0, 120);
    const nextState: HueSetupState = {
      phase: 'press_button',
      host: input.host,
      port: input.port,
      bridgeId: reportedBridgeId,
      name,
      modelId,
      seconds: input.linkSeconds,
    };

    return {
      kind: 'step',
      step: pressLinkStep(input.linkSeconds),
      state: nextState,
    };
  } catch (err) {
    if (ctx.signal.aborted) {
      return {
        kind: 'error',
        errorCode: 'timed_out',
        detail: null,
        step: input.retryStep,
        state: input.retryState,
      };
    }
    if (err instanceof HueTlsError) {
      return {
        kind: 'error',
        errorCode: err.code === 'untrusted_ca' ? 'unsupported_model' : 'refused',
        detail: clipDetail(err.message),
        step: err.code === 'untrusted_ca' ? null : input.retryStep,
        state: input.retryState,
      };
    }
    return {
      kind: 'error',
      errorCode: 'not_reached',
      detail: clipDetail(err instanceof Error ? err.message : String(err)),
      step: input.retryStep,
      state: input.retryState,
    };
  } finally {
    transport.close();
  }
}

export interface HueSetupOptions {
  linkButtonSeconds?: number;
  authPollIntervalMs?: number;
}

/** Starts Hue bridge setup from an mDNS discovery hit, a typed address, or a host entry form. */
export async function beginHueSetup(
  ctx: IntegrationContext,
  from: { found: HouseNativeFound | null; host: string | null },
  transportFactory: HueTransportFactory,
  options: HueSetupOptions = {},
): Promise<SetupResult<HueConfig>> {
  const linkSeconds = options.linkButtonSeconds ?? HUE_LINK_BUTTON_SECONDS;
  const needHostState: HueSetupState = { phase: 'need_host' };

  if (from.found) {
    const expectedBridgeId = normalizeBridgeId(from.found.key);
    if (!from.found.host) {
      return { kind: 'step', step: HOST_FORM_STEP, state: needHostState };
    }
    if (from.found.port && from.found.port !== HUE_DEFAULT_PORT) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: `Unsupported bridge port ${from.found.port}; Hue bridges use HTTPS port 443.`,
        step: HOST_FORM_STEP,
        state: needHostState,
      };
    }
    return probeAndIdentifyBridge(ctx, transportFactory, {
      host: from.found.host,
      port: HUE_DEFAULT_PORT,
      expectedBridgeId,
      fallbackName: from.found.name,
      fallbackModel: from.found.model,
      retryStep: HOST_FORM_STEP,
      retryState: needHostState,
      linkSeconds,
    });
  }

  if (from.host) {
    const parsed = parseHueHostInput(from.host);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: clipDetail(`Invalid address (HTTPS port 443 only): ${from.host}`),
        step: HOST_FORM_STEP,
        state: needHostState,
      };
    }
    return probeAndIdentifyBridge(ctx, transportFactory, {
      host: parsed.host,
      port: parsed.port,
      expectedBridgeId: null,
      fallbackName: null,
      fallbackModel: null,
      retryStep: HOST_FORM_STEP,
      retryState: needHostState,
      linkSeconds,
    });
  }

  return { kind: 'step', step: HOST_FORM_STEP, state: needHostState };
}

/** Advances Hue bridge setup through host entry and link-button pairing. */
export async function continueHueSetup(
  ctx: IntegrationContext,
  rawState: unknown,
  answer: HouseSetupAnswer,
  transportFactory: HueTransportFactory,
  options: HueSetupOptions = {},
): Promise<SetupResult<HueConfig>> {
  const linkSeconds = options.linkButtonSeconds ?? HUE_LINK_BUTTON_SECONDS;
  const pollIntervalMs = options.authPollIntervalMs ?? HUE_AUTH_POLL_INTERVAL_MS;
  const parsedState = HueSetupStateSchema.safeParse(rawState);
  if (!parsedState.success) {
    return {
      kind: 'error',
      errorCode: 'failed',
      detail: null,
      step: HOST_FORM_STEP,
      state: { phase: 'need_host' } satisfies HueSetupState,
    };
  }

  const state = parsedState.data;

  if (state.phase === 'need_host') {
    if (answer.kind !== 'form' || typeof answer.values.host !== 'string') {
      return {
        kind: 'error',
        errorCode: 'failed',
        detail: null,
        step: HOST_FORM_STEP,
        state,
      };
    }
    const parsed = parseHueHostInput(answer.values.host);
    if (!parsed) {
      return {
        kind: 'error',
        errorCode: 'not_found',
        detail: clipDetail(`Invalid address (HTTPS port 443 only): ${answer.values.host}`),
        step: HOST_FORM_STEP,
        state,
      };
    }
    return probeAndIdentifyBridge(ctx, transportFactory, {
      host: parsed.host,
      port: parsed.port,
      expectedBridgeId: null,
      fallbackName: null,
      fallbackModel: null,
      retryStep: HOST_FORM_STEP,
      retryState: state,
      linkSeconds,
    });
  }

  // Phase: press_button
  const step = pressLinkStep(state.seconds);
  if (answer.kind !== 'pressed') {
    return { kind: 'error', errorCode: 'failed', detail: null, step, state };
  }

  const transport = transportFactory.createTransport({
    host: state.host,
    port: state.port,
    bridgeId: state.bridgeId,
  });

  const deadline = ctx.now() + state.seconds * 1_000;
  let lastButtonDetail: string | null = null;

  try {
    for (;;) {
      if (ctx.signal.aborted) {
        return { kind: 'error', errorCode: 'timed_out', detail: null, step, state };
      }

      let res: Awaited<ReturnType<typeof transport.request>>;
      try {
        res = await transport.request({
          method: 'POST',
          path: '/api',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ devicetype: HUE_DEVICETYPE }),
          timeoutMs: HUE_SETUP_REQUEST_TIMEOUT_MS,
          signal: ctx.signal,
        });
      } catch (err) {
        if (ctx.signal.aborted) {
          return { kind: 'error', errorCode: 'timed_out', detail: null, step, state };
        }
        if (err instanceof HueTlsError) {
          return {
            kind: 'error',
            errorCode: err.code === 'untrusted_ca' ? 'unsupported_model' : 'refused',
            detail: clipDetail(err.message),
            step: err.code === 'untrusted_ca' ? null : step,
            state,
          };
        }
        return {
          kind: 'error',
          errorCode: 'not_reached',
          detail: clipDetail(err instanceof Error ? err.message : String(err)),
          step,
          state,
        };
      }

      if (res.status === 404) {
        return {
          kind: 'error',
          errorCode: 'unsupported_model',
          detail: 'HTTP 404',
          step: null,
          state,
        };
      }
      if (res.status < 200 || res.status >= 300) {
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: clipDetail(extractClipErrorDescription(res.body) ?? `HTTP ${res.status}`),
          step,
          state,
        };
      }

      let items: HueAuthResponseItem[];
      try {
        const parsed = JSON.parse(res.body) as unknown;
        if (!Array.isArray(parsed)) throw new Error('Expected JSON array');
        items = parsed as HueAuthResponseItem[];
      } catch {
        return {
          kind: 'error',
          errorCode: 'failed',
          detail: 'Unexpected reply from Hue bridge.',
          step,
          state,
        };
      }

      const okItem = items.find((i) => typeof i?.success?.username === 'string' && i.success.username.trim());
      if (okItem?.success?.username) {
        const appKey = okItem.success.username.trim();

        // Verify that this bridge speaks CLIP API v2 before completing setup.
        let v2Check: Awaited<ReturnType<typeof transport.request>>;
        try {
          v2Check = await transport.request({
            method: 'GET',
            path: '/clip/v2/resource/bridge',
            headers: { 'hue-application-key': appKey },
            timeoutMs: HUE_SETUP_REQUEST_TIMEOUT_MS,
            signal: ctx.signal,
          });
        } catch (err) {
          if (ctx.signal.aborted) {
            return { kind: 'error', errorCode: 'timed_out', detail: null, step, state };
          }
          if (err instanceof HueTlsError) {
            return {
              kind: 'error',
              errorCode: err.code === 'untrusted_ca' ? 'unsupported_model' : 'refused',
              detail: clipDetail(err.message),
              step: err.code === 'untrusted_ca' ? null : step,
              state,
            };
          }
          return {
            kind: 'error',
            errorCode: 'not_reached',
            detail: clipDetail(err instanceof Error ? err.message : String(err)),
            step,
            state,
          };
        }

        if (v2Check.status === 404) {
          return {
            kind: 'error',
            errorCode: 'unsupported_model',
            detail: 'CLIP API v2 is not supported on this Hue bridge.',
            step: null,
            state,
          };
        }
        if (v2Check.status === 401 || v2Check.status === 403) {
          return {
            kind: 'error',
            errorCode: 'refused',
            detail: clipDetail(extractClipErrorDescription(v2Check.body) ?? `HTTP ${v2Check.status}`),
            step,
            state,
          };
        }
        if (v2Check.status < 200 || v2Check.status >= 300) {
          return {
            kind: 'error',
            errorCode: 'failed',
            detail: clipDetail(extractClipErrorDescription(v2Check.body) ?? `HTTP ${v2Check.status}`),
            step,
            state,
          };
        }

        try {
          const parsedV2 = JSON.parse(v2Check.body) as HueClipResponse<HueBridgeResource>;
          const v2BridgeId = normalizeBridgeId(parsedV2.data?.[0]?.bridge_id);
          if (v2BridgeId && v2BridgeId !== state.bridgeId) {
            return {
              kind: 'error',
              errorCode: 'refused',
              detail: `Bridge ID ${v2BridgeId} does not match ${state.bridgeId}.`,
              step,
              state,
            };
          }
        } catch {
          // If the bridge answered 200 without bridge_id details, proceed with the verified /api/0/config ID.
        }

        const config: HueConfig = {
          bridgeId: state.bridgeId,
          host: state.host,
          port: state.port,
          appKey,
          name: state.name,
          modelId: state.modelId,
        };
        return {
          kind: 'done',
          config,
          title: state.name,
          uniqueKey: state.bridgeId,
        };
      }

      const errItem = items.find((i) => i?.error);
      if (errItem?.error) {
        const desc = errItem.error.description ?? '';
        const isNotPressed = errItem.error.type === 101 || /link button not pressed/i.test(desc);
        if (isNotPressed) {
          lastButtonDetail = desc || 'link button not pressed';
          const remaining = deadline - ctx.now();
          if (remaining <= 0) {
            return {
              kind: 'error',
              errorCode: 'button_not_pressed',
              detail: clipDetail(lastButtonDetail),
              step,
              state,
            };
          }
          const ok = await sleepWithAbort(ctx, Math.min(pollIntervalMs, remaining));
          if (!ok) {
            return { kind: 'error', errorCode: 'timed_out', detail: null, step, state };
          }
          continue;
        }
        return {
          kind: 'error',
          errorCode: 'refused',
          detail: clipDetail(desc || `Hue error ${errItem.error.type ?? ''}`),
          step,
          state,
        };
      }

      return {
        kind: 'error',
        errorCode: 'failed',
        detail: 'Unexpected reply from Hue bridge.',
        step,
        state,
      };
    }
  } finally {
    transport.close();
  }
}
