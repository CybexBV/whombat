"""Public CI's unit test parts hold every project once (python3 -m unittest discover -s scripts/ci -p 'test_*.py')."""

import re
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[2] / '.github/workflows/public-ci.yml'


def parts(workflow):
    """[(projects, shard)] of the job `check-tests`. Read as text: the runner's Python has no YAML module for sure."""
    job = workflow.split('\n  check-tests:\n', 1)[1].split('\n    env:\n', 1)[0] + '\n'
    found = [(projects.split(), shard or '1/1')
             for projects, shard in re.findall(r"- { part: [^,]+, projects: '([^']+)'(?:, shard: (\d+/\d+))? }", job)]
    found += [(projects.split(), '1/1')
              for projects in re.findall(r'- part: [^\n]+\n +projects: >-\n((?: {14}\S.*\n)+)', job)]
    if len(found) != len(re.findall(r'\bpart: ', job)):
        raise ValueError('a part of check-tests is written in a way this test does not read')
    return ([part for part in found if not part[0][0].startswith('!')],
            [part[0] for part in found if part[0][0].startswith('!')])


class PublicCiParts(unittest.TestCase):
    def setUp(self):
        self.named, rest = parts(WORKFLOW.read_text())
        self.assertEqual(len(rest), 1, 'one part runs what the others leave out')
        self.rest = rest[0]

    def test_the_last_part_leaves_out_exactly_what_the_others_name(self):
        names = {name for projects, _ in self.named for name in projects}
        self.assertTrue(names)
        self.assertEqual({f'!{name}' for name in names}, set(self.rest))
        self.assertEqual(len(self.rest), len(set(self.rest)))

    def test_every_named_project_runs_once(self):
        shards = {}
        for projects, shard in self.named:
            for name in projects:
                shards.setdefault(name, []).append(shard)
        for name, got in shards.items():
            count = int(got[0].split('/')[1])
            self.assertEqual(sorted(got), [f'{i}/{count}' for i in range(1, count + 1)], name)

    def test_no_part_names_a_project_another_pattern_covers(self):
        names = sorted({name for projects, _ in self.named for name in projects})
        for name in names:
            for other in names:
                if name != other and other.endswith('*'):
                    self.assertFalse(name.startswith(other[:-1]), f'{other} also matches {name}')


if __name__ == '__main__':
    unittest.main()
