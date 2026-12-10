"""Tests for the hub CLI (tools/hub/hub.py): python tests/test_hub_cli.py

Every test works in a temporary folder. The bucket is a dict: fetch,
remote_size and upload are replaced, and any real network call fails.
"""
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("hub_cli", ROOT / "tools" / "hub" / "hub.py")
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)

KEY = "TestKey0123456789abcd"
PREFIX = f"live/hub/{KEY}"


def sample_hub():
    """A made-up hub that mentions a file in every place a file can be mentioned."""
    return {
        "cohort": "Поток #0",
        "period": "1 — 25 января",
        "author": {"name": "Тестер", "avatar": "author.webp"},
        "links": {"library": "https://example.com/library"},
        "weeks": ["Первая"],
        "lessons": [
            {
                "n": 1, "week": 1, "date": "2030-01-01", "title": "Первый созвон",
                "points": ["Пункт один", "Пункт два"],
                "materials": [
                    {"type": "video", "title": "Запись", "url": "https://example.com/video"},
                    {"type": "text", "title": "Расшифровка", "file": "lesson-1-transcript.md"},
                    {"type": "clip", "title": "Выжимка", "file": "lesson-1-recap.mp4"},
                ],
                "extras": [{"kind": "Демо", "title": "Тренажёр", "url": "https://example.com/demo", "image": "extra.webp"}],
                "homework": {"text": "Сделай шаг", "submit": "https://example.com/chat"},
            },
            {"n": 2, "week": 1, "date": "2030-01-04", "title": "Второй созвон"},
        ],
        "useful": [{"kind": "Статья", "title": "Почитать", "url": "https://example.com/article", "image": "cover.webp"}],
    }


SAMPLE_FILES = ["author.webp", "lesson-1-transcript.md", "lesson-1-recap.mp4", "extra.webp", "cover.webp"]


class Bucket:
    """The bucket behind the site: keys like live/hub/<key>/hub.json → bytes."""

    def __init__(self):
        self.objects = {}
        self.uploads = []

    def key(self, url):
        assert url.startswith(hub.SITE + "/"), url
        return url[len(hub.SITE) + 1:]

    def fetch(self, url):
        return self.objects.get(self.key(url))

    def remote_size(self, url):
        data = self.fetch(url)
        return None if data is None else len(data)

    def upload(self, local, key, cache_control):
        self.uploads.append(key)
        self.objects[key] = Path(local).read_bytes()

    def put_hub(self, data, files=()):
        self.objects[f"{PREFIX}/hub.json"] = hub.dump(data).encode("utf-8")
        for name in files:
            self.objects[f"{PREFIX}/files/{name}"] = f"bucket {name}".encode("utf-8")

    def hub_json(self):
        return json.loads(self.objects[f"{PREFIX}/hub.json"])


def no_network(*args, **kwargs):
    raise AssertionError("tests must not touch the network or run yc")


class CliTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "live" / "hub"
        self.dir = self.root / KEY
        self.bucket = Bucket()
        for patch in (
            mock.patch.object(hub, "HUB_ROOT", self.root),
            mock.patch.object(hub, "fetch", self.bucket.fetch),
            mock.patch.object(hub, "remote_size", self.bucket.remote_size),
            mock.patch.object(hub, "upload", self.bucket.upload),
            mock.patch.object(hub.urllib.request, "urlopen", no_network),
            mock.patch.object(hub.subprocess, "run", no_network),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def write_local(self, data, files=()):
        (self.dir / "files").mkdir(parents=True, exist_ok=True)
        hub.save(self.dir, data)
        for name in files:
            (self.dir / "files" / name).write_bytes(f"local {name}".encode("utf-8"))

    def local_hub(self):
        return json.loads((self.dir / "hub.json").read_text(encoding="utf-8"))

    def cli(self, *argv):
        """Run the CLI as from the shell: (exit code or message, what it printed)."""
        buffer = io.BytesIO()
        out = io.TextIOWrapper(buffer, encoding="utf-8")
        code = 0
        with mock.patch.object(sys, "stdout", out):
            try:
                hub.main(["--key", KEY, *argv])
            except SystemExit as stop:
                code = stop.code
            out.flush()
            printed = buffer.getvalue().decode("utf-8")
        return code, printed


class HubFilesTest(unittest.TestCase):
    def test_every_place_a_file_can_be_mentioned(self):
        names = sorted(name for _, name in hub.hub_files(sample_hub()))
        self.assertEqual(names, sorted(SAMPLE_FILES))

    def test_places_are_named_for_messages(self):
        places = dict((name, where) for where, name in hub.hub_files(sample_hub()))
        self.assertEqual(places["author.webp"], "author.avatar")
        self.assertEqual(places["lesson-1-recap.mp4"], "урок 1.materials[2].file")
        self.assertEqual(places["extra.webp"], "урок 1.extras[0].image")
        self.assertEqual(places["cover.webp"], "useful[0].image")

    def test_broken_shapes_do_not_raise(self):
        for broken in ([], "x", {"lessons": "x"}, {"lessons": ["x", {"materials": "x"}]},
                       {"author": "x", "useful": [1, None]}, {"lessons": [{"extras": [1]}]}):
            self.assertIsInstance(hub.hub_files(broken), list)


class PullFilesTest(CliTest):
    def test_check_passes_after_pull_files_on_a_new_machine(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        code, printed = self.cli("pull", "--files")
        self.assertEqual(code, 0, printed)
        for name in SAMPLE_FILES:
            self.assertTrue((self.dir / "files" / name).is_file(), name)
        code, printed = self.cli("check")
        self.assertEqual(code, 0, printed)

    def test_pull_never_writes_outside_files(self):
        data = sample_hub()
        data["lessons"][0]["materials"][1]["file"] = "../escape.md"
        self.bucket.put_hub(data, SAMPLE_FILES)
        self.bucket.objects[f"{PREFIX}/files/../escape.md"] = b"x"
        code, printed = self.cli("pull", "--files")
        self.assertEqual(code, 0, printed)
        self.assertFalse((self.dir / "escape.md").exists())


class HubDiffTest(unittest.TestCase):
    def test_lesson_parts_only_in_the_bucket(self):
        remote, local = sample_hub(), sample_hub()
        remote["lessons"][1]["materials"] = [{"type": "video", "title": "Запись", "url": "https://example.com/v2"}]
        remote["lessons"][1]["homework"] = {"text": "Ещё шаг"}
        self.assertEqual(hub.hub_diff(remote, local), ["в бакете у урока 2 есть материалы и домашка, локально нет"])

    def test_lessons_on_one_side_changed_parts_and_the_rest(self):
        remote, local = sample_hub(), sample_hub()
        local["lessons"].append({"n": 3, "date": "2030-01-08", "title": "Третий"})
        local["lessons"][0]["homework"]["text"] = "Другой шаг"
        local["lessons"][0]["points"] = []
        local["useful"] = []
        self.assertEqual(hub.hub_diff(remote, local), [
            "в бакете у урока 1 есть пункты, локально нет",
            "у урока 1 различаются: домашка",
            "локально есть урок 3, в бакете его нет",
            "вне уроков различаются: «Полезное»",
        ])


class PushGuardTest(CliTest):
    def pulled_then_bucket_moved_on(self):
        """This copy pulled; then another copy pushed lesson 2's materials and homework."""
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        code, printed = self.cli("pull", "--files")
        self.assertEqual(code, 0, printed)
        newer = sample_hub()
        newer["lessons"][1]["materials"] = [{"type": "video", "title": "Запись", "url": "https://example.com/v2"}]
        newer["lessons"][1]["homework"] = {"text": "Ещё шаг"}
        self.bucket.put_hub(newer)
        local = self.local_hub()
        local["lessons"][0]["title"] = "Первый созвон, поправленный"
        hub.save(self.dir, local)
        self.bucket.uploads.clear()
        return newer

    def synced(self):
        return (self.dir / ".synced").read_text(encoding="utf-8").strip()

    def bucket_digest(self):
        return hub.digest(self.bucket.objects[f"{PREFIX}/hub.json"])

    def test_refuses_when_the_bucket_is_newer(self):
        newer = self.pulled_then_bucket_moved_on()
        code, printed = self.cli("push")
        said = f"{printed}\n{code}"
        self.assertNotEqual(code, 0)
        self.assertIn("в бакете у урока 2 есть материалы и домашка, локально нет", said)
        self.assertIn("pull --force", said)
        self.assertIn("--overwrite", said)
        self.assertEqual(self.bucket.uploads, [])
        self.assertEqual(self.bucket.hub_json(), newer)

    def test_dry_run_shows_the_same_refusal(self):
        self.pulled_then_bucket_moved_on()
        code, printed = self.cli("push", "--dry-run")
        self.assertNotEqual(code, 0)
        self.assertIn("в бакете у урока 2 есть материалы и домашка, локально нет", f"{printed}\n{code}")
        self.assertEqual(self.bucket.uploads, [])

    def test_refuses_without_synced_when_the_bucket_differs(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        local = sample_hub()
        local["lessons"][1]["homework"] = {"text": "Сделай"}
        self.write_local(local, SAMPLE_FILES)
        code, printed = self.cli("push")
        said = f"{printed}\n{code}"
        self.assertNotEqual(code, 0)
        self.assertIn(".synced", said)
        self.assertIn("локально у урока 2 есть домашка, в бакете нет", said)
        self.assertNotIn(f"{PREFIX}/hub.json", self.bucket.uploads)

    def test_overwrite_replaces_the_bucket_copy(self):
        self.pulled_then_bucket_moved_on()
        code, printed = self.cli("push", "--overwrite")
        self.assertEqual(code, 0, printed)
        self.assertIn("в бакете у урока 2 есть материалы и домашка, локально нет", printed)
        self.assertEqual(self.bucket.hub_json()["lessons"][0]["title"], "Первый созвон, поправленный")
        self.assertEqual(self.synced(), self.bucket_digest())

    def test_first_push_into_an_empty_bucket(self):
        self.write_local(sample_hub(), SAMPLE_FILES)
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertIn(f"{PREFIX}/hub.json", self.bucket.uploads)
        self.assertEqual(self.synced(), self.bucket_digest())
        self.assertFalse(any(".synced" in key for key in self.bucket.objects))
        errors, warnings, _ = hub.check(self.local_hub(), self.dir)
        self.assertEqual((errors, warnings), ([], []))

    def test_ordinary_push_after_pull(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        self.assertEqual(self.synced(), self.bucket_digest())
        for text in ("Сделай", "Сделай ещё"):
            local = self.local_hub()
            local["lessons"][1]["homework"] = {"text": text}
            hub.save(self.dir, local)
            code, printed = self.cli("push")
            self.assertEqual(code, 0, printed)
            self.assertEqual(self.bucket.hub_json()["lessons"][1]["homework"], {"text": text})
            self.assertEqual(self.synced(), self.bucket_digest())

    def test_same_content_without_synced_is_fine(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.write_local(sample_hub())
        for name in SAMPLE_FILES:
            (self.dir / "files" / name).write_bytes(f"bucket {name}".encode("utf-8"))
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertIn("заливать нечего", printed)
        self.assertEqual(self.bucket.uploads, [])
        self.assertEqual(self.synced(), self.bucket_digest())


class CheckTest(CliTest):
    """check must catch the data the page breaks on, and say where."""

    def setUp(self):
        super().setUp()
        self.write_local(sample_hub(), SAMPLE_FILES)

    def check(self, change=None, today=date(2030, 1, 1)):
        data = sample_hub()
        if change:
            change(data)
        return hub.check(data, self.dir, today=today)

    def assert_error(self, change, *parts):
        errors, _, _ = self.check(change)
        self.assertTrue(any(all(part in line for part in parts) for line in errors), errors)

    def assert_warning(self, change, *parts, today=date(2030, 1, 1)):
        errors, warnings, _ = self.check(change, today)
        self.assertEqual(errors, [])
        self.assertTrue(any(all(part in line for part in parts) for line in warnings), warnings)

    def test_sample_is_clean(self):
        self.assertEqual(self.check()[:2], ([], []))

    def test_lesson_must_be_an_object(self):
        self.assert_error(lambda d: d["lessons"].append("Урок 3"), "lessons[2]", "объект")

    def test_points_must_be_a_list_of_texts(self):
        self.assert_error(lambda d: d["lessons"][0].update(points="Пункт один"), "урок 1.points", "список")
        self.assert_error(lambda d: d["lessons"][0].update(points=["Пункт", " "]), "урок 1.points")

    def test_homework_must_be_an_object(self):
        self.assert_error(lambda d: d["lessons"][0].update(homework="Сделай шаг"), "урок 1.homework", "объект")

    def test_date_pattern_and_real_day(self):
        self.assert_error(lambda d: d["lessons"][1].update(date="20300104"), "урок 2.date", "ГГГГ-ММ-ДД")
        self.assert_error(lambda d: d["lessons"][1].update(date="2030-02-30"), "урок 2.date", "такой даты нет")

    def test_clip_needs_an_mp4_file(self):
        def clip_by_link(data):
            data["lessons"][0]["materials"][2] = {"type": "clip", "title": "Выжимка", "url": "https://example.com/clip"}
        self.assert_error(clip_by_link, "урок 1.materials[2]", ".mp4")
        self.assert_error(lambda d: d["lessons"][0]["materials"][2].update(file="lesson-1-transcript.md"),
                          "урок 1.materials[2]", ".mp4")

    def test_file_extension_must_have_a_content_type(self):
        (self.dir / "files" / "author.gif").write_bytes(b"x")
        self.assert_error(lambda d: d["author"].update(avatar="author.gif"), "author.avatar", ".gif")

    def test_chapters_format(self):
        good = [{"t": "00:46:52", "title": "Git"}, {"t": "05:30", "title": "Начало"}]
        self.assertEqual(self.check(lambda d: d["lessons"][0].update(chapters=good))[0], [])
        self.assert_error(lambda d: d["lessons"][0].update(chapters="00:46:52 Git"), "урок 1.chapters", "список")
        self.assert_error(lambda d: d["lessons"][0].update(chapters=["Git"]), "урок 1.chapters[0]", "объект")
        for bad in ("46:52:1", "0:61:00", "4652", "", None):
            self.assert_error(lambda d: d["lessons"][0].update(chapters=[{"t": bad, "title": "Git"}]),
                              "урок 1.chapters[0].t", "ЧЧ:ММ:СС")
        self.assert_error(lambda d: d["lessons"][0].update(chapters=[{"t": "01:00", "title": " "}]),
                          "урок 1.chapters[0].title")

    def test_unknown_keys_are_reported_with_a_guess(self):
        self.assert_warning(lambda d: d.update(updatd="2030-01-01"), "hub.json", "updatd", "updated")
        self.assert_warning(lambda d: d["lessons"][1].update(matrials=[]), "урок 2", "matrials", "materials")
        self.assert_warning(lambda d: d["lessons"][0]["materials"][0].update(nte="x"), "урок 1.materials[0]", "nte")
        self.assert_warning(lambda d: d["lessons"][0]["homework"].update(sumbit="x"), "урок 1.homework", "sumbit")

    def test_known_new_keys_are_fine(self):
        def change(data):
            data["updated"] = "2030-01-02"
            data["lessons"][0]["chapters"] = [{"t": "00:00:00", "title": "Начало"}]
            data["lessons"][0]["homework"]["due"] = "до пятницы"
        self.assertEqual(self.check(change)[:2], ([], []))

    def test_past_lesson_under_a_lock(self):
        self.assert_warning(None, "урок 2 прошёл 4 января, а вкладка под замком", today=date(2030, 1, 5))
        self.assertEqual(self.check(today=date(2030, 1, 4))[1], [])
        self.assertEqual(self.check(lambda d: d["lessons"][1].update(extras=d["lessons"][0]["extras"]),
                                    today=date(2030, 1, 5))[1], [])

    def test_links_that_need_a_vpn(self):
        self.assert_warning(lambda d: d["lessons"][0]["extras"][0].update(url="https://claude.ai/public/artifacts/x"),
                            "урок 1.extras[0].url", "claude.ai", "VPN")
        self.assert_warning(lambda d: d["lessons"][0]["homework"].update(text="Открой [чат](https://www.chatgpt.com/g/x)"),
                            "урок 1.homework", "chatgpt.com", "VPN")
        self.assertEqual(self.check(lambda d: d["links"].update(other="https://notclaude.ai/x"))[1], [])

    def test_broken_shapes_give_messages_not_tracebacks(self):
        broken = [
            [],
            {"cohort": "x", "lessons": [None, 1, {"n": 1, "date": 5, "title": "x", "materials": "x", "extras": {"a": 1},
                                                  "homework": [], "points": 5, "chapters": {"t": 1}}]},
            {"cohort": "x", "lessons": [{"n": 1, "date": "2030-01-01", "title": "x", "materials": [1, None, {"type": "clip"}],
                                         "extras": [1], "homework": {"text": 5, "submit": 5}}],
             "useful": [1, {"image": 5}], "links": [], "author": "x"},
            {"cohort": "x", "lessons": [{"n": 1, "date": "2030-01-01", "title": "x"}], "useful": "x"},
        ]
        for data in broken:
            errors, _, _ = hub.check(data, self.dir, today=date(2030, 1, 1))
            self.assertTrue(errors, data)

    def test_cli_check_on_broken_data_and_broken_json(self):
        data = sample_hub()
        data["lessons"][0]["homework"] = "Сделай шаг"
        hub.save(self.dir, data)
        code, printed = self.cli("check")
        self.assertEqual(code, 1)
        self.assertIn("урок 1.homework", printed)
        (self.dir / "hub.json").write_text('{"cohort": "x",\n  "lessons": [}\n', encoding="utf-8")
        code, printed = self.cli("check")
        self.assertIsInstance(code, str)
        self.assertIn("строка 2", code)


if __name__ == "__main__":
    unittest.main()
