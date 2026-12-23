# INBOX: Chrome Web Store submission package

Prepared 2026-12-22. Same route as the BRAIN extension: developer account, package, listing, privacy declarations, submit for review. Nothing is submitted until the dev says go.

## Official mark and palette

- Mark: the artist's red wax seal with the envelope, on cream. Source: `assets/seal-official.png` (1254x1254, transparent).
- Palette: cream #f7f3eb background, seal red (sampled from the mark), ink for text.
- Icons ready: `assets/icon-128.png` (store icon), `icon-48.png`, `icon-16.png`, `icon-master-1024.png`, `promo-tile-440x280.png`.

## Listing copy (English)

- Name: INBOX
- Short description (132 max): Sealed mail for your wallet. Receive encrypted messages to your Base address, right in your browser.
- Category: Productivity (fallback: Social and communication).
- Detailed description:
  Your wallet already has mail.

  INBOX is the mailbox for Base. Anyone can send a sealed message to any wallet address. Only the owner of that wallet can open it, with their own signature. No usernames, no sign up: your address is your inbox.

  The extension puts your mailbox in your browser. A badge shows how many sealed messages are waiting for you. Open the popup to read them and to leave a sealed message for any other wallet.

  Messages are encrypted on your device before they are sent. The server stores sealed envelopes and counts, never readable message content.

  To receive on the web instead, the INBOX page works the same way: connect your wallet and your waiting mail is there.

## Privacy declarations (for the store form)

- Single purpose: INBOX lets a user receive and send end-to-end encrypted messages addressed to wallet addresses on Base, from the browser toolbar.
- Data the extension handles: the user's wallet address (entered by connecting their wallet), encrypted message envelopes the user sends and receives, and message counts. Message content is encrypted on the device; the developer's servers store ciphertext only.
- Data is not sold, not used for advertising, not shared with third parties except the user's own wallet provider at the user's action.
- Permission justifications:
  - storage: keep the user's derived encryption key material and preferences on the device.
  - alarms: periodic check for new sealed messages to update the badge count.
  - host permission for the INBOX API domain only: send and fetch sealed envelopes.
- Remote code: none. All code is in the package.
- Privacy policy URL: pending the public domain (add before submitting).

## Screenshots still needed (1280x800)

1. Popup with sealed messages waiting (test wallet data).
2. Popup compose, sealing a message to an address.
3. The receive-only landing after connect, showing waiting mail.
Capture them from the built extension and landing once the build lands; test wallets only, no real user data.

## Submission checklist

1. Extension package built and zipped (from the INBOX build, extension/dist).
2. Icons in the package replaced with the official seal set.
3. Developer account: the dev's Google account (the same one that already ran the BRAIN extension process). Web Store developer registration must be active on that account.
4. Listing fields pasted from this package; screenshots uploaded; privacy declarations filled.
5. Privacy policy live on the public domain.
6. Submit for review. Report the review state; do not promise dates.
