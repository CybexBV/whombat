# The sign-in broker (plan)

Status: draft of 3 December 2026, the first part of milestone 8 in [plan.md](plan.md) (“The order to build in”, item
8). It carries out HOU-38: no secret ships in the box, a public client where the maker offers one, otherwise a broker in
control with Cybex's registration, and the person's own app registration on boxes without Link. Its choices are
HOU-480…HOU-499 in [house-broker.md](../../decisions/archive/house-broker.md). What each cloud maker allows is in
[cloud-makers.md](cloud-makers.md).

Control is in a private repository. This plan says what control does and the shapes the box and control share; the
code in control is written there, against the contract in `packages/control-contracts`.

## What it is for

Some makers let any app sign in on its own: a public client with PKCE, or a device code the person types at the maker.
The box does those by itself. Other makers give each app a client secret and accept only the return addresses the app
registered. An open-source box can't keep a secret, and every box has a different address, so the box can't sign in to
those makers alone.

The broker is a small part of control that holds Cybex's registration with those makers. It does only the steps that
need the secret: it turns the code the maker gives back into tokens, and, for makers that ask for it, it refreshes them.
Everything after the sign-in goes straight from the box to the maker: reading devices, their events and every command.
Control never sees a reading or sends a command.

## Four ways to sign in

Each maker's integration says which of these it supports. Setup offers the first that works on this box, and Technical
offers the others.

1. **Public client.** The box signs in by itself with PKCE or a device code, using a client id that isn't secret.
   Control takes no part.
2. **Through Whombat** (the broker). On a box with Link, for a maker whose registration Cybex holds. Control exchanges
   the code and hands the tokens to the box, sealed.
3. **Your own app registration.** The person registers an app at the maker, as Home Assistant asks too, and gives the
   box its client id and secret. The box signs in by itself. It is the way on boxes without Link, and on any box while
   a maker hasn't approved Cybex.
4. **A key you make.** Some makers have no sign-in for apps: the person makes a key or token on the maker's own page
   and pastes it into a card (a `form` step with a `secret` field). No broker, no sign-in flow.

## How a sign-in through Whombat goes

1. The person taps **Sign in with {Maker}** on the setup card.
2. The house service makes a key pair for this one sign-in (X25519) and hands its public half to the server, which
   asks control through the manager (`house.signin.begin`, a device request signed with the box's management key):
   the maker, the scopes, the sign-in's public key.
3. Control checks the box is known and Link is on (or in grace), the maker is turned on and the limits allow it. It
   makes a flow (a random state, a PKCE verifier when the maker takes one, ten minutes to live) and answers with the
   flow's id and the maker's sign-in address.
4. The app opens that address in the system browser, never in a web view (makers and passkeys need a real browser).
   The person signs in at the maker and picks what Whombat may use.
5. The maker sends the browser back to control's one return address. Control takes the flow by its state, once,
   checks `iss` where the maker sends one, and exchanges the code with Cybex's secret. It seals the answer to the
   sign-in's public key and keeps only the sealed copy. The browser gets a short page (“Signed in. Go back to
   Whombat.”), never a token.
6. While the setup card is open the server asks for the result every three seconds (`house.signin.collect`), for ten
   minutes at most. Control hands the sealed answer over once and deletes it. The house service opens it, forgets the
   sign-in's private key and stores the tokens sealed with its own key.
7. The house service reads the maker's device list with the new tokens, and setup goes on to the devices.

When the person says no at the maker, control seals that answer too (`denied`), so the card can say what happened.

## Refreshing

Each maker's broker entry says how its tokens are refreshed. Control does as little as the maker allows.

- **On the box** (`box`): the maker refreshes without the secret. After the sign-in, control is out of the way.
- **A signed assertion** (`assertion`): the maker accepts a client assertion signed with a key (`private_key_jwt`).
  Control signs a short-lived assertion for this box (`house.signin.assertion`) and the box calls the maker itself.
  Control never sees a token.
- **Through the broker** (`broker`): the maker wants the secret at every refresh. The box sends its refresh token
  sealed to the broker's key, with a fresh key of its own (`house.signin.refresh`). Control refreshes and sends the
  answer back sealed. It keeps nothing.

