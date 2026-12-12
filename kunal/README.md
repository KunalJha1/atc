# kunal-cmux

A stripped-down fork of [cmux](https://github.com/manaflow-ai/cmux): the terminal, without the account, cloud and upgrade extras.

**App changes** (branch `kunal/setup`)

- The sidebar footer has no account, mobile, help, cloud, upgrade or update buttons.
- Zooming a terminal shows its zoom level in the bottom-right corner.
- The app icon is an airplane. `kunal/icon/install-icons.sh` redraws it at every size.

**Setup** (`kunal/install.sh`)

- Web, pull request and port links open in the default browser.
- Cmd+1-9 switches tabs in the pane, Ctrl+1-9 switches workspaces.
- Cmd-click a `.md` path to open it rendered, Mermaid included.
- `recent`, or "Open Recent Folder" in the command palette, reopens a recent folder.

`zoom-hud/` is a standalone helper that shows the zoom level in the stock cmux app. This fork does not need it.

## Build

```bash
./scripts/setup.sh
CMUX_DEV_BACKEND_MODE=local ./scripts/reload.sh --tag kunal --launch
```

## Update from upstream

This repository starts from a single snapshot commit of cmux, so replay the commits on top of a newer upstream instead of merging:

```bash
git fetch --depth 1 upstream main
git rebase --onto upstream/main snapshot kunal/setup
```

## Windows

The cmux app is macOS only. On Windows, `kunal/windows/install.ps1` sets up cmux's terminal version inside WSL 2 and adds a "kunal-cmux" profile with the airplane icon to Windows Terminal. It needs WSL 2 with Node.js 18 or newer.

| On Mac | On Windows |
| --- | --- |
| Cmd+1-9 switches tabs | Alt+1-9 |
| `recent` or the command palette | `recent` or Alt+R |
| Cmd-click opens links in the browser | Ctrl-click |
| Zoom with Cmd+= and Cmd+- | Ctrl+= and Ctrl+-, no percentage badge |
| Rendered Markdown and Mermaid | Not available |

Licensed under the same terms as cmux; see [LICENSE](../LICENSE).
