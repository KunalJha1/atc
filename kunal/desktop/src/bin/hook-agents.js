// The agents that tell the app what they do through hooks of their own, once
// `cmux hooks setup` has added those. The same ones, files and events as on the
// Mac (CLI/CMUXCLI+AgentHookCatalog.swift). Claude Code and Codex need no setup.
//
// Each event of the agent becomes one of: start, prompt, working, notice (it
// says something, perhaps that it waits for you), permission, stop, end. With
// `ask` the agent waits for your answer in the feed before it uses a tool.
const claudeLike = { SessionStart: 'start', UserPromptSubmit: 'prompt', Stop: 'stop', SessionEnd: 'end' };

module.exports = {
  opencode: { name: 'OpenCode', program: 'opencode', resume: (id) => `opencode --session ${id}`, fork: (id) => `opencode --session ${id} --fork`,
    dir: '.config/opencode', env: 'OPENCODE_CONFIG_DIR', xdg: 'opencode', file: 'plugins/cmux-session.js', format: 'plugin', plugin: 'plugin-opencode.js' },
  pi: { name: 'Pi', program: 'pi', resume: (id) => `pi --session ${id}`, fork: (id) => `pi --fork ${id}`,
    dir: '.pi/agent', env: 'PI_CODING_AGENT_DIR', file: 'extensions/cmux-session.ts', format: 'plugin', plugin: 'plugin-pi.js' },
  omp: { name: 'OMP', program: 'omp', resume: (id) => `omp --session ${id}`,
    dir: '.omp/agent', env: 'OMP_AGENT_DIR', shared: 'PI_CODING_AGENT_DIR', file: 'extensions/cmux-omp-session.ts', format: 'plugin', plugin: 'plugin-pi.js' },
  campfire: { name: 'Campfire', program: 'campfire', resume: (id) => `campfire --session ${id}`,
    dir: '.campfire/agent', env: 'CAMPFIRE_CODING_AGENT_DIR', file: 'extensions/cmux-campfire-session.ts', format: 'plugin', plugin: 'plugin-pi.js' },
  amp: { name: 'Amp', program: 'amp', resume: (id) => `amp threads continue ${id}`,
    dir: '.config/amp', file: 'plugins/cmux-session.ts', format: 'plugin', plugin: 'plugin-amp.js' },
  cursor: { name: 'Cursor', program: 'cursor-agent', resume: (id) => `cursor-agent --resume ${id}`, dir: '.cursor', file: 'hooks.json', format: 'flat',
    events: { beforeSubmitPrompt: 'prompt', stop: 'stop', afterAgentResponse: 'stop', beforeShellExecution: 'working', afterShellExecution: 'working' } },
  gemini: { name: 'Gemini', program: 'gemini', resume: (id) => `gemini --resume ${id}`, dir: '.gemini', file: 'settings.json', format: 'nested', timeout: 10000,
    events: { SessionStart: 'start', BeforeAgent: 'prompt', Notification: 'notice', AfterTool: 'working', AfterAgent: 'stop', SessionEnd: 'end' } },
  copilot: { name: 'Copilot', program: 'copilot', resume: (id) => `copilot --resume ${id}`, dir: '.copilot', env: 'COPILOT_HOME', file: 'hooks/cmux.json', format: 'copilot', whole: true,
    events: { sessionStart: 'start', userPromptSubmitted: 'prompt', agentStop: 'stop', notification: 'notice', sessionEnd: 'end' } },
  codebuddy: { name: 'CodeBuddy', program: 'codebuddy', resume: (id) => `codebuddy --resume ${id}`, dir: '.codebuddy', env: 'CODEBUDDY_CONFIG_DIR', file: 'settings.json', format: 'nested', timeout: 5000,
    events: { ...claudeLike, Notification: 'notice' } },
  factory: { name: 'Factory', program: 'droid', resume: (id) => `droid --resume ${id}`, dir: '.factory', file: 'settings.json', format: 'nested', timeout: 5000,
    events: { ...claudeLike, Notification: 'notice' } },
  qoder: { name: 'Qoder', program: 'qodercli', resume: (id) => `qodercli --resume ${id}`, dir: '.qoder', env: 'QODER_CONFIG_DIR', file: 'settings.json', format: 'nested', timeout: 5000, events: claudeLike },
  kiro: { name: 'Kiro', program: 'kiro-cli', resume: (id) => `kiro-cli chat --resume-id ${id}`, dir: '.kiro/agents', env: 'KIRO_HOME', sub: 'agents', file: 'cmux.json', format: 'kiro',
    events: { agentSpawn: 'start', userPromptSubmit: 'prompt', preToolUse: 'ask', stop: 'stop' },
    note: 'Kiro uses these hooks only as the cmux agent: kiro-cli chat --agent cmux, or for every chat: kiro-cli settings chat.defaultAgent cmux' },
  kimi: { name: 'Kimi Code', program: 'kimi', resume: (id) => `kimi --resume ${id}`, dir: '.kimi-code', env: 'KIMI_CODE_HOME', older: { dir: '.kimi', env: 'KIMI_SHARE_DIR' }, file: 'config.toml', format: 'toml', timeout: 10,
    events: { SessionStart: 'start', UserPromptSubmit: 'prompt', Notification: 'notice', Stop: 'stop', StopFailure: 'stop', SessionEnd: 'end' } },
  rovodev: { name: 'Rovo Dev', program: 'acli', resume: (id) => `acli rovodev run --restore ${id}`, dir: '.rovodev', file: 'config.yml', format: 'rovodev',
    events: { on_complete: 'stop', on_error: 'stop', on_tool_permission: 'prompt' } },
  hermes: { name: 'Hermes Agent', program: 'hermes', resume: (id) => `hermes --resume ${id}`, dir: '.hermes', env: 'HERMES_HOME', file: 'config.yaml', format: 'hermes', timeout: 10,
    events: { on_session_start: 'start', pre_llm_call: 'prompt', post_llm_call: 'stop', pre_approval_request: 'permission', post_approval_response: 'working', on_session_end: 'stop', on_session_finalize: 'end', on_session_reset: 'start' } },
  // These run hooks without the terminal's own variables. The app finds the
  // terminal from the program that ran the hook.
  // Grok and Antigravity end their "session" after every turn.
  grok: { name: 'Grok', program: 'grok', resume: (id) => `grok -r ${id}`, dir: '.grok/hooks', env: 'GROK_HOME', sub: 'hooks', file: 'cmux-session.json', format: 'nested', timeout: 10, whole: true,
    events: { SessionStart: 'start', UserPromptSubmit: 'prompt', Stop: 'stop', Notification: 'notice', SessionEnd: 'stop' } },
  antigravity: { name: 'Antigravity', program: 'agy', resume: (id) => `agy --conversation ${id}`, dir: '.gemini/config', file: 'hooks.json', format: 'antigravity', timeout: 10,
    events: { SessionStart: 'start', PreInvocation: 'prompt', Stop: 'stop', 'turn-completion': 'stop', Notification: 'notice', SessionEnd: 'stop' } },
  muse: { name: 'Muse Code', program: 'muse', resume: (id) => `muse resume ${id}`, dir: '.config/muse', env: 'XDG_CONFIG_HOME', sub: 'muse', file: 'settings.json', format: 'nested', timeout: 10, schema: 1,
    events: { ...claudeLike, StopFailure: 'stop', Notification: 'notice' } },
};
