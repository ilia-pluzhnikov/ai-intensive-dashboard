"""Прогресс потока: галочки учеников и задания в live/data.json — команды hub.py.

    python tools/hub/hub.py progress                  кто сколько набрал
    python tools/hub/hub.py progress Пётр | git-init | 3     ученик, задание или урок подробно
    python tools/hub/hub.py mark hw3 call3 --for Пётр "Вера · vera_v"     засчитать
    python tools/hub/hub.py unmark git-init --for Пётр                    снять
    python tools/hub/hub.py merge                     задания из data/cohort-1.json → живые данные
    python tools/hub/hub.py history [20]              последние копии живых данных
    python tools/hub/hub.py restore <копия>           вернуть копию

Задание — его id; hw3 — вся обязательная домашка после созвона 3, call3 — присутствие на нём.
У пишущих команд есть --dry-run: полный отчёт, ничего не записано.

Живые данные — один документ, и пишет его ещё и админка, целиком. Поэтому каждая запись:
свежее чтение → правка → копии «до» и «после» в live/history/ → запись с условием If-Match
(хранилище откажет, если документ успели поменять, — тогда всё заново) → сверка. Не
прочиталось или не похоже на документ потока — не пишем ничего.

Пишет прямо в хранилище по HTTP, как yandex/save-function: у yc нет условной записи.
От yc нужен только токен; на экран он не выводится.
"""
import copy
import difflib
import http.client
import json
import math
import re
import secrets
import subprocess
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ElementTree
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from functools import partial

STORAGE = "https://storage.yandexcloud.net"
LIVE = "live/data.json"
HISTORY = "live/history/"
CLI = "python tools/hub/hub.py"

# Как BONUS_POINTS в js/race.js: стартовые баллы входят и в счёт ученика, и в максимум
BONUS_POINTS = 10
# Сколько раз применить правку заново, если документ меняют прямо во время записи
ATTEMPTS = 3
MOSCOW = timezone(timedelta(hours=3))

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LESSON_RE = re.compile(r"^call-(\d+)$")
SHORT_RE = re.compile(r"^(hw|call)-?(\d+)$")
# Имя копии, как у функции сохранения: 2030-01-08T17-05-09-120Z; старые бывают без миллисекунд и с припиской
COPY_RE = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})(?:-(\d{3}))?Z[A-Za-z0-9-]*$")

# Всё, чем кончается обрыв сети: HTTPError, URLError, тайм-аут — это OSError, недочитанный ответ — HTTPException
TROUBLE = (OSError, http.client.HTTPException)

FIELDS = {"cohort": "поток", "startDate": "начало", "endDate": "конец", "name": "имя", "avatar": "аватар",
          "title": "название", "date": "дата", "type": "тип", "after": "после", "points": "баллы",
          "description": "описание", "dropped": "выбыл"}


class Changed(Exception):
    """Документ в бакете уже не тот, который прочитали перед правкой."""


class Unclear(Exception):
    """Ученик или задание не нашлись либо подходят несколько."""


def reason(error):
    if isinstance(error, urllib.error.HTTPError):
        return f"ответ {error.code}"
    return str(getattr(error, "reason", None) or error or type(error).__name__)


class Bucket:
    """Живые данные: читаются с сайта, как их видит страница, пишутся прямо в хранилище."""

    def __init__(self, site, name, yc_bin):
        self.site, self.name, self.yc_bin = site, name, yc_bin
        self._token = None

    def token(self):
        if self._token is None:
            try:
                done = subprocess.run([self.yc_bin(), "iam", "create-token"], check=True,
                                      stdout=subprocess.PIPE, timeout=120)
            except (OSError, subprocess.SubprocessError) as error:
                why = f"код {error.returncode}" if hasattr(error, "returncode") else type(error).__name__
                raise SystemExit(f"yc не дал токен ({why}), его сообщение выше — ничего не записано; проверь вход: yc init")
            self._token = done.stdout.decode("utf-8").strip()
        return self._token

    def read(self, key):
        """Файл с сайта мимо кэша: (байты, ETag); (None, None) — если его там нет."""
        try:
            with urllib.request.urlopen(f"{self.site}/{key}?t={secrets.token_hex(4)}", timeout=60) as response:
                return response.read(), response.headers.get("ETag")
        except urllib.error.HTTPError as error:
            if error.code in (403, 404):
                return None, None
            raise

    def send(self, path, **options):
        request = urllib.request.Request(f"{STORAGE}/{self.name}{path}", **options)
        # Не обычный заголовок: при перенаправлении токен не уйдёт на другой адрес
        request.add_unredirected_header("X-YaCloud-SubjectToken", self.token())
        with urllib.request.urlopen(request, timeout=60) as response:
            return response.read()

    def put(self, key, body, match=None):
        """Записать документ; match — ETag, который должен стоять в бакете, иначе Changed."""
        headers = {"Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache"}
        if match:
            headers["If-Match"] = match
        try:
            self.send(f"/{key}", data=body, headers=headers, method="PUT")
        except urllib.error.HTTPError as error:
            # 412 — версия другая, 409 — поменялась во время записи, 404 — файла уже нет
            if match and error.code in (404, 409, 412):
                raise Changed
            raise

    def copies(self):
        """Копии из live/history/ от старых к новым: [(имя, ETag без кавычек)]."""
        found, token = [], None
        while True:
            query = {"list-type": "2", "prefix": HISTORY, **({"continuation-token": token} if token else {})}
            page = ElementTree.fromstring(self.send(f"?{urllib.parse.urlencode(query)}"))
            for item in page.iterfind("{*}Contents"):
                name = item.findtext("{*}Key", "")[len(HISTORY):].removesuffix(".json")
                if COPY_RE.match(name):
                    found.append((name, item.findtext("{*}ETag", "").strip('"')))
            token = page.findtext("{*}NextContinuationToken")
            if page.findtext("{*}IsTruncated") != "true" or not token:
                return sorted(found)


