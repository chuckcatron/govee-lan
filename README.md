# govee-lan

[![CI](https://github.com/chuckcatron/govee-lan/actions/workflows/ci.yml/badge.svg)](https://github.com/chuckcatron/govee-lan/actions/workflows/ci.yml)

**Local control and a schedule that holds, for Govee lights.** No hub, no
cloud needed, no runtime dependencies: one Node program on a Mac or a
Raspberry Pi, talking to the lights over your home network.

<img src="docs/screenshot.png" alt="The lights page on a phone: a schedule from sunset to 11 PM, and a light showing a moving candy-cane pattern" width="320" align="right">

- **A schedule your own computer keeps.** On at sunset (or a set time), off at
  a set time (or sunrise), checked every 5 minutes. A light that comes on by
  itself during the day is switched back off.
- **A web page for every phone in the house**, let in with a QR code. Over the
  home Wi-Fi, or from anywhere over HTTPS with Tailscale.
- **Patterns along a string of lights**: candy cane, Christmas, your own
  colors. Still, or moving: chase, twinkle and breathe.
- **Copy to all lights**: set one string the way you like it, then send the
  same to all of them.
- **A `govee` command** for on, off, brightness, color, white, scenes and
  smart plugs, for scripts and the terminal.

Node 22 or newer, nothing else. On, off, brightness, color, white and the
schedule need no cloud and no account. Scenes, patterns and plugs use a free
Govee API key.

Not affiliated with or endorsed by Govee. "Govee" is their trademark.

<br clear="right">

### Tested models

| Model | Kind                  | Tested                                                        |
| ----- | --------------------- | ------------------------------------------------------------- |
| H805A | Outdoor string lights | Everything; moving patterns not yet confirmed                 |
| H706A | String lights         | Everything, including moving patterns                         |
| H5083 | Smart plug            | On and off, through Govee's cloud (plugs have no LAN control) |

Any Govee light with **LAN Control** in the Govee Home app should work for
on, off, brightness, color and white. If you try another model, please
[report it](https://github.com/chuckcatron/govee-lan/issues/new?template=model-report.yml),
whether it worked or not.

The rest of this README says "the Mac", where it was first set up. On Linux
read "the computer running govee-lan": see
[Linux and Raspberry Pi](#linux-and-raspberry-pi) for the differences.

## Before you start

1. In the Govee Home app, open each light, tap the settings gear, and switch on
   **LAN Control**. Not every model has it.
2. The computer running this must be on the same network as the lights.
3. On macOS 15 or later, the first scan makes macOS ask whether your terminal
   may find devices on the local network. Allow it, or discovery finds nothing.
   It can be changed later in System Settings, Privacy & Security, Local
   Network.

## Setup, start to finish

The whole path for a new Mac, in order. Each step links to its section.

1. **Lights.** Switch on LAN Control for every light (see
   [Before you start](#before-you-start)). A light without it is simply not
   found, so if a scan finds fewer lights than you have, check this first.
2. **Install** the tool and run `govee scan` ([Install](#install)). Allow the
   Local Network prompt on macOS 15 and later.
3. **Names.** `govee name <ip> <name>` for each light, or let
   `govee scenes refresh` (step 5) copy the names from the Govee app.
4. **Schedule.** Delete the Govee app's own schedules, set yours, and install
   the background check ([Schedule](#schedule-on-at-sunset-off-at-midnight-or-sunrise-or-your-own-times)):

   ```bash
   govee schedule set --lat 40.7128 --lon=-74.0060
   govee enforce --dry-run
   ./scripts/install-launchd.sh
   ```

   Use your own numbers: [Finding your latitude and longitude](#finding-your-latitude-and-longitude)
   shows how.

5. **Scenes, patterns and plugs** (optional). Get a Govee API key, store it in
   the Keychain, and run `govee scenes refresh` ([Scenes](#scenes)). It also
   finds smart plugs ([Plugs](#plugs)) and how many sections each string has
   ([Patterns](#patterns-colors-along-a-string)).
6. **Web page.** `./scripts/install-launchd-ui.sh --phone`, then open
   <http://127.0.0.1:4200> on the Mac ([Web UI](#web-ui-mac-and-phone)).
7. **HTTPS for phones** with Tailscale
   ([HTTPS and away from home](#https-and-away-from-home-with-tailscale)).
   Some phones refuse plain http pages outright, so this is the dependable way.
8. **Phones.** On the Mac's page, press **Add a phone** and scan the code with
   the phone's Camera ([Phones](#phones)).

Things that caught us out the first time:

- **Node from fnm, nvm or Homebrew.** The installers record the full path of
  the `node` you run them with. After switching Node versions, run both
  installers again.
- **The Mac's firewall.** If phones on the Wi-Fi can't connect, allow incoming
  connections for node (System Settings, Network, Firewall). Tailscale
  doesn't need this.
- **Safari and Chrome keep separate cookies.** A phone is let in per browser.
  If a link opened in Chrome but the Home Screen icon uses Safari, open the
  link in Safari too (in Chrome: Share, Copy Link, then paste it into Safari).
- **Someone with their own Tailscale account** (a partner, say) can't see your
  Mac until you share it with them: in the Tailscale admin page, Machines, the
  Mac's menu, Share. They accept the invitation in their Tailscale app.
- **The first HTTPS visit is slow**, sometimes 30 seconds or more, while
  Tailscale gets the certificate. Later visits are quick.

## Install

```bash
npm install -g govee-lan
govee scan
```

Or from the source:

```bash
git clone https://github.com/chuckcatron/govee-lan.git ~/govee-lan
cd ~/govee-lan
npm link
govee scan
```

`npm link` puts a `govee` command on your PATH. Without it, run
`node ~/govee-lan/bin/govee.mjs` in place of `govee`.

The installers below live in the package's `scripts` folder. After
`npm install -g`, it is at `"$(npm root -g)/govee-lan/scripts"`.

## Linux and Raspberry Pi

Everything works the same on Linux, with three differences:

- **Background services** come from systemd instead of launchd. One installer
  sets up both the schedule (a timer, every 5 minutes) and the web page:

  ```bash
  ./scripts/install-systemd.sh --phone
  ```

  Leave out `--phone` to keep the page on that computer only. It asks for
  `sudo loginctl enable-linger $USER` if needed, so both keep running after
  you log out and start at boot. Logs:
  `journalctl --user -u govee-lan-enforce -u govee-lan-ui -f`. To remove:
  `./scripts/install-systemd.sh --uninstall`.
- **The Govee API key** goes in `GOVEE_API_KEY` or in the file
  `~/.config/govee-lan/api-key` (mode 600). There is no Keychain.
- **"This Mac"** in the page means that computer: it never needs a key, and
  only it shows **Remove all phones**. Opening the page from it means a
  browser on that computer, at <http://127.0.0.1:4200>. On a Pi without a
  screen, let in your first phone with `govee ui link --qr`, which prints the
  QR code in the terminal.

## Use

```bash
govee scan
govee name 192.168.1.23 desk
govee on
govee off desk
govee toggle desk
govee brightness 30 desk
govee color orange
govee color "#ff3366" desk
govee temp 2700
govee status
```

- No device, or `all`, means every saved device. Several devices can be listed:
  `govee off desk strip`.
- A device is a name you gave it, its device id, or its IP address.
- After each change the tool reads the light back and prints its state. On and
  off are sent a second time if a light reports the wrong state.
- `--json` prints machine-readable output; `--timeout <ms>` waits longer for
  slow replies.

Saved devices live in `~/.config/govee-lan/devices.json`. Run `govee scan` again
(or press **Refresh devices** on the web page) if a light gets a new IP
address or you add a light; names are kept.

## Schedule: on at sunset, off at midnight (or sunrise, or your own times)

The Mac keeps the schedule instead of the Govee app, and checks every 5
minutes:

- **Outside the on hours** (from the off time until the on time), any light
  that is on is switched off. That includes lights someone turns on by hand,
  and lights that come back on after a power cut.
- **At the on time** (sunset, or a set time) each light is switched on once.
  A light switched off by hand in the evening stays off.
- A light that was unreachable, or a Mac that was asleep, is caught up on the
  next check. A light with a new IP address is found again with a scan.
- **On a Mac, you get a notification** when a light came on outside the on
  hours (other than at the off time itself), or won't switch off. Something
  else is switching it on: often a voice assistant's away mode, such as
  Alexa's Away Lighting, or a schedule in the Govee app. If no notification
  appears, allow notifications for **Script Editor** in System Settings,
  Notifications. To turn them off, set `GOVEE_NOTIFY` to `0` under
  `EnvironmentVariables` in `~/Library/LaunchAgents/com.govee-lan.enforce.plist`.

Delete the schedules in the Govee Home app first, and take the lights out of
any voice assistant's away mode, or the two will fight.

### Finding your latitude and longitude

Sunset and sunrise are worked out from where you live. Your house's rough
location is enough: two decimal places, about half a mile, is plenty.

**On a computer** (easiest):

1. Open <https://maps.google.com> and find your house.
2. Right-click on it (on a Mac trackpad, click with two fingers).
3. The first line of the menu is two numbers, like `40.71280, -74.00600`.
   Click them to copy. The first is the **latitude**, the second the
   **longitude**.

**On an iPhone, with Google Maps:** touch and hold on your house until a red
pin drops, then swipe up on the **Dropped pin** card. The two numbers are
there, latitude first.

**On an iPhone, with Apple Maps:** touch and hold on your house until a pin
drops, then swipe up on the card. It shows something like
**40.7128° N, 74.0060° W**. Apple uses letters instead of minus signs: **W**
and **S** mean negative, so 74.0060° W is **-74.0060**. (The web page
understands the letters; the command needs the minus sign.)

Don't use the iPhone's Compass app: it shows degrees, minutes and seconds
(40°42′46″), a different format.

**Check:** in the continental US, latitude is between 24 and 49, and
longitude is negative, between -67 and -125. A positive longitude in the US
means the minus sign was lost, and sunset would come about 10 hours off.

**Entering it.** On the web page: **Schedule**, **Edit**, **Location**.
Paste both numbers, as the map copied them, into either box and both fill
in. The **i** next to the boxes shows these steps. Or from the command line,
where a negative longitude needs `=` after `--lon`:

```bash
govee schedule set --lat 40.7128 --lon=-74.0060
govee enforce --dry-run
./scripts/install-launchd.sh
```

The easiest way to change the schedule is **Edit** on the web page: on at
sunset or at a set time, off at sunrise or at a set time (sunset and sunrise
up to an hour either way), which lights it covers, and the location. From the
command line, `schedule set` changes only what you give it:

- `--on-at 18:30` switches on at a set time; `--on-at sunset` goes back.
- `--offset 15` switches on 15 minutes after sunset (`--offset=-15` before).
- `--off-at 23:30` changes the off time; `--off-at sunrise` switches off at
  sunrise, and `--sunrise-offset=-30` half an hour before it.
- Light names after `set` limit the schedule to those lights; `all` covers
  every saved light.

A change takes effect at the next check, within 5 minutes.

```bash
govee schedule
govee schedule disable
govee schedule enable
tail -f ~/Library/Logs/govee-lan/enforce.log
```

`govee schedule` shows today's times and the last check. `disable` stops the
checks from touching the lights (for a party, say) until `enable`. The log has
a line only when a light is switched or stops answering.

On macOS 15 or later, the background job needs the Local Network permission
too. If the installer reports "EHOSTUNREACH" or "No route to host", open
System Settings, Privacy & Security, Local Network, switch on **node**, and run
the installer again. To remove the job:
`./scripts/install-launchd.sh --uninstall`.

## Scenes

Govee's animated scenes (Sunrise, Aurora, your DIY scenes and snapshots)
aren't part of the LAN API, so these commands use Govee's cloud API. The scene
list is downloaded once and saved on the Mac, so listing is instant and
offline. Applying a scene goes through Govee's cloud, so it needs the internet
and Govee's servers.

**API key.** In the Govee Home app: Profile, the gear icon, Apply for API Key.
Govee emails it to you. Copy it from the email, then store it in the macOS
Keychain. The second command asks for the key; paste it at the prompt, so it
never lands in your shell history:

```bash
security delete-generic-password -s govee-lan -a api-key
security add-generic-password -s govee-lan -a api-key -w
```

The first command only matters when replacing a key, and says "could not be
found" the first time. Instead of the Keychain, the key can go in
`~/.config/govee-lan/api-key` (chmod 600) or the `GOVEE_API_KEY` environment
variable.

```bash
govee scenes refresh
govee scenes
govee scenes desk --find sun
govee scene aurora
govee scene "sunset glow" desk
```

- `refresh` downloads every light's scenes. Run it again after adding lights,
  or after making DIY scenes or snapshots in the app. Lights you haven't named
  get their Govee app names.
- `govee scene <name>` with no lights sends the scene to every light that has
  it. A unique part of a name works too: `govee scene glow`.
- During the hours the schedule keeps the lights off, the schedule switches
  off a light set to a scene within 5 minutes. Use `govee schedule disable`
  first if you want a daytime scene to stay on.

## Web UI (Mac and phone)

`govee ui` serves a page with every light (power, brightness, color, warm to
cool white, scenes, patterns), the plugs, and the schedule (today's times, the
last check, a switch to pause it, and **Edit**).

**Refresh devices**, at the bottom of the page, does what `govee scan` and
`govee scenes refresh` do together: it looks for lights on the home network
(new ones, and ones whose address changed), then gets scenes, plugs and
section counts from Govee's cloud. If the cloud can't be reached, the lights
it found are still saved.

Under each light's name is the mode it is in: **Color** (with the color),
**White** (with the temperature), **Scene** (with the scene's name),
**Pattern** or **Moving** (with the pattern's name), and the card opens on
that tab. Color and white are read from the light itself. A
light can't report a scene over the LAN, so a scene shows only when it was
started from this page or `govee scene`; it is remembered until a color or a
white is set from here or with `govee color`/`govee temp`. A scene started in
the Govee app shows as whatever color the light reports.

**Copy to all lights**, at the bottom of a card that is on, sets every other
light the same way: switched on, the same color, white, scene or pattern, and
the same brightness. A light that can't show it is left as it is and named:
a scene goes only to lights that have a scene of the same name (Govee's scenes
differ by model), and a pattern only to lights with sections. Moving patterns
start on each light separately, so they don't move in step.

```bash
./scripts/install-launchd-ui.sh --phone
```

That keeps it running in the background, starting at login. Open
<http://127.0.0.1:4200> on the Mac. Leave out `--phone` to keep it on the Mac
only; phones can still reach it through Tailscale. To remove it:
`./scripts/install-launchd-ui.sh --uninstall`.

### Phones

A phone needs the key once. The easiest way: on a device that already has the
page (the Mac, or a phone already let in), press **Add a phone** at the bottom
and scan the code with the new phone's Camera. Open the link it shows, then use
Share, Add to Home Screen. The code uses the Tailscale HTTPS address when
Tailscale is running, and offers the home Wi-Fi address as well when the UI
was installed with `--phone`.

From Terminal instead:

```bash
govee ui link --qr
```

That draws the same code in the terminal and prints the links, which can also
be sent by AirDrop or Messages.

The code always leads to the Mac, whichever device shows it: the Mac is what
runs the page and talks to the lights. So the code is the same on every
device, and it only gives the key. The new phone must also be able to reach
the Mac:

- **Tailscale code:** the phone needs the Tailscale app, signed in to your
  account or to one you have shared the Mac with (see
  [Tailscale](#https-and-away-from-home-with-tailscale)). It then works
  anywhere.
- **Home Wi-Fi code:** the phone must be on the home Wi-Fi, and accept plain
  http pages.

The link and the code set a cookie, so treat them like a password. Only show
the code to people you trust. The cookie lasts a year and is renewed each time
the phone opens the page, so a phone in use never needs the code again.
Updates and restarts don't affect it; only a new key, cleared website data,
or a different browser does.

**Locking everyone out.** On the Mac's page, press **Remove all phones** at the
bottom. It makes a new key, so every phone, and every link or code shared
before, stops working at once. Then press **Add a phone** for each phone you
want back. Only the Mac itself shows the button, so a phone can't lock
everyone out. From Terminal, the same thing:

```bash
rm ~/.config/govee-lan/ui-key
launchctl kickstart -k gui/$(id -u)/com.govee-lan.ui
```

### HTTPS and away from home, with Tailscale

Some phones refuse plain
`http://` pages. [Tailscale](https://tailscale.com) (free for personal use)
gives the page a real HTTPS address that only your own devices can reach, at
home or away:

1. Install Tailscale on the Mac and each phone. Phones signed in to your own
   account see the Mac straight away. For someone with their own Tailscale
   account, share just the Mac with them: in the admin page, Machines, the
   Mac's menu, Share, then they accept the invitation in their Tailscale app.
   (Inviting them into your account also works, but gives them every device
   in it.)
2. In the admin page, under DNS, turn on MagicDNS and HTTPS Certificates.
3. On the Mac:

   ```bash
   tailscale serve --bg 4200
   ```

   If `tailscale` isn't found, the Mac App Store version keeps it at
   `/Applications/Tailscale.app/Contents/MacOS/Tailscale`. The first time,
   it may print a link to switch on Serve for your tailnet; open it, approve,
   and run the command again.
4. Press **Add a phone** on the Mac's page and scan the code on each phone.

Phones reaching the page through Tailscale still need the key, like any other
device. `tailscale serve --https=443 off` stops it.

The Mac itself never needs the key. The page refuses requests from other
websites and from unknown host names, and has a strict content security
policy.

## Patterns: colors along a string

Lights like the H805A and H706A can take a different color in each section of
the string (27 sections on an H805A, 15 on an H706A). On the web page, a
light that can shows a **Pattern** tab:

- **New pattern** opens the editor. Start from one of the ready-made ones
  (Candy cane, Christmas, Halloween…) or from scratch, pick up to 6 colors, and
  a style: **Alternate** (the colors repeat, 1 to 5 sections each),
  **Blocks** (the string split evenly, one block per color) or **Fade** (the
  colors blend from one end to the other). The preview shows that light.
- Pick a pattern, then **Show here** or **Show on all lights**. A pattern
  stretches to fit each string, so it looks the same on short and long ones.
- **Edit** changes or deletes a saved pattern.

**Motion.** A pattern can be **Still**, or move: **Chase** (the pattern
slides along the string), **Twinkle** (random sections dim and come back) or
**Breathe** (the whole string fades down and up), at a speed from Slowest to
Fastest. The preview in the editor moves the way the lights will.

- A **still** pattern goes through Govee's cloud and stays on the light by
  itself. The cloud allows about 10 requests a minute per light and each color
  takes one, so showing a still pattern on the same light twice within a
  minute can be refused: wait a minute.
- A **moving** pattern is sent from the Mac over the home network, a few
  frames a second, the way Govee's desktop app does for DreamView. Govee
  doesn't document this. It was tested on an H706A (Peak lights); other
  models may ignore it. It needs no internet, but it moves only while the Mac
  is awake and the web UI is running. A light that is off ignores the frames,
  so it starts moving when the schedule switches it on. If the web UI stops,
  the light goes back to what it showed before the pattern.
- Picking a color, white, scene or still pattern on the page stops the motion.
  So does a color from the `govee` command, within a few seconds.

For an animated scene in your own colors that keeps going without the Mac,
make a DIY scene in the Govee app, then **Refresh devices** and it appears
under Scene.

Govee's own scenes (Aurora and the rest) can't be changed: the API only names
them by number.

**A shortened string** still reports all of its sections. Open **Sections in
use** under the Pattern tab, press **Show** (the string turns green with its
last section red), change the number until the red section is the last one on
the string, and press **Save**. Patterns then fit the part that is left.

## Plugs

Govee smart plugs (such as the H5083) have no LAN control, so they go through
Govee's cloud: they need the internet and the API key from
[Scenes](#scenes). `govee scenes refresh`, or **Refresh devices** on
the page, finds them.

```bash
govee plugs
govee plugs off "Christmas tree"
govee plugs on all
govee schedule set --plugs "Christmas tree,Wreath light"
govee schedule set --plugs none
```

On the page, plugs have their own card with a switch each, and the schedule's
**Edit** has a list of plugs to tick. A plug in the schedule follows the same
rules as the lights: switched on once at the on time, and switched off if it
is on outside the on hours. Plugs are not in the schedule until you add them.

Each check asks Govee about every scheduled plug, about 290 requests a day per
plug against Govee's limit of about 10,000 a day for the account. If Govee's
cloud can't be reached, the lights are still checked, and the problem is
logged once. The page shows a plug's state from up to 2 minutes ago.

## Updating

```bash
cd ~/govee-lan
git pull
launchctl kickstart -k gui/$(id -u)/com.govee-lan.ui
```

The schedule check starts fresh every 5 minutes, so it picks up the new
version by itself; only the web page needs the restart. There are no runtime
packages to install. After switching Node versions, run both installers again
instead.

## Troubleshooting

- **No devices answered.** Check that LAN Control is on, that the lights are on
  the same network (not a guest network), and the macOS Local Network
  permission. If the computer has more than one network (VPN, Ethernet and
  Wi-Fi), pass its LAN address: `govee scan --iface 192.168.1.50`.
- **UDP port 4002 is in use.** Govee lights always reply to port 4002, so only
  one program can listen at a time. Home Assistant or Homebridge Govee plugins
  running on the same computer will clash.
- **"no reply (command sent, not confirmed)".** The command went out but the
  light didn't answer the status request. It may still have worked.
- **A phone says "This device needs the key".** It hasn't been let in, or not
  in this browser: Safari and Chrome keep separate cookies, and a Home Screen
  icon opens in Safari. Scan the **Add a phone** code again and open the link
  in the browser you use. After a new key, every phone needs this.
- **Add a phone shows only the Home Wi-Fi code.** The page couldn't get the
  Mac's Tailscale name: Tailscale isn't running on the Mac. Start it, then
  check that `tailscale serve status` lists port 4200.
- **The HTTPS page won't load on a phone.** Tailscale is off on the phone, the
  phone isn't on an account the Mac is shared with, or `tailscale serve` isn't
  running on the Mac. The first visit after setting it up can take 30 seconds
  or more.
- **The Home Wi-Fi link won't load.** The phone isn't on the home Wi-Fi, the
  web page was installed without `--phone`, or the Mac's firewall blocks node.
- **"Govee rate limit reached (429)".** Govee allows about 10 cloud requests a
  minute per light or plug, and about 10,000 a day for the account. Wait a
  minute; if it lasts all day, the daily limit was reached.
- **No Pattern tab on a light.** The light can't take a color per section, or
  scenes haven't been refreshed since this feature arrived: press **Refresh
  devices**.

## Files

Everything lives in `~/.config/govee-lan/` (or the folder of `GOVEE_CONFIG`):

| File                  | What                                                    |
| --------------------- | ------------------------------------------------------- |
| `devices.json`        | the lights found by `scan`, names and sections in use   |
| `schedule.json`       | the schedule                                            |
| `schedule-state.json` | the background check's memory and its last result       |
| `scenes.json`         | the scenes, plugs and section counts from `refresh`     |
| `modes.json`          | the scene or pattern each light was last set to here    |
| `patterns.json`       | the saved color patterns                                |
| `ui-key`              | the web page's key for phones (keep it private)         |
| `api-key`             | the Govee API key, if not in the Keychain (chmod 600)   |

Logs are in `~/Library/Logs/govee-lan/` on a Mac, and in the journal on
Linux.

## How it works

| Step     | Sent to                        | Message                                    |
| -------- | ------------------------------ | ------------------------------------------ |
| Discover | 239.255.255.250, UDP 4001      | `scan`; lights answer on UDP 4002          |
| Control  | the light's IP, UDP 4003       | `turn`, `brightness`, `colorwc`            |
| Status   | the light's IP, UDP 4003       | `devStatus`; the light answers on UDP 4002 |
| Motion   | the light's IP, UDP 4003       | `razer`: one color per section, a few times a second (undocumented) |

## Development

```bash
npm install
npm test
npm run typecheck
```

The tests run the real CLI against a fake light on 127.0.0.1. The
`GOVEE_SCAN_ADDRESS`, `GOVEE_SCAN_PORT`, `GOVEE_LISTEN_PORT`,
`GOVEE_CONTROL_PORT` and `GOVEE_CONFIG` environment variables move it onto
spare ports and a temporary config file. The scene tests use a fake cloud
server through `GOVEE_API_BASE` and `GOVEE_API_KEY`. `GOVEE_TAILSCALE` points
at a stand-in for the `tailscale` command. The QR code tests read every code
back with [jsQR](https://github.com/cozmo/jsQR), the only development package
besides TypeScript; the tool itself still has no runtime dependencies.
