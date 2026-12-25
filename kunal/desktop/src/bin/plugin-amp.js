// atc-session-plugin: tells ATC what Amp is doing in its terminal.
// Written by `cmux hooks setup`, and taken out by `cmux hooks uninstall`.
// @i-know-the-amp-plugin-api-is-wip-and-very-experimental-right-now
// @ts-nocheck
const { ATC_URL, ATC_KEY, CMUX_SURFACE_ID } = process.env;

export default function atcSession(amp) {
  if (!ATC_KEY) return;
  let last = Promise.resolve();
  const tell = (event, given, ctx, prompt) => {
    const session = given?.thread?.id || ctx?.thread?.id;
    if (!session) return;
    const body = JSON.stringify({ event, input: { session_id: session, cwd: process.cwd(), prompt } });
    last = last.then(() => fetch(`${ATC_URL}/hook/amp`, { method: "POST", body, signal: AbortSignal.timeout(3000), headers: { authorization: `Bearer ${ATC_KEY}`, "x-surface": CMUX_SURFACE_ID } })).catch(() => {});
  };
  amp.on("session.start", async (event, ctx) => { tell("start", event, ctx); });
  amp.on("agent.start", async (event, ctx) => { tell("prompt", event, ctx, String(event.message || "").slice(0, 1000)); });
  amp.on("agent.end", async (event, ctx) => { tell("stop", event, ctx); });
}
