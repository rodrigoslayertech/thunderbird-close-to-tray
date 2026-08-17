# Close-to-tray for Thunderbird on Linux (KDE Plasma / Wayland)

Thunderbird has no close-to-tray on Linux. This makes the window's **X** button
hide Thunderbird to the system tray instead of quitting it, and gives you the
window back with a click on the tray icon — **without recompiling anything**.

Two small text files and one Python script. No patched binaries.

Tested on Fedora 44, KDE Plasma 6.7.4, Wayland session, Thunderbird 153.0.2
(Fedora RPM). Should work on any Plasma 6 setup; the tray half follows the
StatusNotifierItem spec, so other SNI-capable desktops are plausible but
untested.

**Files in this gist** — save all three somewhere before you start:

| File | Goes to | Purpose |
|---|---|---|
| `thunderbird.cfg` | Thunderbird's install dir | privileged JS: cancels the close event, hides the window |
| `autoconfig-closetotray.js` | `<install dir>/defaults/pref/` | enables AutoConfig so the `.cfg` is loaded |
| `tb-tray` | `~/.local/bin/` | a tray icon that actually responds to clicks |

---

## Why a workaround is needed at all

Thunderbird 153 **does** ship a Linux tray icon. There is a vendored Rust crate
at `rust/sys_tray/` implementing KDE's StatusNotifierItem through `ksni`. It is
almost entirely decorative. From `rust/sys_tray/src/linux/system_tray.rs`:

```rust
impl ksni::Tray for SystemTray {
    fn id(&self) -> String { ... }
    fn title(&self) -> String { ... }
    fn status(&self) -> ksni::Status { ... }
    fn icon_name(&self) -> String { ... }
    fn menu(&self) -> Vec<ksni::MenuItem<Self>> { ... }
}
```

There is no `activate()`, so **clicking the native tray icon does nothing at
all**. And in `rust/sys_tray/src/linux/mod.rs` the entire menu is one item:

```rust
let menus = [TrayItem::ActionItem {
    label: quit_msg.into(),
    action: Action::Quit,
    ...
}];
```

