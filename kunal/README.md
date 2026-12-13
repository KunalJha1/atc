# ATC

Air traffic control for coding agents. A stripped-down fork of [cmux](https://github.com/manaflow-ai/cmux): the terminal, without the account, cloud and upgrade extras.

**App changes** (branch `kunal/setup`)

- The sidebar footer has no account, mobile, help, cloud, upgrade or update buttons.
- Zooming a terminal shows its zoom level in the bottom-right corner.
- The app is called ATC everywhere, in every language. `kunal/rebrand.py` renames each build, so text that arrives from upstream is covered. Commands are `atc ...`; the config file stays `~/.config/cmux/cmux.json`, which the app expects.
- The app icon is an airplane. `kunal/icon/install-icons.sh` redraws it at every size.

**Setup** (`kunal/install.sh`)

- Web, pull request and port links open in the default browser.
- Cmd+1-9 switches tabs in the pane, Ctrl+1-9 switches workspaces.
- Cmd-click or Ctrl-click a `.md` path to open it rendered, Mermaid included. Ctrl-click anywhere else still opens the menu.
- A workspace remembers the folder it was opened for. New tabs and splits start there, wherever the current shell has moved to. A workspace with no chosen folder follows the shell.
- On the Mac, closing the last terminal in a workspace, or typing `exit` in it, leaves the workspace open with a new terminal in the same folder. To close the workspace itself, press Cmd+Shift+W.
- Cmd+P (Ctrl+P on Windows), or `recent` in a shell, reopens a recent folder. Folders opened in VS Code are included; its list is read, never changed.

`zoom-hud/` is a standalone helper that shows the zoom level in the stock cmux app. This fork does not need it.

## Sidebar

`sidebars/atc.js` lists every workspace with its terminals, what each agent is
doing, and the subagents it started. `install.sh` installs and selects it. Edits
to `~/.config/cmux/sidebars/atc.js` reload live. Right-click the sidebar button to
switch back to the built-in one.

Click a workspace to go to it, and again to fold its list. Click a subagent to open
a tab that follows its work (`bin/atc-agent`); press `q` there to close it.

Claude doesn't say which subagent finished, so with several running the app marks
the oldest as done: the count is right, the name may not be.

To see two workspaces at once, right-click one and choose **Split Workspace**, then
drag another from the sidebar into the empty space. Each side's title bar has a
number, which the sidebar shows too; ✕ there takes it out of the split.

A robot is green while its chat works, has subagents running, or waits for a
background command, and red when it waits for you. This comes from the status
Claude keeps in `~/.claude/sessions`, so it also covers background chats.

## Build

```bash
xcodebuild -downloadComponent MetalToolchain   # once
kunal/build.sh                                      # installs /Applications/ATC.app
```

ATC can stay open while it builds. When the build is ready, quit ATC: the new one
replaces it and opens. Run this from another terminal app, as quitting ATC ends
its own terminals.

## Update from upstream

This repository starts from a single snapshot commit of cmux, so replay the commits on top of a newer upstream instead of merging:

```bash
git fetch --depth 1 upstream main
git rebase --onto upstream/main snapshot kunal/setup
```

## Windows

The Mac app is macOS only, so Windows has its own app in `desktop/` with the same workflow. Download `ATC-setup.exe` from this repository's Releases page, run it, then open **ATC** from the Start menu. The installer is not code-signed, so Windows SmartScreen warns the first time: choose **More info**, then **Run anyway**.

| | Mac | Windows |
| --- | --- | --- |
| Switch tabs in the pane | Cmd+1-9 | Ctrl+1-9 |
| Switch workspaces | Ctrl+1-9 | Alt+1-9 |
| New tab / close tab | Cmd+T / Cmd+W | Ctrl+Shift+T / Ctrl+Shift+W |
| Split right / down | Cmd+Right or Cmd+D / Cmd+Shift+D | Ctrl+Right or Ctrl+Shift+D / Ctrl+Shift+E |
| Two workspaces side by side | Right-click a terminal > Split Workspace | same |
| Move by word in a command | Option+arrows | Alt+arrows |
| Command palette | Cmd+Shift+P | Ctrl+Shift+P |
| Go to the latest alert | Cmd+Shift+U | Ctrl+Shift+U |
| Back / forward | Cmd+[ / Cmd+] | Ctrl+[ / Ctrl+] |
| Move between panes | Cmd+Option+arrows | Ctrl+Alt+arrows |
| Go to a workspace or recent folder | Cmd+P | Ctrl+P |
| Open a folder | Cmd+O | Ctrl+Shift+N |
| Show or hide the sidebar | Cmd+B | Ctrl+Shift+B |
| Zoom, with the percentage badge | Cmd+= / Cmd+- / Cmd+0 | Ctrl+= / Ctrl+- / Ctrl+0 |
| Open a link in the browser, or a `.md` path rendered | Cmd-click or Ctrl-click | Ctrl-click |

Ctrl+V pastes a copied image, or an image file copied in Explorer, as the path of a file, which Claude Code attaches.

Tabs use PowerShell 7 when it is installed, otherwise Windows PowerShell. To use another shell, close the app and set `"shell"` in `%APPDATA%\ATC\state.json`, for example `{ "file": "wsl.exe", "args": [] }`.

To work on the app: `cd kunal/desktop && npm install && npm start`. `npm test` drives the real app end to end. Every push builds the installer, installs it on Windows and runs the same test there before publishing.

Licensed under the same terms as cmux; see [LICENSE](../LICENSE).
