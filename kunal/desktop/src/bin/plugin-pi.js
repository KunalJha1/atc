// atc-session-plugin: tells ATC what this agent is doing in its terminal.
// Written by `cmux hooks setup`, and taken out by `cmux hooks uninstall`.
// @ts-nocheck
const AGENT = "AGENT_ID";
const { ATC_URL, ATC_KEY, CMUX_SURFACE_ID } = process.env;

export default function atcSession(api) {
  if (!ATC_KEY) return;
  let own = null; // the chat of this terminal; a subagent has another
  let last = Promise.resolve();
  const sessionOf = (ctx) => ctx?.sessionManager?.getSessionId?.() || null;
  const tell = (event, ctx, more = {}) => {
    const session = sessionOf(ctx);
    if (!session || session !== own) return last;
    const body = JSON.stringify({ event, input: { session_id: session, cwd: ctx.cwd || process.cwd(), ...more } });
    last = last.then(() => fetch(`${ATC_URL}/hook/${AGENT}`, { method: "POST", body, signal: AbortSignal.timeout(3000), headers: { authorization: `Bearer ${ATC_KEY}`, "x-surface": CMUX_SURFACE_ID } })).catch(() => {});
    return last;
  };
  const moved = (_event, ctx) => {
    const session = sessionOf(ctx);
    if (!session || session === own) return;
    own = session;
    tell("start", ctx);
  };
  api.on("session_start", (event, ctx) => { if (!own || AGENT === "pi") moved(event, ctx); });
  api.on("session_switch", moved);
  api.on("session_branch", moved);
  api.on("before_agent_start", (event, ctx) => { tell("prompt", ctx, { prompt: String(event.prompt || "").slice(0, 1000) }); });
  api.on("agent_end", (event, ctx) => { if (event?.willContinue !== true) tell("stop", ctx); });
  api.on("session_shutdown", async () => { await last; });
}
