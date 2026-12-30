# LoopFlow

LoopFlow opens a temporary chat between two browsers. Send a link from your phone to your laptop, copy a note in the other direction, or move a folder of photos in one go. You can start without installing an app or creating an account.

**[Open LoopFlow](https://loopfloww.vercel.app/)** · [Help](https://loopfloww.vercel.app/help) · [Privacy](https://loopfloww.vercel.app/help#privacy) · [Report a bug](https://loopfloww.vercel.app/help#contact)

> **Use LoopFlow for non-sensitive material.** Messages and files aren’t end-to-end encrypted. The timer closes the chat, and stored copies may remain.

## From one screen to the other

1. **Create a room.** On the first device, choose a duration of 10 minutes, 30 minutes, 1 hour, or 2 hours. The timer starts when you create the room.
2. **Join on the second device.** Scan the QR code, open the room link, or choose **Join a room** and enter the six-digit code. Keep all three private.
3. **Share in either direction.** Send a message, paste a link, or attach files. Both screens show the conversation, the device count, and the time left.

### What you can do in a room

- **Text and links.** Paste text into the message box and edit it before sending. Select a message to copy it or follow a link to open it. You can retry a failed message.
- **Files and folders.** Drag files into the chat or use the attachment menu. The limit is **50 MiB per file**, including files inside folders. You can watch or cancel an upload. Files that already finished uploading may remain.
- **Previews and downloads.** Use photo thumbnails in **Shared Files** to find an image. Download individual files or save the room’s files as a ZIP that preserves folder paths.
- **Room controls.** The host can clear the conversation while keeping the room open or choose **Close room** to end the session for both devices. Refreshing or closing a browser tab can leave the room open. A guest can leave and rejoin while the room is active and has space.

## Where the data goes

Vercel serves [the LoopFlow website](https://loopfloww.vercel.app/). Firebase signs the browser in anonymously. Firestore synchronizes room status, device IDs, messages, file records, and timestamps. File records include names, relative folder paths, sizes, types, and sender IDs.

Files up to 300 KiB go directly into Firestore. For larger files, LoopFlow tries Firebase Storage and can split the file into Firestore chunks if Storage is unavailable. A download link may keep working after the room closes.

The browsers also try to connect directly using WebRTC. They exchange network information through Firestore and use a Google STUN server to find a route between devices. LoopFlow can use this channel to tell the other browser when the host clears the room. Regular chat messages and uploads still go through Firebase.

## Privacy and transparency

### Who can access a room?

The normal join screen limits a room to two devices. **That limit does not guarantee exclusive access.** The [Firestore rules](firestore.rules) in this repository allow users authenticated by Firebase, including anonymous users, to read room records and read or change active room content without a membership check. The [Storage rules](storage.rules) also allow authenticated reads without checking room membership or expiry.

Keep passwords, identity documents, private keys, and confidential work out of rooms. Anyone who receives a file can keep a copy.

### What happens when the timer ends?

The app stops showing the room to participants. **Save anything you need before it closes.**

Clearing a room removes message and file records from the chat. Closing it removes the parent room record. [Deleting a Firestore document leaves its subcollections in place](https://firebase.google.com/docs/firestore/manage-data/delete-data). Messages, file chunks, connection records, and Storage objects can therefore outlive the room.

The [cleanup function](functions/index.js) can remove expired rooms and their files when deployed. LoopFlow doesn’t guarantee a deletion deadline for cloud data. Closing a room cannot erase copies someone has already downloaded.

### What else does LoopFlow record?

| Area | What to expect |
| --- | --- |
| Browser | LoopFlow saves the theme and a device ID in your browser. The service worker caches app resources. Room URLs can appear in browser history and caches. |
| Camera and clipboard | The in-app scanner processes QR codes in the browser and stops the camera when scanning ends. You can enter the code manually. The paste control reads clipboard text into an editable draft. |
| Usage reports | Firestore records an anonymous user ID and first-seen time. The admin dashboard uses retained records to estimate users, rooms, messages, file counts, and transfer volume. These counts can change as records are removed. |
| Administration | Approved Google accounts can inspect room activity, expire rooms, and remove retained Firestore records. The rules also grant admins read access to retained messages and file data, even though the dashboard mainly shows totals and room details. |
| External services | The home, chat, and Help pages load Google Tag Manager. Its tags can change outside this repository. Browsers also request fonts, icons, QR tools, and Firebase libraries from external providers. These requests can reveal network information such as an IP address. |

### Support and feedback

Use [Contact](https://loopfloww.vercel.app/help#contact) for questions, bug reports, feature ideas, or privacy requests. Leave out room codes and sensitive content.

Firestore stores your email, topic, message, submission time, and any admin reply and delivery status. A separate record links your Firebase ID to the latest submission ID and time to limit repeated requests. The admin inbox uses a Vercel function to send replies through Gmail. Follow-up emails go to the support mailbox. Support records and usage data have no automatic expiry tied to a room.

## Explore the repository

| Part of LoopFlow | Where to look |
| --- | --- |
| Home, chat, and Help | [Home](public/index.html), [chat](public/chat.html), [Help](public/help.html), [styles](public/css/), and [assets](public/assets/) |
| Browser interactions | [App controller](public/js/app.js), [Help tabs](public/js/help.js), and [shared utilities](public/js/utils.js) |
| Room sharing | [Firebase and analytics](public/js/firebase.js), [room lifecycle](public/js/room.js), [uploads](public/js/storage.js), and [WebRTC](public/js/webrtc.js) |
| Admin and support | [Dashboard](public/js/admin.js), [reports](public/js/admin-report.js), [charts](public/js/admin-charts.js), [contact form](public/js/contact.js), [inbox](public/js/admin-inbox.js), and [email delivery](api/contact-reply.mjs) |
| App caching and installation | [Service worker](public/service-worker.js) and [web app manifest](public/manifest.json) |
| Hosting and data controls | [Vercel routes](vercel.json), [Firebase configuration](firebase.json), [indexes](firestore.indexes.json), [Firestore rules](firestore.rules), [Storage rules](storage.rules), and [cleanup](functions/index.js) |
| Verification | [Browser checks](tests/ui-smoke.cjs), [admin report tests](tests/admin-report.test.mjs), and [contact permissions and simulated email tests](tests/contact-emulator.test.mjs) |

