/**
 * What may go to an assistant from a connector's page and what stays at home, line by line. A question is judged by what it
 * holds: people have to be able to ask about keys, logins and ports.
 */
import { HOME_CONNECTOR_STEPS } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { helpLines } from './connectorHelp';
import { connectorQuestions } from './connectorPage';
import { type ConnectorStory, connectorStory, STORY_FAMILIES } from './connectorStories';
import { helpQuestionHolds } from './helpQuestion';

const address = `
My recorder is at 192.168.1.20
Mijn recorder staat op 192.168.1.20
My recorder is at 192,168,1,20
Try 10,0,0,5 instead
Probeer 10, 0, 0, 5 eens
Is 192 168 1 20 right?
It is at 192. 168. 1. 20
Het is 192[.]168[.]1[.]20
Is １９２．１６８．１．２０ the right one?
Is 192。168。1。20 goed?
I opened 172.16.4.9:8971 and nothing came
Ik open 10.0.0.12:5000 en zie niets
My public address is 84.22.100.7
Alles in 192.168.4.x doet het niet
Everything in 192.168.4 fails
Its address is fe80:0:0:0:a:b:c:d
Its address is fd00::12
Het adres is [fd00::12]:8971
Is ::1 right?
De mac is AA:BB:CC:DD:EE:FF
Its MAC is aa-bb-cc-dd-ee-ff
The switch says aabb.ccdd.eeff
Is it unvr.local?
Ik open mara-unvr.local/protect
Ik zie esphome-kas.local. in de lijst
Is nas.lan enough?
I reach it at myhouse.duckdns.org
Mijn huis zit op abc123.ui.nabu.casa
Open https://192.168.1.20/protect
Ik open http://[fd00::12]:8971/api
Is http://frigate:5000 right?
Kan ik https://mara-unvr.local/protect openen?
The hidden one is 192.168.\u200b1.20
My account is mara@example.com
Mijn account is jan@voorbeeld.nl
rtsp://10.0.0.8/stream1 doesn't work
`;
const secret = `
My password is hunter2
Mijn wachtwoord is welkom01
The key is k3J9x
De sleutel is k3J9x
key=abc123
API key: 7f3a
api-sleutel: 7f3a
My password was Zo-mer!24
Mijn wachtwoord was Zomer!nacht
My password is hunTer
My passphrase is "correct horse battery"
Mijn wachtwoord is “geheim huis”
the password is 'summer'
My inlog is admin and pass Abc12!xy9
My username is mara and my pw is My!Pass!99
ww: kaas4
Mijn ww is Kaas_boer
Mijn inlog is beheer/Kaas12
My login is admin1
The token is still abc-123
Het token is nog steeds abc-123
The pin is 4711
De pincode is 471199
De code is 47 11
The setup code is A1B2C3
I changed the password to Winter24
Ik heb het wachtwoord veranderd naar Winter24
I set my new password to Winter24
Ik wijzig de sleutel in Winter24
hunter2 is my password
Zomer24 is het wachtwoord
Kaas!12 is mijn wifi-wachtwoord
The noise key -> Qk3a
Versleutelingssleutel = Qk3a
pwd:letMeIn
my pass: letMeIn
login: admin:hunter2
https://admin:hunter2@example.com/login
https://example.com/start?token=abcdef
My pin was 2024
Password hunter2 doesn't work
Wachtwoord Kaas12 doet het niet
My login is mara / Summer24
I typed Admin!234 as the password
`;
const code = `
Is 4711 right?
Ik typ 4711 en er gebeurt niets
It says 3497-011-2332
Op de doos staat 3497-011-2332
I scanned MT:Y.K9042C00KA0648G00
Ik typ 031-45-154 in Home
I typed 031 45 154
4 7 1 1 doesn't work
4-7-1-1 werkt niet
Is 12345678 correct?
The label says 749 48 3021
Ik zie 34970112332 op het label
What do I do with Qk3aX9sL2mP7?
Wat doe ik met 7f3a9c2be14d?
Is QkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkI= valid?
Is 550e8400-e29b-41d4-a716-446655440000 the one?
Klopt 550e8400-e29b-41d4-a716-446655440000?
Do I paste sk-abcdefghijklmnop?
Plak ik ghp_abcdefghijkl hier?
Is eyJhbGciOiJIUzI1NiJ9 the thing?
I got AKIAIOSFODNN7EXAMPLE
Er staat AAC2CE-BQ7PKN-3Q2N4D-4UJ6
It wants 0000
Hij wil 0000 hebben
Do I fill in 123456?
Vul ik 123456 in?
The sticker says 942A6F1B2C3D
Op de sticker staat 942A6F1B2C3D
#4711 does nothing
X-HM://0081YCYEP3QYT is on the label
Is 98765 my number?
Moet ik 1-2-3-9-7 typen?
Serial 8675309
`;
const fine = `
Where do I make the key?
Waar maak ik de sleutel?
I open Frigate on port 5000
Ik open Frigate op poort 5000
My key is refused
Het wachtwoord klopt niet
The password is wrong
Het wachtwoord is fout
Which password do I need, the one from my account?
Is the login the same as for UniFi?
Is de inlog dezelfde als voor UniFi?
The login is UniFi's own, right?
What does “invalid key” mean?
It says "wrong password"
Er staat “ongeldige sleutel”
My password is not accepted
Mijn wachtwoord is niet goed
My address ends in :11443
Mijn adres eindigt op :11443
Do I use port 5000 or 8971?
Should I take 8971 instead of 5000?
Moet ik 8883 kiezen of 1883?
Can I make the login to look only?
Gebruik ik poort 5000 of 8971?
Is the port 8883 or 1883?
The key is only shown once
De sleutel is maar één keer te zien
I have a Nibe S1155
Ik heb een S1155 met MODBUS 40
My recorder is a UNVR
Does the UCG-Ultra work?
Werkt een UCG-Ultra ook?
I have a DS-2CD2143G2-I camera
Mijn meter is een HWE-SKT-21
Is an ESP32-S3-WROOM-1 fast enough?
My receiver is a Denon 3800
Mijn router is een FRITZ!Box 7590
Protect is version 5.0.34
Mijn Protect is versie 5.0.34
I run Frigate 0.14.1
ESPHome 2024.12.1 doesn't show it
UniFi OS 4.0.21 has no Integrations
Firmware 1.65.11.0 is on the bridge
Is firmware v3.42 too old?
I bought it in 2019
Hij is uit 2019
It worked until 2024-12-01
Do I sign in at unifi.ui.com?
Log ik in op unifi.ui.com?
Is https://unifi.ui.com the right page?
Staat het op https://help.ui.com/hc/en-us/articles/30076656117655?
Is the code on the label or on the box?
Staat de code op het sticker of op de doos?
Is the pairing code 8 digits?
De code is 8 cijfers, klopt dat?
The key is 64 characters, is that right?
My pin is 4 digits, which one is it?
Which code do I need?
Did they change the key in 2024?
Is de sleutel in 2024 veranderd?
Welke code heb ik nodig?
It gives error 1045
Ik krijg foutcode 1045
Error code: E42
The status code is 401
De storingscode is E42
It uses 5000 W
Hij gebruikt 5000 W
Is 10000 lumen enough?
Do I set register 40001?
Is group address 1/2/3 fine?
Is groepsadres 1/2/3 goed?
I see menu 7.5.9
It stops at 10:30:15
Hij stopt tussen 7:00 en 22:00
Can I use the read-only key?
Is a view-only key enough?
Do I need WPA2 or WPA3?
Is my login safe with 2FA on?
Mijn login is met 2-staps, kan dat?
Do I do steps 1, 2, 3, 4 in that order?
The password is on the sticker, where is that?
Het wachtwoord is op de router, waar vind ik dat?
Can the login only look?
Does it work with IPv6?
Is the token for one user or for all?
How long is a token valid?
What is a noise key?
Is it on 192 or on 10?
I have 4 cameras and 12 lamps
The login is oauth2, does that work?
Which IP address do I fill in?
Welk IP-adres vul ik in?
Is my key safe here?!
Is subnet 255.255.255.0 a problem?
Is baudrate 9600 right?
Does user “admin” work?
Doet gebruiker “admin” het ook?
My login works in the browser but not here
Is my password: optional?
Marantz SR5015 doesn't show up
Denon AVR-X2800H goes to sleep
Baudrate 19200, 8E1?
Mijn .knxkeys-bestand heeft een wachtwoord
`;
const lines = (text: string) =>
  text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(`"${l.replaceAll('"', '\\"')}"`));

