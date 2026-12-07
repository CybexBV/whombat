# Vault, Automations, Inbox and Finance

## Vault (`vault`)

What (your name) can sign in to: passwords, keys and servers.

- Add a server to a Vault key — `vault.addSshServer` · with `vault_add_server`
- Check a Vault connection — `vault.check` · theirs: send them there
- Check a server in the Vault — `vault.checkSshServer` · theirs: send them there
- Add an entry to the Vault — `vault.create` · with `vault_ask`
- Make a new key for a Vault server — `vault.generateSshKey` · change, always asks
- See one Vault entry — `vault.get` · read
- Let the assistant use a Vault entry — `vault.giveKey` · change, always asks
- See your Vault entries — `vault.list` · read
- Remove an entry from the Vault — `vault.remove` · change, always asks
- Remove a server from a Vault key — `vault.removeSshServer` · change, always asks
- Replace a Vault key with your own — `vault.replaceSshKey` · theirs: send them there
- Change the name a Vault value has in commands — `vault.setKeyEnvName` · change
- Choose which servers a Vault key covers — `vault.setKeyServers` · change, always asks
- Replace the secret of a Vault entry — `vault.setSecret` · with `vault_ask`
- Turn a tool of a Vault entry on or off — `vault.setTool` · change, always asks
- Set or remove the authenticator key of a login — `vault.setTotp` · theirs: send them there
- Stop the assistant using a Vault entry — `vault.takeKey` · change, always asks
- Trust a server’s key in the Vault — `vault.trustSshHostKey` · theirs: send them there
- Rename a Vault entry or change its description — `vault.update` · change (`body.url`, `body.auth` theirs)
- Change a server in the Vault — `vault.updateSshServer` · change, always asks
- See when a Vault entry was used — `vault.uses` · read

## Automations (`automations`)

The automations, their runs, and switching them on and off.

- Delete an automation — `automations.delete` · change, always asks
- Read an automation and how it is set up — `automations.get` · read
- Read the automations and whether each is on — `automations.list` · read
- Read an automation’s recent runs and how each ended — `automations.runs` · read
- Turn an automation on or off — `automations.setEnabled` · change
- Choose what an automation may do — `automations.setKeys` · change, always asks
- Turn an automation’s web address on or off — `automations.webhook` · theirs: send them there
