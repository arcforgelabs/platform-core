"""Select reviewed catalog releases without using customer or box identifiers."""
import re



def triple(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', value):
        raise ValueError('Expected a stable three-part plugin or Gateway version')
    return tuple(map(int, value.split('.')))


def targets(catalog, runtime):
    match = re.search(r'\b(\d{4}\.\d+\.\d+)(-[\w.-]+)?', runtime)
    if not match:
        raise ValueError('Cannot determine the running OpenClaw version')
    host = triple(match[1])
    prerelease = bool(match[2] and not match[2][1:].isdigit())
    result = {}
    for name, policy in catalog.items():
        eligible = [v for v, floor in policy['releases'].items()
                    if triple(floor) < host or (triple(floor) == host and not prerelease)]
        if eligible:
            result[name] = max(eligible, key=triple)
    return result


LOSSLESS_SURFACE = '2810596d702fd508142d494177e63e1bb820b8ffd46af4e06899d6fdfbbe6f41'


def managed_plan(catalog, runtime, inventory, inspections, upgrade):
    chosen = targets(catalog, runtime)
    plan = []
    for name, policy in catalog.items():
        package = policy['package']
        rows = [row for row in inventory if row.get('id') == name]
        if len(rows) > 1:
            raise ValueError(f'Duplicate managed plugin: {name}')
        target = chosen.get(name)
        legacy = False
        if rows:
            version = rows[0].get('version')
            current = triple(version)
            record = inspections.get(name) or {}
            legacy = (name == 'lossless-claw' and version == '1.2.0'
                      and record.get('source') == 'npm'
                      and record.get('resolvedName') == package)
            trusted = (record.get('source') == 'clawhub'
                       and record.get('clawhubPackage') == package
                       and record.get('clawhubUrl', '').rstrip('/') == 'https://clawhub.ai')
            if record.get('version') != version or not (legacy or trusted):
                raise ValueError(f'Unexpected managed plugin source or version: {name}')
            if not target or current >= triple(target):
                continue
        if not upgrade:
            continue
        if legacy:
            if record.get('acceptedSurfaceHash') != LOSSLESS_SURFACE:
                raise ValueError('Review existing Lossless capabilities before changing registries')
            target = '1.3.0'
            if target not in policy['releases']:
                raise ValueError('Missing reviewed Lossless migration release')
        if not target:
            if name != 'lossless-claw':
                continue
            raise ValueError('No compatible Lossless release. Update OpenClaw first.')
        plan.append({'id': name, 'version': target, 'replace': bool(rows), 'migration': legacy,
                     'spec': f'clawhub:{package}@{target}'})
    return plan


def plugin_debt(report):
    if not isinstance(report, dict) or 'update' not in report or report.get('runStatusPending'):
        raise ValueError('Could not verify the OpenClaw update history')
    if report.get('activeRun'):
        raise ValueError('Another OpenClaw update is active')
    return sorted({step['id'] for step in report.get('owedSteps', [])
                   if step['id'] in ('plugin-convergence', 'post-plugin-doctor')})


class FilterModule:
    def filters(self):
        return {'plugin_debt': plugin_debt, 'managed_plugin_targets': targets, 'managed_plugin_plan': managed_plan}
