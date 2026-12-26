// A web page as the repl's driver sees it: its frames, the worlds scripts run in
// and its navigations, over the DevTools protocol. Frames of other sites live in
// processes of their own, which the protocol calls by a session id (`cdp` here).
const { EventEmitter } = require('node:events');
const { send } = require('../browser-page');

const trouble = (code, message) => Object.assign(new Error(message), { code });
const WAITS = { domcontentloaded: 'DOMContentLoaded', load: 'load', networkidle: 'networkIdle' };
const GONE = /Cannot find context|context was destroyed|uniqueContextId not found|navigated or closed|Session with given id|Frame with the given id|No frame|target closed|Cannot find default execution context/i;
const AGENT = 'globalThis[Symbol.for("cmux.browserRepl.agent")]';
// Set in the agent's world before its script: finds the closed shadow roots it is told of.
const CLOSED = `(() => { const roots = new WeakMap(); const { get } = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot');
  Object.defineProperty(Element.prototype, 'shadowRoot', { configurable: true, enumerable: true, get() { return get.call(this) || roots.get(this) || null; } });
  Object.defineProperty(globalThis, Symbol.for('atc.closed'), { value: (host, root) => { if (!get.call(host)) roots.set(host, root); } }); })()`;
/** How many elements could hold a closed shadow root. While it stays the same, there is nothing new to look for. */
const MAYBE = "(() => { let n = 0; for (const e of document.querySelectorAll('*')) if (!e.shadowRoot && (e.localName.includes('-') || (!e.firstChild && /^(article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(e.localName)))) n++; return n; })()";

