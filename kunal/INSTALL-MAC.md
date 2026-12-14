# Install ATC on a Mac

Prebuilt for Apple silicon, macOS 14 or newer. Nothing to compile, no `sudo`.

```bash
gh release download mac-latest -R KunalJha1/atc -p install-mac.sh -O - | zsh
```

Run the same command again to update. Quit ATC first, and run it from another terminal app.

### For agents

1. Run `gh auth status`. This repository is private, so `gh` must be signed in to an account that can see it. If it isn't, ask the user to run `gh auth login`.
2. Run the command above. It asks nothing and exits 0 only when ATC is installed; otherwise it prints one `error:` line saying what to do.
3. Open the app at the path it prints. That is `/Applications/ATC.app`, or `~/Applications/ATC.app` when the user can't write to `/Applications`.

Don't clone this repository or install Xcode: that is only for building ATC. The cmux download in the root README is a different app.

If the Mac refuses to open ATC, stop and tell the user. A work Mac may allow only approved apps, and that is for its administrator to change.

### Without the GitHub CLI

Download `ATC-mac-arm64.zip` from the [release](https://github.com/KunalJha1/atc/releases/tag/mac-latest) in a signed-in browser, double-click it, then run:

```bash
zsh ~/Downloads/ATC/install-mac.sh
```

ATC is not notarized by Apple, so after a browser download macOS blocks the first open. Go to **System Settings > Privacy & Security** and choose **Open Anyway**.

### Publish a new build

`kunal/release-mac.sh` builds the current commit and replaces the files on the release. Commit and push first.