The box refreshes once 80% of the access token's life has passed, not before every call. A failure of the network or
the maker is tried again later, with backoff and the maker's `Retry-After`. When the maker says the grant is gone
(`invalid_grant`), the integration needs a new sign-in: the house says so once, as a source that stopped. A maker that
hands out a new refresh token each time gets it written to the store before the new access token is used.

## Sealing

Tokens are sealed in both directions, not only sent over TLS: TLS to control ends at Cloudflare, Cybex's processor in
front of its services, and no request log may ever hold a token.

- **The seal** (`wbhs1.<key>.<nonce>.<ciphertext>`, base64url parts): an ephemeral X25519 key, HKDF-SHA256 and
  XChaCha20-Poly1305, the cipher the backup details' envelopes already use. Its associated data binds the box's
  device id, the maker, the flow or grant id and the direction, so a sealed answer can't be replayed to another box,
  maker or step.
- **The box's keys**: a fresh key pair for every sign-in and every refresh, forgotten once the answer is opened.
- **The broker's key** is pinned in the image with the environment's other public keys (as the support CA and the
  clients key are): the key in use and the next one. Control names the key it wants in every `begin` and `refresh`
  answer, and the box seals only to a pinned key, so nobody in between can swap it. Rotating means shipping the next
  key in a release first, then switching control to it.
- **Test vectors** in `contracts/` for the seal, so control and the box agree byte for byte.

## The contract

The device operations live in `packages/control-contracts/src/device/house-signin.ts`, join `DEVICE_OPS`, and are
cross-language (the manager, in Go, signs and forwards them). Bodies are integer-only JSON, as every device
request. A sketch:

```ts
/** A maker as House names it (`miele`, `netatmo`). */
export const HouseMaker = z.string().regex(/^[a-z][a-z0-9-]{1,31}$/);
/** An X25519 public key, base64url without padding. */
export const SigninPublicKey = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
export const SigninFlowId = z.string().regex(/^hsf_[A-Za-z0-9_-]{22}$/);
export const SigninGrantId = z.string().regex(/^hsg_[A-Za-z0-9_-]{22}$/);
export const SealedSignin = z
  .string()
  .max(16_384)
  .regex(/^wbhs1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

/** The pinned broker key control wants sealed to now; the box seals only to a key its image pins. */
export const BrokerKeyId = z.string().regex(/^hbk_[A-Za-z0-9_-]{8,32}$/);

export const BrokerMaker = z.object({
  maker: HouseMaker,
  refresh: z.enum(['box', 'assertion', 'broker']),
  scopes: z.array(z.string().min(1).max(200)).max(32),
  state: z.enum(['on', 'paused']),
});

export const HOUSE_SIGNIN_DEVICE_OPS = {
  /** The makers this control signs in to today, and its broker key. */
  'house.signin.makers': {
    body: z.strictObject({}),
    response: z.object({ makers: z.array(BrokerMaker).max(64), brokerKey: BrokerKeyId }),
  },
  'house.signin.begin': {
    body: z.strictObject({
      maker: HouseMaker,
      scopes: z.array(z.string().min(1).max(200)).max(32),
      boxKey: SigninPublicKey,
    }),
    response: z.object({
      flow: SigninFlowId,
      authorizeUrl: z.string().url().max(2048),
      expiresAt: EpochSeconds,
      brokerKey: BrokerKeyId,
    }),
  },
  'house.signin.collect': {
    body: z.strictObject({ flow: SigninFlowId }),
    response: z.discriminatedUnion('status', [
      z.object({ status: z.literal('waiting') }),
      z.object({ status: z.literal('done'), grant: SigninGrantId, sealed: SealedSignin }),
      z.object({ status: z.literal('expired') }),
    ]),
  },
  'house.signin.refresh': {
    body: z.strictObject({ grant: SigninGrantId, refresh: SealedSignin, boxKey: SigninPublicKey }),
    response: z.object({ sealed: SealedSignin, brokerKey: BrokerKeyId }),
  },
  'house.signin.assertion': {
    body: z.strictObject({ grant: SigninGrantId }),
    response: z.object({ assertion: CompactJws, expiresAt: EpochSeconds }),
  },
  'house.signin.revoke': {
    body: z.strictObject({ grant: SigninGrantId, token: SealedSignin.optional() }),
    response: z.object({ revoked: z.boolean() }),
  },
} as const;
```