# --- документ потока ---

def dump(data):
    """Тот же вид, что у JSON.stringify в функции сохранения."""
    return json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def shape_error(data):
    """Чем data не похожа на документ потока; None — похожа. Верхний уровень — как isCohort в функции сохранения."""
    if not isinstance(data, dict):
        return "нужен объект {cohort, students, weeks, checkins, …}"
    for field, kind in (("cohort", str), ("startDate", str), ("students", list), ("weeks", list), ("checkins", dict)):
        if not isinstance(data.get(field), kind):
            return f"нет {field} или там не то"
    ids = set()
    for index, student in enumerate(data["students"]):
        if not isinstance(student, dict) or not all(isinstance(student.get(f), str) and student[f] for f in ("id", "name")):
            return f"students[{index}]: нужен ученик с id и name"
        if student["id"] in ids:
            return f"students: id «{student['id']}» повторяется"
        ids.add(student["id"])
    for index, week in enumerate(data["weeks"]):
        if not isinstance(week, dict) or not isinstance(week.get("sections", []), list):
            return f"weeks[{index}]: нужна неделя со списком sections"
        for position, section in enumerate(week.get("sections", [])):
            where = f"weeks[{index}].sections[{position}]"
            if not isinstance(section, dict) or not isinstance(section.get("tasks", []), list):
                return f"{where}: нужна секция со списком tasks"
            for task in section.get("tasks", []):
                if not isinstance(task, dict) or not isinstance(task.get("id"), str) or not task["id"]:
                    return f"{where}.tasks: нужны задания с id"
    for who, done in data["checkins"].items():
        if not isinstance(done, list) or not all(isinstance(item, str) for item in done):
            return f"checkins.{who}: нужен список id заданий"
    return None


def number(value):
    """Как Number() в js/race.js: строка «2» — тоже 2 балла, непонятное — 0."""
    try:
        value = float(value)
    except (TypeError, ValueError):
        return 0
    if not math.isfinite(value):
        return 0
    return int(value) if value.is_integer() else value


def lesson_of(section):
    """Номер созвона, к которому привязана секция; None — ни к какому."""
    found = LESSON_RE.match(str(section.get("id" if section.get("type") == "call" else "after", "")))
    return int(found.group(1)) if found else None


def label(section):
    lesson = lesson_of(section)
    if lesson is None:
        return str(section.get("title") or "без названия")
    return f"{'созвон' if section.get('type') == 'call' else 'домашка'} {lesson}"


def all_sections(data):
    return [(week, section) for week in data["weeks"] for section in week.get("sections", [])]


def all_tasks(data):
    """Все задания потока подряд; к каждому — where: «созвон 3», «домашка 3» или название секции."""
    return [{**task, "title": str(task.get("title", "")), "points": number(task.get("points")), "where": label(section)}
            for _, section in all_sections(data) for task in section.get("tasks", [])]


def points(data, student_id):
    """Баллы, как на хабе: studentPoints в js/race.js."""
    done = data["checkins"].get(student_id, [])
    return sum(task["points"] for task in all_tasks(data) if task["id"] in done) + BONUS_POINTS


def max_points(data):
    """Максимум, как на хабе: maxPoints в js/race.js — бонусы в него не входят."""
    return sum(task["points"] for task in all_tasks(data) if not task.get("optional")) + BONUS_POINTS


def marks(data):
    """Галочки, за которыми стоят и ученик, и задание: {(id ученика, id задания)}."""
    tasks = {task["id"] for task in all_tasks(data)}
    return {(student["id"], item) for student in data["students"]
            for item in data["checkins"].get(student["id"], []) if item in tasks}


def title(student):
    return student["name"] + (" (выбыл)" if student.get("dropped") else "")


def card(student):
    return f"{title(student)} [{student['id']}]"


def unique(items):
    return list(dict.fromkeys(items))


# --- кого и что имели в виду ---

def plain(text):
    return " ".join(str(text).casefold().replace("ё", "е").split()).strip(" ,@")


def match_students(data, query):
    """Ученики, которых могли назвать: по id, нику или части имени.

    Точно называют только id, ник и имя с ником: «Катерина» подходит и Катерине, и Екатерине — выбирает человек.
    """
    wanted = plain(query)
    exact, partly = [], []
    for student in data["students"]:
        name, who = plain(student["name"]), plain(student["id"])
        nick = name.partition(" · ")[2]
        if wanted and wanted in ({who, nick, name} if nick else {who}):
            exact.append(student)
        if wanted and (wanted in name or wanted in who):
            partly.append(student)
    return exact or partly


