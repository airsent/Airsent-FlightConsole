# Handheld console

The handheld console (`handheld.html`, `handheld.css`, `handheld.js`) is the
flight console rebuilt around the ASUS ROG Ally's 7-inch 1920×1080 touch
screen — about 1280×720 CSS pixels at Windows' default 150% scaling — for use
as a backup monitoring station. It is not the desktop layout shrunk: one
column, telemetry numbers readable at arm's length, every touch target at
least 56 px tall, and the page switcher in a bottom navigation bar under the
thumbs. The desktop console is unchanged for every other login.

## Sign-in

The sign-in page offers a **Handheld** account alongside Operator, Viewer,
Simulator and Demo. It authenticates client-side in `login.js`, like Demo,
and opens `handheld.html`. The password is a temporary placeholder chosen for
bring-up and must be replaced — ideally by a real presence-server account —
before the handheld is trusted in the field. Anyone who can load the sign-in
page can guess it, so treat the handheld as a public telemetry display until
then.

## What it shows

The same nine pages as the desktop console — Dashboard, Pilot, Mission,
Health, Failsafe, Preflight, Logs, Parameters, Sensors — as views in one
page, switched from the bottom bar without reloading. A status strip stays on
screen across all of them: link state, armed state, flight mode and battery.

One WebSocket to the same `/telem` relay the desktop uses feeds every view,
with the same freshness rules as `telemetry.js` (a frame is fresh under 2 s
of telemetry age; staleness is shown, never hidden). Health reuses
`health-model.js`; Failsafe renders the `failsafe-data.js` policy catalogue
under the live link/battery/EKF state; maps are the vendored Leaflet with the
shared tile configuration from `console-config.js`. Preflight auto-checks
read live telemetry; its manual checks are tapped on the device and stored in
that browser's local storage only — they do not sync through shared state.
Logs is this session's event stream (link, arming, mode, faults); the shared
flight history stays on the desktop Logs page.

## Limits, deliberate

- **Read-only.** The handheld login carries no presence token, and
  `demo-isolation.js` blocks the `/cmd` socket for the handheld role exactly
  as it does for Viewer. Nothing on the handheld can arm, command, upload a
  mission or write a parameter. Parameters therefore explains itself instead
  of listing values, since parameter read/write runs over the authenticated
  command channel.
- **No stick/button control yet.** The Ally's controls are the reason the
  device was chosen, but wiring them is a separate change: it needs a real
  authenticated account, a control-ownership story alongside the operator
  console and RC, and the SITL gate, because it affects flight behavior.
- **No video.** Camera state is shown on Sensors/Preflight; streaming to the
  handheld is not wired up.
- Shared settings (`shared-state.js`) and the shared event journal
  (`shared-events.js`) do not activate for the handheld role, so the handheld
  cannot change operator settings or write operator notes.

## Deploy

No new services, ports or dependencies: three static files plus the sign-in
option, shipped by the existing `deploy_vps.sh` copy of `*.html`/`*.js`/`*.css`
to the nginx web root. `console-local.js` is untouched, as always.