What a seal holds is in the same file, as both ends make or open it:

```ts
export const SigninSealed = z.discriminatedUnion('kind', [
  z.strictObject({
    v: z.literal(1),
    kind: z.literal('tokens'),
    accessToken: z.string().min(1).max(8192),
    refreshToken: z.string().min(1).max(8192).optional(),
    expiresIn: z.number().int().min(1).max(31_536_000),
    scope: z.string().max(2048).optional(),
    /** The maker's account id when it gives one, so two accounts of one maker stay apart. */
    subject: z.string().max(256).optional(),
  }),
  z.strictObject({ v: z.literal(1), kind: z.literal('denied'), error: z.string().max(64) }),
  /** Box to control: the refresh token or the token to revoke. */
  z.strictObject({ v: z.literal(1), kind: z.literal('refresh'), refreshToken: z.string().min(1).max(8192) }),
]);
```

Control refuses with its own codes, which the box turns into plain words: `link_off` (409, a new sign-in needs Link),
`maker_unknown` (404), `maker_paused` (503), `rate_limited` (429, with `retryAfter`), `flow_expired` (410),
`grant_revoked` (410), `grant_elsewhere` (403), `invalid_grant` (409, the maker ended the grant), `maker_down` (502).

The other contracts that change with it, in the same commits as their code:

- **The manager** forwards these operations unread, for the runtime's user only, as it forwards team reports
  (`appliance/manager/internal/broker/`).
