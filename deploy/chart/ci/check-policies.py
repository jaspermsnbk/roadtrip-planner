#!/usr/bin/env python3
"""Checks the rendered chart: the NetworkPolicies and the sign-in settings. Needs helm and PyYAML."""

import json
import pathlib
import subprocess

import yaml

CHART = pathlib.Path(__file__).resolve().parent.parent
FULL = ['-f', str(CHART / 'ci' / 'full-values.yaml')]
ON = ['--set', 'networkPolicy.enabled=true']
AUTH = [
    '--set', 'server.authHeaders.sub=Remote-Sub',
    '--set', 'server.authHeaders.name=Remote-Name',
    '--set', 'server.authHeaders.email=Remote-Email',
    '--set', 'web.config.signOutUrl=https://auth.example.com/logout',
]


def helm(*args):
    return subprocess.run(
        ['helm', 'template', 'r', str(CHART), *args], capture_output=True, text=True, timeout=60
    )


def render(*args):
    result = helm(*args)
    assert result.returncode == 0, result.stderr
    return [document for document in yaml.safe_load_all(result.stdout) if document]


def component(labels):
    return labels['app.kubernetes.io/component']


def policies(documents):
    """Component to the peers allowed to reach it: a component name, or the peer as written."""
    found = {}
    for policy in (d for d in documents if d['kind'] == 'NetworkPolicy'):
        spec = policy['spec']
        assert spec['policyTypes'] == ['Ingress'], spec
        [rule] = spec['ingress']
        assert set(rule) == {'from'} and rule['from'], rule
        target = component(spec['podSelector']['matchLabels'])
        assert target not in found
        found[target] = [
            component(peer['podSelector']['matchLabels'])
            if 'app.kubernetes.io/component' in peer.get('podSelector', {}).get('matchLabels', {})
            else peer
            for peer in rule['from']
        ]
        # Both selectors must pick pods that the chart really makes.
        labels = {
            component(d['spec']['selector']['matchLabels']): d['spec']['template']['metadata']['labels']
            for d in documents
            if d['kind'] == 'Deployment'
        }
        for selector in [spec['podSelector']] + [p.get('podSelector') for p in rule['from']]:
            match = (selector or {}).get('matchLabels', {})
            if 'app.kubernetes.io/component' in match:
                assert match.items() <= labels[component(match)].items(), match
    return found


def server_env(documents):
    [server] = [
        d for d in documents
        if d['kind'] == 'Deployment' and component(d['spec']['selector']['matchLabels']) == 'server'
    ]
    env = server['spec']['template']['spec']['containers'][0]['env']
    return {e['name']: e['value'] for e in env if e['name'].startswith('AUTH_')}


def web_config(documents):
    [config] = [d for d in documents if d['kind'] == 'ConfigMap']
    return json.loads(config['data']['config.json'])


TRAEFIK = {
    'namespaceSelector': {'matchLabels': {'kubernetes.io/metadata.name': 'kube-system'}},
    'podSelector': {'matchLabels': {'app.kubernetes.io/name': 'traefik'}},
}

# Off by default.
for args in ([], AUTH):
    assert policies(render(*args)) == {}
defaults = render()
assert server_env(defaults) == {}
assert 'signOutUrl' not in web_config(defaults)

# The default components, then every component.
for auth in ([], AUTH):
    backends = {'server': ['web'], 'valhalla': ['server'], 'photon': ['server']}
    assert policies(render(*ON, *auth)) == {'web': [TRAEFIK], **backends}
    assert policies(render(*FULL, *auth)) == {'web': [TRAEFIK], 'pmtiles': ['web'], **backends}

minimal = render('-f', str(CHART / 'ci' / 'minimal-values.yaml'), *ON)
assert policies(minimal) == {'web': [TRAEFIK]}

# webFrom replaces the default selector rather than adding to it.
own = {'ipBlock': {'cidr': '10.0.0.5/32'}}
assert policies(render(*ON, '--set-json', f'networkPolicy.webFrom=[{json.dumps(own)}]'))['web'] == [own]

documents = render(*AUTH)
assert server_env(documents) == {
    'AUTH_HEADER_SUB': 'Remote-Sub',
    'AUTH_HEADER_NAME': 'Remote-Name',
    'AUTH_HEADER_EMAIL': 'Remote-Email',
}
assert web_config(documents)['signOutUrl'] == 'https://auth.example.com/logout'
assert server_env(render('--set', 'server.authHeaders.sub=X-Id')) == {'AUTH_HEADER_SUB': 'X-Id'}

for args, message in (
    ([*ON, '--set-json', 'networkPolicy.webFrom=[]'], 'networkPolicy.webFrom'),
    (['--set', 'server.authHeaders.email=Remote-Email'], 'server.authHeaders.sub'),
):
    result = helm(*args)
    assert result.returncode != 0 and message in result.stderr, result.stderr

# Values without the new keys, as an upgrade with --reuse-values has them. Only install renders NOTES.
for missing in ('server.authHeaders=null', 'web.config.signOutUrl=null'):
    render('--set', missing)
    result = subprocess.run(
        ['helm', 'install', 'r', str(CHART), '--dry-run=client', '--set', missing],
        capture_output=True, text=True, timeout=60,
    )
    assert result.returncode == 0, result.stderr
result = helm(*ON, '--set', 'networkPolicy.webFrom=null')
assert result.returncode != 0 and 'networkPolicy.webFrom' in result.stderr, result.stderr

print('chart policies and sign-in settings: ok')
