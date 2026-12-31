"""Box settings merge (defaults/main.yml, openclaw_gateway_enforced_settings).

The role sets only the enforced settings on every run. Every other
recommended setting is written once, when the box does not have it, and is
the box's own after that.
"""
import copy

MISSING = object()


def _get(tree, path):
    for key in path.split('.'):
        if not isinstance(tree, dict) or key not in tree:
            return MISSING
        tree = tree[key]
    return tree


def _set(tree, path, value):
    keys = path.split('.')
    for key in keys[:-1]:
        if not isinstance(tree.get(key), dict):
            tree[key] = {}
        tree = tree[key]
    tree[keys[-1]] = copy.deepcopy(value)


def _drop(tree, path):
    keys = path.split('.')
    for key in keys[:-1]:
        tree = tree.get(key) if isinstance(tree, dict) else None
        if not isinstance(tree, dict):
            return
    if isinstance(tree, dict):
        tree.pop(keys[-1], None)


def _seed(have, recommended, path, whole):
    """The box's value wins; a missing (or null) key gets the recommended value."""
    if not isinstance(have, dict) or not isinstance(recommended, dict):
        return copy.deepcopy(have)
    out = copy.deepcopy(have)
    for key, value in recommended.items():
        sub = key if not path else path + '.' + key
        if sub == 'tools.alsoAllow' and out.get('allow'):
            continue
        if out.get(key) is None:
            out[key] = copy.deepcopy(value)
        elif sub not in whole:
            out[key] = _seed(out[key], value, sub, whole)
    return out


def _on(item, switches):
    name = item.get('when')
    return not name or bool(switches.get(name))


def box_browser_defaults(merged, now, first_setup=False, existing_opt_in=False):
    """Seed the isolated browser only for the first setup or a selected box."""
    browser_path = 'agents.defaults.sandbox.browser'
    tools_path = 'tools.sandbox.tools.alsoAllow'
    agents = _get(now, 'agents.entries')
    backends = [_get(now, 'agents.defaults.sandbox.backend')]
    if isinstance(agents, dict):
        backends.extend(_get(agent, 'sandbox.backend') for agent in agents.values())
    compatible = all(backend is MISSING or backend == 'docker' for backend in backends)
    provided = _get(now, browser_path) not in (MISSING, None)
    result = copy.deepcopy(merged['config'])
    allowed = _get(result, tools_path)
    saved_tools = _get(now, tools_path)
    allow_default = saved_tools in (MISSING, None) or (isinstance(allowed, list) and 'browser' in allowed)
    provision = compatible and not provided and (existing_opt_in or (first_setup and allow_default))
    if not provision:
        if not provided:
            _drop(result, browser_path)
        if isinstance(allowed, list) and saved_tools in (MISSING, None):
            _set(result, tools_path, [tool for tool in allowed if tool != 'browser'])
    elif isinstance(allowed, list) and 'browser' not in allowed:
        _set(result, tools_path, [*allowed, 'browser'])
    return {'config': result, 'reset': merged['reset']}


def box_settings_merge(now, recommended, enforced, switches=None, seed_whole=None, removed=None):
    """Return {'config': the config to write, 'reset': enforced paths put back}.

    now: the box's config. recommended: the rendered recommended setup.
    enforced: [{path, reason, when?}]; set to the recommended value, whole,
    when the recommended setup has that path. removed: [{path, reason}];
    deleted on every run. seed_whole: paths seeded only as a whole group.
    """
    switches = switches or {}
    now = now if isinstance(now, dict) else {}
    want = _seed(now, recommended, '', set(seed_whole or []))
    reset = []
    for item in enforced or []:
        if not _on(item, switches):
            continue
        value = _get(recommended, item['path'])
        if value is MISSING:
            continue
        before = _get(now, item['path'])
        if before is not MISSING and before != value:
            reset.append(item['path'])
        _set(want, item['path'], value)
    for item in removed or []:
        if not _on(item, switches):
            continue
        if _get(want, item['path']) is not MISSING:
            if _get(now, item['path']) is not MISSING:
                reset.append(item['path'])
            _drop(want, item['path'])
    return {'config': want, 'reset': reset}


def box_isolation(config):
    """Enforce the managed ceiling without granting extra application tools."""
    result = copy.deepcopy(config)
    denied = ['local_browser']
    agents = result.setdefault('agents', {})
    defaults = agents.setdefault('defaults', {})
    entries = agents.get('entries', {})
    if not isinstance(entries, dict) or agents.get('list'):
        raise ValueError('unreviewed agent configuration')
    for agent in [defaults, *entries.values()]:
        sandbox = agent.setdefault('sandbox', {})
        sandbox.update(mode='all', backend='docker', scope='session',
                       sessionToolsVisibility='spawned', workspaceAccess='none')
        docker = sandbox.setdefault('docker', {})
        docker.update(user='1000:1000', binds=[], readOnlyRoot=True,
                      capDrop=['ALL'])
        if docker.get('network') not in (None, 'none', 'arc-sandbox-web'):
            raise ValueError('unexpected sandbox network')
        browser = sandbox.setdefault('browser', {})
        browser.update(allowHostControl=False, binds=[])
        if browser.get('network') not in (None, 'openclaw-sandbox-browser'):
            raise ValueError('unexpected browser network')
    for scope in [result, *entries.values()]:
        tools = scope.setdefault('tools', {})
        tools.setdefault('exec', {})['host'] = 'sandbox'
        tools.setdefault('elevated', {})['enabled'] = False
        tools['deny'] = list(dict.fromkeys(tools.get('deny', []) + denied))
    for role in result['gateway']['roles']['definitions'].values():
        role['sandbox'] = 'required'
    host = result.setdefault('desktop', {}).setdefault('host', {})
    if host.get('enabled') and (host.get('managed') or not host.get('port') or not host.get('passwordFile')):
        raise ValueError('expected a loopback TigerVNC attachment')
    for name in ('DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY'):
        result.get('env', {}).get('vars', {}).pop(name, None)
    return result


class FilterModule:
    def filters(self):
        return {'box_settings_merge': box_settings_merge, 'box_browser_defaults': box_browser_defaults,
                'box_isolation': box_isolation}