def similar_students(data, query):
    forms = {}
    for student in data["students"]:
        for form in (*plain(student["name"]).split(" · "), plain(student["id"])):
            forms.setdefault(form, []).append(student)
    close = difflib.get_close_matches(plain(query), list(forms), n=3, cutoff=0.6)
    return unique(card(student) for form in close for student in forms[form])


def similar_tasks(data, query):
    tasks = {task["id"]: task["title"] for task in all_tasks(data)}
    wanted = plain(query)
    near = difflib.get_close_matches(wanted, list(tasks), n=3, cutoff=0.6) or [
        name for name, text in tasks.items() if wanted and (wanted in name or wanted in plain(text))][:3]
    return [f"{name} «{tasks[name]}»" for name in near]


def find_student(data, query):
    found = match_students(data, query)
    if len(found) == 1:
        return found[0]
    if found:
        raise Unclear(f"«{query}» — подходят несколько: {', '.join(map(card, found))}; укажи ник или id")
    near = similar_students(data, query)
    raise Unclear(f"ученика «{query}» нет — " + (f"может, {', '.join(near)}?" if near else
                                                 f"есть: {', '.join(map(card, data['students']))}"))


def unknown_task(data, query, planned=()):
    if query in planned:
        return Unclear(f"задание {query} есть в data/cohort-1.json, но не в живых данных — сначала merge")
    near = similar_tasks(data, query)
    return Unclear(f"задания «{query}» нет — " + (f"может, {', '.join(near)}?" if near else
                                                  f"id заданий урока покажет {CLI} progress <номер урока>"))


def find_tasks(data, query, planned=()):
    """Задания по id или короткой записи hw3 / call3: (id, замечания, id бонусов, которых запись не касается)."""
    tasks = all_tasks(data)
    if any(task["id"] == query for task in tasks):
        return [query], [], []
    short = SHORT_RE.match(query)
    if not short:
        raise unknown_task(data, query, planned)
    lesson = int(short.group(2))
    if short.group(1) == "call":
        there = [task["id"] for task in tasks if task["where"] == f"созвон {lesson}"]
        present = f"call-{lesson}-present"
        if not there:
            raise Unclear(f"{query}: созвона {lesson} в заданиях нет")
        if present not in there:
            raise Unclear(f"{query}: у созвона {lesson} нет задания {present} — укажи id: {', '.join(there)}")
        rest = [item for item in there if item != present]
        return [present], [f"у созвона {lesson} есть ещё {', '.join(rest)} — {query} это только присутствие"] if rest else [], []
    there = [task for task in tasks if task["where"] == f"домашка {lesson}"]
    needed = [task["id"] for task in there if not task.get("optional")]
    bonus = [task["id"] for task in there if task.get("optional")]
    if not needed:
        raise Unclear(f"{query}: после созвона {lesson} " + (
            f"обязательной домашки нет, есть бонусы — укажи id: {', '.join(bonus)}" if bonus else "домашки в заданиях нет"))
    return needed, [], bonus


def collect(queries, find):
    """Найти всё из списка: (найденное, что не нашлось) — ошибки показываются разом."""
    found, wrong = [], []
    for query in queries:
        try:
            found.append(find(query))
        except Unclear as error:
            wrong.append(str(error))
    return found, wrong


# --- чтение и запись живых данных ---

def parse(raw, what):
    try:
        data = json.loads(raw)
    except ValueError:
        raise SystemExit(f"{what}: не JSON — ничего не записано")
    wrong = shape_error(data)
    if wrong:
        raise SystemExit(f"{what}: не похоже на документ потока ({wrong}) — ничего не записано")
    return data


def read_live(bucket):
    """Живые данные: (документ, байты, ETag). Запасного файла нет нарочно: из него затёрлись бы галочки."""
    try:
        raw, version = bucket.read(LIVE)
    except TROUBLE as error:
        raise SystemExit(f"живые данные не прочитались ({reason(error)}) — ничего не записано, повтори позже")
    if raw is None:
        raise SystemExit(f"в бакете нет {LIVE} — ничего не записано; вернуть его руками — docs/runbook.md, «Откат»")
    return parse(raw, f"{LIVE} в бакете"), raw, version


def copy_name(newest):
    """Имя копии по часам UTC, но всегда позже самой новой: копии сортируются по имени."""
    now = datetime.now(timezone.utc)
    if newest:
        stamp, millis = COPY_RE.match(newest).groups()
        last = datetime.strptime(stamp, "%Y-%m-%dT%H-%M-%S").replace(tzinfo=timezone.utc)
        now = max(now, last + timedelta(milliseconds=int(millis or 0) + 1))
    return f"{now:%Y-%m-%dT%H-%M-%S}-{now.microsecond // 1000:03d}Z"


