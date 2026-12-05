# Cloud makers: can Whombat sign in?

Checked on 3 December 2026 from each maker's own developer pages, as the start of milestone 8 ([plan.md](plan.md),
HOU-38). Where a maker's pages are behind a sign-in, the check says what it rests on. Each maker is checked again
against its current pages when its integration is built. How the sign-ins work is in
[broker-plan.md](broker-plan.md); the decisions are in [house-broker.md](../../decisions/archive/house-broker.md).

## The verdicts

- **Public client**: the box signs in by itself (PKCE or a device code). No broker.
- **Own key**: the maker has no sign-in for apps; the person makes a key or credential on the maker's page and pastes
  it. No broker.
- **Needs the broker**: a client secret or a registered return address. Through Whombat on Link boxes once Cybex's
  registration is approved; the person's own app registration everywhere, and until then.
- **Own app only**: it needs a secret too, but the maker's terms, limits or costs rule out Cybex's shared
  registration: the person's own app registration is the way, and the shared app is a named blocker.
- **Blocker**: no usable official API, named in the house's inventory with the way around it, if any.

## The table

| Maker | Official API | Sign-in | Registration | Terms that matter | Devices and data | Push or poll | Verdict |
|---|---|---|---|---|---|---|---|
| Miele | Yes: the 3rd Party API | Authorization code; client secret at the exchange; the person picks which appliances | Self-serve for personal, non-commercial use or as an EU Data Act user (one pair per e-mail); commercial use by a partner request to Miele | Credentials are personal and not transferable; a product needs Miele's partner approval | Washers, dryers, dishwashers, ovens, hobs, fridges, coffee machines: state, program, time left, start and stop, light | Push (server-sent events) | **Needs the broker**: Miele's partner approval is the wait; own app works now |
| myUplink (Nibe) | Yes: myUplink API | Authorization code with `offline_access`, or client credentials; client secret | Self-serve app at dev.myuplink.com; the API Services Agreement; a separate PRO API for businesses | Reported 25 requests a minute per application; changing settings needs the owner's paid Manage plan | Nibe heat pumps: temperatures, modes, alarms, settings, energy | Poll | **Own app only**: the per-application limit blocks a shared app until myUpTech agrees one; local Nibe (milestone 7) comes first |
| Polestar | Yes: the Data Portal M2M API (EU Data Act) | Client credentials the owner makes in the Data Portal, plus an account id | Free; only cars delivered in the EU or EEA | 100 requests a minute, 10,000 a day; read only | Battery, charging, range, odometer, location, health | Poll | **Own key**, read only: no commands |
| Porsche Connect | No public API (partner-only portal) | None for third parties | Partners by contract; EU Data Act data requests through Porsche's data hub | “We do not offer any public APIs” | — | — | **Blocker**: no public API; a Data Act request gives data, not control |
| Zonneplan | No published API (only its app's own) | — | — | — | — | — | **Blocker**: no official API; the meter's figures come from the P1 meter (HomeWizard) |
| Tesla Fleet API | Yes | Authorization code; client secret at the exchange; refresh with the client id | A developer app, a partner account per region, a public key at the app's domain (`/.well-known/appspecific/com.tesla.3p.public-key.pem`), a payment method | Pay per use, billed to the app's owner ($10 credit a month); commands signed with the app's private key, paired in the car as a virtual key | Cars (charge state, charging, climate, location, locks), Powerwall and solar | Poll, or streaming to the app's own server | **Own app only**: a shared app would sign every command with Cybex's key and pay for every call; the box serves the person's key at its own address |
| Google Nest (Device Access) | Yes: Smart Device Management API | Google authorization code; web client with secret | US$5 once per person, a consumer Google account, a Device Access project | Commercial Development is “not accepting new applications”; personal use without it | Thermostats, cameras, doorbells, displays: modes, setpoints, events, pictures | Push (Cloud Pub/Sub) | **Own app only**: Google takes no new commercial partners; the person's own project ($5) works |
| Ecobee | API exists, closed to newcomers | Was a PIN or an authorization code with an API key | “Not currently accepting new developer registrations” (since March 2024) | Existing keys only | Thermostats and sensors | Poll | **Blocker**: registration closed; HomeKit is the way (HOU-36) |
| Netatmo | Yes: Netatmo Connect | Authorization code; client secret at the exchange and at every refresh; tokens last 3 hours | Self-serve app at dev.netatmo.com | The secret never on a device; per person 50 requests in 10 s and 500 an hour, per app growing with its users | Weather stations, thermostats and valves, cameras, doorbell, smoke alarms, Home + Control | Webhooks for the Security range only (public https); the rest poll | **Needs the broker**, refreshing through it every 3 hours; own app works |
| Somfy | Local only: TaHoma Developer Mode (the cloud Open API ended in June 2022) | A token the person makes in the TaHoma app | Turned on in the app; TaHoma Switch, Premium and DIN rail, not the Connectivity Kit | — | io-homecontrol and RTS blinds, screens, awnings, gates, sensors paired to the TaHoma | Local event listener | **Own key**, local; the cloud is a blocker |
| Daikin Onecta | Yes: ONECTA Cloud API (EMEA) | OpenID Connect authorization code; client secret | Private developers self-serve under Daikin's terms; business partners sign a licence agreement and show a demo | 200 calls a day and 20 a minute per person; “not suitable for reactive control” | Air conditioners and Altherma heat pumps: modes, setpoints, temperatures, energy | Poll (about every 10 minutes) | **Needs the broker** (Daikin's partner licence); own app works now |
| Mitsubishi MELCloud | No official API | — | — | — | — | — | **Blocker**: no official API; the unit's own serial port through ESPHome is the local way |
| Bosch Home Connect | Yes: Home Connect API (Bosch, Siemens, Neff, Gaggenau) | Authorization code with a secret, or the device flow where the secret is optional; PKCE can be required | Free developer program; an app for everyone needs Home Connect's publication review, until then only its test account | Per app and person: 1,000 requests a day, 50 a minute, 100 refreshes a day, 5 program starts a minute | Washers, dryers, dishwashers, ovens, hobs, fridges, coffee machines, hoods | Push (server-sent events) | **Public client** (device code) once Home Connect publishes Whombat's app; own app until then |
| Electrolux / AEG | Yes: Electrolux Group Developer API | An API key and a token pair the person makes on the developer site; no sign-in for apps | Self-serve with the app's own login | Free plan 5,000 calls a day | Electrolux, AEG, Frigidaire, Westinghouse appliances: state, programs, commands | Push (live stream) | **Own key** |
| Withings | Yes: Public API | Authorization code; client secret at the exchange and refresh | Self-serve app in the Partner Hub; partner contracts for more | Free plan caps users and requests per application (reported 120 a minute); its new users need a paid Withings+ since 12 October 2026 | Scales, blood pressure, sleep, thermometers, activity (health data) | Webhooks (public https) or poll | **Needs the broker**, and a paid Withings plan for a shared app; own app works for one household |
| Spotify | Yes: Web API | Authorization code with PKCE (public client) | A developer app; development mode allows 5 people and needs the owner's Premium | A shared app needs extended quota: organisations with 250,000 monthly users | Playback and Spotify Connect devices (Premium), playlists | Poll | **Public client** with the person's own client id (up to 5 people); a shared app is blocked by Spotify's quota rules |

