// What an agent asks permission for, answered from the feed. The hook waits here;
// the agent's own dialog in the terminal keeps working, and the first answer counts.
const WAIT_MS = 120 * 1000;
const waiting = new Map(); // id -> { id, surface, tool, input, suggestions, response, timer }
let last = 0;
let changed = () => {};

const decide = (decision) => ({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } });

function finish(id, answer) {
  const request = waiting.get(id);
  if (!request) return;
  waiting.delete(id);
  clearTimeout(request.timer);
  // An empty answer leaves it to the dialog.
  if (!request.response.writableEnded) request.response.end(JSON.stringify(answer || {}));
  changed();
}

/** `agent` names one other than Claude: it gets your answer as it is, and `input.always` says whether that is a choice. */
function add(surface, input, response, agent) {
  const id = ++last;
  waiting.set(id, { id, surface, agent, tool: String(input.tool_name || ''), input: input.tool_input || {}, suggestions: input.permission_suggestions || [], always: Boolean(input.always), response,
    timer: setTimeout(() => finish(id), WAIT_MS) });
  // The agent hangs up when it was answered in the terminal.
  response.on('close', () => finish(id));
  changed();
}

/**
 * Your answer: `{ allow, always, message, answers, mode }`. `always` also takes
 * the rules Claude suggests, `answers` are to its questions, `mode` is the
 * permission mode to go on in after a plan. `picked` is `answers` as lists.
 */
function answer(id, { allow, always, message, answers, picked, mode }) {
  const request = waiting.get(id);
  if (!request) return;
  if (request.agent) return finish(id, { allow: Boolean(allow), always: Boolean(always), message, picked, mode });
  if (!allow) return finish(id, decide({ behavior: 'deny', message: message || 'The user denied permission in the ATC feed.' }));
  const rules = [...(always ? request.suggestions : []), ...(mode ? [{ type: 'setMode', mode, destination: 'session' }] : [])];
  finish(id, decide({ behavior: 'allow',
    ...(answers ? { updatedInput: { ...request.input, answers } } : request.tool === 'ExitPlanMode' ? { updatedInput: request.input } : {}),
    ...(rules.length && { updatedPermissions: rules }) }));
}

const list = () => [...waiting.values()].map(({ id, surface, agent, tool, input, suggestions, always }) => ({ id, surface, agent, tool, input, canAlways: always || suggestions.length > 0 }));

module.exports = { add, answer, list, onChange: (callback) => { changed = callback; }, closeAll: () => { for (const id of [...waiting.keys()]) finish(id); } };
