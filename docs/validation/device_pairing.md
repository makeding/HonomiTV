# Device pairing page

## HonoLink (explicit remote access)

Browser tabs share the direct connection for the current login through the
service worker. Automatic resume retries offline discovery once after 2 s,
signaling transport failures after 1 and 3 s, and ICE with fresh peers after
350 ms and 1 s. Each signaling origin has an 8 s opening deadline. Initial
pairing, login rejection and application HTTP responses are never replayed.
The browser sends one signed offer after gathering finishes or after 5 s
with the candidates already available. This leaves time for the host's
answer and the control channel within the 45 s negotiation deadline.

For a dedicated static archive, run `yarn vite build --mode honolink` in
`client/`. Both the page and service worker then enforce standalone mode
without consulting runtime configuration. For a shared build, serve `/honolink.json` as
`{"standalone":true}` on the static-only origin before PWA installation.
The bundled value is false. In standalone mode the service worker routes
API requests exclusively to the paired host; initial login requires the
WEB- PIN and verification on both ends. Site storage is isolated by origin.

An authenticated browser connected directly to HonomiTV upgrades its current login with `application_id: honomitv-web` and its public key via the existing HonoLink upgrade endpoint. The `honomitv-web-honomitv` Applet and client identity are bound into the handshake and stored for resume. Existing Android upgrades continue to use the Honorebi Applet.

For a standalone browser, the authenticated host claims its PIN with `application_id: honomitv-web` and no `session_id`. The browser displays the verification string. The user compares it on both devices and approves on the host. The browser acknowledges that encrypted approval automatically and keeps the established connection for the first requests. The server receives the eight-character PIN without the browser-facing `WEB-` prefix.

After a direct connection opens, the host immediately resumes discovery for
that binding. Keep the current peer serving requests until a replacement has
passed the pinned-key handshake, signed SDP and login checks on its own direct
channel. A failed replacement or signaling outage must not drop the current
peer. Revoking a login or disabling HonoLink closes both the active and pending
connections.

Both names serve the same rendezvous instance. Try wss://hono.fleth.link/v1/pair first; use wss://honolink-api.huggy.moe/v1/pair only if the WebSocket transport cannot open. Do not duplicate a PIN, binding or authorization request on the other hostname.

The server-wide HonoLink switch defaults to off. GET /api/users/me/honolink-settings reports enabled to signed-in users. Only administrators can PUT enabled; enabling requires explicit disclaimer acceptance. Persist opt-in in the server data directory. Turning it off stops all listeners, requests and channels, preserving logins and bindings. Enabling restores only valid bindings. The switch is independent of the device capability and the login's honolink_enabled binding flag.

Ordinary discovery, account management, LAN pairing and failed requests without a binding never contact the rendezvous service or STUN. The optional device-token field `capabilities: ["honolink"]` advertises support, not consent. Never infer support from a display name. An already authenticated client explicitly requests POST /api/users/me/honolink-upgrade with its public_key. For this endpoint, direct access to HonomiTV qualifies regardless of the client IP or subnet. Requests through the HonoLink tunnel carry `X-HonomiTV-Remote` and return 403 HONOLINK_LAN_REQUIRED. This rule does not grant LAN visitor privileges. A disabled server returns 403 HONOLINK_DISABLED before signaling.

Only the current login may upgrade itself. Installing the Honorebi plugin after login does not require signing in again. The direct authenticated channel pins both peer keys and conveys a one-time invitation. The endpoints verify key possession and encrypted consent before binding, with no manual PIN, extra web approval, new login or media connection. Record Honorebi support together with the successful binding, never on invitation alone. Selecting an existing login by session_id for remote PIN pairing still requires advertised support.

Retrying a direct upgrade supersedes that login's unfinished invitation immediately. If the client lost its local binding, the same login can request a fresh invitation with a new key. Keep the existing binding and listener until the replacement handshake succeeds. Replace only the binding observed when issuing the invitation, retire its previous listener and discovery registration, and leave other logins untouched.