## In short

- **Through Whombat, once approved**: Miele, Netatmo, Daikin Onecta, and Withings with a paid plan. Each waits on the
  maker's approval or plan; the person's own app works meanwhile.
- **Public client, no broker**: Home Connect (after its publication review) and Spotify (each person's own client id).
- **Own key, no broker**: Polestar (read only), Electrolux and AEG, Somfy TaHoma (local).
- **Own app only**: myUplink, Tesla and Google Nest, until a maker changes its terms or limits.
- **Blockers**: Porsche Connect, Zonneplan, Mitsubishi MELCloud, Ecobee, each with its way around where there is one.

## Notes per maker

- **Miele**: the authorization page lists `client_secret` at the token step and no PKCE. Since 12 September 2025 the
  terms follow the EU Data Act and a second sign-in lets the person pick appliances; the access token is a signed JWT
  naming them. Events: `/v1/devices/all/events`. Sources: developer.miele.com (Authorization, Get Involved, Eventing,
  the additional terms for data recipients).
- **myUplink**: its documentation needs a myUplink login; the per-application limit is from integrations that follow
  it and is to be confirmed with myUpTech before any shared app. Sources: dev.myuplink.com (API Services Agreement),
  Home Assistant's and Gladys's myUplink pages.
- **Polestar**: the Data Portal (data-portal.polestar.com) needs a Polestar ID, so this rests on integrations that use
  it (evcc, Home Assistant); its token request is not standard OAuth (camelCase fields, no `grant_type`), and an
  expired credential is made again by hand.
- **Porsche**: developer.porsche.com's FAQ; the Porsche Developer Hub is for Porsche's staff.
- **Zonneplan**: no developer pages; community clients use the app's private API with an e-mailed code. HOU-34
  builds from the maker's documentation, so that API is not used.
- **Tesla**: developer.tesla.com (Fleet API, Billing and Limits, Virtual Keys). A shared app would make Cybex pay every
  call and sign every command. With the person's own app the box makes its key pair and serves the public key at its
  own address, so it needs Link's own address or the person's own domain (a Tailscale name isn't public).
- **Google Nest**: developers.google.com/nest/device-access (Registration, Apply for Commercial Development). Events
  come through a Pub/Sub subscription the box pulls over 443.
- **Ecobee**: ecobee.com/developers. Ecobee thermostats speak HomeKit, which House reaches only where nothing else does.
- **Netatmo**: dev.netatmo.com (OAuth, Guidelines, Security). The refresh token may change at each refresh: keep the
  newest. Netatmo's terms for a product used by many households are to be read before Cybex registers.
- **Somfy**: developer.somfy.com and Somfy's Developer Mode repository on GitHub (an OpenAPI file). The local API
  answers at the gateway's own name on port 8443 with its own certificate.
- **Daikin**: daikin.eu's Developer Portal FAQ. Daikin points to its local HomeHub for quick control.
- **MELCloud**: no developer program; every client found is reverse-engineered.
- **Home Connect**: api-docs.home-connect.com (Authorization, Device Flow, Rate Limiting, Events) and
  developer.home-connect.com (Developer Agreement, FAQ, EU Data Act). One event stream per appliance.
- **Electrolux**: developer.electrolux.one (Getting started) and Electrolux's own SDK on GitHub. Refresh tokens change
  when used, so a token pair belongs to one app.
- **Withings**: developer.withings.com (Partner Hub) and withings.com's API terms. The user cap and request limit are
  reported by integrations, not shown publicly; Withings+ for new users is on the Partner Hub. Health data is special
  under the GDPR: House would read it only where an automation needs it.
- **Spotify**: developer.spotify.com (Quota modes, Authorization code with PKCE). Return addresses must be https or a
  loopback address.
