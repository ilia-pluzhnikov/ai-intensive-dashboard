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
# hub.py берёт progress.py из своей папки: при запуске скриптом она в sys.path сама, а здесь — нет
sys.path.insert(0, str(ROOT / "tools" / "hub"))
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
        # Данные гонки, с которыми check сверяет название потока
        self.race = Path(temp.name) / "data" / "cohort-1.json"
        self.race.parent.mkdir(parents=True)
        self.race.write_text(json.dumps({"cohort": "Поток #0"}, ensure_ascii=False), encoding="utf-8")
        for patch in (
            mock.patch.object(hub, "HUB_ROOT", self.root),
            mock.patch.object(hub, "DATA", self.race),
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
        self.assertIn("pull --force --files", said)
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

    def test_push_says_what_changes_and_keeps_the_hub_it_replaces(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        before = self.bucket.objects[f"{PREFIX}/hub.json"]
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        local = self.local_hub()
        local["lessons"][0]["homework"]["text"] = "Другой шаг"
        hub.save(self.dir, local)
        kept = lambda: sorted((self.dir / "history").glob("*.json"))

        code, printed = self.cli("push", "--dry-run")
        self.assertEqual(code, 0, printed)
        self.assertIn("у урока 1 различаются: домашка", printed)
        self.assertEqual(kept(), [])

        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertIn("у урока 1 различаются: домашка", printed)
        self.assertEqual([copy.read_bytes() for copy in kept()], [before])
        self.assertIn(f"history/{kept()[0].name}", printed)
        # Копия остаётся на диске: в бакет не уходит и проверку не тревожит
        self.assertFalse(any("history" in key for key in self.bucket.objects))
        self.assertEqual(hub.check(self.local_hub(), self.dir)[:2], ([], []))

        # Вернуть прежнее — положить копию на место и залить
        (self.dir / "hub.json").write_bytes(kept()[0].read_bytes())
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.hub_json()["lessons"], sample_hub()["lessons"])

    def test_nothing_to_push_keeps_no_copy(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        self.assertEqual(self.cli("push")[0], 0)
        self.assertFalse((self.dir / "history").exists())

    def test_same_content_without_synced_is_fine(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.write_local(sample_hub())
        for name in SAMPLE_FILES:
            (self.dir / "files" / name).write_bytes(f"bucket {name}".encode("utf-8"))
        code, printed = self.cli("push", "--dry-run")
        self.assertEqual(code, 0, printed)
        self.assertFalse((self.dir / ".synced").exists())
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertIn("заливать нечего", printed)
        self.assertEqual(self.bucket.uploads, [])
        self.assertEqual(self.synced(), self.bucket_digest())

    def test_overwrite_without_synced_does_not_blame_another_copy(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        local = sample_hub()
        local["lessons"][1]["homework"] = {"text": "Сделай"}
        self.write_local(local, SAMPLE_FILES)
        code, printed = self.cli("push", "--overwrite")
        self.assertEqual(code, 0, printed)
        self.assertIn("локально у урока 2 есть домашка, в бакете нет", printed)
        self.assertIn("не сверялась", printed)
        self.assertNotIn("чуж", printed)

    def test_a_late_read_after_upload_is_not_taken_for_another_copy(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        old = self.bucket.objects[f"{PREFIX}/hub.json"]
        reads = []

        def late_once(url):
            # Проверочное чтение после заливки отдаёт ещё старый hub.json, дальше — новый
            reads.append(url)
            return old if len(reads) == 2 else self.bucket.fetch(url)

        local = self.local_hub()
        local["lessons"][1]["homework"] = {"text": "Сделай"}
        hub.save(self.dir, local)
        with mock.patch.object(hub, "fetch", late_once):
            code, _ = self.cli("push")
        self.assertIn("сайт отдаёт другой hub.json", code)
        local = self.local_hub()
        local["lessons"][1]["title"] = "Второй созвон, поправленный"
        hub.save(self.dir, local)
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.hub_json()["lessons"][1]["title"], "Второй созвон, поправленный")


class PushFilesGuardTest(CliTest):
    """A file another copy replaced in the bucket must not be rolled back by a stale copy."""

    RECAP = f"{PREFIX}/files/lesson-1-recap.mp4"

    def setUp(self):
        super().setUp()
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        # Другая копия перезалила выжимку: в hub.json поменялась только дата
        newer = sample_hub()
        newer["updated"] = "2030-01-02"
        self.bucket.put_hub(newer)
        self.bucket.objects[self.RECAP] = b"new recap from the other copy"
        # А эта копия поправила обложку и заливает её
        (self.dir / "files" / "cover.webp").write_bytes(b"fixed cover, other size")
        self.bucket.uploads.clear()

    def test_refuses_and_names_the_files(self):
        code, printed = self.cli("push")
        said = f"{printed}\n{code}"
        self.assertNotEqual(code, 0)
        self.assertIn("lesson-1-recap.mp4", said)
        self.assertIn("cover.webp", said)
        self.assertIn("pull --force --files", said)
        self.assertIn("--overwrite", said)
        self.assertEqual(self.bucket.uploads, [])
        self.assertEqual(self.bucket.objects[self.RECAP], b"new recap from the other copy")

    def test_the_hint_leads_to_a_push_that_keeps_the_new_file(self):
        self.cli("push")
        code, printed = self.cli("pull", "--force", "--files")
        self.assertEqual(code, 0, printed)
        (self.dir / "files" / "cover.webp").write_bytes(b"fixed cover, other size")
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.uploads, [f"{PREFIX}/files/cover.webp", f"{PREFIX}/hub.json"])
        self.assertEqual(self.bucket.objects[self.RECAP], b"new recap from the other copy")

    def test_overwrite_puts_the_local_files_up(self):
        code, printed = self.cli("push", "--overwrite")
        self.assertEqual(code, 0, printed)
        self.assertIn(self.RECAP, self.bucket.uploads)
        synced = (self.dir / ".synced").read_text(encoding="utf-8").strip()
        self.assertEqual(synced, hub.digest(self.bucket.objects[f"{PREFIX}/hub.json"]))


class PullTest(CliTest):
    def test_refused_pull_leaves_synced_alone_and_force_takes_the_bucket(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        local = sample_hub()
        local["lessons"][1]["title"] = "Моя правка"
        self.write_local(local, SAMPLE_FILES)
        code, _ = self.cli("pull")
        self.assertIn("pull --force", code)
        self.assertFalse((self.dir / ".synced").exists())
        self.assertEqual(self.local_hub(), local)
        code, printed = self.cli("pull", "--force")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.local_hub(), sample_hub())
        self.assertEqual((self.dir / ".synced").read_text(encoding="utf-8").strip(),
                         hub.digest(self.bucket.objects[f"{PREFIX}/hub.json"]))

    def test_a_missing_file_after_pull_force_comes_with_pull_files(self):
        """Another copy added a lesson with a file; this copy took hub.json alone and redid its edit."""
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        newer = sample_hub()
        newer["lessons"][1]["materials"] = [{"type": "pdf", "title": "Конспект", "file": "lesson-2-notes.pdf"}]
        self.bucket.put_hub(newer)
        self.bucket.objects[f"{PREFIX}/files/lesson-2-notes.pdf"] = b"%PDF notes"
        local = self.local_hub()
        local["lessons"][0]["title"] = "Моя правка"
        hub.save(self.dir, local)
        code, _ = self.cli("push")
        self.assertIn("pull --force --files", code)

        self.assertEqual(self.cli("pull", "--force")[0], 0)
        synced = (self.dir / ".synced").read_text(encoding="utf-8")
        local = self.local_hub()
        local["lessons"][0]["title"] = "Моя правка"
        hub.save(self.dir, local)
        (self.dir / "files" / "cover.webp").write_bytes(b"my own new cover")
        code, printed = self.cli("push")
        self.assertEqual(code, 1)
        self.assertIn("нет файла files/lesson-2-notes.pdf", printed)
        self.assertIn("pull --files", printed)

        code, printed = self.cli("pull", "--files")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.local_hub(), local)
        self.assertEqual((self.dir / "files" / "lesson-2-notes.pdf").read_bytes(), b"%PDF notes")
        self.assertEqual((self.dir / "files" / "cover.webp").read_bytes(), b"my own new cover")
        self.assertEqual((self.dir / ".synced").read_text(encoding="utf-8"), synced)
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.hub_json()["lessons"][0]["title"], "Моя правка")
        self.assertEqual(self.bucket.objects[f"{PREFIX}/files/cover.webp"], b"my own new cover")


class TwoMachinesTest(CliTest):
    """The hub is edited from two copies: a copy with no edits of its own takes the fresh hub without --force."""

    def setUp(self):
        super().setUp()
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        self.newer = sample_hub()
        self.newer["lessons"][1]["homework"] = {"text": "Правка с другой машины"}
        self.bucket.put_hub(self.newer, SAMPLE_FILES)

    def test_untouched_copy_is_refreshed(self):
        for command in (["pull"], ["pull", "--files"]):
            code, printed = self.cli(*command)
            self.assertEqual(code, 0, printed)
            self.assertEqual(self.local_hub(), self.newer)

    def test_own_edits_are_kept(self):
        mine = sample_hub()
        mine["lessons"][0]["homework"]["text"] = "Моя незалитая правка"
        hub.save(self.dir, mine)
        code, _ = self.cli("pull")
        self.assertIn("незалитые правки", str(code))
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        self.assertEqual(self.local_hub(), mine)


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

    def test_a_page_of_its_own_is_a_link_with_a_file(self):
        (self.dir / "files" / "map.html").write_bytes(b"<!DOCTYPE html>")
        page = {"type": "link", "title": "Карта", "file": "map.html"}
        self.assertEqual(self.check(lambda d: d["lessons"][0]["materials"].append(page))[0], [])
        # Без типа text/html браузер покажет код страницы или скачает её
        self.assertEqual(hub.CONTENT_TYPES[".html"], "text/html; charset=utf-8")

    def test_chapters_format(self):
        # Как timecodeSeconds в js/hub.js: часы из одной-двух цифр, две части — минуты и секунды
        good = [{"t": t, "title": "Глава"} for t in ("00:46:52", "1:05:10", "05:30", "5:30", "46:52")]
        self.assertEqual(self.check(lambda d: d["lessons"][0].update(chapters=good))[0], [])
        self.assert_error(lambda d: d["lessons"][0].update(chapters="00:46:52 Git"), "урок 1.chapters", "список")
        self.assert_error(lambda d: d["lessons"][0].update(chapters=["Git"]), "урок 1.chapters[0]", "объект")
        for bad in ("46:52:1", "0:61:00", "75:00", "001:00:00", "4652", "", None):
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
        self.assertEqual(self.check(lambda d: d["links"].update(chat="https://notclaude.ai/x"))[1], [])

    def test_cohort_must_match_the_race_data(self):
        # Как otherCohort в js/hub.js: с другим названием потока страница прячет гонку
        self.assert_warning(lambda d: d.update(cohort="Поток #N"), "cohort", "«Поток #N»", "«Поток #0»", "«В зачёт прогресса»")
        self.assertEqual(self.check(lambda d: d.update(cohort=" Поток #0 "))[1], [])
        self.race.unlink()
        self.assertEqual(self.check(lambda d: d.update(cohort="Поток #N"))[1], [])

    def test_unknown_keys_in_cards_author_and_links(self):
        def extra_typo(data):
            extra = data["lessons"][0]["extras"][0]
            extra["img"] = extra.pop("image")
        self.assert_warning(extra_typo, "урок 1.extras[0]", "«img»", "image")
        self.assert_warning(lambda d: d["useful"][0].update(nte="x"), "useful[0]", "«nte»", "note")
        self.assert_warning(lambda d: d["author"].update(avtar="x.webp"), "author", "«avtar»", "avatar")
        self.assert_warning(lambda d: d["links"].update(chats="https://example.com/chat"), "links", "«chats»", "chat")

    def test_weeks_must_be_a_list_of_names(self):
        self.assert_error(lambda d: d.update(weeks="Неделя первая"), "weeks", "список")
        self.assert_error(lambda d: d.update(weeks=["Первая", 2]), "weeks[1]")

    def test_pictures_must_be_pictures(self):
        self.assert_error(lambda d: d["useful"][0].update(image="lesson-1-transcript.md"), "useful[0].image", "картинк")
        self.assert_error(lambda d: d["author"].update(avatar="lesson-1-recap.mp4"), "author.avatar", "картинк")
        self.assert_error(lambda d: d["lessons"][0]["extras"][0].update(image="lesson-1-transcript.md"),
                          "урок 1.extras[0].image", "картинк")
        for name in ("cover.png", "cover.jpg"):
            (self.dir / "files" / name).write_bytes(b"x")
            self.assertEqual(self.check(lambda d: d["useful"][0].update(image=name))[0], [])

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


TRANSCRIPT = "\n".join([
    "\ufeff# Урок 1: выдуманный созвон",
    "",
    "**Дата:** 1 января 2030",
    "",
    "## Оглавление",
    "",
    "- **00:00:00** — Начало",
    "- **5:30** — Без часов, как на YouTube",
    "- **00:46:52** – Git и история",
    "- **01:02:52** - Push и pull",
    "- **01:05:10** − Минус вместо тире",
    "- 1:10:05 — Без звёздочек",
    "- **Приложение** — не глава, а ссылка на файл",
    "",
    "### Подраздел внутри оглавления",
    "- **01:30:00** — Ещё глава",
    "",
    "## Начало встречи",
    "",
    "- **02:00:00** — это уже текст, не оглавление",
    "",
])

TRANSCRIPT_CHAPTERS = [
    {"t": "00:00:00", "title": "Начало"},
    {"t": "5:30", "title": "Без часов, как на YouTube"},
    {"t": "00:46:52", "title": "Git и история"},
    {"t": "01:02:52", "title": "Push и pull"},
    {"t": "01:05:10", "title": "Минус вместо тире"},
    {"t": "01:10:05", "title": "Без звёздочек"},
    {"t": "01:30:00", "title": "Ещё глава"},
]


def toc(*lines):
    return "\n".join(["## Оглавление", "", *lines, ""])


class TocChaptersTest(unittest.TestCase):
    def test_reads_only_the_table_of_contents(self):
        self.assertEqual(hub.toc_chapters(TRANSCRIPT), TRANSCRIPT_CHAPTERS)

    def test_no_section_and_an_empty_section(self):
        self.assertIsNone(hub.toc_chapters("# Урок\n\n## Начало\n\n- **00:01:00** — тема\n"))
        self.assertEqual(hub.toc_chapters("## Оглавление\n\nскоро будет\n\n## Начало\n"), [])

    def test_two_parts_are_minutes_and_seconds_as_on_the_page(self):
        for written in ("46:52", "05:30", "5:30"):
            self.assertEqual(hub.toc_chapters(toc(f"- **{written}** — Тема")), [{"t": written, "title": "Тема"}])
        # Больше 59 минут без часов страница не прочтёт — это не глава
        self.assertEqual(hub.toc_chapters(toc("- **75:00** — Тема")), [])

    def test_markup_stays_out_of_the_title(self):
        for line in ("- **00:46:52 — Тема**", "- **00:46:52** — **Тема**", "- __00:46:52__ — __Тема__",
                     "- **00:46:52–00:50:00** — Тема", "- **00:46:52** -- Тема", "- `00:46:52` — Тема",
                     "1. **00:46:52** — Тема"):
            self.assertEqual(hub.toc_chapters(toc(line)), [{"t": "00:46:52", "title": "Тема"}], line)
        self.assertEqual(hub.toc_chapters(toc("- **00:46:52** — Работа с **Git**")),
                         [{"t": "00:46:52", "title": "Работа с Git"}])

    def test_lines_that_do_not_read_are_collected(self):
        skipped = []
        self.assertEqual(hub.toc_chapters(TRANSCRIPT, skipped), TRANSCRIPT_CHAPTERS)
        self.assertEqual(skipped, ["- **Приложение** — не глава, а ссылка на файл"])
        skipped = []
        hub.toc_chapters(toc("- **00:46:52**: Тема", "- 00:50:00 Тема", "### Часть", "- **00:55:00** — ****"), skipped)
        self.assertEqual(skipped, ["- **00:46:52**: Тема", "- 00:50:00 Тема", "- **00:55:00** — ****"])


class ChaptersCommandTest(CliTest):
    def setUp(self):
        super().setUp()
        self.write_local(sample_hub(), SAMPLE_FILES)
        (self.dir / "files" / "lesson-1-transcript.md").write_text(TRANSCRIPT, encoding="utf-8")

    def test_writes_and_clears_the_chapters(self):
        code, printed = self.cli("chapters", "1")
        self.assertEqual(code, 0, printed)
        self.assertIn("7", printed)
        written = self.local_hub()
        self.assertEqual(written["lessons"][0]["chapters"], TRANSCRIPT_CHAPTERS)
        del written["lessons"][0]["chapters"]
        self.assertEqual(written, sample_hub())
        self.assertEqual(hub.check(self.local_hub(), self.dir)[0], [])

        code, printed = self.cli("chapters", "1", "--clear")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.local_hub(), sample_hub())
        self.assertEqual((self.dir / "hub.json").read_text(encoding="utf-8"), hub.dump(sample_hub()))

    def test_clear_messages_when_there_is_nothing_to_read(self):
        code, _ = self.cli("chapters", "2")
        self.assertIn("расшифровки", code)
        (self.dir / "files" / "lesson-1-transcript.md").write_text("# Урок\n\nтекст\n", encoding="utf-8")
        code, _ = self.cli("chapters", "1")
        self.assertIn("## Оглавление", code)
        (self.dir / "files" / "lesson-1-transcript.md").unlink()
        code, _ = self.cli("chapters", "1")
        self.assertIn("pull --files", code)
        code, _ = self.cli("chapters", "9")
        self.assertIn("урока 9 нет", code)
        self.assertEqual(self.local_hub(), sample_hub())

    def test_says_how_many_lines_it_skipped(self):
        code, printed = self.cli("chapters", "1")
        self.assertEqual(code, 0, printed)
        self.assertIn("пропущено строк — 1", printed)
        self.assertIn("«- **Приложение** — не глава, а ссылка на файл»", printed)

    def test_finds_the_transcript_behind_the_notes(self):
        data = sample_hub()
        data["lessons"][0]["materials"].insert(1, {"type": "text", "title": "Конспект", "file": "lesson-1-notes.md"})
        hub.save(self.dir, data)
        (self.dir / "files" / "lesson-1-notes.md").write_text("# Конспект\n\nбез оглавления\n", encoding="utf-8")
        code, printed = self.cli("chapters", "1")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.local_hub()["lessons"][0]["chapters"], TRANSCRIPT_CHAPTERS)

    def test_odd_data_gives_messages_not_tracebacks(self):
        data = sample_hub()
        data["lessons"][1]["materials"] = None
        hub.save(self.dir, data)
        code, _ = self.cli("chapters", "2")
        self.assertIn("расшифровки", code)
        (self.dir / "files" / "lesson-1-transcript.md").write_bytes(toc("- **00:00:01** — Тема").encode("cp1251"))
        code, _ = self.cli("chapters", "1")
        self.assertIn("UTF-8", code)


