import { z } from 'zod';
import { boundedBytes } from './binary';
import type { AuthorizeUrlInput, GoogleAppCredentials, GoogleOAuth, GoogleTokens } from './types';
import { GoogleOAuthError } from './types';

const AUTHORITY = 'https://login.microsoftonline.com/common/oauth2/v2.0';
const Token = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().positive(),
  refresh_token: z.string().optional(),
  // A refresh may leave it out: the grant's scopes stay what they were.
  scope: z.string().optional(),
});

export class MicrosoftOAuth implements GoogleOAuth {
  constructor(
    private readonly fetchImpl: typeof fetch = (url, init) => fetch(url, init),
    private readonly now = () => new Date(),
  ) {}
  authorizeUrl(input: AuthorizeUrlInput): string {
    const q = new URLSearchParams({
      client_id: input.app.clientId,
      redirect_uri: input.redirectUri,
      response_type: 'code',
      response_mode: 'query',
      scope: input.scopes.join(' '),
      state: input.state,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    if (input.loginHint) q.set('login_hint', input.loginHint);
    return `${AUTHORITY}/authorize?${q}`;
  }
  private async tokens(app: GoogleAppCredentials, params: Record<string, string>): Promise<GoogleTokens> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${AUTHORITY}/token`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(20_000),
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }),
      });
    } catch (err) {
      throw new GoogleOAuthError(
        'network',
        `Microsoft couldn’t be reached: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let data: { error?: unknown } & Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse((await boundedBytes(response, 256_000)).toString('utf8'));
      data = parsed && typeof parsed === 'object' ? (parsed as typeof data) : {};
    } catch {
      // A page that isn't JSON (a proxy's, an outage's) is a failed authorization, not a crash.
      if (response.ok)
        throw new GoogleOAuthError(
          'other',
          'Microsoft answered something that isn’t a sign-in.',
          response.status,
        );
      data = {};
    }
    if (!response.ok) {
      const code =
        data.error === 'invalid_grant'
          ? 'invalid_grant'
          : data.error === 'invalid_client'
            ? 'invalid_client'
            : data.error === 'access_denied'
              ? 'access_denied'
              : 'other';
      throw new GoogleOAuthError(
        code,
        `Microsoft authorization failed (HTTP ${response.status}).`,
        response.status,
      );
    }
    const parsed = Token.safeParse(data);
    if (!parsed.success)
      throw new GoogleOAuthError(
        'other',
        'Microsoft answered something that isn’t a sign-in.',
        response.status,
      );
    const token = parsed.data;
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token ?? null,
      expiresAt: new Date(this.now().getTime() + token.expires_in * 1000),
      scopes: token.scope ? token.scope.split(' ').filter(Boolean) : [],
    };
  }
  exchangeCode(input: {
    app: GoogleAppCredentials;
    code: string;
    codeVerifier: string;
    redirectUri: string;
  }) {
    return this.tokens(input.app, {
      grant_type: 'authorization_code',
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
    });
  }
  refresh(input: { app: GoogleAppCredentials; refreshToken: string }) {
    return this.tokens(input.app, { grant_type: 'refresh_token', refresh_token: input.refreshToken });
  }
  async revoke(): Promise<void> {
    /* Microsoft exposes no per-app refresh-token revoke endpoint. Disconnect forgets the sealed grant locally. */
  }
  async userinfo(accessToken: string) {
    let response: Response;
    try {
      response = await this.fetchImpl(
        'https://graph.microsoft.com/v1.0/me?$select=id,mail,userPrincipalName,displayName',
        {
          headers: { authorization: `Bearer ${accessToken}` },
          redirect: 'error',
          signal: AbortSignal.timeout(20_000),
        },
      );
    } catch (err) {
      throw new GoogleOAuthError(
        'network',
        `Microsoft couldn’t be reached: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    if (!response.ok)
      throw new GoogleOAuthError(
        'other',
        `Microsoft profile failed (HTTP ${response.status}).`,
        response.status,
      );
    let raw: unknown;
    try {
      raw = JSON.parse((await boundedBytes(response, 256_000)).toString('utf8'));
    } catch {
      throw new GoogleOAuthError(
        'other',
        'Microsoft answered something that isn’t a profile.',
        response.status,
      );
    }
    const parsedProfile = z
      .object({
        id: z.string().min(1),
        mail: z.string().nullable().optional(),
        userPrincipalName: z.string().optional(),
        displayName: z.string().nullable().optional(),
      })
      .safeParse(raw);
    if (!parsedProfile.success)
      throw new GoogleOAuthError(
        'other',
        'Microsoft answered something that isn’t a profile.',
        response.status,
      );
    const profile = parsedProfile.data;
    const rawEmail = profile.mail?.trim() || profile.userPrincipalName?.trim() || '';
    const parsedEmail = z.email().safeParse(rawEmail.toLowerCase());
    if (!parsedEmail.success)
      throw new GoogleOAuthError(
        'other',
        'Microsoft didn’t return an email address for this account.',
        response.status,
      );
    return {
      sub: profile.id,
      email: parsedEmail.data,
      name: profile.displayName?.trim() || parsedEmail.data,
    };
  }
}
