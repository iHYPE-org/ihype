# Real-phone member acceptance walk

Use this checklist after a member-facing release, or before opening a newly installed test build to real fans. One operator runs it; the second reviews exceptions. Allow about 15–25 minutes per reachable phone. This supplements the [public launch runbook](../alpha-launch-runbook.md), not its security, backups, money or deployment gates.

## Safe setup

- Record the deployed commit, environment, UTC time, device model/OS, browser or installed app version/build, and network (Wi-Fi or cellular). Do not copy device serials, exact coordinates, credentials, passkey data, email links, private messages or full network logs.
- **Mutation walk: isolated staging only.** First confirm the intended `staging.ihype.org` host actually points to the separate protected staging Worker/database, not production, and a staff-controlled signup method is available. See [staging](staging.md). Use a disposable fan, a verified staging artist with an owner-authorized released track and another queued item, and a scheduled staging show. Reuse already-cleared assets; the scratch browser fixture's checked-in signal chime is only for the local isolated Worker. Do not upload public test content, fetch protected music, buy a ticket or ad, place a real booking, send external follow-up messages or fabricate production HYPE. If staging or approved content is missing, mark the affected checks BLOCKED; do not bypass or switch to production writes.
- **Production read-only smoke:** from a signed-out browser, open a real owner-approved published artist URL, check the public released/authorized track and show link if present. No synthetic signups, HYPE, RSVP, follows, purchases or content changes. If nothing eligible is published, record the empty-state result separately from playback.
- No new provider account/paid plan or credential change. Use one short play and one manual HYPE on staging, one sign-out/sign-in; stop at show details. Avoid repeated loops/large video/4K uploads. Use the existing nightly cost/capacity report; record observed number of streams and provider checks separately from billed amounts, or unknown if no bill is available.

## Physical device matrix

| Surface | Required observations |
| --- | --- |
| iPhone Safari | Fresh private test context, physical passkey prompt or controlled magic-link inbox, portrait and landscape, touch, safe areas, accessibility text 140% in app and larger OS text, VoiceOver |
| Installed iOS TestFlight build (if available) | Exact build, native sign-in/passkey and browser-return/deep-link, audio/queue, safe-area/keyboard, interruption/resume |
| Android Chrome | Same fan journey, small portrait/landscape actual available size, largest practical font and TalkBack |
| Installed Android testing build (if available) | Exact build/track, native credential and browser-return/deep-link, audio transport, Back gesture, TalkBack |

Do not install a new store build or publish one as part of this checklist. Device/build absent means NOT RUN, not PASS. Mobile Chromium at 320/393 CSS pixels is useful evidence but is not Safari/iOS/Android or a physical screen reader.

## Repeatable walk

| Step | Action on the phone | Acceptance and evidence |
| --- | --- | --- |
| 1. Join | Open the staged index, use its account menu, select Sign Up to Join. Choose passkey; attest age only for an eligible operator; follow actual device prompt. On a separate approved email-path rehearsal, open a one-time link in the **controlled staging inbox**, not a copied token. | No invite code, no purchase, no unnecessary fields for passkey. New session is the intended new fan in map or welcome screen. If the prompt closes, Retry or controlled magic link is an honest recovery, not a second account. Cancel/retry once only; note any duplicate or timeout. |
| 2. Discover | Dismiss or reopen the first-run guide; choose Listen → Discover. Inspect Your local scene. If asked, deny optional location first; optionally allow later for map. Find the known staging artist using available city/nearby content or search. | No compulsory precise tracking; approximate 40-mile area or city-only/unknown clearly labelled. Adjacent towns only when location actually available. Empty result is honest, not fake content. Main header is compact, centered selection and visible safe tap controls. |
| 3. Play | From the artist profile tap the approved released track. Listen briefly; verify audible playback and advancing clock. Expand mini player by swipe and tap, inspect Cover / Up next, then shrink; open it again. | No autoplay before the tap, same current title and queue retained. Missing artwork/lyrics/video get honest states; a video only appears if actually published. Pause and resume work; queue has the expected second item, not fabricated music. |
| 4. Navigate | With track playing, switch Listen/Map/Me or profile via normal navigation, then return. Rotate; if practical use one brief network-off/on or lock/unlock interruption. | Normal navigation retains the track, clock and queue. Hard document recovery may pause: same track and eligible same-session offset restored, explicit Play required. No surprise autoplay after interruption/sign-out. Record elapsed/actual failure, not promises about OS background behavior. |
| 5. HYPE | On staging only, press the playing artist's HYPE once. | UI pressed state, balance/count changes once, 24-hour lock/wait explained. Fresh signup normally awards welcome HYPE; if balance is absent, record it and don't manufacture credits. No money moves; no duplicate taps or production engagement. |
| 6. Find show | Return to the artist; expand Upcoming shows and open the known show's listing. Inspect correct date/time zone, venue, detail page and legible controls. Back returns to a usable profile/player. Stop here. | Show link/destination actually works, not just text. No checkout, RSVP, ticket scan or attendance claim. For an authorized published public artist link, verify signed-out share recipient can reach published sections separately. |
| 7. Access/recovery | On the smallest available real screen enable 140% in-app text and larger OS text; repeat essential controls with VoiceOver/TalkBack, swipe and focus. Go to Me → Settings → Sign out; confirm member content inaccessible without sign-in, then return with the same passkey or controlled inbox. | No clipping/overlap/focus trap; header/player/dialogs do not hide essential controls; focus returns after closing player. HYPE wait and labels understandable without color. Same intended account restored after sign-in; no stale track or queue belonging to a different user. Capture blockers, never reset someone else's device/passkeys or delete accounts. |