class FailureTest(CliTest):
    """Plausible failures end with a short message, not a Python traceback."""

    def test_bucket_hub_json_that_is_not_json(self):
        self.bucket.objects[f"{PREFIX}/hub.json"] = b"<html>oops</html>"
        code, _ = self.cli("pull")
        self.assertIn("не читается как JSON", code)
        self.assertFalse((self.dir / "hub.json").exists())
        self.write_local(sample_hub(), SAMPLE_FILES)
        code, printed = self.cli("push")
        self.assertIn("не читается как JSON", f"{printed}\n{code}")
        self.assertNotIn("pull --force", f"{printed}\n{code}")
        self.assertEqual(self.bucket.uploads, [])
        code, printed = self.cli("push", "--overwrite")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.hub_json(), self.local_hub())

    def test_yc_failure_and_a_retry(self):
        self.bucket.put_hub(sample_hub(), SAMPLE_FILES)
        self.assertEqual(self.cli("pull", "--files")[0], 0)
        synced = (self.dir / ".synced").read_text(encoding="utf-8")
        local = self.local_hub()
        local["lessons"][1]["homework"] = {"text": "Новое"}
        hub.save(self.dir, local)

        def broken(local, key, cache_control):
            raise hub.subprocess.CalledProcessError(1, ["yc", "storage", "s3", "cp"])

        with mock.patch.object(hub, "upload", broken):
            code, _ = self.cli("push")
        self.assertIn("yc", str(code))
        self.assertIn("push", str(code))
        self.assertEqual((self.dir / ".synced").read_text(encoding="utf-8"), synced)
        code, printed = self.cli("push")
        self.assertEqual(code, 0, printed)
        self.assertEqual(self.bucket.hub_json()["lessons"][1]["homework"], {"text": "Новое"})

    def test_network_failure(self):
        def down(url):
            raise hub.urllib.error.URLError("timed out")

        def server_error(url):
            raise hub.urllib.error.HTTPError(url, 502, "Bad Gateway", {}, None)

        for fail, said in ((down, "сеть"), (server_error, "502")):
            with mock.patch.object(hub, "fetch", fail):
                code, _ = self.cli("pull")
            self.assertIn(said, str(code))

    def test_homework_show_prints_the_text_and_changes_nothing(self):
        data = sample_hub()
        data["lessons"][0]["homework"]["due"] = "до пятницы"
        self.write_local(data, SAMPLE_FILES)
        errors = io.StringIO()
        with mock.patch.object(sys, "stderr", errors):
            code, printed = self.cli("homework", "1", "--show")
        # В stdout только текст: его сохраняют в файл, правят и отдают обратно
        self.assertEqual((code, printed.splitlines()), (0, ["Сделай шаг"]))
        self.assertIn("до пятницы", errors.getvalue())
        self.assertIn("https://example.com/chat", errors.getvalue())
        self.assertEqual(self.local_hub(), data)
        code, _ = self.cli("homework", "2", "--show")
        self.assertIn("домашки нет", code)

    def test_homework_file_missing_or_not_in_utf8(self):
        self.write_local(sample_hub(), SAMPLE_FILES)
        text = self.root.parent / "hw.md"
        code, _ = self.cli("homework", "1", str(text))
        self.assertIn("нет файла", code)
        text.write_bytes("Сделай шаг — и ещё один".encode("cp1251"))
        code, _ = self.cli("homework", "1", str(text))
        self.assertIn("UTF-8", code)
        code, _ = self.cli("homework", "9", str(text))
        self.assertIn("урока 9 нет", code)
        self.assertEqual(self.local_hub(), sample_hub())


class LinkTest(CliTest):
    def setUp(self):
        super().setUp()
        self.write_local(sample_hub(), SAMPLE_FILES)

    def test_link_to_the_hub_and_to_a_lesson(self):
        code, printed = self.cli("link")
        self.assertEqual((code, printed.strip()), (0, f"{hub.SITE}/?k={KEY}"))
        code, printed = self.cli("link", "2")
        self.assertEqual((code, printed.strip()), (0, f"{hub.SITE}/?k={KEY}#lesson-2"))
        code, _ = self.cli("link", "9")
        self.assertIn("урока 9 нет", code)


class NewMachineTest(CliTest):
    def test_hint_has_the_right_order(self):
        with mock.patch.dict(hub.os.environ, {"HUB_KEY": ""}):
            with self.assertRaises(SystemExit) as stop:
                hub.hub_dir()
        self.assertIn("python tools/hub/hub.py --key <ключ> pull --files", str(stop.exception.code))


if __name__ == "__main__":
    unittest.main()