describe('a question that holds something of the home', () => {
  it.each(lines(address))('has an address in it: %s', (q) => expect(helpQuestionHolds(q)).toBe('address'));
  it.each(lines(secret))('gives a password or a key: %s', (q) => expect(helpQuestionHolds(q)).toBe('secret'));
  it.each(lines(code))('has a code in it: %s', (q) => expect(helpQuestionHolds(q)).toBe('code'));
});

describe('a question that may be asked', () => {
  it.each(lines(fine))('%s', (q) => expect(helpQuestionHolds(q)).toBe(null));

  it('has at least thirty of each kind to go by', () => {
    for (const kind of [address, secret, code, fine]) expect(lines(kind).length).toBeGreaterThanOrEqual(30);
  });

  it.each(['en', 'nl'])('is every one of Home’s own, and so is every line of its stories (%s)', (locale) => {
    const held: string[] = [];
    let asked = 0;
    for (const family of STORY_FAMILIES) {
      const story = connectorStory(family, locale) as ConnectorStory;
      for (const step of HOME_CONNECTOR_STEPS) {
        const questions = connectorQuestions({ story }, step, locale);
        asked += questions.length;
        for (const line of [...questions.map((q) => q.ask), ...helpLines(story, step)])
          if (helpQuestionHolds(line)) held.push(`${helpQuestionHolds(line)}: ${line}`);
      }
    }
    expect(asked).toBeGreaterThan(100);
    expect([...new Set(held)]).toEqual([]);
  });
});