## Scratch CI evidence (not a phone qualification)

- Existing Nightly `npm run launch:walk` operates on scratch PostgreSQL/Workerd, has actual API registration, released media/discover/listen/HYPE and show creation plus separately authorized test money flows. A green overall workflow with BLOCKED journeys is not a passed journey. Do not start a second payment rehearsal for this checklist.
- The existing mandatory Workerd browser suite covers local scene/neighbor data without private coordinates, mobile profile links, signed-out published audio/show destination, no playable URL → unavailable, the actual audio node/queue across soft navigation, separate hard navigation rescue and same-session paused seek restoration, HYPE spend/lock, getting-started/sign-out, 320/393px and 140% text geometry, and virtual passkey sign-in.
- A focused first-account test in the existing `e2e/passkey.spec.ts` shard adds the otherwise missing continuity: actual Register form, browser virtual passkey capability, session ID, unique scratch local scene, real existing chime/queue, actual HYPE and show detail, actual sign-out and same-credential recovery. It uses Workerd's documented Turnstile test key only; no real account email, external media or money service. The browser restricts requests to localhost and the configured TEST Turnstile widget. Run the existing scratch harness (see `e2e/auth.spec.ts` and CI env), not a production URL:

  ```sh
  # Use a fresh disposable local DB and CI-only secrets/test site key.
  # Build via npm run cf:build in that same scratch configuration.
  node scripts/e2e-workerd.mjs e2e/passkey.spec.ts
  ```

  Do not export production credentials. Do not mark it passing unless the exact test itself passes. Virtual authentication cannot prove Apple's physical prompt, app-link browser return, actual audio output, permission sheet, system focus or real network conditions.

## Evidence and decision

For each surface, record: `commit/build | UTC | device/OS | environment | step | PASS / FAIL / BLOCKED / NOT RUN | observation (including timing) | sanitized screenshot or existing CI job/test URL | next action/owner`. Do not store private keys, tokens, inbox contents, personal identifiers or actual coordinates. Link only the approved public/staging page or internal run reference; avoid guest access tokens. Keep measured elapsed time separate from subjective fluidity.

PASS the physical walkthrough only when the actual handsets and requested surfaces complete each applicable critical step. Handle signup, playback, HYPE, show-link, privacy, security/accessibility blockers before declaring that tested surface qualified; report device availability gaps honestly. Review existing nightly aggregate/cost reports and exception alert route after the single rehearsal; no extra recurring task. A production read-only smoke and a successful scratch run do not make an untested native build ready for distribution.

### Specific interruption and door checks

Use the same short cleared staging track and disposable account. Record each surface separately; do not extrapolate from Chromium to physical devices.

| Scenario | Action | Expected evidence |
| --- | --- | --- |
| Weak or disconnected network | Start a track deliberately, briefly turn off Wi-Fi and cellular or enter airplane mode, then restore the connection. If a buffered clip completes normally, repeat once with a queued item not yet loaded. | Note buffering, failure or continuation accurately; no endless spinner or repeated uncontrolled requests. Record actual title and clock before/after, and whether explicit replay or the next available track starts after reconnect without losing the queue. |
| Device audio interruption | While a short track plays, lock/unlock; then use an available Bluetooth headset, disconnect/reconnect it, and use system pause/resume if offered. | Record physical audibility and audio route, title/queue, timing, and whether explicit resume is needed. Never assert automatic resume after an OS interruption without observing it. |
| Offline scanner (authorized staging role) | Open a disposable staging ticket and its authorized door view online; complete the app's offline download first. Disconnect the door device. Check the staging code once and then repeat it on the same device; reconnect and use the actual sync action. | Provisional offline admission only; same-device duplicate refused; pending sync count reconciles on return. Record any conflict rather than admitting again. Use manual entry if no camera is available; camera permissions and scanned QR recognition are a separate physical-device check. No real ticket, attendee, payment, or production write. |
| Accessible transport | At largest practical system text, use the actual platform screen reader to navigate, start, pause and resume, seek or select next, close expanded player, and return. | Spoken labels/state, focus order, no hidden or unreachable controls; report any OS-specific behavior separately. |

The authenticated scratch `e2e/data-saving-playback.spec.ts` adds a narrowly interrupted real audio request against the existing checked-in chime, checks no speculative playback before a deliberate tap, available next-item fallthrough, explicit replay after transport restoration, same audio element and pause/resume. This is not a simulation of radio/OS hardware or proof of physical offline playback. Existing `e2e/door-offline.spec.ts` exercises the isolated scratch offline door download, provisional check-in, duplicate rejection and real sync; no additional paid or live ticket test is needed. Run both in disposable Workerd scratch CI, and record their exact job/test results independently of actual handset observations.

### Transport controls and native evidence boundary

The scratch browser additionally verifies an actual keyboard-initiated play, pause/resume, queue next/previous and seek against real decoded chime bytes, native Chromium Media Session metadata and playback state. It forwards the application's real native action registrations while recording callbacks; invoking those callbacks verifies the application's response to a platform action, not delivery by a Bluetooth headset, lock screen or OS. No audio driver, browser autoplay permission or native bridge is replaced. On a real iPhone/Android device, repeat using physical lock-screen and headset controls, then confirm the app's title, position and queue agree on return; record the OS/build, route (speaker/headset), action, visible state and audibility independently.
