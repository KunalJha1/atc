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

// ---------- your answers, given in the feed ----------

const asking = new Map(); // request -> what ends its wait
/** Asks in the feed. Gives your answer, or nothing when there is none or it was answered here first. */
async function ask(id, session, cwd, tool_name, tool_input, always) {
  if (!ATC_KEY || !id || asking.has(id)) return null;
  const stop = new AbortController();
  asking.set(id, stop);
  const timer = setTimeout(() => stop.abort(), 125000);
  try {
    await last;
    const response = await fetch(`${ATC_URL}/hook/opencode`, { method: "POST", signal: stop.signal, headers: { authorization: `Bearer ${ATC_KEY}`, "x-surface": CMUX_SURFACE_ID },
      body: JSON.stringify({ event: "ask", input: { session_id: session, cwd, tool_name, tool_input, always } }) });
    const answer = await response.json();
    return typeof answer.allow === "boolean" ? answer : null;
  } catch { return null; } finally { clearTimeout(timer); asking.delete(id); }
}
const answered = (id) => asking.get(id)?.abort();
/** Tries each way a version of OpenCode takes an answer, until one works. */
async function first(...ways) {
  for (const way of ways) try { if (await way() !== false) return; } catch { /* another version */ }
}
const post = (ctx, url, path, body) => async () => {
  const raw = ctx.client?._client || ctx.client?.client;
  if (typeof raw?.post !== "function") return false;
  await raw.post({ url, path, body, throwOnError: true, headers: { "Content-Type": "application/json" } });
};
const call = (root, name, args) => async () => { if (typeof root?.[name] !== "function") return false; await root[name](args); };

async function permission(ctx, about, folder) {
  const own = { ...(typeof about.permission === "object" ? about.permission : {}), ...about };
  const id = own.id || own.requestID;
  const session = own.sessionID || "unknown";
  const patterns = own.resources?.length ? own.resources : own.patterns || [].concat(own.pattern || []);
  const answer = await ask(id, session, folder, own.action || (typeof own.permission === "string" ? own.permission : "") || own.type || "permission", { ...own.metadata, ...(patterns.length && { pattern: patterns.join("\n") }) }, true);
  if (!answer) return;
  const reply = !answer.allow ? "reject" : answer.always ? "always" : "once";
  const message = answer.allow ? undefined : "The user denied permission in the ATC feed.";
  await first(call(ctx.permission, "reply", { sessionID: session, requestID: id, reply }),
    post(ctx, "/api/session/{sessionID}/permission/{requestID}/reply", { sessionID: session, requestID: id }, { decision: reply, message }),
    post(ctx, "/permission/{requestID}/reply", { requestID: id }, { reply, message }),
    call(ctx.client?.permission, "reply", { requestID: id, reply, message }),
    call(ctx.client, "postSessionIdPermissionsPermissionId", { path: { id: session, permissionID: id }, body: { response: reply } }));
}
async function question(ctx, about, folder) {
  const { id, sessionID: session = "unknown" } = about;
  const questions = (about.questions || []).map((each) => ({ question: each.question || each.prompt || "", multiSelect: Boolean(each.multiple || each.multiSelect),
    options: (each.options || []).map((option) => ({ label: option.label || option.title || String(option), description: option.description })) }));
  const answer = await ask(id, session, folder, "AskUserQuestion", { questions });
  if (!answer?.allow || !answer.picked) return;
  await first(post(ctx, "/question/{requestID}/reply", { requestID: id }, { answers: answer.picked }), call(ctx.client?.question, "reply", { requestID: id, answers: answer.picked }));
}
/** The questions of newer versions: fields with keys and values. */
async function form(ctx, about, folder) {
  const own = about.form || about.info || about;
  const { id, sessionID: session, fields } = own;
  if (!id || !session || !fields?.length) return;
  const labelOf = (option) => option.label || option.title || option.name || String(option.value ?? option);
  const many = (field) => Boolean(field.multiple || field.multiSelect || field.type === "array" || field.type === "multiselect");
  const answer = await ask(id, session, folder, "AskUserQuestion", { questions: fields.map((field) => ({ question: field.label || field.title || field.description || field.name || "", multiSelect: many(field),
    options: (field.options || (field.type === "boolean" ? ["Yes", "No"] : [])).map((option) => ({ label: labelOf(option), description: option.description })) })) });
  if (!answer?.allow || !answer.picked) return;
  const values = Object.fromEntries(fields.map((field, at) => {
    const given = (answer.picked[at] || []).map((label) => { const option = field.options?.find((each) => labelOf(each) === label); return option?.value ?? option?.id ?? label; });
    return [field.key || field.id || field.name || `field${at}`, many(field) ? given : field.type === "boolean" ? given[0] === "Yes" : /^(number|integer)$/.test(field.type) ? Number(given[0]) || 0 : given[0] ?? ""];
  }));
  await first(call(ctx.data?.session?.form, "reply", { sessionID: session, formID: id, answer: values }), call(ctx.form, "reply", { sessionID: session, formID: id, answer: values }),
    post(ctx, "/api/session/{sessionID}/form/{formID}/reply", { sessionID: session, formID: id }, { answer: values }));
}

// ---------- what it does ----------

function follow(event, folder, ctx) {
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
    case "permission.updated": case "permission.asked": tell("permission", session, folder); permission(ctx, about, folder); break;
    case "question.asked": tell("permission", session, folder); question(ctx, about, folder); break;
    case "form.created": case "form.asked": tell("permission", session, folder); form(ctx, about, folder); break;
    case "permission.replied": case "question.replied": case "question.rejected": case "form.replied": case "form.cancelled":
      answered(about.requestID || about.permissionID || about.formID || about.id);
      tell("working", session, folder);
      break;
    case "session.deleted": working.delete(session); prompts.delete(session); tell("end", session, folder); break;
  }
}

const start = (ctx) => ({ event: async ({ event }) => { follow(event?.event || event, ctx.directory || process.cwd(), ctx); } });
// Older versions call the named one, newer ones `server`.
export const AtcSession = async (ctx) => {
  if (globalThis[LOADED]) return {};
  globalThis[LOADED] = true;
  return start(ctx);
};
export default { id: "atc.session", server: AtcSession, setup() { return () => {}; } };