def save_copies(bucket, raw, version, body):
    """Копии «до» и «после» в live/history/: (имя «до», имя «после»). Не вышло — живой файл ещё не тронут."""
    try:
        there = bucket.copies()
        newest, newest_version = there[-1] if there else (None, None)
        before = newest
        # После админки и прошлой команды состояние «до» уже лежит последней копией
        if newest_version != version.strip('"'):
            before = copy_name(newest)
            bucket.put(f"{HISTORY}{before}.json", raw)
        after = copy_name(before)
        bucket.put(f"{HISTORY}{after}.json", body)
    except (*TROUBLE, ElementTree.ParseError) as error:
        raise SystemExit(f"копия в {HISTORY} не записалась ({reason(error)}) — живые данные не тронуты, повтори позже")
    return before, after


def store(bucket, change, dry_run, again=True, same="ничего не изменилось — записывать нечего"):
    """Прочитать живые данные, применить change(документ) → (новый документ, строки отчёта), записать и сверить.

    again — если документ поменяли во время записи, применить правку к свежему; иначе отказаться.
    """
    unused = []
    for _ in range(ATTEMPTS):
        live, raw, version = read_live(bucket)
        changed, lines = change(live)
        if unused:
            lines = ["  ! во время записи данные сохранил кто-то ещё — перечитал их и применил правку заново "
                     f"(лишние копии, на сайте их не было: {', '.join(unused)})", *lines]
        if changed == live or dry_run:
            print("\n".join([*lines, same if changed == live else "это была проверка (--dry-run): ничего не записано"]))
            return
        if not version:
            raise SystemExit("сайт не назвал версию документа (ETag) — без неё можно затереть чужое, ничего не записано")
        body = dump(changed)
        before, after = save_copies(bucket, raw, version, body)
        trouble = None
        try:
            bucket.put(LIVE, body, match=version)
        except Changed:
            unused.append(after)
            if again:
                continue
            raise SystemExit("пока шла команда, данные сохранил кто-то ещё — живые данные не тронуты\n"
                             f"посмотри, что там теперь ({CLI} history), и повтори")
        except TROUBLE as error:
            # Ответа нет, но документ мог и записаться — это покажет сверка
            trouble = reason(error)
        check_saved(bucket, raw, body, after, trouble)
        print("\n".join([*lines, f"записано, галочек {len(marks(live))} → {len(marks(changed))}; "
                                 f"отменить: {CLI} restore {before}"]))
        return
    raise SystemExit(f"данные меняются прямо во время записи, {ATTEMPTS} попытки подряд — живые данные не тронуты; "
                     "закрой админку и повтори")


def check_saved(bucket, raw, body, after, trouble):
    """Перечитать живые данные: там должно быть ровно то, что записали."""
    try:
        now, _ = bucket.read(LIVE)
    except TROUBLE as error:
        raise SystemExit(f"{'запись оборвалась (' + trouble + ')' if trouble else 'записал'}, но сверить не вышло "
                         f"({reason(error)}) — посмотри {CLI} progress, прежде чем повторять")
    if now == body:
        return
    if trouble:
        state = "на сайте прежние данные, повтори позже" if now == raw else f"на сайте другой документ, посмотри {CLI} history"
        raise SystemExit(f"{LIVE} не записался ({trouble}) — {state}")
    raise SystemExit("записал, но на сайте уже другой документ: сразу после команды его сохранил кто-то ещё "
                     f"(открытая админка?)\nчто записывала команда — копия {after}; сравни: {CLI} history")


# --- показать ---

def table(rows):
    widths = [max(len(row[index]) for row in rows) for index in range(len(rows[0]))]
    return ["  " + "  ".join(cell.ljust(width) for cell, width in zip(row, widths)).rstrip() for row in rows]


def overview(data):
    """Сводка по потоку: баллы, посещённые созвоны, обязательная домашка. Уроки, где галочек нет ни у кого, не видны."""
    tasks, done = all_tasks(data), marks(data)
    touched = {item for _, item in done}
    lessons = sorted({lesson_of(section) for _, section in all_sections(data)} - {None})
    calls = [n for n in lessons if f"call-{n}-present" in touched]
    homework = {n: needed for n in lessons
                if any(task["id"] in touched for task in tasks if task["where"] == f"домашка {n}")
                and (needed := [task["id"] for task in tasks if task["where"] == f"домашка {n}" and not task.get("optional")])}
    bonus = {task["id"] for task in tasks if task.get("optional")}
    shown = {f"call-{n}-present" for n in calls} | {item for needed in homework.values() for item in needed} | bonus
    others = {task["id"] for task in tasks} - shown
    rows = [["", "баллы", "созвоны", *(f"ДЗ {n}" for n in homework), "бонусы", "прочее"]]
    # Порядок — как на треке: standings в js/race.js
    for student in sorted(data["students"], key=lambda student: -points(data, student["id"])):
        mine = {item for who, item in done if who == student["id"]}
        rows.append([
            title(student), f"{points(data, student['id'])}/{max_points(data)}",
            " ".join(str(n) if f"call-{n}-present" in mine else "–" for n in calls),
            *(f"{sum(item in mine for item in needed)}/{len(needed)}" for needed in homework.values()),
            str(len(mine & bonus)), str(len(mine & others)),
        ])
    # Пустые «бонусы» и «прочее» (задания вне домашек и демо) только занимают место
    empty = [index for index in (-2, -1) if all(row[index] == "0" for row in rows[1:])]
    rows = [[cell for index, cell in enumerate(row, -len(row)) if index not in empty] for row in rows]
    return [f"{data['cohort']}: учеников {len(data['students'])}, галочек {len(done)}, "
            f"максимум {max_points(data)} (баллы — с {BONUS_POINTS} стартовыми)", *table(rows)]


