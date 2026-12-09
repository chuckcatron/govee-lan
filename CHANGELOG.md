# Changelog

## Unreleased

- On a Mac, the schedule shows a notification when a light came on outside
  the on hours, or won't switch off, so you know something else is switching
  it on (an away mode in Alexa, say). `GOVEE_NOTIFY=0` turns it off.

## 1.0.1

- Moving patterns no longer blink dark between frames. Each frame asked the
  light to blend into the next one, which H805A strings showed as a blink.
- Moving patterns no longer blink every 5 seconds. "Start streaming" was
  repeated that often, in case a light had been switched off and on, and each
  repeat blinked. Now it is sent again only when a light comes back on: the
  web UI checks the moving lights' state every 2 seconds, and also tells a
  light straight after switching it on itself.

## 1.0.0

First public release.

- `govee` command: scan, name, on, off, toggle, brightness, color, white,
  status, scenes (through Govee's cloud) and smart plugs.
- A schedule kept by your own computer: on at sunset or a set time, off at a
  set time or sunrise, checked every 5 minutes. Installers for macOS (launchd)
  and Linux (systemd).
- The schedule's location: step-by-step help for finding your latitude and
  longitude (the **i** next to the boxes, and in the README). Paste both
  numbers as Google or Apple Maps copies them, and both boxes fill in.
- A web page for the computer and phones, over the home Wi-Fi or over HTTPS
  with Tailscale. Phones are let in with a QR code.
- Color patterns along a string of lights: still ones through Govee's cloud,
  moving ones (chase, twinkle, breathe) streamed over the LAN.
- Copy to all lights: what one light shows, on every other light.
