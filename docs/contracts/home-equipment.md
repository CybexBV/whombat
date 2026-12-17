# Home API 2.37: equipment review and a rule's burst

Home API 2.37 lets the owner store the pin a fixed Modbus device is missing, so a fresh box, a restore or a source
switched off and on again doesn't leave the Victron GX, the car charger or the ventilation without writes until an
operator comes. It also lets a rule row say why one run can't be sent whole. The code is in `@whombat/home-api/v2`,
with examples beside it:

- `equipment.review` (`v2/equipment-review.ts`, examples in `v2/equipment-review-examples.ts`).
- A rule row's `burst` (`v2/rule-burst.ts`, `RuleRow` in `v2/rules.ts`).

Refusals are answers of the call, so 2.37 adds no error code and no live message: a stored pin reaches everyone as
`changed` with `devices`. Below 2.37 `equipment.review` is `unknown_call` and no rule row carries `burst`.

## Who may ask

| Call | Who | Routes | Changes |
|---|---|---|---|
| `equipment.review` | the owner | home network | devices |

Listing, previewing and storing are one call, counted as a change of devices. An admin, a member, a linked Whombat's
screen or its assistant is `not_allowed`. Any route but the home network, including the box's own Link, is answered
`refused` with `route` and shows nothing. The box's root socket answers the list only (`equipmentReviewForSupport`), so
support never previews or stores a pin. `equipmentReviewView` says the same for apps.

## What the owner may do

Only the three fixed devices are listed, each once, in the order `victron-gx`, `car-charger`, `ventilation`, and only
those the Home box has. Each has one status:

| Status | Means | The owner may |
|---|---|---|
| `missing` | its writes wait for a pin | choose a built-in profile, type the identity, name the writes |
| `pinned` | a valid pin: its profile, model and allowed writes | nothing |
| `invalid` | a stored pin doesn't hold (`pin_invalid`, `pin_stale`, `source_mismatch`) | nothing: an operator reviews it |
| `preserved` | an endpoint kept from before pins still writes what it did | nothing: an operator pins or ends it |
| `read_only` | Home sends it nothing | nothing |

The owner never replaces, widens or ends a stored pin or a preserved endpoint.

A missing device lists its choices: the built-in profiles its maker's driver accepts, each with the exact model ids it
takes, the identity fields a pin must carry (the model always, the serial and firmware where the device reports them)
and the default writes the device can take at its observed registers. A Victron GX may offer fewer writes than
the model supports if Home has only seen some of its registers respond. No register, unit, scale, bound, address
or port is ever entered.

## Preview and confirm

`preview` names the device, the revision seen, the profile, the identity (`model`, `serial` and `firmware`, each given;
null says the device has none to read) and exactly the writes that stay allowed, at least one.
To keep ordinary writes off, leave the device without a pin. Nothing is defaulted. The Home box checks, in order (`equipmentPreviewCheck`): `stale`, `unknown_device`,
`not_missing`, `unknown_profile`, `unsupported_model` (compared exactly), `identity_required`, `write_not_offered`;
then against the built-in profile and the box: `firmware_unsupported`, and `source_mismatch` when the device record and
the box's sources disagree or a write goes elsewhere than the profile says.

The answer is the exact review: the profile, the identity as typed with the serial masked (its length, and its last two
characters only when it has eight or more), each allowed write with its bounds and whether Home reads the device back
on its own to confirm it, the default writes it keeps off, and a token that holds `EQUIPMENT_REVIEW_SECONDS` (five
minutes). A new preview replaces the owner's earlier token.

`confirm` repeats the same request with the token. The Home box checks, in order (`equipmentConfirmCheck`):
`unknown_confirm` (no open preview with that token for this owner and device, or used), `expired`, `mismatch` (any
field of the request differs; the writes compare as a set), `stale`. It then checks the request again as a preview,
stores the pin through the same path the operator's tool uses, reads it back and uses the token up. A pin that doesn't
read back as reviewed is taken back: `verify_failed`, nothing changed. A refusal records nothing; after a lost answer
the app lists again and sees `pinned`.

`equipmentConfirmInput` gives an app the confirmation to send only when the preview answers exactly the request it made
and its token still holds; otherwise the owner previews again. Nothing is sent again by itself.

## How the Home box binds a review

The token is random and kept only on the Home box with what it was made for:

- **Audience**: the owner's person id and the home network route of the session that asked. Another person, route or
  device is `unknown_confirm`.
- **Source**: the device record's current source (address, unit, port as the driver reaches it) and the box's sources
  record, as a digest. Any change moves the revision on.
- **Requested fields**: `equipmentRequestKey`, the request in canonical form: device, revision, profile, model,
  serial, firmware and the sorted writes, plus the built-in profile's digest.
- **Stale state**: the revision covers the three devices' records, the sources, their pin and preserved-endpoint rows
  and the catalogue. The Home box recomputes all of it at confirm and refuses any difference, and stores the pin only
  while no pin row exists for the device.

The revision, the token and the serial are never logged in clear. Answers carry no address, port, unit id, register,
serial or token but the preview's own.

## A rule's burst

A rule row may say why one run of it can't be sent whole within the rate limits routines run under (`burst`): which
part is over (`do`, or `until_do` for its `until` steps), how many commands that part can send within the window
(`commands`), the limit (`max`), the window in milliseconds (`windowMs`) and whether it is one device's limit
(`perDevice`). Every number is a whole, safe integer and `commands` is always over `max`. It names no device. Such a
rule's run is refused before its first command and saving it is refused; the app offers the repair (fewer steps, or a
delay between them), which the person reviews as any change. A rule within every limit has no `burst`.

`rules`, `rule`, `rules.save` and `rules.switch` carry it from 2.37. An asker at 2.36 or below hears every rule answer
exactly as before (`answerForMinor`).
