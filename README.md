![INBOX: Your wallet already has mail.](assets/banner.png)

# INBOX

**Live:** https://inbox.in.net · **Contact:** inboxbase@icloud.com · **Network:** Base

The Chrome extension is in review preparation: the landing carries its "coming soon" notice, and the unpacked build lives in `extension/` in this repo.

INBOX is the wallet mailbox for Base. Every Base wallet already has mail: anyone can send a sealed (end-to-end encrypted) message to any wallet address, even one that has never connected. Only the owner of that wallet can open it, with their own signature. A public counter shows how many sealed messages are waiting.

## The two clients

INBOX has one backend and two clients.

1. **The landing page (receive only).** The first screen is the box: connect your wallet and your waiting sealed mail is there to open. There is no compose form on the landing by design. It also shows the public waiting counter, live from the API.
2. **The Chrome extension (receive and send).** The extension is where messages arrive and where you send. A toolbar badge shows your unopened count. The popup lists your sealed messages, decrypts them locally, and carries the compose form that seals a message to any wallet address. To connect, the popup opens a connect page on the service origin where the wallet signs; the derived key material is handed to the extension and stored on the device only.

Both clients wear the official mark (the red wax seal with the envelope) on cream `#f7f3eb`, with seal red accents and dark ink text.

## How the seal works

Key derivation v1: the wallet signs a fixed domain message (`INBOX key derivation v1`, plus the address). The signature is hashed with SHA-512 and the first 32 bytes become an x25519 secret key. The same wallet always derives the same keypair, on any device, and no key material is stored on any server. The public half is published to the server the first time a wallet connects, signed by that wallet.

There are two delivery modes:

- **Direct.** The recipient has published a public key. The sender seals the message with NaCl box (XSalsa20-Poly1305) to that key. The server stores ciphertext only and never holds key material.
- **Courier.** The recipient has never connected, so no public key exists. Encrypting to a key derived from the address alone is impossible, so the sender seals the message with a random one-time key and splits that key into two XOR shares. Share A is stored with the message. Share B is stored in a separate server vault file and is released only after the recipient proves control of the address with a fresh wallet signature.

### Trust model, in plain words

For direct mail, the server cannot read anything: it holds ciphertext and public keys only.

For courier mail, the server is a key courier. It holds both key shares, in two separate stores, and releases share B only to a signature from the recipient address. Because both shares live on the same server, a compromised or malicious server could in principle recombine them and read courier mail. That is the honest limit of sending sealed mail to a wallet that has never connected and has no published key. The moment a wallet connects and publishes its own key, senders switch to direct mode and the server holds nothing. No public copy claims courier mail has the same trust properties as direct mail.

## API

Base URL: https://inbox.in.net (the service runs on the project KVM, loopback port 8310, behind nginx).

- `GET /api/stats` returns `{ sealedWaiting, totalSent, boxesOpened }` from the real store. `boxesOpened` counts distinct addresses that have opened at least one message.
- `GET /api/pubkey?address=0x...` returns whether an address has published an encryption key, and the key.
- `POST /api/register-key` publishes an encryption public key. Body: `{ address, publicKey, timestamp, signature }`, where the signature is a personal_sign over the canonical register message.
- `POST /api/session` exchanges one fresh signature (action `session`) for a session token (2 hour TTL). Mailbox actions accept either a fresh action signature or a live session token.
- `POST /api/send` stores a sealed message: `{ from, to, mode, ciphertext, nonce }`, plus `senderPubKey` for direct mode or `keyShareA` and `keyShareB` for courier mode. Address formats and sizes are validated; per-IP and per-sender rate limits apply.
- `POST /api/inbox` (signed or session) lists the caller's message metadata and the payloads needed to decrypt locally.
- `POST /api/release` (signed or session) returns courier share B for one message, only to its recipient.
- `POST /api/open` (signed or session) marks a message opened. The waiting counter decreases.
- `POST /api/count` (session) returns `{ unopened }` only. It exists for the extension badge: counts, never content.
- `POST /api/handles/claim` returns `403 HANDLE_LAUNCH_GATED`. See below.

Signed requests carry `{ address, timestamp, signature }` over the canonical message `INBOX <action> v1` with the address and timestamp, verified with viem. Timestamps must be within 5 minutes.

## Launch-gated (structured in code, disabled)

The $INBOX token does not exist yet. Two parts of the design are built as structure only and are off:

- **Anti-spam micro-fee.** In `server.js`, `SPAM_FEE_ENABLED` is `false` and marked LAUNCH-GATED. At launch, a send to a stranger address will have to attach fee proof; sends between mutual contacts stay free. No fee is charged today, and no public copy says otherwise.
- **Holder handles.** The registry file (`data/handles.json`) and the resolve endpoint exist; claiming a handle returns `403 HANDLE_LAUNCH_GATED`. Handles open at token launch.

## Storage

JSON file store under the app data dir (`data/` by default, `INBOX_DATA_DIR` to override): `store.json` (keys, messages, counters), `vault.json` (courier share B, separate file on purpose), `handles.json` (the gated registry). Every write is atomic: write to a temp file, then rename.

## Run

```
npm install
INBOX_PORT=8310 node server.js
```

Production: systemd unit `inbox` on the KVM, installed at `/srv/axidya/apps/inbox/`, port 8310, loopback only. Unit file: `inbox.service` in this repo.

## Extension

Loadable unpacked directory: `extension/`. Zipped build: `extension/dist/inbox-extension.zip`. The API base URL is the constant at the top of `extension/config.js`; it points at the public service, https://inbox.in.net. Name and store description follow `extension/store-package.md`. Icons are the official seal set in `assets/`.

Headless test limits: the manifest, popup rendering, and all API flows are covered by automated checks. The MV3 service worker badge itself can only be exercised in a real Chrome profile; the headless shell used in CI does not run MV3 service workers.

## Tests

```
INBOX_URL=http://127.0.0.1:8310 node tests/e2e.js
```

The E2E test generates two throwaway wallets locally (never a real wallet), runs the full courier round trip (register, send to a never-connected wallet, release, decrypt the exact text, open, stats up and back down), a direct round trip, the session flow, the refusal cases, and the launch-gated handle claim. Latest output: `tests/e2e-output.txt`.
