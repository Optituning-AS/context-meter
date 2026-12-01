"""Writes hooks/icons.ts from the Hugeicons free set.

Usage: python3 tools/gen-icons.py <path to @hugeicons/core-free-icons>/dist/esm

Get the package with `npm pack @hugeicons/core-free-icons` and unpack it. Its icon
files are read as text, never run: each is a list of SVG elements and their attributes.
"""
import json
import os
import re
import sys

# The band's name for each icon, and the Hugeicons icon it is.
ICONS = {
    'local': 'LaptopIcon',
    'remote': 'ServerStack01Icon',
    'cloud': 'CloudIcon',
    'repo': 'FolderGitIcon',
    'folder': 'Folder01Icon',
    'branch': 'GitBranchIcon',
    'worktree': 'GitForkIcon',
    'detached': 'GitCommitIcon',
    'server': 'BrowserIcon',
    'open': 'ArrowDown01Icon',
    'shut': 'ArrowUp01Icon',
}


def kebab(key):
    return re.sub(r'([A-Z])', lambda m: '-' + m.group(1).lower(), key)


def svg(folder, name):
    text = open(os.path.join(folder, name + '.js')).read()
    parts = []
    for tag, attrs in re.findall(r'\["(\w+)",\s*\{([^}]*)\}\]', text):
        pairs = re.findall(r'(\w+):\s*"([^"]*)"', attrs)
        drawn = ' '.join(f'{kebab(k)}="{"COLOR" if v == "currentColor" else v}"' for k, v in pairs if k != 'key')
        parts.append(f'<{tag} {drawn}/>')
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none">{"".join(parts)}</svg>'


def main():
    folder = sys.argv[1]
    here = os.path.dirname(os.path.abspath(__file__))
    lines = [
        '// Icons from the Hugeicons free set (https://hugeicons.com), MIT License, Copyright (c) 2025 Hugeicons.',
        '// The full license is in THIRD_PARTY_NOTICES.md. Written by tools/gen-icons.py from',
        '// @hugeicons/core-free-icons; each is the stroke icon on a 24-unit grid, its colour left as COLOR.',
        '',
        'const ICONS = {',
    ]
    for key, name in ICONS.items():
        lines.append(f'  {key}: {json.dumps(svg(folder, name))},')
    lines += [
        '} as const',
        '',
        'export type IconName = keyof typeof ICONS',
        '',
        '// An icon as an SVG document in one colour.',
        "export const icon = (name: IconName, color: string): string => (ICONS[name] as string).split('COLOR').join(color)",
        '',
    ]
    with open(os.path.join(here, '..', 'hooks', 'icons.ts'), 'w') as out:
        out.write('\n'.join(lines))
    print(f'{len(ICONS)} icons written')


main()
