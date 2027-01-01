"""Offline tests for the app note builder."""

import json
import plistlib
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import build  # noqa: E402  (needs the path above)


def app(name="Parsec", bundle_id="com.parsec.app", category_type=None, file_name=None):
    return {
        "path": Path(f"/Applications/{file_name or name + '.app'}"),
        "file_name": file_name or f"{name}.app",
        "bundle_id": bundle_id,
        "name": name,
        "category_type": category_type,
    }


class BuildTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def run_build(self, apps, curated=None, **kwargs):
        return build.build(apps, curated or {}, self.out, **kwargs)

    def note(self, bundle_id="com.parsec.app"):
        return (self.out / f"{bundle_id}.md").read_text()

    def test_note_format_matches_contract(self):
        curated = {"com.parsec.app": {"description": "Remote desktop.", "phrases": ["a", "b", "c", "d", "e"]}}
        self.run_build([app(category_type="public.app-category.utilities")], curated)
        self.assertEqual(
            self.note(),
            "# Parsec\nRemote desktop.\nCategory: Utilities\nSearch phrases: a; b; c; d; e\n",
        )

    def test_missing_values_drop_their_lines(self):
        self.run_build([app()])
        self.assertEqual(self.note(), "# Parsec\n")

    def test_no_phrases_drops_the_phrases_line(self):
        curated = {"com.parsec.app": {"description": "Remote desktop.", "phrases": ["a", "b", "c", "d", "e"]}}
        self.run_build([app()], curated, phrases=False)
        self.assertEqual(self.note(), "# Parsec\nRemote desktop.\n")

    def test_source_order(self):
        apps = [
            app(name="One", bundle_id="one"),
            app(name="Two", bundle_id="two"),
            app(name="Three", bundle_id="three"),
            app(name="Four", bundle_id="four"),
            app(name="Five", bundle_id="five"),
            app(name="Six", bundle_id="six"),
        ]
        store = {
            "one": {"description": "store one"},
            "two": {"description": "store two"},
        }
        result = self.run_build(
            apps,
            {"one": {"description": "curated one"}},
            appstore=store.get,
            cask_installed={"One.app": "installed one", "Two.app": "installed two", "Three.app": "installed three"},
            cask_by_app={"One.app": "cat one", "Four.app": "cat four"},
            cask_by_token={"one": "tok one", "five": "tok five", "six-app": "tok six"},
        )
        self.assertEqual(self.note("one").splitlines()[1], "curated one")
        self.assertEqual(self.note("two").splitlines()[1], "store two")
        self.assertEqual(self.note("three").splitlines()[1], "installed three")
        self.assertEqual(self.note("four").splitlines()[1], "cat four")
        self.assertEqual(self.note("five").splitlines()[1], "tok five")
        self.assertEqual(self.note("six").splitlines()[1], "tok six")
        self.assertEqual(
            result["counts"],
            {"curated": 1, "appstore": 1, "cask-installed": 1, "cask-catalogue": 1, "cask-token": 2, "none": 0},
        )
        self.assertEqual(result["missing"], [])

    def test_appstore_description_uses_first_non_empty_line_collapsed(self):
        store = {"com.parsec.app": {"description": "\n\n  Remote   desktop,\tdone well.  \n\nSecond paragraph.\n"}}
        self.run_build([app()], appstore=store.get)
        self.assertEqual(self.note().splitlines()[1], "Remote desktop, done well.")

    def test_no_description_is_reported_not_fatal(self):
        result = self.run_build([app()])
        self.assertEqual(result["counts"]["none"], 1)
        self.assertEqual(result["missing"], ["Parsec (com.parsec.app)"])
        self.assertTrue((self.out / "com.parsec.app.md").exists())

    def test_apps_without_curated_phrases_are_listed(self):
        curated = {"with": {"phrases": ["a", "b", "c", "d", "e"]}, "without": {"description": "D."}}
        result = self.run_build([app(name="With", bundle_id="with"), app(name="Without", bundle_id="without")], curated)
        self.assertEqual(result["no_phrases"], ["Without (without)"])

    def test_category_fallback_chain(self):
        store = {"a": {"primaryGenreName": "Productivity"}, "b": {"primaryGenreName": "Games"}}
        mdls = {Path("/Applications/B.app"): "Graphics & Design", Path("/Applications/C.app"): "Ignored"}
        apps = [
            app(name="A", bundle_id="a"),
            app(name="B", bundle_id="b"),
            app(name="C", bundle_id="c", category_type="public.app-category.developer-tools"),
        ]
        self.run_build(apps, appstore=store.get, mdls=mdls.get)
        self.assertEqual(self.note("a").splitlines()[-1], "Category: Productivity")
        self.assertEqual(self.note("b").splitlines()[-1], "Category: Graphics & Design")
        self.assertEqual(self.note("c").splitlines()[-1], "Category: Developer Tools")

    def test_exclude_skips_the_app_and_removes_its_note(self):
        stale = self.out / "com.parsec.app.md"
        stale.write_text("# Parsec\n")
        result = self.run_build([app()], {"com.parsec.app": {"exclude": True}})
        self.assertFalse(stale.exists())
        self.assertEqual(result["notes"], 0)
        self.assertEqual(sum(result["counts"].values()), 0)

    def test_stale_notes_are_removed(self):
        (self.out / "com.old.app.md").write_text("# Old\n")
        (self.out / "keep.txt").write_text("not a note")
        result = self.run_build([app()])
        self.assertFalse((self.out / "com.old.app.md").exists())
        self.assertTrue((self.out / "keep.txt").exists())
        self.assertEqual(result["removed"], 1)

    def test_unchanged_notes_are_not_rewritten(self):
        self.run_build([app()])
        note = self.out / "com.parsec.app.md"
        before = note.stat().st_mtime_ns
        result = self.run_build([app()])
        self.assertEqual(result["written"], 0)
        self.assertEqual(note.stat().st_mtime_ns, before)

    def test_changed_note_is_rewritten(self):
        self.run_build([app()])
        result = self.run_build([app()], {"com.parsec.app": {"description": "New."}})
        self.assertEqual(result["written"], 1)
        self.assertEqual(self.note(), "# Parsec\nNew.\n")


