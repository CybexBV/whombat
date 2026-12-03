# KNX text keys

English and Dutch (informal “je”) wording for KNX setup keys (`KNX_TEXT_KEYS` in `apps/house/src/integrations/knx/setup.ts`) and the generic `HOUSE_NAME_KEYS` added for KNX readings.

## Setup keys (`knx.*`)

| Key | English | Dutch |
|---|---|---|
| `knx.interface` | Connect to your KNX/IP interface | Verbind met je KNX/IP-interface |
| `knx.interface.host` | Interface address | Adres van de interface |
| `knx.interface.host_hint` | IP address on your home network. Leave empty for multicast routing. | IP-adres op je thuisnetwerk. Laat leeg voor multicast routing. |
| `knx.interface.mode` | Connection type | Type verbinding |
| `knx.interface.mode.tunnel_udp` | Tunnelling (UDP) | Tunnelling (UDP) |
| `knx.interface.mode.tunnel_tcp` | Tunnelling (TCP) | Tunnelling (TCP) |
| `knx.interface.mode.routing` | Multicast routing | Multicast routing |
| `knx.interface.client_address` | Whombat bus address | Busadres van Whombat |
| `knx.interface.client_address_hint` | Only for multicast routing. Pick an unused KNX address (for example 15.15.250), not the router’s own. | Alleen voor multicast routing. Kies een vrij KNX-adres (bijvoorbeeld 15.15.250), niet dat van de router zelf. |
| `knx.import_file` | Import your ETS group addresses (XML or CSV) or an unencrypted `.knxproj` file | Importeer je ETS-groepsadressen (XML of CSV) of een onversleuteld `.knxproj`-bestand |
| `knx.choose_devices` | Choose the KNX devices to add to your house | Kies welke KNX-apparaten je aan je huis wilt toevoegen |
| `knx.protected_project_hint` | This `.knxproj` file is password-protected. Export your group addresses as XML or CSV from ETS instead, then upload that file here. | Dit `.knxproj`-bestand is beveiligd met een wachtwoord. Exporteer je groepsadressen in ETS als XML of CSV en upload dat bestand hier. |
| `knx.import_file_invalid_hint` | Whombat couldn’t read any supported KNX group addresses from this file. Check that it’s an ETS group address export (XML or CSV) or an unencrypted `.knxproj` file. | Whombat kon geen ondersteunde KNX-groepsadressen uit dit bestand lezen. Controleer of het een ETS-groepsadressexport (XML of CSV) of een onversleuteld `.knxproj`-bestand is. |
| `knx.secure_only_hint` | This interface requires KNX IP Secure, which Whombat doesn’t support yet. Enable plain tunnelling or routing on the interface, or use another interface. | Deze interface vereist KNX IP Secure en dat ondersteunt Whombat nog niet. Zet gewone tunnelling of routing aan op de interface, of gebruik een andere interface. |
| `knx.no_tunnel_slots_hint` | All tunnel connections on this KNX/IP interface are in use. Free a slot on another device or switch to multicast routing if your router supports it. | Alle tunnelverbindingen op deze KNX/IP-interface zijn bezet. Maak een plek vrij op een ander apparaat of kies multicast routing als je router dat ondersteunt. |
| `knx.unsupported_port_hint` | Whombat only connects on standard KNX port 3671 and multicast address 224.0.23.12. | Whombat verbindt alleen via standaard KNX-poort 3671 en multicast-adres 224.0.23.12. |
| `knx.invalid_client_address_hint` | Enter a valid KNX address like 15.15.250 that is different from your router’s own address. | Vul een geldig KNX-adres in zoals 15.15.250, anders dan het eigen adres van je router. |
| `knx.choose_at_least_one_hint` | Choose at least one KNX device to continue. | Kies minstens één KNX-apparaat om door te gaan. |

## Name keys

Generic keys appended to `HOUSE_NAME_KEYS` in `packages/core/src/domain/house.ts` for Whombat-named readings.

| Key | English | Dutch |
|---|---|---|
| `energy` | Energy | Energie |
| `illuminance` | Illuminance | Lichtsterkte |
| `co2` | CO2 | CO2 |
| `pressure` | Pressure | Luchtdruk |
| `contact` | Contact | Contact |
| `motion` | Motion | Beweging |
| `occupancy` | Occupancy | Aanwezigheid |