External first pairing still requires the account page's dedicated HonoLink action. POST /api/users/me/honolink with pin and optional session_id returns a private, browser-login-scoped attempt ID. GET /api/users/me/honolink/{id} polls state, POST confirms and DELETE cancels. Existing logins must prove possession of that very session inside the encrypted channel. A TV without an account can instead request a new login. A remote PIN is never submitted to the LAN device-auth endpoints. Match the verification string on both devices before explicitly allowing each side. A different network does not prevent approval.

Treat the rendezvous as untrusted. Use the HonoLink/e2e/1 handshake in HonoLink docs/adapters/honomitv.md. Verify the independent short codes and both encrypted approvals before SDP on first use. Reject replaced keys on resume, invalid signatures, old or reordered ciphertext, and plaintext signaling. A forged bound notification must never issue a login without local consent and the authenticated direct channel.

Only approved, unexpired bindings start a host listener at startup. One binding owns one host identity. DELETE /api/users/me/sessions/{id}/honolink disables remote access without signing out. Removing the login also terminates the P2P channel. Reconnection requires the pinned peer, a fresh signed WebRTC negotiation and the existing login. Only HonomiTV API requests go through the channel, with remote origin enforced. No automatic TURN, no relay of video through the signaling service.

The existing Python process (aiortc + aiohttp) and Android application (Kotlin + WebRTC + OkHttp) speak directly to wss://hono.fleth.link/v1/pair. Application IDs are honomitv and honorebi, Applet ID is honomitv-honorebi. These are routing labels; only the device signs the challenge. Local integration uses a loopback WebSocket and no external STUN. Sign the complete offer/answer including DTLS fingerprints with each endpoint's challenge key and bind it to the connection ID. Compare the same transcript on both screens. Exchange approval and credentials only on the ordered, reliable control channel. Each request uses a separate data channel, not a public proxy or a listening port on the phone.

## Account sessions and remote access

- Each password login and device-code exchange creates one account-owned session. Store a digest, never the bearer token. Existing valid tokens appear on their first authenticated request after the upgrade. Keep revocations until token expiry. A restored copy of the same login is the same session.
- GET /api/users/me/sessions returns this account's active logins only, current first, with device name, login method, source address, login and last activity times and expiry. DELETE /api/users/me/sessions/{id} or /current signs out just that login, including its Cast sockets. Unrelated accounts and logins keep working.
- A signed-in user enters the eight-character code shown on Honorebi or scans the QR code. POST /api/users/device-auth/preview takes the same user_code as approval and returns the requesting device name, observed address, expiration and whether the two addresses differ. Show an advisory, not a restriction, for a different IP address. Approval remains explicit, single-use and valid for ten minutes. Display the target and account before approval and link to session management afterwards.
- The remote ingress sets X-HonomiTV-Remote: 1 on both HTTP and WebSocket requests. Its presence only removes LAN visitor privileges. It cannot authenticate a caller. An authenticated remote client retains its own ACCOUNT access and OFF still denies control.

## Remote control

- The data-broadcast directional pad accepts arrow keys and WASD while it or its buttons have focus. The remote menu does not offer L-shaped cropping.

- The binding page uses a plain, centered responsive column; it has no enclosing card, elevation or nested action tray.
- Reuse the account settings page's current user avatar, name and User ID. Sign out uses the existing user store and preserves the pairing code and login return path.
- Reserve an account slot while fetching the profile. Loading, signed-in, signed-out and profile-fetch failure are visible; failure has an adjacent retry.
- The approval action is a filled, full-width button. Invalid codes, pending requests and completed approval cannot submit. A successful approval retires the editable code; failures retain it for correction/retry.
- Verify profile/sign-out, login return, pending duplicate prevention and terminal behavior in component regression tests; inspect narrow and desktop layouts separately.

## Commit validation (2026-10-14)

- Client ESLint and TypeScript passed. All four Pair component tests passed, covering profile-fetch failure, sign-out/code/login-return preservation, pending/terminal duplicate prevention and approval-failure recovery.
- Desktop/narrow browser inspection and real device approval have not been verified in this commit check. Component tests use mocked user and approval services.