class ShortcutTest(unittest.TestCase):
    TEA = "3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.out = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def test_parse_keeps_dots_question_marks_and_curly_quotes_in_names(self):
        text = (
            "Let RoboVac return to dock. (4C673121-4D82-4DF2-8F51-9EFCE3B20631)\n"
            "What\u2019s a shortcut? (2B3C339F-62E6-4923-9201-C5EB6EBF799C)\n"
            "Tea (Green) Timer (3193AFB1-19C7-4D63-ACE5-7DFD87B8E14C)\n"
            "No identifier here\n"
        )
        self.assertEqual(
            build.parse_shortcuts(text),
            [
                {"name": "Let RoboVac return to dock.", "id": "4C673121-4D82-4DF2-8F51-9EFCE3B20631"},
                {"name": "What\u2019s a shortcut?", "id": "2B3C339F-62E6-4923-9201-C5EB6EBF799C"},
                {"name": "Tea (Green) Timer", "id": self.TEA},
            ],
        )

    def test_note_is_named_by_id_and_has_no_category(self):
        curated = {"Tea Timer": {"description": "Times a cup of tea.", "phrases": ["a", "b", "c", "d", "e"]}}
        result = build.build_shortcuts([{"name": "Tea Timer", "id": self.TEA}], curated, self.out)
        self.assertEqual(
            (self.out / f"{self.TEA}.md").read_text(),
            "# Tea Timer\nTimes a cup of tea.\nSearch phrases: a; b; c; d; e\n",
        )
        self.assertEqual((result["missing"], result["no_phrases"]), ([], []))

    def test_failed_or_empty_list_deletes_no_notes(self):
        kept = self.out / f"{self.TEA}.md"
        kept.write_text("# Tea Timer\n")
        for listed in (None, []):
            self.assertIsNone(build.build_shortcuts(listed, {}, self.out))
            self.assertTrue(kept.exists())

    def test_stale_and_excluded_notes_go_and_gaps_are_listed(self):
        (self.out / "OLD.md").write_text("# Old\n")
        (self.out / "SAMPLE.md").write_text("# Sample\n")
        listed = [{"name": "Tea Timer", "id": self.TEA}, {"name": "Sample", "id": "SAMPLE"}]
        result = build.build_shortcuts(listed, {"Sample": {"exclude": True}}, self.out)
        self.assertEqual(sorted(p.name for p in self.out.glob("*.md")), [f"{self.TEA}.md"])
        self.assertEqual(result["removed"], 2)
        self.assertEqual((result["missing"], result["no_phrases"]), (["Tea Timer"], ["Tea Timer"]))


class PlistTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def fake_app(self, name, info):
        bundle = self.root / name
        (bundle / "Contents").mkdir(parents=True)
        with open(bundle / "Contents" / "Info.plist", "wb") as handle:
            plistlib.dump(info, handle)
        return bundle

    def test_display_name_wins_then_bundle_name_then_stem(self):
        full = self.fake_app(
            "Thing.app",
            {
                "CFBundleIdentifier": "com.x.thing",
                "CFBundleDisplayName": "Thing Pro",
                "CFBundleName": "Thing",
                "LSApplicationCategoryType": "public.app-category.developer-tools",
            },
        )
        named = self.fake_app("Other.app", {"CFBundleIdentifier": "com.x.other", "CFBundleName": "Other Name"})
        bare = self.fake_app("Bare.app", {"CFBundleIdentifier": "com.x.bare"})
        self.assertEqual(build.read_app(full)["name"], "Thing Pro")
        self.assertEqual(build.read_app(full)["category_type"], "public.app-category.developer-tools")
        self.assertEqual(build.read_app(named)["name"], "Other Name")
        self.assertEqual(build.read_app(bare)["name"], "Bare")

    def test_app_without_bundle_identifier_has_none(self):
        bundle = self.fake_app("Helper.app", {"CFBundleName": "Helper"})
        self.assertIsNone(build.read_app(bundle)["bundle_id"])

    def test_unreadable_plist_is_survivable(self):
        bundle = self.root / "Broken.app"
        (bundle / "Contents").mkdir(parents=True)
        (bundle / "Contents" / "Info.plist").write_bytes(b"not a plist")
        info = build.read_app(bundle)
        self.assertIsNone(info["bundle_id"])
        self.assertEqual(info["name"], "Broken")


class PaneTest(unittest.TestCase):
    POINT = {"EXAppExtensionAttributes": {"EXExtensionPointIdentifier": "com.apple.Settings.extension.ui"}}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def fake_appex(self, name, info, english=None):
        contents = self.root / name / "Contents"
        (contents / "Resources").mkdir(parents=True)
        with open(contents / "Info.plist", "wb") as handle:
            plistlib.dump(info, handle)
        if english is not None:
            with open(contents / "Resources" / "InfoPlist.loctable", "wb") as handle:
                plistlib.dump({"en": english, "fr": {"CFBundleDisplayName": "Souris"}}, handle)
        return self.root / name

    def test_english_table_name_wins_then_display_name_then_bundle_name(self):
        mouse = self.fake_appex(
            "MouseExtension.appex",
            {**self.POINT, "CFBundleIdentifier": "com.apple.Mouse-Settings.extension", "CFBundleName": "MouseExtension"},
            english={"CFBundleDisplayName": "Mouse"},
        )
        legacy = self.fake_appex(
            "Old.appex",
            {
                "NSExtension": {"NSExtensionPointIdentifier": "com.apple.Settings.extension.ui"},
                "CFBundleIdentifier": "com.apple.old",
                "CFBundleDisplayName": "Old Pane",
                "CFBundleName": "OldExtension",
            },
        )
        self.assertEqual(
            build.read_pane(mouse), {"id": "com.apple.Mouse-Settings.extension", "key": "com.apple.Mouse-Settings.extension", "name": "Mouse"}
        )
        self.assertEqual(build.read_pane(legacy)["name"], "Old Pane")

    def test_only_settings_panes_are_found_and_bad_xml_is_skipped(self):
        self.fake_appex("Sound.appex", {**self.POINT, "CFBundleIdentifier": "com.apple.Sound-Settings.extension"})
        self.fake_appex(
            "Wallpaper.appex",
            {"EXAppExtensionAttributes": {"EXExtensionPointIdentifier": "com.apple.wallpaper"}, "CFBundleIdentifier": "w"},
        )
        broken = self.root / "Broken.appex" / "Contents"
        broken.mkdir(parents=True)
        (broken / "Info.plist").write_bytes(b'<?xml version="1.0"?><plist><dict><key>a</key><string>a & b</string></dict></plist>')
        self.assertEqual([p["id"] for p in build.discover_panes(self.root)], ["com.apple.Sound-Settings.extension"])

    def test_curated_name_replaces_the_scanned_one_and_an_empty_scan_keeps_notes(self):
        out = self.root / "settings"
        pane = {"id": "com.apple.HeadphoneSettings", "key": "com.apple.HeadphoneSettings", "name": "HeadphoneSettingsExtension"}
        curated = {"com.apple.HeadphoneSettings": {"name": "Headphones", "description": "AirPods and other headphones."}}
        build.build_items([pane], curated, out)
        note = out / "com.apple.HeadphoneSettings.md"
        self.assertEqual(note.read_text(), "# Headphones\nAirPods and other headphones.\n")
        self.assertIsNone(build.build_items(build.discover_panes(self.root / "missing"), curated, out))
        self.assertTrue(note.exists())


class CommandTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.addCleanup(self.tmp.cleanup)

    def manifest(self, folder, manifest):
        (self.root / folder).mkdir()
        (self.root / folder / "package.json").write_text(json.dumps(manifest))

    def test_each_extension_command_but_this_one_with_both_descriptions(self):
        self.manifest(
            "brave-fuzzy",
            {
                "name": "brave-fuzzy",
                "description": "Unified search for Brave Browser tabs.",
                "commands": [{"name": "brave-search", "title": "Brave Fuzzy", "description": "Search tabs and history"}],
            },
        )
        self.manifest("tinycast-semantic", {"name": "tinycast-semantic", "commands": [{"name": "semantic-search"}]})
        self.manifest("plain", {"name": "plain", "commands": [{"name": "go"}, {"title": "No name"}]})
        (self.root / "broken").mkdir()
        (self.root / "broken" / "package.json").write_text("{")
        self.assertEqual(
            build.extension_commands(self.root),
            [
                {
                    "id": "extension.brave-fuzzy.brave-search",
                    "key": "extension.brave-fuzzy.brave-search",
                    "name": "Brave Fuzzy",
                    "description": "Search tabs and history. Unified search for Brave Browser tabs.",
                },
                {"id": "extension.plain.go", "key": "extension.plain.go", "name": "go", "description": None},
            ],
        )

    def test_missing_extensions_folder_is_none(self):
        self.assertIsNone(build.extension_commands(self.root / "missing"))

    def test_command_notes_go_when_tinycast_is_uninstalled_but_its_folder_stays(self):
        app, out = self.root / "Tinycast.app", self.root / "commands"
        self.manifest("plain", {"name": "plain", "commands": [{"name": "go"}]})
        curated = {"command.about": {"name": "About"}}
        app.mkdir()
        build.build_commands(app, self.root, curated, out)
        self.assertEqual({p.name for p in out.iterdir()}, {"extension.plain.go.md", "command.about.md"})
        # An unreadable extensions folder keeps the notes; only a missing app removes them.
        self.assertIsNone(build.build_commands(app, self.root / "missing", curated, out))
        self.assertEqual(len(list(out.iterdir())), 2)
        app.rmdir()
        self.assertEqual(build.build_commands(app, self.root, curated, out)["removed"], 2)
        self.assertEqual(list(out.iterdir()), [])

    def test_tinycast_commands_come_from_curated_command_entries_only(self):
        curated = {
            "command.clipboard-history": {"name": "Clipboard History", "description": "Copied items."},
            "extension.brave-fuzzy.brave-search": {"phrases": ["a"]},
        }
        items = build.tinycast_commands(curated)
        self.assertEqual(items, [{"id": "command.clipboard-history", "key": "command.clipboard-history", "name": "Clipboard History"}])
        build.build_items(items, curated, self.root / "commands")
        self.assertEqual((self.root / "commands" / "command.clipboard-history.md").read_text(), "# Clipboard History\nCopied items.\n")


class SwitchbladeTest(unittest.TestCase):
    def test_commands_its_links_refuse_are_left_out(self):
        text = json.dumps(
            {
                "ok": True,
                "data": {
                    "views": [{"id": "emoji"}],
                    "commands": [
                        {"id": "lock_screen", "slug": "cmd:lock_screen", "title": "Lock Screen", "policy": "stage"},
                        {"id": "quit-all-apps", "slug": "cmd:quit-all-apps", "title": "Quit All Apps", "policy": "deny"},
                    ],
                },
            }
        )
        self.assertEqual(build.parse_switchblade(text), [{"id": "lock_screen", "key": "lock_screen", "name": "Lock Screen"}])


class CaskTest(unittest.TestCase):
    def test_index_casks_maps_app_names_and_tokens(self):
        casks = [
            {"token": "parsec", "desc": "Remote desktop", "artifacts": [{"app": ["Parsec.app"]}, {"zap": []}]},
            {"token": "nodesc", "artifacts": [{"app": ["Nope.app"]}]},
        ]
        by_app, by_token = build.index_casks(casks)
        self.assertEqual(by_app, {"Parsec.app": "Remote desktop"})
        self.assertEqual(by_token, {"parsec": "Remote desktop"})

    def test_token_candidates(self):
        self.assertEqual(build.token_candidates("Visual Studio Code.app"), ("visual-studio-code", "visual-studio-code-app"))


class CuratedTest(unittest.TestCase):
    def test_missing_file_is_empty_and_bad_toml_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(build.load_curated(root / "absent.toml"), {})
            bad = root / "bad.toml"
            bad.write_text("[apps\n")
            with self.assertRaises(Exception):
                build.load_curated(bad)

    def test_unsure_is_ignored_for_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            build.build([app()], {"com.parsec.app": {"description": "D.", "unsure": True}}, out)
            self.assertEqual((out / "com.parsec.app.md").read_text(), "# Parsec\nD.\n")


if __name__ == "__main__":
    unittest.main()
