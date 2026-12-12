"""Tests for the checkin commands of the hub CLI (tools/hub/progress.py): python tests/test_hub_progress.py

The bucket is a dict behind urlopen: the site serves it, the storage API lists and writes it
and honours If-Match. yc is replaced too, so nothing leaves the machine. All names are made up.
"""
import copy
import hashlib
import importlib.util
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import urllib.error
import urllib.parse
from email.message import Message
from pathlib import Path
from unittest import mock
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools" / "hub"))
import progress  # noqa: E402

spec = importlib.util.spec_from_file_location("hub_cli", ROOT / "tools" / "hub" / "hub.py")
hub = importlib.util.module_from_spec(spec)
spec.loader.exec_module(hub)

TOKEN = "t1.secret-token"
REAL_RUN = subprocess.run


def task(name, points=1, **rest):
    return {"id": name, "title": f"Задание {name}", "points": points, **rest}


def structure():
    """A made-up cohort: two namesakes with nicks, Катерина and Екатерина, a dropped student."""
    return {
        "cohort": "Поток #0", "startDate": "2030-01-01", "endDate": "2030-01-25",
        "students": [
            {"id": "katerina_one", "name": "Катерина · gorka", "avatar": "Avatar Female 1.webp"},
            {"id": "ekaterina_two", "name": "Екатерина · rechka", "avatar": "Avatar Female 2.webp"},
            {"id": "asya_a", "name": "Ася · sneg", "avatar": "Avatar Female 3.webp"},
            {"id": "asya_b", "name": "Ася · dozhd", "avatar": "Avatar Female 4.webp"},
            {"id": "pyotr", "name": "Пётр", "avatar": "Avatar Male 1.webp"},
            {"id": "gleb", "name": "Глеб", "avatar": "Avatar Male 2.webp", "dropped": True},
        ],
        "weeks": [
            {"week": 1, "title": "ПЕРВАЯ", "sections": [
                {"type": "call", "id": "call-1", "title": "СОЗВОН #1", "date": "1 января", "tasks": [task("call-1-present")]},
                {"type": "homework", "after": "call-1", "title": "ДОМАШКА #1", "tasks": [
                    task("idea"), task("plan", 2), task("extra-reading", 3, optional=True)]},
            ]},
            {"week": 2, "title": "ВТОРАЯ", "sections": [
                {"type": "call", "id": "call-2", "title": "СОЗВОН #2", "date": "4 января", "tasks": [
                    task("call-2-present"), task("demo-shown", 5)]},
                {"type": "homework", "after": "call-2", "title": "БОНУСЫ", "tasks": [task("own-server", 2, optional=True)]},
                {"type": "homework", "title": "ЛИМИТЫ", "tasks": [task("week-limit", 4)]},
            ]},
        ],
        "checkins": {name: [] for name in ("katerina_one", "ekaterina_two", "asya_a", "asya_b", "pyotr", "gleb")},
    }


def live_document():
    data = structure()
    data["checkins"].update(katerina_one=["call-1-present", "idea"], pyotr=["call-1-present"], gleb=["idea"])
    return data


class Response(io.BytesIO):
    def __init__(self, body, headers=()):
        super().__init__(body)
        self.headers = Message()
        for name, value in dict(headers).items():
            self.headers[name] = value


class Storage:
    """The bucket: key → (bytes, headers it was uploaded with)."""

    def __init__(self):
        self.objects, self.puts, self.tokens = {}, [], 0
        self.before_put = lambda key: None
        self.after_put = lambda key: None
        self.fail = lambda method, key: None
        self.clock = 0

    def etag(self, key):
        return f'"{hashlib.md5(self.objects[key][0]).hexdigest()}"'

    def error(self, code):
        return urllib.error.HTTPError("https://example.com", code, "x", Message(), None)

    def put(self, key, body, headers=()):
        self.objects[key] = (body, dict(headers))

    def urlopen(self, request, timeout=None):
        url = request if isinstance(request, str) else request.full_url
        path, _, query = url.partition("?")
        method = "GET" if isinstance(request, str) else request.get_method()
        site, storage = f"{hub.SITE}/", f"{progress.STORAGE}/{hub.BUCKET}"
        if path.startswith(site):
            key = path[len(site):]
            self.raise_if_failing(method, key)
            assert query.startswith("t="), "the live file must be read past the cache"
            if key not in self.objects:
                raise self.error(404)
            return Response(self.objects[key][0], {"ETag": self.etag(key)})
        assert path.startswith(storage), url
        headers = {name.lower(): value for name, value in request.header_items()}
        assert headers["x-yacloud-subjecttoken"] == TOKEN
        if method == "GET":
            self.raise_if_failing("LIST", "")
            return Response(self.listing(dict(urllib.parse.parse_qsl(query))))
        assert method == "PUT", method
        key = path[len(storage) + 1:]
        self.before_put(key)
        self.raise_if_failing(method, key)
        if "if-match" in headers:
            if key not in self.objects:
                raise self.error(404)
            if headers["if-match"] != self.etag(key):
                raise self.error(412)
        self.puts.append(key)
        self.put(key, request.data, headers)
        self.after_put(key)
        return Response(b"")

    def raise_if_failing(self, method, key):
        failure = self.fail(method, key)
        if failure:
            raise self.error(failure) if isinstance(failure, int) else failure

    def listing(self, query):
        """Two keys per page, as if the history were long."""
        keys = sorted(key for key in self.objects if key.startswith(query["prefix"]))
        start = int(query.get("continuation-token", 0))
        items = "".join(f"<Contents><Key>{escape(key)}</Key><ETag>{escape(self.etag(key))}</ETag></Contents>"
                        for key in keys[start:start + 2])
        more = start + 2 < len(keys)
        return (f'<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">'
                f"<IsTruncated>{str(more).lower()}</IsTruncated>{items}"
                + (f"<NextContinuationToken>{start + 2}</NextContinuationToken>" if more else "")
                + "</ListBucketResult>").encode()

    def run(self, command, **options):
        assert command[1:] == ["iam", "create-token"], command
        self.tokens += 1
        return subprocess.CompletedProcess(command, 0, stdout=f"{TOKEN}\n".encode())

    def live(self):
        return json.loads(self.objects[progress.LIVE][0])

    def copies(self):
        return sorted(key[len(progress.HISTORY):-5] for key in self.objects if key.startswith(progress.HISTORY))

    def copy(self, name):
        return json.loads(self.objects[f"{progress.HISTORY}{name}.json"][0])

    def admin_save(self, change):
        """As yandex/save-function: a history copy first, then live/data.json, no conditions."""
        data = self.live()
        change(data)
        self.clock += 1
        body = progress.dump(data)
        self.put(f"{progress.HISTORY}2030-01-08T10-00-{self.clock:02d}-000Z.json", body)
        self.put(progress.LIVE, body)


class ProgressTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.source = Path(temp.name) / "cohort-1.json"
        self.write_source(structure())
        self.bucket = Storage()
        self.put_live(live_document())
        for patch in (
            mock.patch.object(hub, "DATA", self.source),
            mock.patch.object(hub, "yc_bin", lambda: "yc"),
            mock.patch.object(progress.urllib.request, "urlopen", self.bucket.urlopen),
            mock.patch.object(progress.subprocess, "run", self.bucket.run),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def put_live(self, data):
        # Как после заливки руками: с отступами, не в том виде, в каком пишет функция
        self.bucket.put(progress.LIVE, json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8"))

    def write_source(self, data):
        self.source.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    def cli(self, *argv):
        """Run the CLI as from the shell: (exit code, everything it said)."""
        buffer = io.BytesIO()
        out = io.TextIOWrapper(buffer, encoding="utf-8")
        code = 0
        with mock.patch.object(sys, "stdout", out), mock.patch.object(sys, "stderr", io.StringIO()) as err:
            try:
                hub.main(list(argv))
            except SystemExit as stop:
                code = stop.code
            out.flush()
        said = f"{buffer.getvalue().decode('utf-8')}{err.getvalue()}{code if isinstance(code, str) else ''}"
        self.assertNotIn(TOKEN, said)
        return (1 if isinstance(code, str) else code), said

    def done(self, *argv):
        code, said = self.cli(*argv)
        self.assertEqual(code, 0, said)
        return said

    def refused(self, *argv):
        """The command must fail and leave the live file as it was."""
        before = self.bucket.objects.get(progress.LIVE)
        code, said = self.cli(*argv)
        self.assertNotEqual(code, 0, said)
        self.assertEqual(self.bucket.objects.get(progress.LIVE), before)
        self.assertNotIn(progress.LIVE, self.bucket.puts)
        return said

    def assert_in_order(self, said, *parts):
        position = 0
        for part in parts:
            found = said.find(part, position)
            self.assertNotEqual(found, -1, f"{part!r} is not in its place in:\n{said}")
            position = found + len(part)


class PointsTest(unittest.TestCase):
    def test_head_start_and_optional_tasks(self):
        data = live_document()
        self.assertEqual(progress.points(data, "katerina_one"), 12)
        self.assertEqual(progress.max_points(data), 24)
        data["checkins"]["katerina_one"] += ["extra-reading", "idea", "no-such-task"]
        self.assertEqual(progress.points(data, "katerina_one"), 15)

    @unittest.skipUnless(shutil.which("node"), "node is not installed")
    def test_the_same_numbers_as_the_hub(self):
        """js/race.js is what the students see: both must agree on real and on odd data."""
        odd = live_document()
        odd["weeks"][0]["sections"][1]["tasks"][0]["points"] = "2"
        odd["weeks"][0]["sections"][1]["tasks"][1]["points"] = None
        odd["checkins"]["katerina_one"] += ["plan", "idea", "gone"]
        archives = [json.loads(path.read_text(encoding="utf-8")) for path in sorted(ROOT.glob("data/cohort-*-archive.json"))]
        self.assertTrue(archives)
        script = ("const R = require(process.argv[1]); const docs = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
                  "console.log(JSON.stringify(docs.map(d => [R.maxPoints(d), d.students.map(s => R.studentPoints(d, s.id))])))")
        docs = [odd, *archives]
        answer = REAL_RUN([shutil.which("node"), "-e", script, str(ROOT / "js" / "race.js")],
                          input=json.dumps(docs).encode(), stdout=subprocess.PIPE, check=True).stdout
        self.assertEqual(json.loads(answer), [
            [progress.max_points(d), [progress.points(d, s["id"]) for s in d["students"]]] for d in docs])


class ShowTest(ProgressTest):
    def test_overview(self):
        said = self.done("progress")
        self.assertIn("Поток #0: учеников 6, галочек 4, максимум 24", said)
        rows = {line.split("  ")[1]: line.split() for line in said.splitlines() if "/24" in line}
        self.assertEqual(rows["Катерина · gorka"][-3:], ["12/24", "1", "1/2"])
        self.assertEqual(rows["Пётр"][-3:], ["11/24", "1", "0/2"])
        self.assertEqual(rows["Ася · sneg"][-3:], ["10/24", "–", "0/2"])
        self.assertIn("Глеб (выбыл)", rows)
        # Сверху — у кого больше баллов, как на треке
        self.assert_in_order(said, "Катерина", "Пётр", "Ася")

    def test_overview_counts_bonuses_and_the_rest(self):
        self.done("mark", "extra-reading", "week-limit", "--for", "Пётр")
        said = self.done("progress")
        self.assertIn("бонусы", said)
        self.assertIn("прочее", said)
        row = next(line for line in said.splitlines() if "Пётр" in line)
        self.assertEqual(row.split()[-5:], ["18/24", "1", "0/2", "1", "1"])

    def test_a_student(self):
        said = self.done("progress", "gorka")
        self.assert_in_order(said, "Катерина · gorka [katerina_one] — 12/24", "есть:", "созвон 1: call-1-present", "домашка 1: idea",
                             "нет:", "домашка 1: plan; бонусы extra-reading", "ЛИМИТЫ: week-limit")

    def test_checkins_without_a_task_are_named(self):
        data = live_document()
        data["checkins"]["pyotr"].append("old-task")
        self.put_live(data)
        self.assertIn("галочки без задания, баллов не дают: old-task", self.done("progress", "Петр"))

    def test_a_task_and_a_lesson(self):
        said = self.done("progress", "idea")
        self.assert_in_order(said, "idea «Задание idea» +1 — домашка 1", "есть (2): Катерина · gorka, Глеб (выбыл)",
                             "нет (4): Екатерина · rechka")
        said = self.done("progress", "1")
        self.assert_in_order(said, "call-1-present", "idea", "plan", "нет ни у кого", "extra-reading", "бонус")
        self.assertNotIn("call-2-present", said)

    def test_unknown_and_ambiguous(self):
        self.assertIn("idea «Задание idea»", self.refused("progress", "idaea"))
        self.assertIn("урока 7", self.refused("progress", "7"))
        said = self.refused("progress", "Ася")
        self.assertIn("asya_a", said)
        self.assertIn("asya_b", said)

    def test_needs_no_token(self):
        self.done("progress")
        self.assertEqual((self.bucket.tokens, self.bucket.puts), (0, []))


class MarkTest(ProgressTest):
    def test_several_students_and_tasks(self):
        said = self.done("mark", "idea", "plan", "--for", "gorka", "Пётр")
        self.assert_in_order(said, "Катерина · gorka: засчитано plan; уже было idea — 12 → 14 из 24",
                             "Пётр: засчитано idea, plan — 11 → 14 из 24", "записано, галочек 4 → 7")
        expected = live_document()
        expected["checkins"]["katerina_one"] = ["call-1-present", "idea", "plan"]
        expected["checkins"]["pyotr"] = ["call-1-present", "idea", "plan"]
        self.assertEqual(self.bucket.live(), expected)

    def test_homework_of_a_lesson_leaves_bonuses_alone(self):
        said = self.done("mark", "hw1", "--for", "Пётр")
        self.assertIn("засчитано idea, plan", said)
        self.assertIn("бонусы не тронуты: extra-reading", said)
        self.assertEqual(self.bucket.live()["checkins"]["pyotr"], ["call-1-present", "idea", "plan"])
        said = self.done("mark", "hw1", "extra-reading", "--for", "Пётр")
        self.assertIn("засчитано extra-reading; уже было idea, plan", said)
        self.assertNotIn("не тронуты", said)

    def test_attendance_is_not_the_demo(self):
        said = self.done("mark", "call2", "--for", "Пётр")
        self.assertIn("у созвона 2 есть ещё demo-shown", said)
        self.assertEqual(self.bucket.live()["checkins"]["pyotr"], ["call-1-present", "call-2-present"])

    def test_short_forms_that_mean_nothing(self):
        self.assertIn("own-server", self.refused("mark", "hw2", "--for", "Пётр"))
        self.assertIn("после созвона 9", self.refused("mark", "hw9", "--for", "Пётр"))
        self.assertIn("созвона 9", self.refused("mark", "call9", "--for", "Пётр"))

    def test_unmark(self):
        said = self.done("unmark", "hw1", "--for", "katerina_one", "Пётр")
        self.assert_in_order(said, "Катерина · gorka: снято idea; и не было plan — 12 → 11", "Пётр: без изменений; и не было idea, plan",
                             "галочек 4 → 3")
        expected = live_document()
        expected["checkins"]["katerina_one"] = ["call-1-present"]
        self.assertEqual(self.bucket.live(), expected)

    def test_nothing_to_change_is_not_an_error_and_not_a_write(self):
        said = self.done("mark", "idea", "--for", "gorka")
        self.assertIn("без изменений; уже было idea", said)
        self.assertIn("записывать нечего", said)
        self.assertEqual((self.bucket.puts, self.bucket.tokens), ([], 0))

    def test_a_student_without_a_checkin_list(self):
        data = live_document()
        del data["checkins"]["pyotr"]
        self.put_live(data)
        self.done("unmark", "idea", "--for", "Пётр")
        self.assertEqual(self.bucket.live(), data)
        self.done("mark", "idea", "--for", "Пётр")
        self.assertEqual(self.bucket.live()["checkins"]["pyotr"], ["idea"])

    def test_ambiguous_names_write_nothing(self):
        for name, variants in (("Ася", ("asya_a", "asya_b")), ("Катерина", ("katerina_one", "ekaterina_two"))):
            said = self.refused("mark", "idea", "--for", name)
            for variant in variants:
                self.assertIn(variant, said)
        self.assertEqual(self.bucket.puts, [])

    def test_ways_to_name_one_student(self):
        for name in ("asya_b", "dozhd", "@Dozhd", "Ася · dozhd", "dozh"):
            self.put_live(live_document())
            self.assertIn("Ася · dozhd: засчитано plan", self.done("mark", "plan", "--for", name), name)

    def test_unknown_names_come_with_a_guess_and_all_at_once(self):
        said = self.refused("mark", "idae", "plan", "--for", "Петру", "gorka")
        self.assertIn("idea «Задание idea»", said)
        self.assertIn("Пётр [pyotr]", said)
        self.assertIn("ничего не записано", said)
        self.assertEqual(self.bucket.puts, [])

    def test_a_task_that_is_only_in_the_repository(self):
        data = structure()
        data["weeks"][0]["sections"][1]["tasks"].append(task("fresh"))
        self.write_source(data)
        self.assertIn("сначала merge", self.refused("mark", "fresh", "--for", "Пётр"))

    def test_for_is_required(self):
        self.assertIn("--for", self.refused("mark", "idea"))

    def test_fields_it_does_not_know_pass_through(self):
        data = live_document()
        data["note"] = {"б": [1, None, 2.5], "а": "ё — 🦄 "}
        data["students"][0]["telegram"] = "@x"
        data["weeks"][0]["sections"][1].update(description="Сделай\nшаг", color="red")
        data["checkins"]["someone-else"] = ["idea", "idea"]
        self.put_live(data)
        self.done("mark", "plan", "--for", "Пётр")
        data["checkins"]["pyotr"].append("plan")
        self.assertEqual(json.dumps(self.bucket.live()), json.dumps(data))


class WriteTest(ProgressTest):
    """Copies, headers, races with the admin page, failures."""

    MARK = ("mark", "idea", "--for", "Пётр")

    def marked(self):
        data = live_document()
        data["checkins"]["pyotr"].append("idea")
        return data

    def test_upload_looks_like_the_one_of_the_save_function(self):
        self.done(*self.MARK)
        body, headers = self.bucket.objects[progress.LIVE]
        self.assertEqual(body.decode("utf-8"), json.dumps(self.marked(), ensure_ascii=False, separators=(",", ":")))
        function = (ROOT / "yandex" / "save-function" / "index.js").read_text(encoding="utf-8")
        for key in self.bucket.puts:
            for name in ("Content-Type", "Cache-Control"):
                self.assertIn(f"'{name}': '{self.bucket.objects[key][1][name.lower()]}'", function)

    def test_history_gets_the_state_before_and_after(self):
        original = self.bucket.objects[progress.LIVE][0]
        said = self.done(*self.MARK)
        before, after = self.bucket.copies()
        self.assertEqual(self.bucket.objects[f"{progress.HISTORY}{before}.json"][0], original)
        self.assertEqual(self.bucket.copy(after), self.marked())
        self.assertEqual(self.bucket.puts[-1], progress.LIVE)
        self.assertIn(f"restore {before}", said)
        for name in (before, after):
            self.assertRegex(name, r"^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$")

    def test_the_state_before_is_not_copied_twice(self):
        self.done(*self.MARK)
        self.done("mark", "plan", "--for", "Пётр")
        copies = self.bucket.copies()
        self.assertEqual(len(copies), 3)
        self.assertEqual([len(self.bucket.copy(name)["checkins"]["pyotr"]) for name in copies], [1, 2, 3])

    def test_copies_sort_after_the_newest_one(self):
        # Часы этой машины отстают от часов функции
        self.bucket.put(f"{progress.HISTORY}2999-12-31T23-59-58-999Z.json", b"{}")
        self.bucket.put(f"{progress.HISTORY}2026-01-01T00-00-00Z-by-hand.json", b"{}")
        self.done(*self.MARK)
        self.assertEqual(self.bucket.copies()[1:],
                         ["2999-12-31T23-59-58-999Z", "2999-12-31T23-59-59-000Z", "2999-12-31T23-59-59-001Z"])

    def test_dry_run_of_every_command_writes_nothing(self):
        data = structure()
        data["endDate"] = "2030-01-26"
        self.write_source(data)
        self.bucket.put(f"{progress.HISTORY}2030-01-01T00-00-00-000Z.json", progress.dump(structure()))
        before = dict(self.bucket.objects)
        for argv, part in ((self.MARK, "Пётр: засчитано idea — 11 → 12"),
                           (("unmark", "idea", "--for", "gorka"), "Катерина · gorka: снято idea"),
                           (("merge",), "2030-01-26"),
                           (("restore", "2030-01-01T00-00-00-000Z"), "Пётр: снимется call-1-present")):
            said = self.done(*argv, "--dry-run")
            self.assertIn(part, said)
            self.assertIn("ничего не записано", said)
            self.assertNotIn("записано, галочек", said)
        self.assertEqual((self.bucket.objects, self.bucket.puts, self.bucket.tokens), (before, [], 0))

    def race(self, times=1, key=progress.LIVE):
        """The admin page saves right before the CLI writes the file."""
        left = [times]

        def save(target):
            if target == key and left[0]:
                left[0] -= 1
                self.bucket.admin_save(lambda data: data["checkins"]["asya_a"].append(f"mark-{left[0]}"))
        self.bucket.before_put = save

    def test_a_save_from_the_admin_page_is_not_overwritten(self):
        self.race()
        said = self.done(*self.MARK)
        self.assertIn("перечитал", said)
        expected = self.marked()
        expected["checkins"]["asya_a"] = ["mark-0"]
        self.assertEqual(self.bucket.live(), expected)
        # Состояние перед последней записью — то, что сохранила админка
        before = said.split("restore ")[1].split()[0]
        self.assertEqual(self.bucket.copy(before)["checkins"]["asya_a"], ["mark-0"])
        self.assertEqual(self.bucket.copy(self.bucket.copies()[-1]), expected)

    def test_a_save_between_reading_and_the_copies(self):
        left = [1]

        def save(target):
            if target.startswith(progress.HISTORY) and left[0]:
                left[0] = 0
                self.bucket.admin_save(lambda data: data["checkins"]["asya_a"].append("plan"))
        self.bucket.before_put = save
        self.done(*self.MARK)
        self.assertEqual(self.bucket.live()["checkins"]["asya_a"], ["plan"])
        self.assertEqual(self.bucket.live()["checkins"]["pyotr"], ["call-1-present", "idea"])

    def test_the_retry_looks_at_the_fresh_document(self):
        def structure_gone(key):
            if key == progress.LIVE:
                self.bucket.before_put = lambda key: None
                self.bucket.admin_save(lambda data: data["weeks"][0]["sections"][1].update(tasks=[task("plan")]))
        self.bucket.before_put = structure_gone
        code, said = self.cli(*self.MARK)
        self.assertEqual(code, 1)
        self.assertIn("задание idea есть в data/cohort-1.json, но не в живых данных", said)
        self.assertNotIn(progress.LIVE, self.bucket.puts)

    def test_gives_up_when_the_document_keeps_changing(self):
        self.race(times=99)
        code, said = self.cli(*self.MARK)
        self.assertEqual(code, 1)
        self.assertIn("закрой админку", said)
        self.assertNotIn(progress.LIVE, self.bucket.puts)
        self.assertEqual(len(self.bucket.live()["checkins"]["asya_a"]), progress.ATTEMPTS)

    def test_a_save_right_after_ours_is_reported(self):
        def stale_tab(key):
            if key == progress.LIVE:
                self.bucket.put(key, progress.dump(live_document()))
        self.bucket.after_put = stale_tab
        code, said = self.cli(*self.MARK)
        self.assertEqual(code, 1)
        self.assertIn("уже другой документ", said)
        self.assertIn(self.bucket.copies()[-1], said)

    def test_unreadable_live_data_stops_every_writer(self):
        self.bucket.put(f"{progress.HISTORY}2030-01-01T00-00-00-000Z.json", progress.dump(structure()))
        writers = (self.MARK, ("unmark", "idea", "--for", "gorka"), ("merge", "--force"), ("merge", "--new-cohort"),
                   ("restore", "2030-01-01T00-00-00-000Z", "--force"))
        failures = [502, 403, urllib.error.URLError("timed out"), TimeoutError("timed out"),
                    progress.http.client.IncompleteRead(b"{"), ConnectionResetError("reset")]
        for failure in failures:
            self.bucket.fail = lambda method, key: failure if key == progress.LIVE else None
            for argv in writers:
                self.assertIn("ничего не записано", self.refused(*argv), (failure, argv))
        self.bucket.fail = lambda method, key: None
        self.assertEqual((self.bucket.puts, self.bucket.tokens), ([], 0))

    def test_live_data_that_is_not_a_cohort_stops_every_writer(self):
        self.bucket.put(f"{progress.HISTORY}2030-01-01T00-00-00-000Z.json", progress.dump(structure()))

        def broken(change):
            data = live_document()
            change(data)
            return json.dumps(data).encode()

        bodies = [b"", b"<html>oops</html>", b"[]", b"{}", b'{"cohort": ', "Ё".encode("cp1251"),
                  broken(lambda d: d.pop("checkins")), broken(lambda d: d.update(checkins=[])),
                  broken(lambda d: d.update(students={})), broken(lambda d: d["students"].append(None)),
                  broken(lambda d: d["students"].append(d["students"][0])),
                  broken(lambda d: d["weeks"][0]["sections"].append(None)),
                  broken(lambda d: d["weeks"][0]["sections"][0]["tasks"].append({"title": "x"})),
                  broken(lambda d: d["checkins"].update(pyotr="idea"))]
        for body in bodies:
            self.bucket.put(progress.LIVE, body)
            for argv in (self.MARK, ("merge", "--force"), ("restore", "2030-01-01T00-00-00-000Z", "--force"), ("progress",)):
                self.assertIn("ничего не записано", self.refused(*argv), body)
        self.assertEqual(self.bucket.puts, [])

    def test_a_missing_live_file(self):
        del self.bucket.objects[progress.LIVE]
        self.assertIn("нет live/data.json", self.refused(*self.MARK))
        self.assertEqual(self.bucket.puts, [])

    def test_a_failed_copy_leaves_the_live_file_alone(self):
        for number in (1, 2):
            self.bucket.puts.clear()
            self.bucket.fail = lambda method, key: (
                500 if method == "PUT" and key.startswith(progress.HISTORY) and len(self.bucket.puts) == number - 1 else None)
            said = self.refused(*self.MARK)
            self.assertIn("копия в live/history/ не записалась (ответ 500)", said)
            self.assertIn("живые данные не тронуты", said)
        self.bucket.fail = lambda method, key: urllib.error.URLError("reset") if method == "LIST" else None
        self.assertIn("живые данные не тронуты", self.refused(*self.MARK))

    def test_yc_without_a_login(self):
        def no_login(command, **options):
            raise subprocess.CalledProcessError(1, command, output=TOKEN.encode())
        with mock.patch.object(progress.subprocess, "run", no_login):
            self.assertIn("yc не дал токен (код 1)", self.refused(*self.MARK))
        self.assertEqual(self.bucket.puts, [])

    def test_a_failed_live_write(self):
        self.bucket.fail = lambda method, key: 500 if (method, key) == ("PUT", progress.LIVE) else None
        said = self.refused(*self.MARK)
        self.assertIn("live/data.json не записался (ответ 500) — на сайте прежние данные", said)

    def test_a_write_whose_answer_was_lost(self):
        def lost(key):
            if key == progress.LIVE:
                raise TimeoutError("timed out")
        self.bucket.after_put = lost
        self.assertIn("записано, галочек 4 → 5", self.done(*self.MARK))
        self.assertEqual(self.bucket.live(), self.marked())

    def test_the_check_after_writing_fails(self):
        self.bucket.fail = lambda method, key: (
            502 if (method, key) == ("GET", progress.LIVE) and progress.LIVE in self.bucket.puts else None)
        code, said = self.cli(*self.MARK)
        self.assertEqual(code, 1)
        self.assertIn("сверить не вышло (ответ 502)", said)

    def test_no_etag_no_write(self):
        real = self.bucket.urlopen

        def without(request, timeout=None):
            response = real(request, timeout)
            del response.headers["ETag"]
            return response
        with mock.patch.object(progress.urllib.request, "urlopen", without):
            self.assertIn("ETag", self.refused(*self.MARK))
        self.assertEqual(self.bucket.puts, [])


class MergeTest(ProgressTest):
    def homework(self, data):
        return data["weeks"][0]["sections"][1]

    def change(self, edit):
        data = structure()
        edit(data)
        self.write_source(data)
        return data

    def test_structure_from_the_repository_checkins_from_the_bucket(self):
        def edit(data):
            tasks = self.homework(data)["tasks"]
            tasks[0].update(title="★ Новый заголовок", points=4)
            tasks[1]["optional"] = True
            tasks.append(task("fresh", 2))
            del data["weeks"][1]["sections"][1]
            data["weeks"][1]["sections"][0]["date"] = "5 января"
            data["endDate"] = "2030-01-26"
            data["students"].append({"id": "vera", "name": "Вера", "avatar": "Avatar Female 5.webp"})
            data["students"][4]["name"] = "Пётр · petya"
            data["students"].pop(1)
            # Пустые чекины репозитория ничего не значат, не пустые — тоже
            data["checkins"] = {"pyotr": ["plan"], "vera": ["plan"]}
        expected = self.change(edit)
        said = self.done("merge")
        for part in ("конец «2030-01-25» → «2030-01-26»", "+ ученик Вера [vera]", "− ученик Екатерина · rechka [ekaterina_two]",
                     "ученик Пётр · petya [pyotr]: имя «Пётр» → «Пётр · petya»", "+ задание fresh «Задание fresh» +2 — домашка 1",
                     "баллы 1 → 4", "название «Задание idea» → «★ Новый заголовок»", "стало бонусом",
                     "− задание own-server", "дата «4 января» → «5 января»", "максимум баллов: 24 → 27",
                     "баллы учеников: Катерина · gorka 12 → 15, Глеб (выбыл) 11 → 14", "галочек 4 → 4"):
            self.assertIn(part, said)
        expected["checkins"] = live_document()["checkins"]
        del expected["checkins"]["ekaterina_two"]
        expected["checkins"]["vera"] = []
        self.assertEqual(self.bucket.live(), expected)

    def test_nothing_to_merge(self):
        self.assertIn("уже совпадают", self.done("merge"))
        self.assertEqual(self.bucket.puts, [])

    def test_a_new_order_is_still_a_change(self):
        self.change(lambda data: self.homework(data)["tasks"].reverse())
        self.assertIn("порядок", self.done("merge"))
        self.assertEqual(self.bucket.live()["weeks"], json.loads(self.source.read_text(encoding="utf-8"))["weeks"])

    def test_refuses_to_orphan_checkins(self):
        self.change(lambda data: self.homework(data)["tasks"][0].update(id="idea-2"))
        for argv in (("merge",), ("merge", "--dry-run")):
            said = self.refused(*argv)
            self.assertIn("галочки останутся без задания: idea — 2 (Катерина · gorka, Глеб (выбыл))", said)
            self.assertIn("--force", said)
        self.assertEqual(self.bucket.puts, [])
        said = self.done("merge", "--force")
        self.assertIn("галочки останутся без задания: idea", said)
        # Галочка остаётся в данных: вернётся id — вернётся и она
        self.assertEqual(self.bucket.live()["checkins"], live_document()["checkins"])
        # Старые сироты следующему мержу не мешают
        self.change(lambda data: (self.homework(data)["tasks"][0].update(id="idea-2"), data.update(endDate="2030-01-27")))
        self.done("merge")

    def test_removing_a_task_nobody_has_is_fine(self):
        self.change(lambda data: self.homework(data)["tasks"].pop(1))
        self.assertIn("− задание plan", self.done("merge"))

    def test_refuses_to_lose_a_student_with_checkins(self):
        self.change(lambda data: data["students"].pop(0))
        self.assertIn("пропадёт ученик с галочками: Катерина · gorka [katerina_one] — 2", self.refused("merge"))
        self.done("merge", "--force")
        self.assertNotIn("katerina_one", self.bucket.live()["checkins"])

    def test_refuses_to_lose_a_description_from_the_admin_page(self):
        data = live_document()
        self.homework(data)["description"] = "Сделай **шаг**\nи ещё один"
        self.put_live(data)
        said = self.refused("merge")
        self.assertIn("пропадёт описание, его нет в data/cohort-1.json: домашка 1 — «Сделай **шаг** и ещё один»", said)
        self.change(lambda data: self.homework(data).update(description="Сделай **шаг**\nи ещё один"))
        self.assertIn("уже совпадают", self.done("merge"))
        self.change(lambda data: self.homework(data).update(description="Другое"))
        self.assertIn("пропадёт описание", self.refused("merge"))
        self.done("merge", "--force")
        self.assertEqual(self.homework(self.bucket.live())["description"], "Другое")

    def test_fields_only_the_live_document_has(self):
        data = live_document()
        data["note"] = "только в живых данных"
        data["checkins"]["someone-else"] = ["idea"]
        self.put_live(data)
        self.change(lambda data: data.update(endDate="2030-01-26"))
        self.done("merge")
        data["endDate"] = "2030-01-26"
        self.assertEqual(self.bucket.live(), data)

    def test_a_new_cohort_starts_from_zero(self):
        def edit(data):
            data["cohort"] = "Поток #1"
            data["students"] = data["students"][4:5]
        expected = self.change(edit)
        said = self.refused("merge")
        self.assertIn("--new-cohort", said)
        said = self.done("merge", "--new-cohort")
        self.assertIn("«Поток #0» → «Поток #1»", said)
        # Пётр учится второй раз под тем же id — прежние галочки ему не достаются
        expected["checkins"] = {"pyotr": []}
        self.assertEqual(self.bucket.live(), expected)
        self.assertEqual(self.bucket.copy(self.bucket.copies()[0]), live_document())
        self.assertIn("стёр бы", self.refused_again("merge", "--new-cohort"))

    def refused_again(self, *argv):
        self.bucket.puts.clear()
        return self.refused(*argv)

    def test_a_renamed_cohort_keeps_its_checkins(self):
        self.change(lambda data: data.update(cohort="Поток 0"))
        self.done("merge", "--force")
        self.assertEqual(self.bucket.live()["cohort"], "Поток 0")
        self.assertEqual(self.bucket.live()["checkins"], live_document()["checkins"])

    def test_a_save_from_the_admin_page_during_the_merge(self):
        def save(key):
            if key == progress.LIVE:
                self.bucket.before_put = lambda key: None
                self.bucket.admin_save(lambda data: data["checkins"]["asya_a"].append("plan"))
        self.bucket.before_put = save
        self.change(lambda data: data.update(endDate="2030-01-26"))
        self.done("merge")
        self.assertEqual(self.bucket.live()["endDate"], "2030-01-26")
        self.assertEqual(self.bucket.live()["checkins"]["asya_a"], ["plan"])

    def test_broken_source(self):
        for edit, part in ((lambda d: self.homework(d)["tasks"].append(task("idea")), "«idea» повторяется"),
                           (lambda d: d.update(endDate="2030-02-30"), "endDate"),
                           (lambda d: d.update(endDate="2029-12-01"), "раньше startDate"),
                           (lambda d: self.homework(d)["tasks"][0].update(points="2"), "points"),
                           (lambda d: d["weeks"][0]["sections"].append(None), "sections[2]")):
            self.change(edit)
            self.assertIn(part, self.refused("merge", "--force"))
        self.source.write_text('{"cohort": "x",\n  "weeks": [}', encoding="utf-8")
        self.assertIn("строка 2", self.refused("merge"))
        self.source.write_bytes("{\"cohort\": \"Поток\"}".encode("cp1251"))
        self.assertIn("UTF-8", self.refused("merge"))
        self.source.unlink()
        self.assertIn("не прочитался", self.refused("merge"))
        self.assertEqual(self.bucket.puts, [])


class HistoryTest(ProgressTest):
    OLD = "2030-01-02T09-00-00-000Z"

    def setUp(self):
        super().setUp()
        self.bucket.put(f"{progress.HISTORY}{self.OLD}.json", progress.dump(structure()))

    def test_list_of_copies(self):
        self.bucket.put(f"{progress.HISTORY}2030-01-01T00-00-00Z-by-hand.json", b"<html>")
        self.bucket.put(f"{progress.HISTORY}notes.txt", b"x")
        data = live_document()
        data["weeks"][0]["title"] = "ДРУГАЯ"
        self.bucket.put(f"{progress.HISTORY}2030-01-03T22-30-00-000Z.json", progress.dump(data))
        said = self.done("history")
        self.assert_in_order(said, "2030-01-03T22-30-00-000Z", "04.01 01:30 МСК  галочек 4", "+4", "задания или ученики другие",
                             self.OLD, "02.01 12:00 МСК  галочек 0", "2030-01-01T00-00-00Z-by-hand", "не читается")
        self.assertIn("того, что сейчас на сайте (галочек 4), среди этих копий нет", said)
        self.assertNotIn("notes", said)
        said = self.done("history", "1")
        self.assertIn("+4", said)
        self.assertNotIn(self.OLD, said)
        self.assertEqual(self.bucket.puts, [])

    def test_marks_the_copy_that_is_live(self):
        self.done("mark", "plan", "--for", "Пётр")
        said = self.done("history")
        line = next(line for line in said.splitlines() if "← сейчас на сайте" in line)
        self.assertIn(self.bucket.copies()[-1], line)
        self.assertNotIn("среди этих копий нет", said)

    def test_no_copies_and_a_failure(self):
        self.bucket.fail = lambda method, key: 403 if method == "LIST" else None
        self.assertIn("копии не прочитались (ответ 403)", self.refused("history"))
        self.bucket.fail = lambda method, key: None
        del self.bucket.objects[f"{progress.HISTORY}{self.OLD}.json"]
        self.assertIn("копий нет", self.refused("history"))

    def test_restore(self):
        said = self.done("restore", f"live/history/{self.OLD}.json")
        self.assert_in_order(said, "Катерина · gorka: снимется call-1-present, idea", "Пётр: снимется call-1-present",
                             "записано, галочек 4 → 0")
        self.assertEqual(self.bucket.live(), structure())
        copies = self.bucket.copies()
        self.assertEqual(len(copies), 3)
        self.assertEqual([self.bucket.copy(name) for name in copies], [structure(), live_document(), structure()])
        # Откат отката — строка из вывода команды
        self.done("restore", said.split("restore ")[1].split()[0])
        self.assertEqual(self.bucket.live(), live_document())

    def test_undo_a_command(self):
        said = self.done("unmark", "idea", "--for", "gorka")
        self.done("restore", said.split("restore ")[1].split()[0])
        self.assertEqual(self.bucket.live(), live_document())

    def test_restore_says_that_the_tasks_change_too(self):
        data = structure()
        data["weeks"][0]["sections"][1]["tasks"].pop()
        self.bucket.put(f"{progress.HISTORY}{self.OLD}.json", progress.dump(data))
        said = self.done("restore", self.OLD, "--dry-run")
        self.assert_in_order(said, "копия возвращается целиком", "merge", "− задание extra-reading")

    def test_restore_refuses(self):
        self.assertIn("копии 2030-01-02T09-00-00-001Z нет", self.refused("restore", "2030-01-02T09-00-00-001Z"))
        self.assertIn("не похоже на имя копии", self.refused("restore", "../data"))
        self.bucket.put(f"{progress.HISTORY}{self.OLD}.json", b'{"cohort": "x"}')
        self.assertIn("не похоже на документ потока", self.refused("restore", self.OLD))
        other = {**structure(), "cohort": "Поток #8"}
        self.bucket.put(f"{progress.HISTORY}{self.OLD}.json", progress.dump(other))
        self.assertIn("«Поток #8», а на сайте «Поток #0»", self.refused("restore", self.OLD))
        self.done("restore", self.OLD, "--force")
        self.assertEqual(self.bucket.live(), other)

    def test_restore_does_not_overwrite_a_fresh_save(self):
        def save(key):
            if key == progress.LIVE:
                self.bucket.before_put = lambda key: None
                self.bucket.admin_save(lambda data: data["checkins"]["asya_a"].append("plan"))
        self.bucket.before_put = save
        code, said = self.cli("restore", self.OLD)
        self.assertEqual(code, 1)
        self.assertIn("живые данные не тронуты", said)
        self.assertEqual(self.bucket.live()["checkins"]["asya_a"], ["plan"])
        self.assertNotIn(progress.LIVE, self.bucket.puts)


if __name__ == "__main__":
    unittest.main()
