# LoopFlow

LoopFlow opens a temporary chat between two browsers. Send a link from your phone to your laptop, copy a note in the other direction, or move a folder of photos in one go. You can start without installing an app or creating an account.

**[Open LoopFlow](https://loopfloww.vercel.app/)** · [Help](https://loopfloww.vercel.app/help) · [Privacy](https://loopfloww.vercel.app/help#privacy) · [Report a bug](https://loopfloww.vercel.app/help#contact)

> **Keep the code, QR image and link private.** Anyone with one of them can take the open guest spot automatically, read earlier messages and save files. If an unexpected guest connects, close the room immediately. The optional LAN companion uses unencrypted local HTTP.

## From one screen to the other

1. **Create a room.** On the first device, choose a duration of 10 minutes, 30 minutes, 1 hour, or 2 hours. The timer starts when you create the room.
2. **Join on the second device.** Leave the host tab open. Scan the QR code, open the room link, or choose **Join a room** and enter the six-character code, such as **K7M4XR**. Enter all six characters together. Lowercase works. Joining happens automatically.
3. **Share in either direction.** Send a message, paste a link, or attach files. Both screens show the conversation, the device count, and the time left.

**Shared a code by mistake?** Close the room and create a new one to get a fresh code. Clearing the chat leaves the current invitation valid. A guest who already downloaded a file can keep it.

### What you can do in a room

- **Text and links.** Paste text into the message box and edit it before sending. Select a message to copy it or follow a link to open it. You can retry a failed message.
- **Files and folders.** Drag files into the chat or use the attachment menu. The limit is **50 MiB per file**, including files inside folders. You can watch or cancel an upload. Files that already finished uploading may remain.
- **Previews and downloads.** Use photo thumbnails in **Shared Files** to find an image. Download individual files or save the room’s files as a ZIP that preserves folder paths.
- **Room controls.** The host can clear the conversation while keeping the room open or choose **Close room** to end the session for both devices. Refreshing or closing a browser tab can leave the room open. A guest who chooses Leave can rejoin if the guest spot is still open. Closing a guest tab without leaving may reserve its place until the room ends.

## Privacy and transparency

### Who can read a cloud room?

Each code contains letters and digits and skips I, O, 1 and 0. The first guest to present the code connects without an identity check. Cloud lookups are limited to one every three seconds per Firebase account. This limit cannot prevent guesses across multiple accounts. Each room has a separate random session ID. [Firestore rules](firestore.rules) restrict content to the host and one paired anonymous Firebase account while the room is active. Membership is per account, so tabs sharing the same sign-in are not separate identities.

Browsers [encrypt content](public/js/crypto.js) before sending it to Firestore. The host generates a random 256-bit room secret. The two browsers use Web Crypto P-256 ECDH and HKDF to derive a key that protects the room secret during automatic pairing. Neither device verifies the identity of the other, so a compromised pairing service could substitute a key. AES-GCM protects message text, cancellation details, filenames, paths and bytes. File chunks are bound to their document paths. Files up to 300 KiB travel inside the encrypted entry. Larger files use encrypted Firestore parts up to 512 KiB each. There are no new Storage download links, WebRTC connections or STUN requests.

This depends on the integrity of the delivered website, the browser and both devices. The implementation has not had an independent security audit. Do not use it for passwords, private keys or other high-risk information. Cloud providers can see connection information, identifiers, timings, activity types and sizes. Someone who saves a key and encrypted data can keep that copy.

### What happens on clear, close and expiry?

- **Clear** freezes writes while the host deletes entries and file parts, including unfinished uploads. If interrupted, reopen the host tab and retry Clear. The room stays open.
- **Close** revokes access and asks the host browser to delete the encrypted entries and parts. Server-time rules also cut off content at expiry when both browsers are offline.
- **Cleanup** runs daily on Vercel when configured. It uses Firestore rules and an index of random document IDs. Expired tickets can be listed and deleted without sign-in, exposing random item and session IDs, record category and deadline until cleanup. A ticket can only be removed when its payload is gone. No service-account key is required. The job deletes expired ciphertext without reading it. Opening the admin dashboard also clears expired pairing and invitation metadata. Admin sign-in also targets lookup records older than one day. Each record contains the account ID, last attempted code and timestamp. Quota limits, missing credentials, interruptions and backlogs can delay physical deletion. Previous downloads, mail and backups have separate lifetimes. Legacy data needs a separate migration.
- **Browser storage** includes the theme, Firebase sign-in, cached application assets and temporary room keys in tab storage to support reloads. Using Leave or Close removes the keys after success. Live tabs drop keys at expiry. Restored sessions and history can retain room information. New cloud invitations use URL fragments and the app removes them from the address bar. The service worker skips navigation responses and API data. Clear site data and saved files on shared devices.
- **Camera and clipboard** operate locally. The QR scanner stops the camera when scanning ends. Paste places text in the draft so you can review it before sending.

### How measurement works

The [dashboard](public/js/admin.js) shows the six-character room code in Room logs. **An authorized admin who sees a live code can join as the guest if the spot is open.** The dashboard itself does not display messages, files or encryption keys. Admins can expire sessions and request deletion of closed-room content. Open shows the full session ID used to match activity, even when a code is reused. Older records with no saved code show “Unavailable”.

| Collection | Retained fields and purpose |
| --- | --- |
| `analyticsUsers` | Anonymous Firebase ID and first-seen time. The dashboard counts distinct first-seen IDs and room owners in each UTC range, as before. |
| `sessions` | Room code, random session ID, owner ID, creation and expiry times, duration, status and membership state. Guest ID is cleared on leave, close or cleanup. Used for room counts, duration, filters and activity. |
| `usageEvents` | Session ID, time, text or file kind and file size. A successful text or file commit writes one event atomically with the encrypted entry. Chunks, canceled uploads and failed writes add no events. File totals measure published uploads, not downloads. |

Reporting records are pseudonymous and have no automatic expiry. Clearing or deleting content leaves these totals intact. Counts are estimates because participants report file sizes and browsers can reset anonymous authentication. Vercel serves the bundled fonts, icons, QR code library and Firebase SDK. Google Tag Manager no longer runs in these pages. An optional checkbox in Help under Privacy allows the [page-view endpoint](api/page-view.mjs) to send a fixed Home, Chat or Help URL and random tab ID to Google Analytics. It forwards no visitor IP header, referrer, link parameters, room ID or form fields. It is off by default. Turning it off stops future page views. This does not affect the Firebase dashboard.

### Support

Use [Contact](https://loopfloww.vercel.app/help#contact) for questions, bugs and privacy requests. Leave out codes, credentials and room contents. Support is separate from encrypted rooms. Firestore stores the email, topic, message, timestamps, replies and delivery status. Approved admins can read requests and reply through Gmail. On admin sign-in, cleanup targets new requests 90 days after their server-recorded `retentionStart` and per-account cooldown records after one day. Existing tickets without that timestamp remain for separate review. Mailbox copies are separate.

### Optional LAN companion

After building, run `node server/lan-server.js` and open its address on a trusted private network. The hosted app no longer probes localhost. LAN rooms use HTTP, in-memory messages, a six-character alphanumeric code and separate host and guest cookies. The first guest with the code can join. Only the host can clear or close. LAN transfers are unencrypted and are excluded from the cloud dashboard. Do not expose the companion to the public internet.

## Setup and rollout on Firebase Spark

1. Run `npm ci` and `npm run build`. This generates `public/vendor/`. Vercel builds it automatically. Serve the cloud app over HTTPS. Keep anonymous authentication for rooms and Google authentication for the approved dashboard accounts.
2. Set the Vercel production secret `CRON_SECRET` to a long random value. The Vercel job uses the public Firestore SDK. Keep the default project `loopflow-37120` or change both the client configuration and `LOOPFLOW_FIREBASE_PROJECT`.
   For optional page-view measurement, configure the existing GA4 web stream's `GA4_MEASUREMENT_ID` and `GA4_API_SECRET` on Vercel. The relay only accepts the production origin in `api/page-view.mjs`. Verify delivery in the property. Consent, tab IDs and [server-only reporting limits](https://developers.google.com/analytics/devguides/collection/protocol/ga4/sending-events) mean visitor counts, attribution and other GTM tags will differ.
3. Coordinate the web and rule changes during a maintenance window. Let existing rooms finish first. The rules deny all legacy room access and old clients cannot create new rooms under the old paths. Deploy Firestore rules and indexes, apply the deny-all Storage rules if a bucket exists, and release the matching website and Vercel routes. No Firebase Functions, Storage provisioning or paid TTL is required.
4. **Before removing old data**, use trusted local Application Default Credentials and set `LOOPFLOW_FIREBASE_PROJECT` explicitly. Once legacy writes stop, run `node scripts/import-usage.mjs` to preview. Review active rooms, skipped records and totals. Run `node scripts/import-usage.mjs --apply` to import only reporting fields, then `node scripts/import-usage.mjs --verify` to compare each expected record against its destination. Deterministic IDs allow retries. Resolve missing or mismatched records and compare dashboard counts and bytes before deletion. Orphan events count in overall totals even when no room row survives. Previously deleted data cannot be reconstructed.
5. After verifying the import, remove legacy `rooms` trees recursively, including orphaned subcollections. Revoke old Storage download tokens or remove the objects. Inspect older releases, browser caches and external analytics retention separately. New rules cannot recall existing copies.
6. Check the [daily job](api/cleanup.mjs), immediate [browser cleanup](public/js/purge.js) and dashboard with a disposable room. Monitor the cleanup queue, service credentials and [Spark quotas](https://firebase.google.com/docs/firestore/quotas). A large upload uses multiple document operations. The [Vercel schedule](vercel.json) runs once daily within [Hobby scheduling limits](https://vercel.com/docs/cron-jobs/usage-and-pricing). [Cron authorization](https://vercel.com/docs/cron-jobs/manage-cron-jobs) uses the deployment's secret.

## Verification

Run `npm test` for reporting and encryption tests. To include rules, cleanup, historical import and simulated support email, run `firebase emulators:exec --only firestore --project demo-loopflow "npm test"`. After building, with Playwright and Chrome available, run `node tests/ui-smoke.cjs` and `firebase emulators:exec --only firestore --project demo-loopflow "node tests/cloud-browser.cjs"`. Browser fixtures use local test data.
