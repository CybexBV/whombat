/**
 * Sign in once for Picnic (docs/decisions/picnic.md): exchanges email, password (MD5-hashed as Picnic’s mobile app
 * sends it) and an SMS two-step code when Picnic asks for Picnic’s long-lived `x-picnic-auth` token. The password
 * lives only inside this call and is never stored.
 *
 * Uses one deterministic 16-hex-char device id per burrow (`picnicDeviceId`) so re-signing in presents the same
 * device to Picnic instead of looking like a new phone each time.
 */
import { createHash } from 'node:crypto';
import { PICNIC_AGENT, PICNIC_USER_AGENT } from '@whombat/core';
import { cleanCode, headerOf, isObject, jsonObject, stringAt, unexpectedAnswer } from './network-support';
import {
  needSecondFactor,
  type Provisioner,
  type ProvisionInput,
  type ProvisionResponse,
  refuseSignIn,
} from './types';

const CLIENT_ID = 30100;
const FALLBACK_DEVICE_ID = '3C417201548B2E3B';

const WRONG_PASSWORD = 'Wrong email or password.';
const WRONG_CODE = 'That code didn’t work. Check the SMS and try again.';
const LOCKED = 'Picnic paused sign-ins for a moment. Wait a few minutes, then try again.';
const SMS_PROMPT = 'Enter the 6-digit code Picnic just sent by SMS.';
const NEW_SMS_PROMPT = 'That sign-in expired. Enter the new 6-digit code Picnic just sent by SMS.';

/** Stable 16-hex-char `x-picnic-did` derived from the burrow's client id (`provisionClientId`). */
export function picnicDeviceId(clientId: string): string {
  const hex = clientId.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
  return hex.length >= 16 ? hex.slice(-16) : FALLBACK_DEVICE_ID;
}

/** Accept-Language header matching Picnic's country code (`nl`, `de`, `fr`). */
export function picnicAcceptLanguage(country: string | undefined): string {
  const c = (country ?? 'nl').toLowerCase();
  if (c === 'de') return 'de';
  if (c === 'fr') return 'fr';
  return 'nl';
}

function picnicErrorCode(res: ProvisionResponse): string | null {
  const body = jsonObject(res);
  const err = isObject(body?.error) ? body.error : null;
  return stringAt(err, 'code') ?? stringAt(body, 'code');
}

function isEdgeThrottle(res: ProvisionResponse): boolean {
  if (res.status === 429) return true;
  if (res.status !== 403) return false;
  return picnicErrorCode(res) === null;
}

function baseHeaders(input: ProvisionInput, deviceId: string, authKey?: string): Record<string, string> {
  return {
    'User-Agent': PICNIC_USER_AGENT,
    'Content-Type': 'application/json; charset=UTF-8',
    Accept: 'application/json',
    'Accept-Language': picnicAcceptLanguage(input.fields.country),
    'x-picnic-agent': PICNIC_AGENT,
    'x-picnic-did': deviceId,
    ...(authKey ? { 'x-picnic-auth': authKey } : {}),
  };
}

export const provisionPicnic: Provisioner = async (input) => {
  const deviceId = picnicDeviceId(input.clientId);
  const code = cleanCode(input.code);

  // Round 2: verify the SMS code against the provisional auth token handed back as the sealed challenge.
  if (code && input.challenge) {
    const verify = await input.fetch('/user/2fa/verify', {
      method: 'POST',
      headers: baseHeaders(input, deviceId, input.challenge),
      body: JSON.stringify({ otp: code }),
    });
    if (isEdgeThrottle(verify)) throw refuseSignIn('locked', LOCKED);
    const errCode = picnicErrorCode(verify);
    if (verify.status === 400 || errCode === 'OTP_NOT_VALID') {
      // Keep the same challenge so a typo can be fixed without sending another SMS.
      throw refuseSignIn('code', WRONG_CODE, null, input.challenge);
    }
    if (verify.status !== 401 && verify.status !== 403) {
      if (verify.status < 200 || verify.status >= 300) {
        throw unexpectedAnswer('Picnic', verify.status);
      }
      const finalKey = headerOf(verify, 'x-picnic-auth') ?? input.challenge;
      return {
        fields: {},
        secret: finalKey,
        limited: false,
        externalName: input.account.trim() || null,
        note: null,
      };
    }
    // 401/403 from `/user/2fa/verify` means the provisional token expired: fall through to sign in again and send a fresh SMS.
  }

  // Round 1: email + MD5-hashed password.
  const secret = createHash('md5').update(input.password, 'utf8').digest('hex');
  const login = await input.fetch('/user/login', {
    method: 'POST',
    headers: baseHeaders(input, deviceId),
    body: JSON.stringify({
      key: input.account.trim(),
      secret,
      client_id: CLIENT_ID,
    }),
  });
  if (isEdgeThrottle(login)) throw refuseSignIn('locked', LOCKED);
  const loginErr = picnicErrorCode(login);
  if (login.status === 401 || login.status === 403 || loginErr === 'AUTH_INVALID_CRED') {
    throw refuseSignIn('password', WRONG_PASSWORD);
  }
  if (login.status < 200 || login.status >= 300) {
    throw unexpectedAnswer('Picnic', login.status);
  }

  const authKey = headerOf(login, 'x-picnic-auth');
  if (!authKey) throw unexpectedAnswer('Picnic', login.status);

  const body = jsonObject(login);
  if (body?.second_factor_authentication_required === true) {
    // Request Picnic's SMS verification code immediately so the person only has to type the code once.
    const gen = await input.fetch('/user/2fa/generate', {
      method: 'POST',
      headers: baseHeaders(input, deviceId, authKey),
      body: JSON.stringify({ channel: 'SMS' }),
    });
    if (isEdgeThrottle(gen)) throw refuseSignIn('locked', LOCKED);
    if (gen.status < 200 || gen.status >= 300) throw unexpectedAnswer('Picnic', gen.status);
    throw needSecondFactor(code ? NEW_SMS_PROMPT : SMS_PROMPT, authKey);
  }

  return {
    fields: {},
    secret: authKey,
    limited: false,
    externalName: input.account.trim() || null,
    note: null,
  };
};
