// atc-session-plugin: tells ATC what OpenCode is doing in its terminal.
// Written by `cmux hooks setup`, and taken out by `cmux hooks uninstall`.
const { ATC_URL, ATC_KEY, CMUX_SURFACE_ID } = process.env;
const LOADED = Symbol.for("atc.session.plugin");
const roles = new Map(); // message -> { role, session }
const children = new Set(); // sessions a subagent runs in
const prompts = new Map(); // session -> what you last asked
const working = new Set();

let last = Promise.resolve();
function tell(event, session, cwd) {
  if (!ATC_KEY || !session || children.has(session)) return;
  const body = JSON.stringify({ event, input: { session_id: session, cwd, prompt: event === "prompt" ? prompts.get(session) : undefined } });
  last = last.then(() => fetch(`${ATC_URL}/hook/opencode`, { method: "POST", body, signal: AbortSignal.timeout(3000), headers: { authorization: `Bearer ${ATC_KEY}`, "x-surface": CMUX_SURFACE_ID } })).catch(() => {});
}

function follow(event, folder) {
  const about = event?.properties || event?.data || {};
  const session = about.info?.sessionID || about.sessionID || about.part?.sessionID || about.info?.id;
  const begin = () => { if (!working.has(session)) { working.add(session); tell("prompt", session, folder); } };
  const stop = () => { if (working.delete(session)) tell("stop", session, folder); };
  switch (event?.type) {
    case "session.created":
      if (about.info?.parentID) children.add(session);
      else tell("start", session, about.info?.directory || folder);
      break;
    case "message.updated":
      if (about.info?.id) roles.set(about.info.id, { role: about.info.role, session });
      if (roles.size > 300) roles.delete(roles.keys().next().value);
      break;
    case "message.part.updated": {
      const from = roles.get(about.part?.messageID);
      if (from?.role === "user" && about.part.type === "text" && about.part.text) prompts.set(from.session, about.part.text.slice(0, 1000));
      break;
    }
    case "session.status": {
      const status = about.status?.type || about.status;
      if (status === "busy") begin();
      if (status === "idle") stop();
      break;
    }
    case "session.execution.started": begin(); break;
    case "session.idle": case "session.execution.succeeded": case "session.execution.interrupted": case "session.execution.failed": stop(); break;
    case "permission.updated": case "permission.asked": case "question.asked": tell("permission", session, folder); break;
    case "permission.replied": case "question.replied": case "question.rejected": tell("working", session, folder); break;
    case "session.deleted": working.delete(session); prompts.delete(session); tell("end", session, folder); break;
  }
}

const start = (ctx) => ({ event: async ({ event }) => { follow(event?.event || event, ctx.directory || process.cwd()); } });
// Older versions call the named one, newer ones `server`.
export const AtcSession = async (ctx) => {
  if (globalThis[LOADED]) return {};
  globalThis[LOADED] = true;
  return start(ctx);
};
export default { id: "atc.session", server: AtcSession, setup() { return () => {}; } };