class Page extends EventEmitter {
  constructor(contents, agentSource) {
    super();
    this.setMaxListeners(0);
    Object.assign(this, { contents, agentSource, frames: new Map(), root: null, worlds: new Map(), mains: new Map(), ours: new Set(), states: new Set(), loader: null, statuses: new Map(), scripts: [], closed: new Map(), readying: new Map() });
    this.onMessage = (_event, method, params, cdp) => this.heard(method, params, cdp || '');
    contents.debugger.on('message', this.onMessage);
    contents.debugger.on('detach', () => { this.ready = null; this.frames.clear(); this.worlds.clear(); this.mains.clear(); });
  }
  /** Ready to be driven, also after developer tools or a crash took the protocol away. */
  open() {
    this.ready ??= this.prepare('').catch((error) => { this.ready = null; throw error; });
    return this.ready;
  }
  async call(method, params = {}, cdp = '') {
    try { return cdp ? await this.contents.debugger.sendCommand(method, params, cdp) : await send(this.contents, method, params); } catch (error) {
      if (this.contents.isDestroyed()) throw trouble('closed', 'The tab is closed');
      throw GONE.test(error.message) ? trouble('stale', error.message) : trouble(error.code && typeof error.code === 'string' ? error.code : 'invalid', error.message);
    }
  }
  async prepare(cdp) {
    const { frameTree } = await this.call('Page.getFrameTree', {}, cdp);
    const add = ({ frame, childFrames = [] }) => { this.note(frame, cdp); for (const child of childFrames) add(child); };
    add(frameTree);
    if (!cdp) { this.root = frameTree.frame.id; this.loader = frameTree.frame.loaderId; this.states = new Set(['commit']); }
    await Promise.all([this.call('Page.enable', {}, cdp), this.call('Runtime.enable', {}, cdp), this.call('Network.enable', {}, cdp), this.call('Page.setLifecycleEventsEnabled', { enabled: true }, cdp),
      this.call('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true, filter: [{ type: 'iframe' }] }, cdp),
      ...(cdp ? [] : [this.call('Emulation.setFocusEmulationEnabled', { enabled: true })]),
      ...(this.barless ? [this.call('Emulation.setScrollbarsHidden', { hidden: true }, cdp)] : []),
      ...this.scripts.map((source) => this.addScriptIn(source, cdp))]);
    if (cdp) await this.call('Runtime.runIfWaitingForDebugger', {}, cdp);
    this.emit('prepared', cdp);
  }
  /** Every process of the page. */
  sessions() { return [...new Set(['', ...[...this.frames.values()].map((frame) => frame.cdp)])]; }
  async addScriptIn(source, cdp) { await this.call('Runtime.addBinding', { name: '__cmuxReplClipboard' }, cdp); await this.call('Page.addScriptToEvaluateOnNewDocument', { source }, cdp); }
  /** Without scroll bars a page has all of its width, as on a Mac, where they lie over it. */
  async bars(shown) { this.barless = !shown; await Promise.all(this.sessions().map((cdp) => this.call('Emulation.setScrollbarsHidden', { hidden: !shown }, cdp))); }
  /** Runs `source` in every document from now on, before the page's own scripts. */
  async addScript(source) { this.scripts.push(source); await Promise.all(this.sessions().map((cdp) => this.addScriptIn(source, cdp))); }

  note({ id, parentId, url, urlFragment, name, loaderId }, cdp) {
    const frame = this.frames.get(id) || { id, parent: parentId || null };
    if (parentId) frame.parent = parentId;
    if (!frame.parent && this.root && id !== this.root) frame.parent = this.root;
    Object.assign(frame, { url: url + (urlFragment || ''), name: name || '', cdp, loader: loaderId });
    this.frames.set(id, frame);
    return frame;
  }
  forget(id) {
    for (const frame of [...this.frames.values()]) if (frame.parent === id) this.forget(frame.id);
    this.frames.delete(id);
    this.mains.delete(id);
    for (const key of this.worlds.keys()) if (key.startsWith(`${id} `)) this.worlds.delete(key);
  }
  heard(method, params, cdp) {
    switch (method) {
      case 'Page.frameAttached':
        if (!this.frames.has(params.frameId)) this.frames.set(params.frameId, { id: params.frameId, parent: params.parentFrameId, url: 'about:blank', name: '', cdp });
        break;
      case 'Page.frameNavigated': {
        const { frame } = params;
        for (const child of [...this.frames.values()]) if (child.parent === frame.id) this.forget(child.id);
        this.note(frame, cdp);
        for (const key of [...this.worlds.keys()]) if (key.startsWith(`${frame.id} `)) this.worlds.delete(key);
        if (frame.id === this.root) { this.loader = frame.loaderId; this.states = new Set(params.type === 'BackForwardCacheRestore' ? ['commit', ...Object.values(WAITS)] : ['commit']); this.emit('state'); }
        this.emit('navigated', { frameId: frame.id, url: frame.url + (frame.urlFragment || ''), sameDocument: false });
        break;
      }
      case 'Page.navigatedWithinDocument': {
        const frame = this.frames.get(params.frameId);
        if (frame) frame.url = params.url;
        this.emit('navigated', { frameId: params.frameId, url: params.url, sameDocument: true });
        this.emit('state');
        break;
      }
      case 'Page.frameDetached': if (params.reason !== 'swap') this.forget(params.frameId); break;
      case 'Page.lifecycleEvent':
        if (params.frameId === this.root && params.loaderId === this.loader) {
          this.states.add(params.name);
          const state = Object.keys(WAITS).find((key) => WAITS[key] === params.name);
          this.emit('state');
          if (state) this.emit('loadState', state);
        }
        break;
      case 'Target.attachedToTarget': {
        const { sessionId, targetInfo } = params;
        const frame = this.frames.get(targetInfo.targetId) || { id: targetInfo.targetId, parent: this.root, name: '' };
        this.frames.set(frame.id, Object.assign(frame, { cdp: sessionId, url: targetInfo.url }));
        this.readying.set(sessionId, this.prepare(sessionId).catch(() => { /* it went away already */ }).finally(() => this.readying.delete(sessionId)));
        break;
      }
      case 'Network.responseReceived': if (params.type === 'Document' && params.frameId === this.root) { this.statuses.set(params.loaderId, params.response.status); if (this.statuses.size > 20) this.statuses.delete(this.statuses.keys().next().value); } break;
      case 'Runtime.executionContextCreated': { const { id, auxData } = params.context; if (auxData?.isDefault) this.mains.set(auxData.frameId, { id, cdp }); break; }
      case 'Runtime.executionContextDestroyed': for (const [frame, main] of this.mains) if (main.id === params.executionContextId && main.cdp === cdp) this.mains.delete(frame); break;
      case 'Runtime.executionContextsCleared': for (const [frame, main] of this.mains) if (main.cdp === cdp) this.mains.delete(frame); break;
      default:
    }
    this.emit(method, params, cdp);
  }

  frame(id) {
    const frame = this.frames.get(id || this.root);
    if (!frame) throw trouble('stale', `Frame ${id} is detached`);
    return frame;
  }
  /** The page's frames, parents first. */
  tree() {
    const all = [];
    const add = (id) => { const frame = this.frames.get(id); if (!frame || all.includes(frame)) return; all.push(frame); for (const child of this.frames.values()) if (child.parent === id) add(child.id); };
    add(this.root);
    return all;
  }

  // ---------- scripts ----------

  /** Where `world` of a frame is: the page's own for '', or one no script of the page can see. */
  async world(id, world) {
    // A frame of another site can be asked nothing until its process is set up.
    await this.readying.get(this.frame(id).cdp);
    const frame = this.frame(id);
    const key = `${frame.id} ${world}`;
    if (!this.worlds.has(key)) {
      const made = this.call('Page.createIsolatedWorld', { frameId: frame.id, worldName: world, grantUniveralAccess: false }, frame.cdp).then(({ executionContextId }) => { this.ours.add(`${frame.cdp} ${executionContextId}`); return executionContextId; });
      this.worlds.set(key, made);
      made.catch(() => this.worlds.delete(key));
    }
    return this.worlds.get(key);
  }
  /** The page's own world of a frame, once it is there. */
  async pageWorld(id) {
    for (let i = 0; i < 100; i++) {
      const frame = this.frame(id);
      const found = this.mains.get(frame.id);
      if (found) return found.id;
      await new Promise((done) => { setTimeout(done, 30); });
    }
    throw trouble('stale', 'The frame has no document yet');
  }
  async evaluateIn(frame, contextId, expression, { value = true } = {}) {
    const { result, exceptionDetails } = await this.call('Runtime.evaluate', { expression, contextId, awaitPromise: true, returnByValue: value, userGesture: true, allowUnsafeEvalBlockedByCSP: true }, frame.cdp);
    if (exceptionDetails) throw trouble('evaluation', exceptionDetails.exception?.description?.split('\n')[0] || exceptionDetails.text);
    return value ? result.value : result;
  }
  async withAgent(id, world) {
    const frame = this.frame(id);
    const contextId = await this.world(frame.id, world);
    const key = `${frame.id} ${world}`;
    if (!await this.evaluateIn(frame, contextId, `Boolean(${AGENT})`)) await this.evaluateIn(frame, contextId, `${CLOSED};\n${this.agentSource}\n;null`);
    if (this.closed.get(key)?.at > Date.now() - 100) return { frame, contextId };
    const maybe = await this.evaluateIn(frame, contextId, MAYBE);
    if (maybe !== (this.closed.get(key)?.maybe ?? 0) || this.closed.get(key)?.contextId !== contextId) await this.findClosed(frame, contextId);
    this.closed.set(key, { at: Date.now(), maybe, contextId });
    return { frame, contextId };
  }
  async findClosed(frame, contextId) {
    const { root } = await this.call('DOM.getDocument', { depth: -1, pierce: true }, frame.cdp).catch(() => ({}));
    const found = [];
    const walk = (node, mine) => {
      if (node.frameId && node.nodeName === '#document' ? node.frameId !== frame.id : false) mine = false;
      for (const shadow of node.shadowRoots || []) { if (mine && shadow.shadowRootType === 'closed') found.push([node.backendNodeId, shadow.backendNodeId]); walk(shadow, mine); }
      for (const child of node.children || []) walk(child, mine);
      if (node.contentDocument) walk(node.contentDocument, node.frameId === frame.id);
    };
    if (root) walk(root, true);
    for (const pair of found) {
      const [host, shadow] = await Promise.all(pair.map((backendNodeId) => this.call('DOM.resolveNode', { backendNodeId, executionContextId: contextId }, frame.cdp).then(({ object }) => ({ objectId: object.objectId })).catch(() => null)));
      if (host && shadow) await this.call('Runtime.callFunctionOn', { functionDeclaration: "function (host, root) { globalThis[Symbol.for('atc.closed')](host, root); }", executionContextId: contextId, arguments: [host, shadow] }, frame.cdp).catch(() => {});
    }
  }
  /** The element behind an agent's handle, for the protocol. */
  async element(id, world, handle) {
    const { frame, contextId } = await this.withAgent(id, world);
    const code = `(() => { try { return ${AGENT}.element(${JSON.stringify(handle)}); } catch (error) { return { code: error.code || 'stale', message: String(error.message) }; } })()`;
    const { objectId, subtype } = await this.evaluateIn(frame, contextId, code, { value: false });
    if (subtype === 'node') return { frame, objectId };
    const { result } = await this.call('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return { code: this.code, message: this.message }; }', returnByValue: true }, frame.cdp);
    throw trouble(result.value.code, result.value.message);
  }
  /** A value of the page's as text, in its own order and whatever the page made of its JSON. */
  static pack = `(value) => { const go = (v, deep) => {
    if (deep > 200) throw new TypeError('The value is nested too deep');
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'bigint') throw new TypeError('A BigInt can not be returned');
    if (typeof v !== 'object') return undefined;
    if (v instanceof Date) return isNaN(v) ? null : v.toISOString();
    if (Array.isArray(v)) return [0, ...Array.from(v, (each) => go(each, deep + 1) ?? null)];
    const out = [1];
    for (const key of Object.keys(v)) { const each = go(v[key], deep + 1); if (each !== undefined) out.push(key, each); }
    return out; };
    return go(value, 0); }`;
  static unpack(value) {
    if (!Array.isArray(value)) return value;
    if (value[0] === 0) return value.slice(1).map(Page.unpack);
    const out = {};
    for (let i = 1; i < value.length; i += 2) Object.defineProperty(out, value[i], { value: Page.unpack(value[i + 1]), enumerable: true, configurable: true, writable: true });
    return out;
  }
  /** Runs `source`, a function, in the page's world or the agent's `world`. */
  async evaluate(id, { world, agentWorld, source, args = [], handles = [], timeoutMs }) {
    const guard = (body) => `async (...__handles) => { const wrap = (value) => ({ json: value === undefined ? undefined : JSON.stringify(value) });
      try { ${body} } catch (error) { return { error: { code: (error && error.code) || 'evaluation', message: String(error && error.message !== undefined ? error.message : error), name: error && error.name && String(error.name) } }; } }`;
    const run = `const result = await (${source}\n)(...__handles, ...${JSON.stringify(args)});`;
    const work = async () => {
      let answer;
      if (world) {
        const { frame, contextId } = await this.withAgent(id, world);
        answer = await this.evaluateIn(frame, contextId, `(${guard(`__handles = ${JSON.stringify(handles)}.map((handle) => ${AGENT}.element(handle)); ${run} return wrap(result);`)})()`);
      } else {
        const frame = this.frame(id);
        const executionContextId = await this.pageWorld(frame.id);
        const elements = await Promise.all(handles.map(async (handle) => {
          const { objectId } = await this.element(id, agentWorld, handle);
          const { node } = await this.call('DOM.describeNode', { objectId }, frame.cdp);
          const { object } = await this.call('DOM.resolveNode', { backendNodeId: node.backendNodeId, executionContextId }, frame.cdp);
          return { objectId: object.objectId };
        }));
        // The page's own JSON may be anything, so the value comes back as the protocol copies it.
        const { result, exceptionDetails } = await this.call('Runtime.callFunctionOn', { functionDeclaration: guard(`${run} return { value: (${Page.pack})(result) };`), executionContextId, arguments: elements, awaitPromise: true, returnByValue: true, userGesture: true }, frame.cdp);
        if (exceptionDetails) throw trouble('evaluation', exceptionDetails.exception?.description?.split('\n')[0] || exceptionDetails.text);
        answer = result.value;
      }
      if (answer?.error) throw Object.assign(trouble(String(answer.error.code), answer.error.message), { errorName: answer.error.name });
      return answer && 'json' in answer ? JSON.parse(answer.json) : Page.unpack(answer?.value);
    };
    if (!timeoutMs) return work();
    let timer;
    const late = new Promise((_done, failed) => { timer = setTimeout(() => failed(trouble('timeout', `Evaluation timed out after ${timeoutMs}ms`)), timeoutMs); });
    return Promise.race([work(), late]).finally(() => clearTimeout(timer));
  }
  /** Runs `work` in a world of the app's own: neither the page nor an agent can change what it finds. */
  async look(id, work, ...args) {
    const frame = this.frame(id);
    return this.evaluateIn(frame, await this.world(frame.id, 'atc-driver'), `(${work})(...${JSON.stringify(args)})`);
  }

