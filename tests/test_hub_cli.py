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


if __name__ == "__main__":
    unittest.main()
