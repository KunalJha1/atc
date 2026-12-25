// Puts idle agents to sleep: the program ends, its tab stays with what it
// showed, and the chat goes on when you come back to it (the Mac's Agent
// Hibernation, docs/agent-hooks.md).
const { host } = window;
// It has to stay quiet this long on top of the time in Settings.
const CONFIRM_MS = 60 * 1000;
const LOOK_MS = 10 * 1000;

/**
 * `app` gives: settings(), tabs() with the terminals as `{ tab, view }`, agentIn(id),
 * isSeen(tab), command(chat) that brings a chat back, and lay(tab), which ends its program.
 */
export function createSleeper(app) {
  let lookedAt = 0;
  let low = false;

  /** Why the agent in a tab can't sleep, or ''. */
  function reason({ tab, view }) {
    const agent = app.agentIn(tab.id);
    if (tab.asleep) return 'It sleeps already.';
    if (!agent || !view?.started || view.ended) return 'No agent runs there.';
    if (agent.status !== 'idle') return 'The agent is not idle.';
    if (agent.children.some((child) => child.running)) return 'Its subagents still run.';
    if (!tab.chat || !app.command(tab.chat)) return 'Its chat can not be brought back.';
    if (app.isSeen(tab)) return 'It is on screen.';
    if (view.draft || view.box?.hasText()) return 'It holds text you have not sent.';
    return '';
  }
  const quietSince = ({ tab, view }) => Math.max(view.at || 0, app.agentIn(tab.id).at || 0);

  /** Looks who can sleep. `running` is how many agents run in the whole app. */
  async function look(running) {
    const { hibernate, hibernateLimit, hibernateSeconds } = app.settings();
    const now = Date.now();
    const all = app.tabs();
    for (const { tab, view } of all) if (view && app.isSeen(tab)) view.at = now;
    const able = all.filter((each) => !reason(each) && now - quietSince(each) >= hibernateSeconds * 1000 + CONFIRM_MS);
    if (!able.length) return;
    // Short of memory, every idle agent out of sight makes room.
    if (now - lookedAt > LOOK_MS) { lookedAt = now; low = await host.memoryLow(); }
    const many = low ? able.length : hibernate ? running - hibernateLimit : 0;
    for (const each of able.sort((a, b) => quietSince(a) - quietSince(b)).slice(0, Math.max(0, many))) if (!reason(each)) await app.lay(each.tab);
  }
  return { look, reason, lay: app.lay };
}