def by_place(tasks):
    """Строки «домашка 3: git-init, …; бонусы …» — по порядку программы."""
    places = {}
    for task in tasks:
        places.setdefault(task["where"], ([], []))[bool(task.get("optional"))].append(task["id"])
    return [f"    {where}: " + "; ".join(filter(None, [", ".join(needed), f"бонусы {', '.join(bonus)}" if bonus else ""]))
            for where, (needed, bonus) in places.items()] or ["    ничего"]


def about_student(data, student):
    done = data["checkins"].get(student["id"], [])
    tasks = all_tasks(data)
    lost = unique(item for item in done if item not in {task["id"] for task in tasks})
    return [f"{card(student)} — {points(data, student['id'])}/{max_points(data)}",
            "  есть:", *by_place(task for task in tasks if task["id"] in done),
            "  нет:", *by_place(task for task in tasks if task["id"] not in done),
            *([f"  ! галочки без задания, баллов не дают: {', '.join(lost)}"] if lost else [])]


def about_task(data, task):
    has = [student for student in data["students"] if task["id"] in data["checkins"].get(student["id"], [])]
    lacks = [student for student in data["students"] if student not in has and not student.get("dropped")]
    head = f"{task['id']} «{task['title']}» +{task['points']}{', бонус' if task.get('optional') else ''} — {task['where']}"
    if not has or not lacks:
        return [f"{head}: {'есть у всех' if has else 'нет ни у кого'}"]
    return [head, *(f"  {word} ({len(who)}): {', '.join(map(title, who))}" for word, who in (("есть", has), ("нет", lacks)))]


def cmd_progress(bucket, args):
    data, _, _ = read_live(bucket)
    tasks = all_tasks(data)

    def lines(query):
        if query.isdecimal():
            found = [task for task in tasks if task["where"] in (f"созвон {int(query)}", f"домашка {int(query)}")]
            if not found:
                raise Unclear(f"урока {query} в заданиях нет")
        elif any(task["id"] == query for task in tasks):
            found = [task for task in tasks if task["id"] == query]
        elif SHORT_RE.match(query):
            ids, _, bonus = find_tasks(data, query)
            found = [task for task in tasks if task["id"] in ids + bonus]
        else:
            near = similar_tasks(data, query)
            if near and not match_students(data, query) and not similar_students(data, query):
                raise Unclear(f"«{query}» — ни ученика, ни задания; может, {', '.join(near)}?")
            return about_student(data, find_student(data, query))
        return [line for task in found for line in about_task(data, task)]

    if not args.what:
        print("\n".join(overview(data)))
        return
    found, wrong = collect(args.what, lines)
    if wrong:
        raise SystemExit("\n".join(wrong))
    print("\n".join(line for part in found for line in part))


# --- засчитать и снять ---

def cmd_mark(bucket, source, args, put):
    planned = planned_ids(source)

    def change(live):
        students, wrong_students = collect(args.students, partial(find_student, live))
        picked, wrong_tasks = collect(args.tasks, partial(find_tasks, live, planned=planned))
        if wrong_tasks or wrong_students:
            raise SystemExit("\n".join([*wrong_tasks, *wrong_students, "ничего не записано"]))
        ids = unique(item for found, _, _ in picked for item in found)
        bonus = unique(item for _, _, rest in picked for item in rest if item not in ids)
        data = copy.deepcopy(live)
        lines = []
        for student in {student["id"]: student for student in students}.values():
            who = student["id"]
            done = data["checkins"].get(who, [])
            moved = [item for item in ids if (item not in done) == put]
            idle = [item for item in ids if item not in moved]
            if moved:
                data["checkins"][who] = done + moved if put else [item for item in done if item not in moved]
            was, now = points(live, who), points(data, who)
            lines.append(f"  {title(student)}: " + "; ".join(filter(None, [
                f"{'засчитано' if put else 'снято'} {', '.join(moved)}" if moved else "без изменений",
                f"{'уже было' if put else 'и не было'} {', '.join(idle)}" if idle else "",
            ])) + f" — {was if was == now else f'{was} → {now}'} из {max_points(data)}")
        lines += [f"  бонусы не тронуты: {', '.join(bonus)}"] if bonus else []
        lines += [f"  {note}" for note in unique(note for _, notes, _ in picked for note in notes)]
        return data, lines

    store(bucket, change, args.dry_run)


# --- задания из data/cohort-1.json ---

def planned_ids(source):
    """id заданий из data/cohort-1.json — только для подсказки; не прочитался — и ладно."""
    try:
        data = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    return set() if shape_error(data) else {task["id"] for task in all_tasks(data)}


