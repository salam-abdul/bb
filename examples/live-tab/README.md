# Live tab proof of concept

A small phone-sized canvas displays JPEG frames from one sample tab. The page
starts in view-only mode. After **Take control**, one tap on **Save changes**
updates the source page and releases control. The viewer sends normalized
coordinates. The source accepts only its one sample button. A five-second
control lease expires if the viewer stops requesting frames.

## Run from the checkout root

Install the repository dependencies and the Chromium version used by
`tests/render-invariants`. Run `node examples/live-tab/demo.cjs` to launch
two fresh Chromium contexts on loopback. The check prints a temporary
screenshot directory, verifies a read-only save is rejected, takes control,
taps Save, checks release and verifies that the source loaded once.

## Try a second computer

In a BB thread with Browser Automation enabled, choose a connected machine
with Node and an open BB desktop window. Find the instance ID with
`bb browser instances --host <machine-id> --json`. Then run

```sh
node examples/live-tab/demo.cjs --desktop <machine-id> <instance-id>
```

This starts a three-minute loopback sample server on the chosen computer.
It opens a disposable native BB tab there, which uses the desktop browser
profile. Leave that tab on the sample throughout the check. The script uses
BB's desktop automation session for capture and the one click. It verifies
the tab URL, checks the element under the tap, reads a fresh button
reference, and closes its session and terminal on completion. The viewer
runs on loopback only. It saves screenshots locally in a temporary folder.
On interruption or a startup timeout, check `bb browser-automation list` and close any remaining
demo session with `bb browser-automation close <session-id>`. Check
`bb terminal list --machine <machine-id>` for the **Live tab fixture**
terminal and run `bb terminal close <terminal-id> --if-clean` if needed.
The script prints both IDs when it receives them.

## Try a phone on a private tailnet

Use only devices you control. Set `DEMO_HOST` to this computer's Tailscale
IPv4 address and `DEMO_PEER` to your phone's Tailscale IPv4 address.
Run `node examples/live-tab/demo.cjs` with those variables and open the
printed URL on the phone. This mode uses a fresh synthetic Chromium page,
runs for 15 minutes, and accepts traffic from that one peer. It assumes
your existing private tailnet provides transport encryption. The HTTP
demo has no account sign-in. Never expose it on the public internet.

## Limits

The native check exercises BB's existing desktop automation path. It has
high per-frame overhead and acquires automation control even in the
viewer's read-only state. A production viewer needs permission to view an
existing tab, separate control consent, revocation on the source, and a
lower-latency stream. This demo adds no BB settings, supports no arbitrary
URLs, and cannot forward personal tabs to phones.

The phone path over a private tailnet has not been verified end to end.
