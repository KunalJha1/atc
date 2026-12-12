#!/usr/bin/env python3
"""Gives a built app its own name: rebrand.py path/to/Built.app ATC

Rewrites the text people read, in every language, and adds the `atc` command.
File names, paths, URLs and identifiers keep their names: the app, its config
file and agent hooks depend on them. Sign the app again afterwards.
"""
import os, pathlib, plistlib, re, subprocess, sys

WORD = re.compile(r"(?<![\w/.~$@:-])cmux(?![\w/]|-(?!owned|managed|aware)|\.\w|://)")
# The all-caps spelling, but not environment variables such as CMUX_PORT.
CAPS = re.compile(r"(?<![\w$/.-])CMUX(?![\w=/-])")
# Where the word is a command to type rather than the app.
BEFORE_COMMAND = re.compile(r"(?:^|[`'\"(]|[Uu]sage:|[Rr]un|\$|\|)\s*$", re.M)
QUOTED = re.compile(r"`[^`\n]*`")


def rename(text, name, cli):
    def swap(match):
        before = text[:match.start()]
        for quoted in QUOTED.finditer(text):
            if quoted.start() < match.start() < quoted.end():
                # `cmux vm ls` is a command; the last word of `x --agent cmux` is an id.
                return name.lower() if match.start() == quoted.start() + 1 else match.group()
        follows = re.match(r" +(?:[a-z]+-[a-z-]+|[<\[-]|[a-z]+)", text[match.end():])
        quote = before[-1:] in "'\"" and before[-1:] != ""
        if follows and (quote or (cli and BEFORE_COMMAND.search(before))):
            return name.lower()
        return name
    return CAPS.sub(name, WORD.sub(swap, text))


def walk(value, name, cli=False):
    if isinstance(value, str):
        return rename(value, name, cli)
    if isinstance(value, dict):
        return {k: walk(v, name, cli or k.startswith(("cli", "sudo.cli"))) for k, v in value.items()}
    if isinstance(value, list):
        return [walk(v, name, cli) for v in value]
    return value


def articles(value, name):
    if isinstance(value, str):
        return re.sub(rf"\b([Aa]) (?={name}\b)", r"\1n ", value)
    if isinstance(value, dict):
        return {k: articles(v, name) for k, v in value.items()}
    return value


def read(path):
    return plistlib.loads(subprocess.run(
        ["plutil", "-convert", "xml1", "-o", "-", path], check=True, capture_output=True).stdout)


def main():
    app, name = pathlib.Path(sys.argv[1]), sys.argv[2]
    changed = 0
    for folder, folders, files in os.walk(app / "Contents"):
        # Bundled helper apps are signed on their own.
        folders[:] = [f for f in folders if not f.endswith((".app", ".appex", ".systemextension", ".xpc", ".framework"))]
        for file in files:
            path = pathlib.Path(folder, file)
            if path.suffix not in (".strings", ".stringsdict") or path.is_symlink():
                continue
            old = read(path)
            new = walk(old, name)
            if path.parent.name == "en.lproj":
                new = articles(new, name)
            if new != old:
                path.write_bytes(plistlib.dumps(new, fmt=plistlib.FMT_BINARY))
                changed += 1
    info = app / "Contents/Info.plist"
    plist = read(info)
    for key, value in plist.items():
        if key.endswith("UsageDescription"):
            plist[key] = rename(value, name, False)
    for service in plist.get("NSServices", []):
        service["NSMenuItem"] = walk(service["NSMenuItem"], name)
    for kind in plist.get("UTExportedTypeDeclarations", []):
        kind["UTTypeDescription"] = rename(kind["UTTypeDescription"], name, False)
    plist["CFBundleName"] = plist["CFBundleDisplayName"] = name
    info.write_bytes(plistlib.dumps(plist))
    command = app / "Contents/Resources/bin" / name.lower()
    command.write_text('#!/bin/sh\nexec "$(dirname "$0")/cmux" "$@"\n')
    command.chmod(0o755)
    print(f"Renamed to {name}: {changed} text files")


if __name__ == "__main__":
    main()
