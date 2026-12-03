# DoorBird setup words and name keys

Every setup-step key declared in `doorbird.textKeys`, with its English (`en`) and informal-“je” Dutch (`nl`) wording for the apps’ catalogs.

| Key | English (`en`) | Dutch (`nl`) |
|---|---|---|
| `doorbird.credentials` | Connect your DoorBird door station. Create a dedicated user in the DoorBird app with API-Operator, Watch always, Motion, and the door relays it should open. | Koppel je DoorBird-deurstation. Maak in de DoorBird-app een eigen gebruiker aan met API-Operator, Altijd kijken, Beweging en de deurrelais die geopend mogen worden. |
| `doorbird.host` | Address | Adres |
| `doorbird.host_hint` | Local HTTP IP address or hostname of the DoorBird station. | Lokaal HTTP IP-adres of hostnaam van het DoorBird-station. |
| `doorbird.username` | DoorBird user | DoorBird-gebruiker |
| `doorbird.username_hint` | The user name from the DoorBird app (for example `abcdef0001`). | De gebruikersnaam uit de DoorBird-app (bijvoorbeeld `abcdef0001`). |
| `doorbird.password` | Password | Wachtwoord |
| `doorbird.password_hint` | The password for that DoorBird user. | Het wachtwoord van die DoorBird-gebruiker. |
| `doorbird.port` | Port | Poort |
| `doorbird.port_hint` | Leave at 80 unless your DoorBird uses a different local HTTP port. | Laat op 80 staan, tenzij je DoorBird een andere lokale HTTP-poort gebruikt. |

## Name keys

Generic `HOUSE_NAME_KEYS` entries added for DoorBird capabilities (`meta.nameKey`, paired with `meta.nameNumber` for numbered relays or buttons):

| Name key | English (`en`) | Dutch (`nl`) |
|---|---|---|
| `doorbell` | Doorbell | Deurbel |
| `motion` | Motion | Beweging |
| `camera` | Camera | Camera |
| `relay` | Relay | Relais |
| `ir_light` | IR light | IR-lamp |