- **The house service and the server** (`@whombat/core`'s house contract): the house service never holds the device
  key. It hands the sign-in's public key and its sealed refresh requests to the server, which sends them through the
  manager and hands back the sealed answers.
- **Setup steps** (`packages/core/src/domain/house-native.ts`): a `sign_in` step with the maker, the way (`public`,
  `broker`, `own`) and either the address to open or a device code with its address; and its answer.
- **A contracts release**, a minor (additive): control sees the new operations only through it.

## What the box keeps

In the house service's store, sealed with its key (HOU-30), per integration instance:

- how it signs in (`public`, `broker`, `own`, `key`) and the maker;
- the access token and when it ends, the refresh token, the scopes the maker granted, the maker's account id when it
  gives one, and when it last refreshed;
- for the broker: the grant id;
- for the person's own app: its client id and secret (the person's own secret, on the person's own box).

It never keeps Cybex's client secret or the person's password at the maker. The server's database knows only that a
sign-in exists and its state, for the page. A backup file carries the tokens as every house secret, sealed again with
the new box's key (HOU-31). A grant restored onto another box of the same Link account keeps working.

## What control keeps

- **Cybex's registration** with each maker (client id, secret, return address, scopes, how refresh works) in control's
  secret store, never in a public repository. The agreement behind it is recorded with the maintainers.
- **A flow**, for ten minutes at most: its id, the box, the maker, the state, the PKCE verifier, the sign-in's public
  key, then the sealed answer until the box collects it. Deleted when collected or expired.
- **A grant**, per sign-in through Whombat: its id, the Link account, the maker, the box that last used it, when it was
  made and last refreshed, whether it is revoked. No token, no device data, no account id at the maker. Kept until 30
  days after it is revoked or the account is deleted.
- **Rate-limit counters**, as every limit at control: a keyed hash, two days.
- **Logs** never hold a token, a code or a state: the bodies of these operations and the return address's query are
  not logged.

## Revoking

- **Removing the integration** on the box revokes the grant at the maker (by itself where the maker allows it, through
  `house.signin.revoke` where revoking needs the secret) and deletes the tokens. Control marks the grant revoked.
- **On the account site**, *Sign-ins through Whombat* lists each grant (the maker, which Whombat, when it was last
  used) with **Revoke**, for a box that was lost or stolen. Control then refuses that grant's refreshes and
  assertions. It holds no token, so it can't end the grant at the maker itself: the page links the maker's own page
  for apps with access, and says that a maker refreshed on the box keeps working until it is removed there.
- **At the maker**: when the person removes Whombat there, the next refresh fails and the house asks for a new sign-in.
- **When Link ends**: a new sign-in through Whombat waits for Link. Collecting, refreshing, assertions and revoking
  keep working for every box control knows, so a house never stops because a subscription did.
- **When a maker withdraws Cybex's registration** or it changes: control marks the maker paused. Boxes keep what they
  have while it works, and the house page offers the person's own app. A new client id ends every grant of that maker,
  as refresh tokens belong to the client that issued them.

## Boxes without Link: the person's own app

- Setup shows the maker's steps, as Google's own client does today: where to register, what to fill in, the scopes,
  and the return address to enter: `https://<this box's address>/house/signin/return`.
- The sign-in then runs on the box: the maker sends the browser back to the box, and the box exchanges the code with
  the person's secret, with PKCE where the maker takes it.
- It needs the box at an https address the browser can reach: its own address with Link, or its Tailscale name.
  A box reached only over plain http offers device-code and key makers, and says why (“Signing in to {Maker} needs
  this Whombat at an https address.”).
- Boxes with Link may use their own app as well, under Technical: while a maker hasn't approved Cybex, or for a
  personal quota a shared registration doesn't have.

## Limits

At control, per box: 10 sign-ins begun an hour and 30 a day; one `collect` every two seconds per flow; per grant, 12
refreshes or assertions an hour and never more than the maker's own limit (Home Connect: 10 a minute, 100 a day);
10 revokes an hour; 10 grants per maker. A box over a limit gets `rate_limited` with the time to wait.

Data never passes control, so a maker's data limits are the box's to keep: the house service follows the maker's
limits and its `Retry-After`. A maker that counts data calls per application rather than per person (myUplink and
Withings, [cloud-makers.md](cloud-makers.md)) would share one limit among every box. Such a maker is used through
Whombat only once the maker raises it by agreement.

## Legal texts

- **The Privacy Policy** gets a section, *Sign-ins to device makers*, on the day the first maker turns on: when you
  sign in to a maker through Whombat, control receives the sign-in code once and the tokens the maker gives, holds them
  only to seal them to your Whombat (at most ten minutes, then deleted) and, for makers that need it, again at each
  refresh, in memory only. It keeps which maker, which Whombat and when, until 30 days after you revoke. It never
  receives your login at the maker, your devices' data or your commands; those go between your Whombat and the maker.
  The page lists the makers. As a same-day addition it keeps that day's version (LGL-06).
- **The Subscription Terms** don't change: sign-ins through Whombat are part of what Link reaches, and nothing stops
  working when Link ends.
- **The card** says it in one line before the sign-in (“Signing in goes through Whombat. Your devices talk straight to
  this Whombat.”), in English and Dutch.
- **Each maker's agreement** (a partner licence, a developer agreement, an EU Data Act agreement for data recipients)
  names the Privacy Policy and the Terms of Service as the maker asks. They are recorded with the maintainers, not
  here.

## The order to build it in

1. This plan, the maker check and the decisions.
2. The contract: the device operations, the seal and its test vectors; a contracts release.
3. Control: flows, the return page, sealing, grants, limits, *Sign-ins through Whombat* on the account site, an empty
   list of makers. Deployed with no maker on.
4. The manager's forwarding routes, and the stand-in broker in `pnpm dev`'s stand-in manager, with a fake maker
   (sign-in, token, refresh, revoke) like FakeGitHub, so the box's side is tested end to end without control.
5. The house service and the server: the `sign_in` step, the token store and the refresh timer, the public client, the
   person's own app on every box, sign-ins through Whombat on Link boxes.
6. The Privacy Policy's section, on the day the first maker turns on.
7. One maker at a time, starting with the first the house's inventory names whose registration Cybex holds: its
   registration and agreement recorded, its integration with recorded-reply tests, then turned on at control.

## What it never does

- It never keeps a token after handing it over, nor the person's password at a maker.
- It never carries device data or commands. A maker whose commands must be signed with the registrant's own key
  (Tesla) is used only with the person's own app.
- It never uses a maker's private app API: a maker without an official API is a named blocker in the inventory.