def load_source(source):
    """Структура потока из репозитория — с проверками: после мержа её сразу увидят ученики."""
    try:
        data = json.loads(source.read_text(encoding="utf-8"))
    except OSError as error:
        raise SystemExit(f"{source.name} не прочитался ({error.strerror}) — ничего не записано")
    except json.JSONDecodeError as error:
        raise SystemExit(f"{source.name}: не JSON — строка {error.lineno}, столбец {error.colno}: {error.msg}")
    except ValueError:
        raise SystemExit(f"{source.name} не в UTF-8 — ничего не записано")
    wrong = shape_error(data)
    errors = [wrong] if wrong else []
    if not wrong:
        days = []
        for field in ("startDate", "endDate"):
            try:
                days.append(date.fromisoformat(data[field]) if DATE_RE.match(data.get(field, "")) else None)
            except (TypeError, ValueError):
                days.append(None)
            if days[-1] is None:
                errors.append(f"{field}: нужна дата ГГГГ-ММ-ДД")
        if all(days) and days[0] > days[1]:
            errors.append("endDate раньше startDate")
        ids = [task["id"] for task in all_tasks(data)]
        errors += [f"id задания «{item}» повторяется" for item in unique(item for item in ids if ids.count(item) > 1)]
        for _, section in all_sections(data):
            for task in section.get("tasks", []):
                if isinstance(task.get("points"), bool) or not isinstance(task.get("points"), (int, float)):
                    errors.append(f"{task['id']}: points — нужно число")
                if not isinstance(task.get("title"), str) or not task["title"].strip():
                    errors.append(f"{task['id']}: нужен title")
    if errors:
        raise SystemExit("\n".join([f"{source.name}:", *(f"  ✗ {line}" for line in errors), "ничего не записано"]))
    return data


def quoted(value):
    if value is None:
        return "нет"
    text = " ".join((value if isinstance(value, str) else json.dumps(value, ensure_ascii=False)).split())
    return f"«{text if len(text) <= 60 else text[:59] + '…'}»"


def field_changes(old, new, skip=()):
    found = []
    for field in unique([*old, *new]):
        was, now = old.get(field), new.get(field)
        if field in skip or was == now:
            continue
        if field == "optional":
            found += [] if bool(was) == bool(now) else ["стало бонусом" if now else "больше не бонус"]
        elif field == "points":
            found.append(f"баллы {was} → {now}")
        else:
            found.append(f"{FIELDS.get(field, field)} {quoted(was)} → {quoted(now)}")
    return found


def section_index(data):
    """Секции по приметам, которые переживают правку: id созвона или «после какого созвона, которая по счёту»."""
    index = {}
    for week, section in all_sections(data):
        base = str(section.get("id") or section.get("after") or section.get("title"))
        key = (section.get("type"), base, sum(1 for other in index if other[:2] == (section.get("type"), base)))
        index[key] = (week.get("week"), section)
    return index


def structure_changes(old, new):
    """Чем отличаются потоки без учёта галочек — строками; пустой список — ничем."""
    lines = [f"  ~ {line}" for line in field_changes(old, new, ("students", "weeks", "checkins"))]

    def compare(before, after, name, changes):
        for key in unique([*before, *after]):
            if key not in after:
                lines.append(f"  − {name(before[key])}")
            elif key not in before:
                lines.append(f"  + {name(after[key])}")
            elif found := changes(before[key], after[key]):
                lines.append(f"  ~ {name(after[key])}: {'; '.join(found)}")

    compare({s["id"]: s for s in old["students"]}, {s["id"]: s for s in new["students"]},
            lambda student: f"ученик {card(student)}", field_changes)
    compare({w.get("week"): w for w in old["weeks"]}, {w.get("week"): w for w in new["weeks"]},
            lambda week: f"неделя {week.get('week')}", lambda a, b: field_changes(a, b, ("sections",)))
    compare(section_index(old), section_index(new),
            lambda item: f"секция «{item[1].get('title')}», неделя {item[0]}",
            lambda a, b: ([f"неделя {a[0]} → {b[0]}"] if a[0] != b[0] else []) + field_changes(a[1], b[1], ("tasks",)))
    compare({t["id"]: t for t in all_tasks(old)}, {t["id"]: t for t in all_tasks(new)},
            lambda task: f"задание {task['id']} «{task['title']}» +{task['points']}"
                         f"{', бонус' if task.get('optional') else ''} — {task['where']}",
            lambda a, b: field_changes(a, b, ("where",)) + ([f"перенесено из «{a['where']}»"] if a["where"] != b["where"] else []))
    if max_points(old) != max_points(new):
        lines.append(f"  максимум баллов: {max_points(old)} → {max_points(new)}")
    parts = ("cohort", "startDate", "endDate", "students", "weeks")
    if not lines and any(old.get(part) != new.get(part) for part in parts):
        lines.append("  ~ порядок заданий, секций или учеников либо мелочи, которых страницы не показывают")
    return lines


