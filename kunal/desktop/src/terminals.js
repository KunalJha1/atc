// The shells behind the terminals, and their output on its way to the window.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pty = require('node-pty');
const control = require('./control');
const codex = require('./codex');

const isMac = process.platform === 'darwin';
const isWin = process.platform === 'win32';
// Output close together goes to the window as one message.
const BATCH_MS = 8;
// A shell that prints faster than the window draws waits, instead of piling
// up output that keeps Ctrl+C from being seen.
const PAUSE_AT = 1 << 20;
const RESUME_AT = 1 << 18;

const terminals = new Map(); // id -> { proc, cwd, ... }
const isDirectory = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
function onPath(command) {
  return (process.env.PATH || '').split(path.delimiter).some((d) => d && fs.existsSync(path.join(d, command)));
}

// Reports the folder after every prompt, so relative paths and recents work.
const quoted = (list) => list.map((text) => `"${text}"`).join(', ');
const [CODEX_ARGS, OTHER_CODEX] = [quoted(codex.ARGS), quoted(codex.OTHER)];
const POWERSHELL_INIT = [
  '$global:__kunalPrompt = $function:prompt',
  'function global:prompt {',
  '  $out = & $global:__kunalPrompt',
  '  if ($PWD.Provider.Name -eq "FileSystem") { $out = "$([char]27)]9;9;$($PWD.ProviderPath)$([char]7)$out" }',
  '  $out',
  '}',
  // `claude` tells the app what it asks permission for, and when a turn begins.
  'if ($env:ATC_HOOKS -and -not (Get-Command claude -CommandType Function,Alias -ErrorAction Ignore)) {',
  '  function global:claude {',
  '    $real = Get-Command claude -CommandType Application,ExternalScript -ErrorAction Ignore | Select-Object -First 1',
  '    if (-not $real) { Write-Error "claude is not installed, or not on the path."; return }',
  '    $own = if ($args -match "^--settings(=|$)") { @() } else { @("--settings", $env:ATC_HOOKS) }',
  '    if ($MyInvocation.ExpectingInput) { $input | & $real @own @args } else { & $real @own @args }',
  '  }',
  '}',
  // `codex` tells the app which terminal it runs in, and what it is doing.
  'if ($env:ATC_URL -and -not (Get-Command codex -CommandType Function,Alias -ErrorAction Ignore)) {',
  '  function global:codex {',
  '    $real = Get-Command codex -CommandType Application,ExternalScript -ErrorAction Ignore | Select-Object -First 1',
  '    if (-not $real) { Write-Error "codex is not installed, or not on the path."; return }',
  '    $own = @()',
  `    if (-not $args -or @(${OTHER_CODEX}) -notcontains $args[0]) {`,
  '      if ($null -eq $global:__atcCodex) { $global:__atcCodex = (& $real --help 2>$null | Out-String) -match "bypass-hook-trust" }',
  `      if ($global:__atcCodex) { $own = @(${CODEX_ARGS}) }`,
  '    }',
  '    try { if ($MyInvocation.ExpectingInput) { $input | & $real @own @args } else { & $real @own @args } }',
  '    finally { if ($own) { $code = $LASTEXITCODE; $null | cmux hooks codex end; $global:LASTEXITCODE = $code } }',
  '  }',
  '}',
].join('\n');

let windowsShell;
function shellCommand(custom) {
  const reporting = ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(POWERSHELL_INIT, 'utf16le').toString('base64')];
  if (custom?.file) {
    const args = custom.args || [];
    // PowerShell as Settings names it reports its folder too.
    const plain = isWin && /^(pwsh|powershell)\.exe$/i.test(custom.file) && args.join() === '-NoLogo';
    // As in PowerShell. The Command Prompt takes this as one piece of text.
    if (isWin && /^cmd\.exe$/i.test(custom.file) && !args.length) return { file: custom.file, args: `/k doskey claude=claude --settings "${control.hooksFile()}" $* & doskey codex=atc-codex $* & prompt $e]9;9;$P$e\\$P$G` };
    return { file: custom.file, args: plain ? reporting : args };
  }
  if (isWin) {
    windowsShell ??= { file: onPath('pwsh.exe') ? 'pwsh.exe' : 'powershell.exe', args: reporting };
    return windowsShell;
  }
  return { file: process.env.SHELL || '/bin/bash', args: ['-l'] };
}

/** The shells on this computer that Settings offers by name. */
function knownShells() {
  const shells = isWin
    ? [['PowerShell 7', 'pwsh.exe', '-NoLogo'], ['Windows PowerShell', 'powershell.exe', '-NoLogo'], ['Command Prompt', 'cmd.exe'], ['Linux (WSL)', 'wsl.exe']]
    : [['zsh', '/bin/zsh', '-l'], ['bash', '/bin/bash', '-l']];
  return shells.filter(([, file]) => (isWin ? onPath(file) : fs.existsSync(file))).map(([name, file, ...args]) => ({ name, file, args }));
}

