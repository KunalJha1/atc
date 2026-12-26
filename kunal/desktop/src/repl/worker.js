// The thread an agent's `cmux browser repl` code runs in. The code gets a
// JavaScript context of its own with nothing of Node in it. Only text passes in
// and out: `call` below is the one way to the app, and no object of this side is
// ever handed over. Secrets, the rules for sites and files stay in the app
// (session.js), so code that got out of the context would still not have them.
const vm = require('node:vm');
const { parentPort, receiveMessageOnPort, workerData } = require('node:worker_threads');

const { scripts, about, port, flag } = workerData;
const MAX_TIMERS = 10000;
const timers = new Map(); // id -> { timer, cell }
let cell = null; // the cell whose code runs, or whose timer does

/** Asks the app and waits: the agent's file calls have no promise to wait on. */
function askNow(what, op, args) {
  Atomics.store(flag, 0, 0);
  parentPort.postMessage({ now: what, op, args });
  Atomics.wait(flag, 0, 0);
  return receiveMessageOnPort(port).message;
}
const calls = {
  print: (level, text) => parentPort.postMessage({ print: level, text }),
  setTimer(id, delay) {
    if (timers.size >= MAX_TIMERS) return false;
    const owner = cell;
    timers.set(id, { cell: owner, timer: setTimeout(() => { timers.delete(id); const before = cell; cell = owner; try { entries.onTimer(id); } finally { cell = before; } }, delay) });
    return true;
  },
  clearTimer(id) { clearTimeout(timers.get(id)?.timer); timers.delete(id); },
  driver: (id, method, params) => parentPort.postMessage({ driver: id, method, params, cell }),
  fetch: (id, request) => parentPort.postMessage({ fetch: id, request, cell }),
  now: askNow,
  done: (id, error) => parentPort.postMessage({ done: id, error }),
};
// An error thrown here would be an object of this side, so none leaves.
const call = (name, ...args) => { try { return calls[name](...args); } catch { return undefined; } };

const context = vm.createContext(Object.create(null), { name: 'browser repl' });
/** Runs in the agent's context, before its code, and keeps `call` to itself. */
const connect = (call, about) => {
  const { parse } = JSON;
  const text = String;
  const number = Number;
  const { then } = Promise.prototype;
  const { apply } = Reflect;
  const ask = (what) => (op, args) => call('now', what, text(op), text(args));
  const { sessionId, tmpdir, homedir } = about = parse(about);
  let cwd = about.cwd;
  globalThis.__cmuxNative = {
    version: 1, sessionId, tmpdir, homedir, capabilities: [], get cwd() { return cwd; },
    print: (level, line) => { call('print', text(level), text(line)); },
    setTimer: (id, delay) => call('setTimer', number(id), number(delay)),
    clearTimer: (id) => { call('clearTimer', number(id)); },
    driverCall: (id, method, params) => { call('driver', number(id), text(method), text(params)); },
    fetch: (id, request) => { call('fetch', number(id), text(request)); },
    secrets: ask('secrets'), policy: ask('policy'), fs: ask('fs'), readResource: ask('readResource'),
  };
  // Once the scripts are in: takes their ways in, so that no agent's code can use them.
  return () => {
    const { __cmuxReplEval: evaluate, __cmuxReplCancel: cancel, __cmuxFormatError: format, __cmuxHostOnTimer: onTimer, __cmuxHostOnResult: onResult, __cmuxHostOnEvent: onEvent } = globalThis;
    for (const name of ['__cmuxReplEval', '__cmuxReplCancel', '__cmuxFormatError', '__cmuxHostOnTimer', '__cmuxHostOnResult', '__cmuxHostOnEvent']) delete globalThis[name];
    return {
      onTimer, onResult, onEvent,
      cancel: (message, id, list) => { cancel(message, id, parse(list)); },
      run(code, options, id, folder) {
        cwd = folder;
        const failed = (error) => { let words = 'Error'; try { words = text(format(error)); } catch { /* it has no words */ } call('done', id, words); };
        apply(then, evaluate(code, options), [() => { call('done', id, null); }, failed]);
      },
    };
  };
};
const take = vm.runInContext(`'use strict'; (${connect})`, context)(call, JSON.stringify(about));
for (const { name, source } of scripts) vm.runInContext(source, context, { filename: name });
const entries = take();

parentPort.on('message', ({ run, cancel, result, event }) => {
  if (run) { cell = run.id; try { entries.run(run.code, run.options, run.id, run.cwd); } finally { cell = null; } }
  if (result) entries.onResult(result.id, result.error, result.value);
  if (event) entries.onEvent(event.name, event.payload);
  if (cancel) {
    const over = [...timers].filter(([, timer]) => timer.cell === cancel.id).map(([id]) => id);
    over.forEach(calls.clearTimer);
    entries.cancel(cancel.message, cancel.id, JSON.stringify(over));
    parentPort.postMessage({ cancelled: cancel.id });
  }
});
parentPort.postMessage({ ready: true });