def score_changes(old, new):
    both = {student["id"] for student in old["students"]}
    found = [f"{title(student)} {was} → {now}" for student in new["students"] if student["id"] in both
             and (was := points(old, student["id"])) != (now := points(new, student["id"]))]
    return [f"  баллы учеников: {', '.join(found)}"] if found else []


def losses(live, merged):
    """Что мерж потеряет безвозвратно: галочки, учеников с галочками и описания, которые есть только в живых данных."""
    lines = []
    kept_tasks = {task["id"] for task in all_tasks(merged)}
    kept_students = {student["id"] for student in merged["students"]}
    done = marks(live)
    for item in unique(task["id"] for task in all_tasks(live) if task["id"] not in kept_tasks):
        who = [title(student) for student in live["students"]
               if (student["id"], item) in done and student["id"] in kept_students]
        if who:
            lines.append(f"  ✗ галочки останутся без задания: {item} — {len(who)} ({', '.join(who)})")
    for student in live["students"]:
        if student["id"] not in kept_students and live["checkins"].get(student["id"]):
            lines.append(f"  ✗ пропадёт ученик с галочками: {card(student)} — {len(set(live['checkins'][student['id']]))}")

    def texts(data):
        return [(section, str(section["description"]).strip()) for _, section in all_sections(data)
                if str(section.get("description") or "").strip()]

    written = {text for _, text in texts(merged)}
    for section, text in texts(live):
        if text not in written:
            lines.append(f"  ✗ пропадёт описание, его нет в data/cohort-1.json: {label(section)} — {quoted(text)}")
    return lines


def merge(live, source, fresh=False):
    """Структура из source, галочки из живых данных; fresh — новый поток, галочки с нуля."""
    merged = {**live, **{field: copy.deepcopy(value) for field, value in source.items() if field != "checkins"}}
    if fresh:
        merged["checkins"] = {student["id"]: [] for student in source["students"]}
        return merged
    old = {student["id"] for student in live["students"]}
    new = {student["id"] for student in source["students"]}
    checkins = {who: list(done) for who, done in live["checkins"].items() if who in new or who not in old}
    for student in source["students"]:
        if student["id"] not in old:
            checkins.setdefault(student["id"], [])
    merged["checkins"] = checkins
    return merged


def cmd_merge(bucket, source, args):
    data = load_source(source)

    def change(live):
        was, now = live["cohort"].strip(), data["cohort"].strip()
        if args.new_cohort:
            if was == now:
                raise SystemExit(f"в живых данных уже «{now}» — --new-cohort стёр бы его галочки, ничего не записано")
            merged = merge(live, data, fresh=True)
            return merged, [f"  новый поток: «{was}» → «{now}», {data['startDate']} — {data['endDate']}",
                            f"  учеников {len(data['students'])}, заданий {len(all_tasks(data))}, максимум {max_points(data)}",
                            f"  галочки с нуля; прежние ({len(marks(live))}) останутся в копии"]
        merged = merge(live, data)
        lines = structure_changes(live, merged) + score_changes(live, merged)
        if was != now and not args.force:
            raise SystemExit("\n".join([
                f"в живых данных «{was}», а в data/cohort-1.json «{now}» — ничего не записано",
                f"начался новый поток: {CLI} merge --new-cohort — галочки с нуля",
                f"поток тот же, поправлено название: {CLI} merge --force — галочки сохранятся"]))
        lost = losses(live, merged)
        if lost and not args.force:
            raise SystemExit("\n".join([*lines, "не мержу, пропадёт то, что есть только в живых данных:", *lost,
                                        f"поправь data/cohort-1.json или, если так и надо, {CLI} merge --force"]))
        return merged, [*lines, *(["  ! пропадает (--force):", *lost] if lost else [])]

    store(bucket, change, args.dry_run, same="живые данные уже совпадают с data/cohort-1.json — записывать нечего")


# --- копии и откат ---

def cmd_history(bucket, args):
    try:
        names = [name for name, _ in bucket.copies()][-args.count - 1:]
        with ThreadPoolExecutor(8) as pool:
            found = list(pool.map(lambda name: bucket.read(f"{HISTORY}{name}.json")[0], names))
        live, _ = bucket.read(LIVE)
    except (*TROUBLE, ElementTree.ParseError) as error:
        raise SystemExit(f"копии не прочитались ({reason(error)}) — повтори позже")
    if not names:
        raise SystemExit(f"в {HISTORY} копий нет")

    def readable(raw):
        try:
            data = json.loads(raw or b"")
        except ValueError:
            return None
        return None if shape_error(data) else data

    now, copies = readable(live), [readable(raw) for raw in found]
    rows, same = [], False
    for index in reversed(range(len(names))):
        # Самая старая из прочитанных нужна только для сравнения
        if len(names) - index > args.count:
            break
        data, older = copies[index], copies[index - 1] if index else None
        stamp = datetime.strptime(COPY_RE.match(names[index]).group(1), "%Y-%m-%dT%H-%M-%S").replace(tzinfo=timezone.utc)
        row = [names[index], f"{stamp.astimezone(MOSCOW):%d.%m %H:%M} МСК"]
        if data is None:
            rows.append([*row, "не читается", ""])
            continue
        notes = []
        if older and older["cohort"] == data["cohort"]:
            plus, minus = len(marks(data) - marks(older)), len(marks(older) - marks(data))
            notes += [" ".join(filter(None, [f"+{plus}" if plus else "", f"−{minus}" if minus else ""]))]
            notes += ["задания или ученики другие"] if structure_changes(older, data) else []
        if now and data["cohort"] != now["cohort"]:
            notes.append(data["cohort"])
        if now and data == now and not same:
            same = True
            notes.append("← сейчас на сайте")
        rows.append([*row, f"галочек {len(marks(data))}", ", ".join(filter(None, notes))])
    print("\n".join(["копии, новые сверху; +/− — к предыдущей:", *table(rows)]))
    if not now:
        print(f"  ! {LIVE} сейчас не читается или не похож на документ потока")
    elif not same:
        print(f"  ! того, что сейчас на сайте (галочек {len(marks(now))}), среди этих копий нет")
    print(f"вернуть: {CLI} restore <копия> --dry-run, затем без --dry-run")