  // ---------- navigations ----------

  /** Waits until the page got as far as `state`, once `begun()` says that the navigation is there. */
  until(state, begun, timeoutMs = 30000) {
    return new Promise((done, failed) => {
      const check = () => { if (begun() && (state === 'commit' || this.states.has(WAITS[state]))) { stop(); done(); } };
      const gone = () => { stop(); failed(trouble('closed', 'The tab is closed')); };
      const stop = () => { clearTimeout(timer); this.off('state', check); this.off('stopped', halted); this.contents.off('destroyed', gone); };
      const halted = (error) => { stop(); failed(error); };
      const timer = setTimeout(() => { stop(); failed(trouble('timeout', `Timeout ${timeoutMs}ms exceeded.`)); }, timeoutMs);
      this.on('state', check);
      this.on('stopped', halted);
      this.contents.once('destroyed', gone);
      check();
    });
  }
  /** Nobody drives the page any more: it does what it did before, and is watched no longer. */
  async release() {
    this.contents.debugger.off('message', this.onMessage);
    if (this.contents.isDestroyed() || !this.contents.debugger.isAttached()) return;
    const quiet = (method, params) => this.contents.debugger.sendCommand(method, params).catch(() => {});
    await Promise.all([quiet('Runtime.disable'), quiet('Page.disable'), quiet('Emulation.setFocusEmulationEnabled', { enabled: false }), quiet('Target.setAutoAttach', { autoAttach: false, waitForDebuggerOnStart: false, flatten: true })]);
  }
  url() { return this.frames.get(this.root)?.url || (this.contents.isDestroyed() ? '' : this.contents.getURL()) || 'about:blank'; }
}

module.exports = { Page, trouble };
