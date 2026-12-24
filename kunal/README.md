# ATC: the kunal folder

Everything ATC adds on top of cmux lives here. The [README at the top of the repo](../README.md) covers installing and using ATC; this page is for working on it.

Work happens on the `kunal/setup` branch.

| Path | What it is |
| :--- | :--- |
| `build.sh` | Builds, signs and installs the Mac app. `--dev` makes a separate test copy. |
| `install.sh` | Installs the settings, sidebar and commands. It backs up `cmux.json` first. |
| `rebrand.py` | Renames each build to ATC, in every language |
| `cmux.json`, `ghostty.conf`, `recent.zsh` | The settings that `install.sh` copies |
| `sidebars/` | The sidebar and its test |
| `bin/` | `atc-recent` (recent folders) and `atc-agent` (follows a subagent) |
| `desktop/` | The Windows app. It uses the Mac's Markdown parser and editor from `Resources/markdown-viewer/`. |
| `icon/` | The airplane icon. `install-icons.sh` redraws it at every size. |
| `zoom-hud/` | Shows the zoom level in stock cmux. ATC doesn't need it. |

## Windows app

```bash
cd kunal/desktop
npm install
npm start
npm test    # drives the real app end to end
```

A push to `kunal/setup` that changes `desktop/` builds the installer, installs it on Windows, runs the same test there, then publishes it.

## Keeping Mac permissions between builds

macOS ties permissions such as Accessibility to an app's signature. `build.sh` signs with a certificate named **ATC Local Signing** from your login keychain, so they carry over to the next build. Without that certificate the build still works, but macOS treats each one as a new app and asks again.

## Updating from cmux

This repository starts from a single snapshot of cmux, so replay ATC's commits on a newer version instead of merging:

```bash
git fetch --depth 1 upstream main
git rebase --onto upstream/main snapshot kunal/setup
```

## License

Same terms as cmux. See [LICENSE](../LICENSE).