def checkin_changes(old, new):
    lines = []
    names = {student["id"]: title(student) for data in (old, new) for student in data["students"]}
    there, here = marks(old), marks(new)
    for who, name in names.items():
        back = [item for item in new["checkins"].get(who, []) if (who, item) in here - there]
        gone = [item for item in old["checkins"].get(who, []) if (who, item) in there - here]
        if back or gone:
            lines.append(f"  {name}: " + "; ".join(filter(None, [
                f"вернётся {', '.join(unique(back))}" if back else "", f"снимется {', '.join(unique(gone))}" if gone else ""])))
    return lines


def cmd_restore(bucket, args):
    name = args.copy.removeprefix(HISTORY).removesuffix(".json")
    if not COPY_RE.match(name):
        raise SystemExit(f"«{args.copy}» не похоже на имя копии — список: {CLI} history")
    try:
        raw, _ = bucket.read(f"{HISTORY}{name}.json")
    except TROUBLE as error:
        raise SystemExit(f"копия не прочиталась ({reason(error)}) — ничего не записано, повтори позже")
    if raw is None:
        raise SystemExit(f"копии {name} нет — список: {CLI} history")
    data = parse(raw, f"копия {name}")

    def change(live):
        if live["cohort"].strip() != data["cohort"].strip() and not args.force:
            raise SystemExit(f"копия — «{data['cohort']}», а на сайте «{live['cohort']}»: ничего не записано\n"
                             f"если нужен именно тот поток: {CLI} restore {name} --force")
        structure = structure_changes(live, data)
        return data, [*checkin_changes(live, data), *(
            ["  ! копия возвращается целиком, с прежними заданиями и учениками; нынешние вернёт merge:", *structure]
            if structure else [])]

    # Правка здесь — «весь документ как в копии»: поверх чужого свежего сохранения её не повторяем
    store(bucket, change, args.dry_run, again=False, same="на сайте уже ровно эта копия — записывать нечего")


def count(text):
    value = int(text)
    if value < 1:
        raise ValueError
    return value


def add_commands(commands, bucket, source):
    """Добавить команды прогресса в hub.py; source — data/cohort-1.json."""
    show = commands.add_parser("progress", help="кто что сдал: сводка, ученик, задание или урок")
    show.add_argument("what", nargs="*", metavar="что", help="ученик (id, ник, имя), id задания или номер урока")
    show.set_defaults(run=partial(cmd_progress, bucket))

    def dry_run(parser):
        parser.add_argument("--dry-run", action="store_true", help="показать, что изменится, и ничего не записывать")

    for name, put, text in (("mark", True, "засчитать задания ученикам"), ("unmark", False, "снять галочки")):
        parser = commands.add_parser(name, help=text)
        parser.add_argument("tasks", nargs="+", metavar="задание",
                            help="id задания; hw3 — обязательная домашка после созвона 3; call3 — присутствие на созвоне 3")
        parser.add_argument("--for", dest="students", nargs="+", required=True, metavar="ученик",
                            help="кому: id, ник или имя; имя с пробелом — в кавычках")
        dry_run(parser)
        parser.set_defaults(run=partial(cmd_mark, bucket, source, put=put))

    parser = commands.add_parser("merge", help="задания, ученики и даты из data/cohort-1.json → живые данные")
    dry_run(parser)
    parser.add_argument("--force", action="store_true", help="мержить, даже если пропадут галочки, ученик или описание")
    parser.add_argument("--new-cohort", action="store_true", help="начался новый поток: галочки с нуля")
    parser.set_defaults(run=partial(cmd_merge, bucket, source))

    parser = commands.add_parser("history", help="последние копии живых данных")
    parser.add_argument("count", type=count, nargs="?", default=10, metavar="сколько", help="сколько показать, обычно 10")
    parser.set_defaults(run=partial(cmd_history, bucket))

    parser = commands.add_parser("restore", help="вернуть живые данные из копии")
    parser.add_argument("copy", metavar="копия", help="имя из history")
    dry_run(parser)
    parser.add_argument("--force", action="store_true", help="вернуть, даже если копия — от другого потока")
    parser.set_defaults(run=partial(cmd_restore, bucket))
