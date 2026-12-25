// `cmux browser profiles` and `cmux browser import`.
const browserImport = require('./browser-import');
const profiles = require('./profiles');

const wordsOf = { ls: 'list', add: 'create', new: 'create', remove: 'delete', rm: 'delete' };

/** `tools.look` gives everything open, and `tools.tellWindow` has a window do something. */
async function profileCommand(args, { parse, fail, look, tellWindow }) {
  const verb = wordsOf[args[0]] || args[0] || 'list';
  const { opts, rest } = parse('browser profiles', args.slice(1), ['profile', 'name'], ['all', 'force']);
  const pick = (given) => profiles.find(given || fail(`browser profiles ${verb} requires a profile`)) || fail(`There is no browser profile ${given}`);
  const attempt = async (work) => { try { return await work(); } catch (error) { return fail(error.message); } };
  const free = async (list) => {
    const { spots } = await look();
    for (const { id, name } of list) {
      const count = spots.filter(({ surface }) => surface.type === 'browser' && (surface.profile || 'default') === id).length;
      if (count) fail(`${name} is in use by ${count} page${count === 1 ? '' : 's'}. Close ${count === 1 ? 'it' : 'them'} first.`);
    }
  };
  if (verb === 'list') return { payload: { profiles: profiles.list().map((each) => ({ ...each, is_default: each.id === 'default' })) }, text: profiles.list().map(({ id, name }) => `${name}  ${id}`).join('\n') };
  if (verb === 'create') { const made = await attempt(() => profiles.add(opts.name || rest.join(' '))); return { payload: { created: true, profile: made }, text: `OK ${made.name}  ${made.id}` }; }
  if (verb === 'rename') {
    const from = pick(opts.profile || rest.shift());
    const made = await attempt(() => profiles.rename(from.id, opts.name || rest.join(' ')));
    return { payload: { renamed: true, old_name: from.name, profile: made }, text: `OK ${made.name}` };
  }
  if (verb === 'clear') {
    const list = opts.all ? profiles.list() : [pick(opts.profile || rest[0])];
    if (!opts.force) await free(list);
    for (const { id } of list) { await attempt(() => profiles.clear(id)); await tellWindow('forget', { profile: id }); }
    return { payload: { cleared: true, count: list.length, profiles: list }, text: `OK ${list.map(({ name }) => name).join(', ')}` };
  }
  if (verb === 'delete') {
    const profile = pick(opts.profile || rest[0]);
    if (profile.id === 'default') fail('The default profile can not be deleted.');
    await free([profile]);
    await attempt(() => profiles.remove(profile.id));
    await tellWindow('forget', { profile: profile.id });
    return { payload: { deleted: true, profile }, text: `OK ${profile.name}` };
  }
  return fail('Usage: cmux browser profiles <list | add <name> | rename <profile> <name> | clear <profile|--all> [--force] | delete <profile>>');
}

async function importCommand(args, { parse, fail, tellWindow }) {
  const { opts, rest } = parse('browser import', args, ['from', 'profile']);
  const from = opts.from || rest[0];
  const here = browserImport.sources();
  if (!from) return { payload: { browsers: here.map(({ id, name }) => ({ id, name })) }, text: here.length ? `${here.map(({ id, name }) => `${id}  ${name}`).join('\n')}\nImport one with: cmux browser import --from ${here[0].id}` : 'There is no browser here to import from.' };
  const profile = opts.profile ? profiles.find(opts.profile) || fail(`There is no browser profile ${opts.profile}`) : profiles.list()[0];
  const found = await browserImport.importFrom(from.toLowerCase(), profile.id).catch((error) => fail(error.message));
  await tellWindow('visited', { profile: profile.id, pages: found.history });
  const why = found.cookies ? '' : ' No sign-ins: other apps can not read that browser\'s cookies, or it had none.';
  return { payload: { from: found.from, profile: profile.id, visited: found.history.length, cookies: found.cookies }, text: `OK ${found.history.length} visited pages and ${found.cookies} cookies from ${found.from}.${why}` };
}

module.exports = { profileCommand, importCommand };
