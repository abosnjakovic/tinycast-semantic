"""Offline tests for the release version bump."""

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from next_version import next_version  # noqa: E402  (needs the path above)


class NextVersionTest(unittest.TestCase):
    # The commit types pick the bump, so a feature must never ship as a patch.
    def test_auto_reads_commit_types(self):
        self.assertEqual(next_version("v1.2.3", ["fix: a", "docs: b"]), "v1.2.4")
        self.assertEqual(next_version("v1.2.3", ["fix: a", "feat(apps): b"]), "v1.3.0")
        self.assertEqual(next_version("v1.2.3", ["feature: not a feat"]), "v1.2.4")
        self.assertEqual(next_version("v1.2.3", ["feat(extension)!: new request shape"]), "v2.0.0")
        self.assertEqual(next_version("v1.2.3", ["fix: a\n\nBREAKING CHANGE: new request shape"]), "v2.0.0")

    def test_first_release_starts_from_zero(self):
        self.assertEqual(next_version(None, ["feat: first"]), "v0.1.0")

    # Numbers, not strings: v0.9.x goes to v0.10.0.
    def test_minor_past_nine(self):
        self.assertEqual(next_version("v0.9.4", ["feat: x"]), "v0.10.0")

    def test_explicit_bump_overrides_commit_types(self):
        self.assertEqual(next_version("v1.2.3", ["feat: x"], "patch"), "v1.2.4")
        self.assertEqual(next_version("v1.2.3", ["fix: x"], "major"), "v2.0.0")

    # A release with no new commits would tag the same code twice.
    def test_nothing_to_release(self):
        with self.assertRaises(ValueError):
            next_version("v1.2.3", [])


if __name__ == "__main__":
    unittest.main()