Also in that file: `update_unread_count` is a declared no-op ("unimplemented as
yet"), and the tray title is the hardcoded string `"Thunderbird Daily"` — which
is why that label appears on the session bus even on a stable build.

The consequence is that there is no window show/hide machinery anywhere in the
Linux tray code to hook into. Relevant preferences:

| Preference | State on Linux |
|---|---|
| `mail.biff.show_tray_icon_always` | works, but defaults to `false` outside the Nightly channel |
| `mail.biff.show_tray_icon` | same; the UI checkbox for it is `#ifdef XP_WIN` |
| `mail.minimizeToTray` | present in the Linux binary, but nothing implements it there |
| `mail.closeToTray` | `#ifdef XP_WIN`, including on comm-central tip (Daily) |

That last row is the whole problem. From `mail/app/profile/all-thunderbird.js`
at tip:

```c
#ifdef XP_WIN
pref("mail.closeToTray", false);
pref("mail.closeToTray.startInTray", false);
#endif
```

And this is why the icon is invisible by default on release builds — from
`mailnews/mailnews.js` at tip:

```c
#ifdef XP_UNIX
#ifndef XP_MACOSX
#ifdef NIGHTLY_BUILD
pref("mail.biff.show_tray_icon_always", true);
#else
pref("mail.biff.show_tray_icon_always", false);
#endif
#endif
#endif
```

So on a Linux release build the feature ships, is off by default, and has no UI
to turn on, because the checkbox is Windows-only.

For context on the timeline: the Linux tray request is [bug
18732](https://bugzilla.mozilla.org/show_bug.cgi?id=18732), filed 1999-11-12 and
closed in July 2024. The icon first appeared in the Thunderbird 130 beta.
Close-to-tray on Linux is still not available.

Patching the Rust would mean rebuilding `libxul.so` — hours of compilation and
tens of gigabytes. So instead: the close interception is done with privileged
JavaScript via AutoConfig, and the working tray icon is an external helper.

---

## How it works

```
      click on X                              click on the tray icon
           │                                            │
           ▼                                            ▼
    thunderbird.cfg                                tb-tray (Python)
    (privileged JS                                 publishes its own
     inside Thunderbird)                           StatusNotifierItem;
           │                                       Activate writes a
           │ cancels the close event               trigger file
           │ nsIBaseWindow.visibility = false               │
           │                                               │
           └────── nsITimer, 600 ms, reads triggers ◄───────┘
```

Why the split: the close event can only be cancelled from inside the
application, and a working tray icon can only come from outside it, because the
native one has no click handler.

The channel between the two halves is a file in the Thunderbird profile
directory, chosen for being synchronous, dependency-free and trivial to debug.
The cost is one 600 ms timer.

---

## Prerequisites

- A **native** Thunderbird install. Flatpak and Snap will not work: you cannot
  write into the sandboxed app directory, and the Flatpak has a second problem
  described in Appendix A.
- A desktop with a StatusNotifierItem host. KDE Plasma qualifies out of the box.
- `python3-dbus` and `python3-gobject`:

  ```bash
  sudo dnf install python3-dbus python3-gobject      # Fedora
  sudo apt install python3-dbus python3-gi           # Debian/Ubuntu
  ```

---

## Step-by-step installation

### Step 1 — find Thunderbird's install directory

Do not trust `which thunderbird`: on Fedora that is a shell wrapper, so
`readlink -f` will not lead you to the real directory. Detect it by looking for
`libxul.so` instead:

```bash
for d in /usr/lib64/thunderbird /usr/lib/thunderbird /opt/thunderbird; do
  [ -f "$d/libxul.so" ] && TBDIR="$d" && break
done
echo "$TBDIR"
```

Fedora gives `/usr/lib64/thunderbird`; Debian, Ubuntu and Arch usually
`/usr/lib/thunderbird`. Everything below uses `$TBDIR`.

### Step 2 — quit Thunderbird

Fully quit it, not just close the window. Later steps edit `prefs.js`, which
Thunderbird rewrites on exit and would otherwise overwrite:

```bash
pkill -f "$TBDIR/thunderbird"
```

### Step 3 — install the privileged JS (needs root)

```bash
sudo install -m 0644 thunderbird.cfg "$TBDIR/thunderbird.cfg"
sudo install -m 0644 autoconfig-closetotray.js "$TBDIR/defaults/pref/autoconfig-closetotray.js"
```

`autoconfig-closetotray.js` contains only these three lines:

```js
pref("general.config.filename", "thunderbird.cfg");
pref("general.config.obscure_value", 0);       // plain text, not the historical ROT13
pref("general.config.sandbox_enabled", false); // full privileges for the .cfg
```

Neither file belongs to any package, so both survive package upgrades — rpm and
dpkg do not remove files they do not own. That is a feature here, but remember
they exist if you ever debug a weird Thunderbird.

### Step 4 — install the tray helper

```bash
install -D -m 0755 tb-tray ~/.local/bin/tb-tray
```

The script auto-detects the install directory, the icon and the profile, so
normally there is nothing to edit.

### Step 5 — autostart the helper

```bash
cat > ~/.config/autostart/tb-tray.desktop <<EOF
[Desktop Entry]
Type=Application
Name=Thunderbird Tray
Exec=$HOME/.local/bin/tb-tray
Icon=thunderbird
Terminal=false
X-GNOME-Autostart-enabled=true
EOF
```

If you also want Thunderbird itself to start at login, note that it does not
register autostart on its own on Linux — the "start with system" option in
Settings is Windows-only. Add it the same way, with `Exec=/usr/bin/thunderbird`.

### Step 6 — turn off the inert native icon

Otherwise you end up with two tray icons, one of which does nothing. With
Thunderbird still closed, find your profile and set the pref:

```bash
PROFILE=$(ls -d ~/.thunderbird/*.default-release | head -1)
echo 'user_pref("mail.biff.show_tray_icon_always", false);' >> "$PROFILE/prefs.js"
```

If the pref is already in the file with a different value, edit it instead of
appending — the last assignment wins, so appending also works, but a duplicated
line is confusing later.

### Step 7 — start both and check the log

```bash
~/.local/bin/tb-tray &
thunderbird &
sleep 5
cat /tmp/tb-closetotray.log
```

You should see exactly this:

```
[...] autoconfig loaded
[...] polling started (600ms) in /home/you/.thunderbird/xxxxxxxx.default-release
[...] close hook installed
```

Three lines, in that order, with the correct profile path. If the file does not
exist at all, go to Troubleshooting.

### Step 8 — verify it works

Click the **X** on the Thunderbird window. The window should disappear, the
process should stay alive, and the log should gain two lines:

```
[...] close: intercepted, hiding instead of quitting
[...] hide: window hidden (hiddenCount=1)
```

Then click the tray icon to get the window back:

```
[...] show: window restored
```

---

## Usage

- **X on the window** → hides to tray, process keeps running
- **Left click on the icon** → toggles hide/show; starts Thunderbird if it is
  not running
- **Middle click on the icon** → actually quits Thunderbird
- **Ctrl+Q, or File → Quit** → quits normally. The hook watches
  `quit-application-requested` and lets the close through on a legitimate exit,
  so quitting is never blocked.

Manual triggers, if you want to script any of this:

```bash
PROFILE=$(ls -d ~/.thunderbird/*.default-release | head -1)
touch "$PROFILE/closetotray.hide"
touch "$PROFILE/closetotray.show"
touch "$PROFILE/closetotray.toggle"
touch "$PROFILE/closetotray.quit"
```

---

## Testing without touching the mouse

Useful when iterating on the script. KWin's `closeWindow()` goes through exactly
the same path as the X button, so this is a real test and not an approximation:

```bash
cat > /tmp/kwin-close-test.js <<'EOF'
var list = (typeof workspace.windowList === "function")
  ? workspace.windowList() : workspace.clientList();
for (var i = 0; i < list.length; i++) {
  var cls = "" + (list[i].resourceClass || "");
  if (cls.toLowerCase().indexOf("thunderbird") !== -1) list[i].closeWindow();
}
EOF
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting \
    loadScript ss /tmp/kwin-close-test.js tbclosetest
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting start
busctl --user call org.kde.KWin /Scripting org.kde.kwin.Scripting \
    unloadScript s tbclosetest
```

List registered tray items and find the helper's bus name:

```bash
for n in $(busctl --user get-property org.kde.StatusNotifierWatcher \
             /StatusNotifierWatcher org.kde.StatusNotifierWatcher \
             RegisteredStatusNotifierItems | grep -oE ':1\.[0-9]+'); do
  echo "$n $(busctl --user get-property "$n" /StatusNotifierItem \
             org.kde.StatusNotifierItem Id)"
done
```

Simulate a left click the same way Plasma does, using that bus name:

```bash
busctl --user call :1.307 /StatusNotifierItem org.kde.StatusNotifierItem \
    Activate ii 100 100
```

---

## Troubleshooting

**`/tmp/tb-closetotray.log` does not exist.** AutoConfig is not loading the
`.cfg`. Check that `autoconfig-closetotray.js` really landed in
`$TBDIR/defaults/pref/`, and that `general.config.filename` shows up in
about:config with value `thunderbird.cfg`. If the pref is missing, the file is
in the wrong directory. Any syntax error inside the `.cfg` is reported through
`Components.utils.reportError`, so check the Browser Console
(`devtools.chrome.enabled` → Tools → Developer Tools → Error Console).

**Log has the first line but not "close hook installed".** The main window URL
did not match. Confirm it is still
`chrome://messenger/content/messenger.xhtml` and adjust `MAIN_URL` in the
`.cfg`.

**No tray icon.** Run `~/.local/bin/tb-tray` in a terminal and read the error.
Most likely a missing Python dependency, or no StatusNotifierItem host on the
session bus — check that `org.kde.StatusNotifierWatcher` exists in
`busctl --user list`.

**Tray icon appears but blank.** You are almost certainly on the Flatpak. See
Appendix A.

**Closing still quits.** The hook is not installed (see above), or a compose
window was focused rather than the main window — those are meant to close
normally.

---

## Known limitations

1. **Focus on restore.** On Wayland, `visibility = false` destroys the window
   surface and `true` creates a new one. `win.focus()` may not raise or focus
   it, because Wayland restricts focus stealing. If the window comes back behind
   others, the fix is an `xdg-activation` token.
2. **No context menu.** The helper advertises `Menu = /NO_DBUSMENU`; this
   version does not implement `com.canonical.dbusmenu` (the recursive
   `(ia{sv}av)` marshalling). That is why quitting lives on the middle click.
3. **Does not start hidden.** Thunderbird shows its window normally at login.
   There is no equivalent to Telegram's `-startintray`. It could be added by
   hiding on `final-ui-startup` behind a custom pref, at the cost of a possible
   window flash.
4. **No unread count.** Thunderbird's `update_unread_count` is a no-op on Linux
   and the helper has no access to that information.
5. **Internal APIs.** This relies on `nsIBaseWindow`, `nsIAppStartup` and the
   close event being cancellable. These have been stable for many years but are
   not a public contract. If an upgrade breaks it, the log will say where.
6. **Main window only.** The hook acts on the most recent `mail:3pane` window.
   Compose windows and dialogs still close normally, which is correct.

---

## Uninstall

```bash
pkill -f "$HOME/.local/bin/tb-tray"
rm -f ~/.local/bin/tb-tray ~/.config/autostart/tb-tray.desktop
sudo rm -f "$TBDIR/thunderbird.cfg" "$TBDIR/defaults/pref/autoconfig-closetotray.js"
```

Then optionally set `mail.biff.show_tray_icon_always` back to `true` to get the
native icon again. Thunderbird returns to stock behaviour: closing quits.

---

## Appendix A: the Flatpak tray icon is blank

Unrelated to close-to-tray, but worth recording because it costs people time.
With the Flatpak build, enabling the tray icon gets you a blank square. Two
independent reasons:

1. The Flatpak's session bus policy does not include
   `org.kde.StatusNotifierWatcher`, so `RegisterStatusNotifierItem` is blocked
   by the sandbox and the item never appears at all — a completely silent
   failure. Fix:

   ```bash
   flatpak override --user --talk-name=org.kde.StatusNotifierWatcher org.mozilla.thunderbird
   ```

2. Once it does register, Thunderbird advertises its icon as the absolute path
   `/app/lib/thunderbird/chrome/icons/default/default256.png`. That path exists
   only inside the sandbox, so plasmashell cannot read it and draws nothing.

Plasma is not at fault; it handles absolute paths deliberately. From
`applets/systemtray/statusnotifieritemsource.cpp` in plasma-workspace:

```cpp
if (!iconName.endsWith(QStringLiteral("-symbolic")) && !QDir::isAbsolutePath(iconName)
    && iconLoader()->hasIcon(iconName + QStringLiteral("-symbolic"))) {
    iconName += QStringLiteral("-symbolic");
}
QIcon icon = QIcon(new KIconEngine(iconName, ..., iconLoader(), {m_overlayIconName}));
```

The absolute path is checked for explicitly and handed to `KIconLoader`, which
loads files by path perfectly well. The path simply is not reachable from
outside the sandbox. A native package puts the same icon at
`$TBDIR/chrome/icons/default/default256.png`, which resolves correctly — so
moving off Flatpak fixes the blank icon, in addition to being required for
everything else here.

---

## References

- `rust/sys_tray/src/linux/mod.rs` and `system_tray.rs`, comm-central:
  `https://hg.mozilla.org/comm-central/raw-file/tip/rust/sys_tray/src/linux/mod.rs`
- `mail/app/profile/all-thunderbird.js` — `mail.closeToTray` under `#ifdef XP_WIN`
- `mailnews/mailnews.js` — `show_tray_icon_always` default under `#ifdef NIGHTLY_BUILD`
- `applets/systemtray/statusnotifieritemsource.cpp`, plasma-workspace
- [bug 18732](https://bugzilla.mozilla.org/show_bug.cgi?id=18732) — Linux tray
  request, 1999 to 2024
- [Betterbird](https://www.betterbird.eu/) ships a real `mail.closeToTray` on
  Linux in its 153 series, if you would rather switch binaries than patch one.
  Note that its 153 line is still marked experimental by its own authors.