/** Starts a shell in `cwd`; `run` is a command to type once it is ready. */
function create({ id, workspace, cwd, cols, rows, run }, { shell, send }) {
  if (terminals.has(id)) return;
  const dir = cwd && isDirectory(cwd) ? cwd : os.homedir();
  const { file, args } = shellCommand(shell);
  const env = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', TERM_PROGRAM: 'ATC' };
  delete env.ELECTRON_RUN_AS_NODE;
  control.addTo(env, id, workspace);
  const proc = pty.spawn(file, args, { name: 'xterm-256color', cols, rows, cwd: dir, env });
  const terminal = { proc, cwd: dir, shell: path.basename(file), waiting: [], timer: null, sentAt: 0, behind: 0, paused: false };
  terminals.set(id, terminal);

  const flush = () => {
    clearTimeout(terminal.timer);
    terminal.timer = null;
    if (terminal.held || !terminal.waiting.length) return;
    const data = terminal.waiting.join('');
    terminal.waiting = [];
    terminal.sentAt = Date.now();
    send('term:data', id, data);
  };
  let quiet = null;
  proc.onData((data) => {
    terminal.waiting.push(data);
    terminal.behind += data.length;
    if (!terminal.paused && terminal.behind > PAUSE_AT) { terminal.paused = true; proc.pause(); }
    // What follows a key press goes at once; only a stream is held.
    if (Date.now() - terminal.sentAt >= BATCH_MS) flush();
    else terminal.timer ??= setTimeout(flush, BATCH_MS);
    if (run) {
      clearTimeout(quiet);
      quiet = setTimeout(() => { if (terminals.has(id)) proc.write(`${run}\r`); run = null; }, 300);
    }
  });
  terminal.flush = flush;
  terminal.end = () => {
    if (!terminals.delete(id)) return;
    flush();
    send('term:exit', id);
  };
  proc.onExit(() => {
    clearTimeout(quiet);
    terminal.exited = true;
    if (!terminal.held) terminal.end();
  });
}

/** The window has drawn `count` characters of a terminal's output. */
function drawn(id, count) {
  const terminal = terminals.get(id);
  if (!terminal) return;
  terminal.behind = Math.max(0, terminal.behind - count);
  if (terminal.paused && terminal.behind < RESUME_AT) { terminal.paused = false; terminal.proc.resume(); }
}

/** Keeps a terminal's output back, once what it printed so far is sent. False when it has none. */
function hold(id) {
  const terminal = terminals.get(id);
  if (!terminal) return false;
  terminal.flush();
  terminal.held = true;
  return true;
}
/** Sends what was kept back, now to the window that owns the terminal. */
function release(id) {
  const terminal = terminals.get(id);
  if (!terminal) return;
  terminal.held = false;
  // The window it left will not say it drew the rest.
  terminal.behind = 0;
  if (terminal.paused) { terminal.paused = false; terminal.proc.resume(); }
  if (terminal.exited) terminal.end();
  else terminal.flush();
}

function kill(id) {
  const terminal = terminals.get(id);
  if (!terminal) return;
  terminals.delete(id);
  clearTimeout(terminal.timer);
  try { terminal.proc.kill(); } catch { /* already gone */ }
}

// Shells that do not report their folder are asked through the OS instead.
async function currentDirectory(id) {
  const terminal = terminals.get(id);
  if (!terminal) return os.homedir();
  if (process.platform === 'linux') {
    try { terminal.cwd = fs.readlinkSync(`/proc/${terminal.proc.pid}/cwd`); } catch { /* exited */ }
  } else if (isMac) {
    const out = await new Promise((resolve) => {
      execFile('/usr/sbin/lsof', ['-a', '-p', String(terminal.proc.pid), '-d', 'cwd', '-Fn'], (_e, stdout) => resolve(stdout || ''));
    });
    const match = out.match(/^n(.+)$/m);
    if (match) terminal.cwd = match[1];
  }
  return terminal.cwd;
}

/** Whether a command runs in a terminal, or null where only its prompt can tell. */
function running(id) {
  const terminal = terminals.get(id);
  if (!terminal) return false;
  return isWin ? null : path.basename(terminal.proc.process).replace(/^-/, '') !== terminal.shell;
}

module.exports = {
  create, knownShells, drawn, kill, hold, release, currentDirectory, running, isDirectory,
  get: (id) => terminals.get(id),
  write: (id, data) => terminals.get(id)?.proc.write(data),
  resize: (id, cols, rows) => { if (cols > 0 && rows > 0) terminals.get(id)?.proc.resize(cols, rows); },
  setDirectory: (id, cwd) => { const terminal = terminals.get(id); if (terminal) terminal.cwd = cwd; },
  shells: () => new Map([...terminals].map(([id, { proc }]) => [proc.pid, id])),
  killAll: () => { for (const id of [...terminals.keys()]) kill(id); },
};
