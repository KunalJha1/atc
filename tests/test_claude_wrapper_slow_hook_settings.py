#!/usr/bin/env python3
"""A Mac too busy to print the hook settings in time still gets every hook.

Without SessionStart the app never learns that the chat started, so its
terminal is listed as a plain shell.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from test_claude_wrapper_hooks import (
    HOOK_GUARD,
    generated_claude_hook_settings,
    make_executable,
    run_wrapper,
)


def settings_after(generator: str) -> str:
    def setup(tmp: Path, env: dict) -> None:
        (tmp / "home").mkdir()
        env["HOME"] = str(tmp / "home")
        make_executable(
            Path(env["CMUX_BUNDLED_CLI_PATH"]),
            f"""#!/usr/bin/env bash
if [[ "${{1:-}}" == "hooks" && "${{3:-}}" == "inject-settings" ]]; then
  {generator}
fi
exit 0
""",
        )

    code, argv, _log, stderr, *_ = run_wrapper(socket_state="live", argv=["hello"], setup_sandbox=setup)
    assert code == 0, stderr
    path = Path(argv[argv.index("--settings") + 1])
    text = path.read_text(encoding="utf-8")
    path.unlink()
    return text.replace(HOOK_GUARD, "")


def main() -> int:
    # Longer than the wrapper waits, also where this suite relaxes its limit.
    slow = settings_after("exec /bin/sleep 120")
    if slow != generated_claude_hook_settings():
        print(f"FAIL: slow settings left only {sorted(json.loads(slow)['hooks'])}")
        return 1
    # A CLI that can't print them may not support them either.
    failed = json.loads(settings_after("exit 1"))
    if sorted(failed["hooks"]) != ["PermissionRequest", "PreToolUse"]:
        print(f"FAIL: failed settings gave {sorted(failed['hooks'])}")
        return 1
    print("PASS: slow hook settings fall back to the full set")
    return 0


if __name__ == "__main__":
    sys.exit(main())
