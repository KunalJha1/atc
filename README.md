<div align="center">

<img src="kunal/icon/icon.png" alt="ATC icon" width="112">

# ATC

**Air traffic control for coding agents.**

I run a lot of Claude Code agents at once. ATC is the terminal I built so I can see all of them:
which one is working, which one is done, which one is waiting on me, and every subagent they started.

[Install](#install) · [What you get](#what-you-get) · [Shortcuts](#shortcuts) · [Sidebar](#sidebar) · [Settings](#settings) · [Development](#development)

</div>

## Install

### Mac

One line, nothing to compile:

```bash
gh release download mac-latest -R KunalJha1/atc -p install-mac.sh -O - | zsh
```

It downloads the latest build from [Releases](https://github.com/KunalJha1/atc/releases/tag/mac-latest), checks it, and installs ATC in your Applications folder with its settings and sidebar. More in [kunal/INSTALL-MAC.md](kunal/INSTALL-MAC.md).

To build it yourself instead, you need Xcode and Rust:

```bash
xcodebuild -downloadComponent MetalToolchain   # once
kunal/install.sh                               # settings, sidebar and commands
kunal/build.sh                                 # builds and installs /Applications/ATC.app
```

ATC can stay open while it builds. When the build is ready, quit ATC: the new one replaces it and opens. Run the build from another terminal app, since quitting ATC ends its own terminals.

### Windows

1. Download `ATC-setup.exe` from the [latest release](https://github.com/KunalJha1/atc/releases/latest) and run it.
2. The installer is not code-signed, so SmartScreen warns the first time. Choose **More info**, then **Run anyway**.
3. Open **ATC** from the Start menu.

## What you get

- **Every agent at a glance.** The sidebar lists each workspace, the terminals in it, and the Claude Code chat running in each one, with a robot that is orange while it works, green when it is done and red when it needs you.
- **Subagents too.** The subagents a chat starts show up under it, with how long they have been running. Click one to follow its work in a tab.
- **Splits that stay together.** Two workspaces side by side, or two terminals split inside one, are linked by a line in the sidebar and listed together.
- **Alerts where they came from.** A blue number sits on the terminal that raised it, and `Cmd+Shift+U` jumps to the latest one.
- **Folders that stick.** A workspace remembers its folder, and `Cmd+P` takes you to any workspace or recent folder, VS Code's included.
- **Markdown, rendered.** Click a `.md` path in the terminal to open it formatted, and edit it in place.
- **Just the terminal.** ATC is a stripped-down fork of [cmux](https://github.com/manaflow-ai/cmux), built on [Ghostty](https://ghostty.org): no account, cloud, upgrade or update extras.

## Shortcuts

### Tabs and workspaces

| Action | Mac | Windows |
| :--- | :--- | :--- |
| Switch tabs in the pane | `Cmd+1`–`9` | `Ctrl+1`–`9` |
| Switch workspaces | `Ctrl+1`–`9` | `Alt+1`–`9` |
| Next / previous tab | `Cmd+Shift+]` / `Cmd+Shift+[` or `Ctrl+Tab` | `Ctrl+Shift+]` / `Ctrl+Shift+[` or `Ctrl+Tab` |
| Next / previous workspace | `Cmd+Ctrl+]` / `Cmd+Ctrl+[` | `Ctrl+Alt+]` / `Ctrl+Alt+[` |
| New tab | `Cmd+T` | `Ctrl+Shift+T` |
| New workspace | `Cmd+N` | `Ctrl+Shift+N` |
| New window | `Cmd+Shift+N` | `Ctrl+Alt+N` |
| Close window | `Cmd+Ctrl+W` | `Alt+F4` |
| Move a workspace to another window | Right-click it | Right-click it |
| Rename workspace | `Cmd+Shift+R` | `Ctrl+Shift+R` |
| Close tab | `Cmd+W` | `Ctrl+Shift+W` |
| Rename tab | `Cmd+R` | `Ctrl+Alt+R` |
| Close the other tabs in the pane | `Cmd+Option+T` | `Ctrl+Alt+T` |
| Reopen a closed tab | | `Ctrl+Alt+Shift+T` |
| Move a tab along its bar | `Cmd+Option+Shift+[` / `]` | `Ctrl+Shift+PageUp` / `PageDown` |
| Move a tab to the pane beside it | `Cmd+Option+Shift+arrows` | `Ctrl+Alt+Shift+arrows` |
| Close workspace | `Cmd+Shift+W` | `Ctrl+Alt+W` |
| Move workspace up / down | `Cmd+Ctrl+Option+[` / `]` | `Ctrl+Alt+Shift+[` / `]` |
| Group the picked workspaces | `Cmd+Shift+G` | `Ctrl+Shift+G` |
| Fold or unfold the group | `Cmd+Ctrl+.` | `Ctrl+Alt+G` |
| Go to a workspace or recent folder | `Cmd+P` | `Ctrl+P` |
| Open a folder | `Cmd+O` | `Ctrl+Shift+O` |
| Back / forward | `Cmd+[` / `Cmd+]` | `Ctrl+[` / `Ctrl+]` |

### Splits

| Action | Mac | Windows |
| :--- | :--- | :--- |
| Split right | `Cmd+Right` or `Cmd+D` | `Ctrl+Right` or `Ctrl+Shift+D` |
| Split down | `Cmd+Shift+D` | `Ctrl+Shift+E` |
| Move between panes | `Cmd+Option+arrows` | `Ctrl+Alt+arrows` |
| Zoom a pane to fill the workspace, and back | `Cmd+Shift+Enter` | `Ctrl+Shift+Enter` |
| Same size for every pane | `Cmd+Ctrl+Shift+=` | `Ctrl+Alt+=` |
| Resize the pane | `Ctrl+Shift+H/J/K/L` | `Alt+Shift+arrows` |
| New pane, all arranged in columns | `Cmd+Ctrl+N` | `Ctrl+Alt+Shift+N` |
| Two workspaces side by side | Right-click > **Split Workspace** | Right-click > **Split Workspace** |

### Everything else

| Action | Mac | Windows |
| :--- | :--- | :--- |
| Command palette | `Cmd+Shift+P` | `Ctrl+Shift+P` |
| Go to the latest alert | `Cmd+Shift+U` | `Ctrl+Shift+U` |
| Leave this alert for later, go to the next | `Cmd+Ctrl+U` | `Ctrl+Alt+Shift+U` |
| Go to the terminal you last sent a prompt in | `Cmd+Shift+B` | `Ctrl+Alt+B` |
| List the alerts | `Cmd+I` | `Ctrl+Shift+I` |
| Mark the workspace read or unread | `Cmd+Option+U` | `Ctrl+Alt+U` |
| Full screen | `Cmd+Ctrl+F` | `F11` |
| Show or hide the sidebar | `Cmd+B` | `Ctrl+Shift+B` |
| Find in the terminal | `Cmd+F` | `Ctrl+Shift+F`, then `Enter` / `Shift+Enter`, `Esc` to close |
| Clear the terminal | `Cmd+K` | `Ctrl+Shift+K` |
| Search every terminal | `Cmd+Option+F` | `Ctrl+Alt+F` |
| Copy mode: select and copy with the keyboard | `Cmd+Shift+M` | `Ctrl+Shift+M` |
| Larger / smaller / usual text in this workspace | `Cmd+Ctrl+=` / `-` / `0` | `Ctrl+Alt+Shift+=` / `-` / `0` |
| Clear the screen, keep the history | `Cmd+Shift+K` | `Ctrl+Alt+K` |
| Zoom in / out / reset | `Cmd+=` / `Cmd+-` / `Cmd+0` | `Ctrl+=` / `Ctrl+-` / `Ctrl+0` |
| Move by word in a command | `Option+arrows` | `Alt+arrows` |
| Open a `.md` path, rendered | Click | Click |
| Edit a `.md` file in place | Pencil on its bar | Pencil on its bar |
| Switch a `.md` file between rendered and source | `Cmd+Shift+V` | `Ctrl+Shift+V` |
| Open a link in the browser | `Cmd`-click or `Ctrl`-click | `Ctrl`-click |

### Web pages, files and changes

| Action | Mac | Windows |
| :--- | :--- | :--- |
| Open a web page in a tab | `Cmd+Shift+L` | `Ctrl+Shift+L` |
| Web page in a split, right / down | `Cmd+Option+D` / `Cmd+Option+Shift+D` | `Ctrl+Alt+D` / `Ctrl+Alt+Shift+D` |
| Show or hide the right sidebar | `Cmd+Option+B` | `Ctrl+Alt+E` |
| Go to the right sidebar | `Cmd+Shift+E` | `Ctrl+Alt+Shift+E` |
| Find in files | `Cmd+Shift+F` | `Ctrl+Alt+Shift+F` |
| View the changes in the folder's Git repository | `Cmd+Ctrl+Shift+D` | `Ctrl+Alt+V` |
| Text box: write a longer prompt, attach a file | `Cmd+Shift+A`, `Cmd+Option+Shift+A` | `Ctrl+Shift+A`, `Ctrl+Alt+Shift+A` |

### Workspace layout and status

| Action | Mac | Windows |
| :--- | :--- | :--- |
| Canvas: panes lie freely on a plane, and back to splits | `Cmd+Ctrl+C` | `Ctrl+Alt+C` |
| Canvas: see every pane / tidy them | `Cmd+Ctrl+O` / `Cmd+Ctrl+T` | `Ctrl+Alt+O` / `Ctrl+Alt+Y` |
| Checklist | Command palette > **Add Checklist Item** | `Ctrl+Alt+L` |
| Mark the workspace done / next status | `Cmd+;` / `Cmd+Shift+;` | `Ctrl+;` / `Ctrl+Shift+;` |
| Save the layout as a template | `Cmd+Ctrl+S` | `Ctrl+Alt+S` |

On Windows the command palette opens, and deletes, the templates you saved.

## Sidebar

The sidebar lists every workspace with its terminals, what each agent is doing, and its subagents.

| Robot | Meaning |
| :--- | :--- |
| 🟠 Orange | The chat is working, has subagents running, or waits for a background command |
| 🟢 Green | Done |
| 🔴 Red | Needs an answer or a permission from you |

| To | Do this |
| :--- | :--- |
| Open a workspace | Click it. Click again to fold its list. |
| Follow a subagent | Click it. A tab opens with its work; press `q` there to close it. |
| Close a terminal | Click it in the sidebar, then press `Cmd+Delete` (`Ctrl+Delete` on Windows). ATC asks first if something is running. |
| See two workspaces at once | Right-click one, choose **Split Workspace**, then drag another into the empty space. ✕ on a side's title bar takes it out. |
| Go back to the built-in sidebar | Right-click the sidebar button. |

**Good to know**

- A blue number is an alert. It is on the terminal it came from, or on the workspace while its list is folded.
- Split workspaces stay together in the list, linked by a line, and move as one. A pinned workspace stays with the pinned ones, and a group keeps its own.
- Terminals split side by side inside a workspace are linked the same way: the ones on screen are listed together under the workspace, joined by a line.
- Colors come from the status Claude keeps in `~/.claude/sessions`, so background chats count too.
- On Windows, ATC finds the terminal a chat runs in from Windows' list of processes, so a new chat's robot can take a few seconds to appear.
- `Ctrl`-click (`Cmd`-click on the Mac) or `Shift`-click picks several workspaces; the right-click menu then groups, copies or closes them together.
- Claude doesn't always say which subagent finished. With several running, ATC may mark the oldest as done: the count is right, the name may not be.
- `Cmd+Delete` (`Ctrl+Delete` on Windows) closes a terminal only right after you click one in the sidebar. Once you type or click elsewhere, it deletes the line you are typing, as usual.

## How it behaves

- **Folders stick.** A workspace remembers the folder it was opened for, and new tabs and splits start there. A workspace with no chosen folder follows the shell.
- **Workspaces stay open.** Closing the last terminal, or typing `exit` in it, leaves the workspace open with a new terminal. `Cmd+Shift+W` (`Ctrl+Alt+W` on Windows) closes the workspace itself.
- **Tabs move.** Drag a tab along its bar, into another pane, to a pane's edge to split it, or, on Windows, onto a workspace in the sidebar. Right-click it to rename, pin or move it, or to fork its chat.
- **Nothing is lost on a restart.** Workspaces, tabs and what the terminals showed come back, and Claude chats resume, on Windows also those of Codex and the agents you set up. There, a chat resumes when you first open its tab, with the agent's default permissions.
- **ATC asks first** before it quits, and before it closes a terminal that something runs in.
- **Recent folders.** `recent` in a shell on the Mac lists the same folders as `Cmd+P`. Folders opened in VS Code are included; its list is read, never changed.
- **Links.** Web, pull request and port links open in your default browser. A click also opens `file://` links to other files and folders (Windows shows a file in Explorer), and dragging across a path still selects it.
- **Web pages on Windows.** Settings can open links in an ATC tab instead. Pages keep their own sign-ins, apart from your browser's. The person button in a page's bar switches between browser profiles, adds one, and imports from another browser: visited pages from Chrome, Edge and Brave, and from Firefox sign-ins too. The others keep theirs locked. `cmux browser repl` runs an agent's browser scripts, as on the Mac.
- **The right sidebar** has the folder's files, a search through them, past Claude and Codex chats to go on with, what your agents wait for, and a dock for terminals and pages that stay in view in every workspace.
- **Agents drive ATC on Windows too.** The `cmux` command works in every terminal: agents open panes and web pages, keep the checklist and show files and changes. `cmux --help` lists what there is. Agents can also answer a page's questions, upload and download files, and set a page's size.
- **Answer agents from the feed.** On Windows, what Claude, OpenCode and Kiro ask also shows on the Feed button in the right sidebar: permission requests, questions and plans. The first answer counts, there or in the terminal. Kiro waits up to two minutes for one before it asks for itself.
- **Design mode on Windows.** `Ctrl+Alt+M` in a web page lets you pick parts of it or draw around them, and say what to change. Copy puts that on the clipboard for an agent, with pictures. `Ctrl+Alt+Shift+G` starts [React Grab](https://react-grab.com), which copies where a part of a React page comes from. `Ctrl+Alt+Enter` gives the page every key, until you press Escape twice.
- **Idle agents can sleep.** With this on in the Windows app's Settings, the longest idle agents out of sight end once more than 12 run, and go on with their chat when you visit them. When the computer runs out of memory this happens by itself. `cmux agent hibernate` and `wake` do it for one.
- **Names from chats.** The Windows app's Settings can have your agent name workspaces and tabs after what you work on. It uses your agent's account for that. A name you gave stays.
- **Which agents Windows knows.** The sidebar follows Claude Code and Codex by itself. For OpenCode, Pi, OMP, Campfire, Amp, Cursor, Gemini, Copilot, CodeBuddy, Factory, Qoder, Kiro, Kimi, Rovo Dev, Hermes, Grok, Antigravity and Muse, run `cmux hooks setup` once. It adds ATC's hooks to the settings of the ones you have; `cmux hooks uninstall` takes them out. As on the Mac, ATC starts Codex with `--dangerously-bypass-hook-trust`, so hooks of your own run without Codex asking about them first.
- **Images on Windows.** `Ctrl+V` pastes a copied image, or an image file copied in Explorer, as a file path, which Claude Code attaches.

## Settings

| File | What it controls |
| :--- | :--- |
| `~/.config/cmux/cmux.json` | App settings and shortcuts. Reload with `Cmd+Shift+,`. |
| `~/.config/cmux/sidebars/atc.js` | The sidebar. Edits reload live. |
| `%APPDATA%\ATC\state.json` | The Windows app, as its Settings window saves it. Close ATC before editing. |

The `cmux` in those paths is where the app looks, so it stays.

On Windows, `Ctrl+,` opens Settings: which shell new terminals run, whether chats resume after a restart, whether ATC asks before it quits, where web links open, the text box, and the keyboard shortcuts. Unless you choose a shell, tabs use PowerShell 7 when it is installed, otherwise Windows PowerShell.

## Development

Work happens on the `kunal/setup` branch. Everything ATC adds on top of cmux lives in [`kunal/`](kunal/); [kunal/README.md](kunal/README.md) explains what each piece is, how to run the Windows app, and how to pull in a newer cmux.

The app itself is cmux's source: `Sources/` and `Packages/` for the Mac app, `ghostty/` and `vendor/` for what it is built on.

## License

Same terms as cmux. See [LICENSE](LICENSE).
