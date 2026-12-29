# LoopFlow UI and UX fixes

Numbers 1–42 follow the original audit. Items 43–51 cover the additional accessibility and CSS findings. Checkmarks track implemented changes. Test results are recorded separately below.

## Critical

- [x] 1. Keep Shared Files and ZIP reachable on short screens
- [x] 2. Prevent shortcuts from clearing or closing a room without confirmation
- [x] 3. Cancel uploads without a null reference or stale queue
- [x] 4. Preserve failed messages while typing another draft and offer retry
- [x] 5. Allow repeat downloads after a live update
- [x] 6. Handle missing cloud dependencies visibly and keep local controls usable

## High

- [x] 7. Reject missing or malformed chat links without showing dummy rooms
- [x] 8. Keep the duration selection aligned through resize and rotation
- [x] 9. Only report successful clipboard writes
- [x] 10. Ignore a pending join after its dialog closes
- [x] 11. Prevent late room creation from overwriting a new dialog
- [x] 12. Allow pasting a spaced six-digit code
- [x] 13. Give feedback when another upload is already running
- [x] 14. Insert clipboard text into the existing draft
- [x] 15. Replace failed LAN loading states with recovery actions
- [x] 16. Prevent dismissing the closed-room notice into stale content
- [x] 17. Avoid deleting a room on refresh and confirm host navigation home
- [x] 18. Preserve the LAN server and mode when scanning a QR code

## Medium

- [x] 19. Keep copy feedback clear of message text
- [x] 20. Separate link activation from message copying
- [x] 21. Exclude surrounding punctuation from links
- [x] 22. Show recent messages on returning from Room info
- [x] 23. Keep chat visible with a multiline landscape composer
- [x] 24. Keep notifications clear of the composer
- [x] 25. Restore contrast for folder and audio icons
- [x] 26. Keep transfer progress readable without squeezing file labels
- [x] 27. Label the all-files ZIP accurately
- [x] 28. Align canceled uploads with their actual sender
- [x] 29. Remove stale cancellations when a room is cleared
- [x] 30. Reserve 100% upload progress for successful completion
- [x] 31. Remove the permanent video thumbnail blur
- [x] 32. Hide inactive camera controls after scanner failure
- [x] 33. Show connection status and device count
- [x] 34. Count down and handle expiry in the room-created dialog

## Minor

- [x] 35. Submit the Join form with Enter
- [x] 36. Restore the Connect arrow after errors
- [x] 37. Dismiss the upload menu with Escape
- [x] 38. Increase small-screen footer text size
- [x] 39. Use consistent inclusive 50 MiB limits
- [x] 40. Restore visible scrollbars for scrollable content
- [x] 41. Improve contrast for secondary text and progress
- [x] 42. Keep admin expiration distinct from deletion

## Accessibility and layout

- [x] 43. Move, contain and restore focus in dialogs
- [x] 44. Name the icon-only Send button
- [x] 45. Remove invisible file inputs from keyboard navigation
- [x] 46. Expose the selected duration to assistive technology
- [x] 47. Implement keyboard navigation and selection for mobile tabs
- [x] 48. Give chat dialogs accessible names
- [x] 49. Increase small touch targets
- [x] 50. Expose the current theme on every page
- [x] 51. Consolidate conflicting room layout and breakpoint rules

## Follow-up from testing

- [x] 52. Keep live LAN rooms and connection checks out of the offline cache

## Verification

All 52 items are implemented locally. The following checks passed on December 29, 2026.

- `node tests/ui-smoke.cjs` ran in Chrome with Playwright. At 15 desktop, tablet and phone viewport sizes, the chat stayed usable with a multiline draft and both the ZIP button and last shared file were reachable.
- Browser checks covered keyboard navigation, dialog focus, clipboard failures, message retries, canceled uploads, repeat downloads, room expiry, theme controls, About, admin filters and offline recovery. A simulated QR scan kept the LAN address and room mode after confirmation.
- Two separate Chrome sessions used the local LAN server to send a message, reload the host, verify the device count, transfer a file and compare its contents, clear the room and close it. The host's service worker left LAN API responses out of the cache.
- `node --test --test-isolation=none tests/admin-report.test.mjs` passed all four report tests.
- JavaScript syntax checks and `git diff --check` passed.

The browser tests used simulated Firebase services. Live Firebase, deployed Firestore rules, cross-device WebRTC, camera hardware and physical mobile keyboards remain unverified.

## Behavior and release notes

- Refreshing or closing the host tab leaves the room available until the host explicitly closes it or it expires.
- Selecting more files during an upload shows a busy message. Select them again when the current upload finishes.
- Release the updated site and LAN server together with `firestore.rules` for the new admin expiration behavior. No deployment was performed.
