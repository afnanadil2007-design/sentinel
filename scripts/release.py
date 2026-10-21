#!/usr/bin/env python3
"""Audit local Git history, then optionally export and verify exactly the tracked HEAD tree."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
PUBLIC_FIXTURE_KEY = 'test/fixtures/tls/leaf.key'
RULES = {
    'private-key': re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----'),
    'github-token': re.compile(rb'\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b'),
    'aws-access-key': re.compile(rb'\b(?:AKIA|ASIA)[A-Z0-9]{16}\b'),
    'literal-credential': re.compile(rb'''(?i)(?:api[_-]?key|password|signing[_-]?key)\s*[:=]\s*["'][A-Za-z0-9/+_=.-]{24,}["']'''),
}


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT)


def tree(revision):
    entries = {}
    for item in git('ls-tree', '-rz', revision).split(b'\0'):
        if not item:
            continue
        metadata, path = item.split(b'\t', 1)
        mode, kind, oid = metadata.decode().split()
        entries[path.decode()] = (mode, kind, oid)
    return entries


def forbidden(path):
    parts = PurePosixPath(path).parts
    name = parts[-1]
    return (any(part in {'.git', 'node_modules', 'build', 'data', 'releases', '.release-work'} for part in parts)
            or name.startswith('.env') or re.search(r'\.(?:db|sqlite)(?:$|[.-])', name)
            or name.endswith(('.zip', '.pem', '.p12', '.pfx'))
            or (name.endswith('.key') and path != PUBLIC_FIXTURE_KEY))


def audit():
    revisions = git('rev-list', '--all').decode().splitlines()
    findings, seen, fixture_keys = [], set(), set()
    for revision in revisions:
        for path, (mode, kind, oid) in tree(revision).items():
            if forbidden(path):
                findings.append({'revision': revision, 'path': path, 'rule': 'forbidden-tracked-path'})
            if kind != 'blob' or mode not in {'100644', '100755'}:
                findings.append({'revision': revision, 'path': path, 'rule': 'unsupported-tree-entry'})
                continue
            if (oid, path) in seen:
                continue
            seen.add((oid, path))
            content = git('cat-file', 'blob', oid)
            for rule, pattern in RULES.items():
                if not pattern.search(content):
                    continue
                if rule == 'private-key' and path == PUBLIC_FIXTURE_KEY:
                    fixture_keys.add(path)
                else:
                    findings.append({'revision': revision, 'path': path, 'rule': rule})
    if PUBLIC_FIXTURE_KEY in fixture_keys:
        fixture_readme = git('show', 'HEAD:test/fixtures/tls/README.md').lower()
        if b'public' not in fixture_readme or b'key' not in fixture_readme:
            findings.append({'path': PUBLIC_FIXTURE_KEY, 'rule': 'undocumented-fixture-key'})
    return {
        'revision': git('rev-parse', 'HEAD').decode().strip(),
        'commitsScanned': len(revisions), 'uniquePathBlobsScanned': len(seen),
        'method': 'Local reachable Git history and tracked HEAD; path rules and credential patterns. No ignored databases or environment files read. Pattern scan is not proof that every possible secret is absent.',
        'documentedPublicFixtureKeys': sorted(fixture_keys), 'findings': findings,
    }


def archive(report):
    if git('status', '--porcelain').strip():
        raise SystemExit('Commit reviewed changes before creating the shareable archive.')
    revision = report['revision']
    output = ROOT / 'releases' / f'sentinel-{revision[:12]}.zip'
    output.parent.mkdir(exist_ok=True)
    if output.exists():
        raise SystemExit('Archive already exists; refusing to overwrite it.')
    subprocess.run(['git', 'archive', '--format=zip', f'--output={output}', revision], cwd=ROOT, check=True)
    expected = tree(revision)
    with zipfile.ZipFile(output) as bundle:
        files = [entry for entry in bundle.infolist() if not entry.is_dir()]
        if {entry.filename for entry in files} != set(expected):
            raise SystemExit('Archive manifest differs from tracked HEAD.')
        for entry in files:
            if forbidden(entry.filename):
                raise SystemExit(f'Forbidden archive path: {entry.filename}')
            if bundle.read(entry) != git('cat-file', 'blob', expected[entry.filename][2]):
                raise SystemExit(f'Archive content differs: {entry.filename}')
    report['archive'] = {
        'path': str(output.relative_to(ROOT)), 'files': len(expected),
        'bytes': output.stat().st_size, 'sha256': hashlib.sha256(output.read_bytes()).hexdigest(),
        'verification': 'Every file name and byte compared to tracked HEAD; forbidden paths checked; no .git, dependencies, build output, databases or local signing material exported.',
    }
    output.with_suffix('.manifest.json').write_text(json.dumps(report, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', action='store_true')
    args = parser.parse_args()
    report = audit()
    if report['findings']:
        print(json.dumps(report, indent=2))
        raise SystemExit(1)
    if args.archive:
        archive(report)
    print(json.dumps(report, indent=2))
