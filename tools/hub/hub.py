"""Хаб потока (index.html): записи, материалы и домашки по секретной ссылке.

Данные хаба приватные, а репозиторий публичный, поэтому в git они не попадают.
Рабочая копия лежит в live/hub/<ключ>/ (live/ в .gitignore), боевая — в бакете
по тому же пути. Ключ — имя папки; он же стоит в ссылке для учеников (?k=<ключ>).

    python tools/hub/hub.py init               создать ключ и заготовку hub.json
    python tools/hub/hub.py link [3]           ссылка для учеников; с номером — сразу на урок
    python tools/hub/hub.py check              проверить hub.json и файлы
    python tools/hub/hub.py homework 3 --show > hw.md   текст домашки как есть
    python tools/hub/hub.py homework 3 hw.md --due "до пятницы" --submit URL
    python tools/hub/hub.py chapters 3 [--clear]   оглавление урока из его расшифровки
    python tools/hub/hub.py push [--dry-run] [--overwrite]   залить в бакет то, что изменилось
    python tools/hub/hub.py pull [--files]     забрать hub.json (и файлы) из бакета

Галочки учеников и задания прогресса (live/data.json) — команды progress, mark, unmark,
merge, history и restore: они в progress.py рядом, ключ хаба им не нужен.

На новой машине папки хаба ещё нет — ключ берётся из ссылки в чате потока:

    python tools/hub/hub.py --key <ключ> pull --files

hub.json правится руками; длинный текст домашки проще внести командой homework,
оглавление записи — командой chapters: она читает раздел «## Оглавление»
расшифровки урока (материал text с файлом .md) со строками «- **00:46:52** — тема»;
время без часов («46:52») — минуты и секунды, как на YouTube и на странице.
push не затирает hub.json и файлы, которые в бакете поменяли из другой рабочей
копии: рядом с hub.json лежит .synced — sha256 боевого hub.json после последнего
pull или push. Залить своё поверх чужих правок: push --overwrite. Если в локальном
hub.json есть незалитые правки, pull --files его не трогает и только докачивает
файлы, которых нет.
Файлы уроков кладутся в live/hub/<ключ>/files/ и упоминаются в hub.json:
materials[].file, author.avatar, extras[].image, useful[].image.
"""
import argparse
import difflib
import hashlib
import json
import os
import re
import secrets
import shutil
import string
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timezone
from pathlib import Path

import progress

ROOT = Path(__file__).resolve().parents[2]
HUB_ROOT = ROOT / "live" / "hub"
# Данные гонки: страница прячет гонку, если поток в них назван иначе, чем в hub.json
DATA = ROOT / "data" / "cohort-1.json"
BUCKET = "students.ilia-pro-ai.com"
SITE = "https://students.ilia-pro-ai.com"

KEY_RE = re.compile(r"^[A-Za-z0-9]{16,64}$")
FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
URL_RE = re.compile(r"^https?://[^\s\"'<>]+$")

MATERIAL_TYPES = {"video", "slides", "pdf", "text", "clip", "link"}
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# Время главы — как TIMECODE_RE в js/hub.js: ЧЧ:ММ:СС (часы из одной-двух цифр)
# или две части — минуты и секунды, как в оглавлениях YouTube
TIME = r"(?:\d{1,2}:[0-5]\d|[0-5]?\d):[0-5]\d"
CHAPTER_TIME_RE = re.compile(rf"^{TIME}$")
LINK_IN_TEXT_RE = re.compile(r"https?://[^\s\"'<>)\]]+")
# Оглавление расшифровки: «## Оглавление», под ним строки «- **00:46:52** — тема»;
# тире любое, разметка вокруг времени не обязательна, у диапазона берётся начало
TOC_HEAD_RE = re.compile(r"^##\s+Оглавление\s*:?\s*$", re.IGNORECASE)
DASH = r"[-\u2010-\u2015\u2212]"
TOC_LINE_RE = re.compile(
    rf"^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*|__|`)?({TIME})(?:\s*{DASH}\s*{TIME})?(?:\*\*|__|`)?\s*{DASH}+\s*(\S.*?)\s*$")

# Ключи, которые читает страница (js/hub.js); любой другой — скорее всего опечатка
KNOWN_KEYS = {
    "hub": {"cohort", "period", "callTime", "author", "links", "weeks", "lessons", "useful", "updated"},
    "lesson": {"n", "week", "date", "title", "points", "materials", "extras", "homework", "chapters"},
    "material": {"type", "title", "note", "url", "file"},
    "homework": {"text", "due", "submit"},
    "author": {"name", "avatar"},
    "links": {"library", "playlist", "chat"},
    "extra": {"kind", "title", "note", "url", "image"},
    "useful": {"kind", "title", "note", "url", "image"},
}
# author.avatar и image в карточках идут в <img>
PICTURE_TYPES = (".webp", ".png", ".jpg")
# Из России открываются только через VPN, а ученики в основном там
VPN_HOSTS = ("claude.ai", "chatgpt.com")
MONTHS = ("января", "февраля", "марта", "апреля", "мая", "июня",
          "июля", "августа", "сентября", "октября", "ноября", "декабря")

# sha256 боевого hub.json после последнего pull или push этой копии; в бакет не уходит
SYNCED = ".synced"

# Боевые hub.json, которые заменил push из этой копии; в бакет не уходят
HISTORY = "history"

# Как назвать часть урока или hub.json, когда push объясняет расхождение с бакетом
LESSON_PARTS = {
    "title": "тема", "date": "дата", "week": "неделя", "points": "пункты", "materials": "материалы",
    "extras": "полезное к уроку", "homework": "домашка", "chapters": "оглавление",
}
ROOT_PARTS = {
    "cohort": "название потока", "period": "даты потока", "callTime": "время созвонов",
    "author": "автор", "links": "ссылки", "weeks": "недели", "useful": "«Полезное»",
}

# yc с Windows заливает всё как text/plain, поэтому тип задаётся явно
CONTENT_TYPES = {
    ".json": "application/json; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".pdf": "application/pdf",
    ".mp4": "video/mp4",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".webp": "image/webp",
    ".zip": "application/zip",
    ".html": "text/html; charset=utf-8",
}

SKELETON = {
    "cohort": "Поток #N",
    "period": "",
    "callTime": "17:00–19:00 МСК",
    "links": {"library": "https://library.ilia-pro-ai.com/"},
    "weeks": [],
    "lessons": [{"n": 1, "week": 1, "date": date.today().isoformat(), "title": "Тема первого созвона"}],
    "useful": [],
}


def hub_dirs():
    if not HUB_ROOT.exists():
        return []
    return sorted(p for p in HUB_ROOT.iterdir() if p.is_dir() and KEY_RE.match(p.name))


def hub_dir(key=None):
    """Папка хаба: по ключу из --key / HUB_KEY либо единственная в live/hub."""
    key = key or os.environ.get("HUB_KEY")
    if key:
        if not KEY_RE.match(key):
            raise SystemExit("ключ — 16–64 латинских букв и цифр")
        return HUB_ROOT / key
    found = hub_dirs()
    if not found:
        raise SystemExit(
            "хаба нет: python tools/hub/hub.py init, а на новой машине — "
            "python tools/hub/hub.py --key <ключ> pull --files (ключ — в ссылке из чата потока)"
        )
    if len(found) > 1:
        raise SystemExit("в live/hub несколько хабов — укажи --key")
    return found[0]


def load(directory):
    path = directory / "hub.json"
    if not path.exists():
        raise SystemExit(f"нет {path}")
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise SystemExit(f"{path}: не JSON — строка {error.lineno}, столбец {error.colno}: {error.msg}")


def dump(hub):
    return json.dumps(hub, ensure_ascii=False, indent=2) + "\n"


def save(directory, hub):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "hub.json").write_text(dump(hub), encoding="utf-8", newline="\n")


def link(directory, lesson=None):
    return f"{SITE}/?k={directory.name}" + (f"#lesson-{lesson}" if lesson is not None else "")


def race_cohort():
    """Название потока в data/cohort-1.json; None — если его не прочитать."""
    try:
        cohort = json.loads(DATA.read_text(encoding="utf-8")).get("cohort")
    except (OSError, ValueError, AttributeError):
        return None
    return cohort.strip() if isinstance(cohort, str) and cohort.strip() else None


def find_lesson(hub, number):
    lesson = next((item for item in hub.get("lessons", []) if isinstance(item, dict) and item.get("n") == number), None)
    if lesson is None:
        raise SystemExit(f"урока {number} нет в hub.json")
    return lesson


def toc_chapters(text, skipped=None):
    """Главы из раздела «## Оглавление» расшифровки: [{t, title}]; None — если раздела нет.

    skipped — список, куда сложить строки раздела, которые не прочитались как глава.
    """
    chapters = None
    for line in text.splitlines():
        if chapters is None:
            if TOC_HEAD_RE.match(line.strip()):
                chapters = []
            continue
        if re.match(r"^#{1,2}\s", line):
            break
        found = TOC_LINE_RE.match(line)
        # Страница показывает заголовок как есть, поэтому звёздочки разметки снимаются
        title = re.sub(r"^__|__$", "", found.group(2).replace("**", "")).strip() if found else ""
        if title:
            # Часы выравниваются до двух цифр; «46:52» — минуты и секунды — остаётся как написано
            parts = found.group(1).split(":")
            time = f"{int(parts[0]):02d}:{parts[1]}:{parts[2]}" if len(parts) == 3 else found.group(1)
            chapters.append({"t": time, "title": title})
        elif line.strip() and not line.lstrip().startswith("#") and skipped is not None:
            skipped.append(line.strip())
    return chapters


def hub_files(hub):
    """Все файлы, которые упоминает hub.json, парами (место, имя): по ним check проверяет, а pull забирает."""
    found = []

    def take(item, field, where):
        if isinstance(item, dict) and field in item:
            found.append((where, item[field]))

    def listed(value):
        return value if isinstance(value, list) else []

    if not isinstance(hub, dict):
        return found
    take(hub.get("author"), "avatar", "author.avatar")
    for index, lesson in enumerate(listed(hub.get("lessons"))):
        if not isinstance(lesson, dict):
            continue
        number = lesson.get("n")
        where = f"урок {number}" if isinstance(number, int) and number >= 1 else f"lessons[{index}]"
        for position, material in enumerate(listed(lesson.get("materials"))):
            take(material, "file", f"{where}.materials[{position}].file")
        for position, extra in enumerate(listed(lesson.get("extras"))):
            take(extra, "image", f"{where}.extras[{position}].image")
    for index, item in enumerate(listed(hub.get("useful"))):
        take(item, "image", f"useful[{index}].image")
    return found


def check(hub, directory, today=None):
    """Проверить hub.json: (ошибки, предупреждения, имена упомянутых файлов).

    today — с какой датой сверять прошедшие уроки (по умолчанию сегодня).
    """
    errors, warnings, used = [], [], set()
    if not isinstance(hub, dict):
        return ["hub.json: нужен объект {cohort, lessons, …}"], warnings, used
    today = today or date.today()

    def need_text(value, where):
        if not isinstance(value, str) or not value.strip():
            errors.append(f"{where}: нужен непустой текст")

    def need_url(value, where):
        if not isinstance(value, str) or not URL_RE.match(value):
            errors.append(f"{where}: нужна ссылка http(s)")
        else:
            vpn_only(value, where)

    def vpn_only(url, where):
        host = (urllib.parse.urlsplit(url).hostname or "").lower()
        for blocked in VPN_HOSTS:
            if host == blocked or host.endswith(f".{blocked}"):
                warnings.append(f"{where}: ссылка на {blocked} — из России открывается только через VPN")

    def need_file(name, where):
        if not isinstance(name, str) or not FILE_RE.match(name):
            errors.append(f"{where}: в имени только латиница, цифры, точка, дефис и подчёркивание")
        elif Path(name).suffix.lower() not in CONTENT_TYPES:
            errors.append(f"{where}: файлы «{Path(name).suffix or 'без расширения'}» бакет отдаст без типа — "
                          f"годятся {', '.join(CONTENT_TYPES)}")
        elif where.endswith(("avatar", ".image")) and Path(name).suffix.lower() not in PICTURE_TYPES:
            errors.append(f"{where}: тут нужна картинка {', '.join(PICTURE_TYPES)}, а не «{Path(name).suffix}»")
        elif not (directory / "files" / name).is_file():
            errors.append(f"{where}: нет файла files/{name} — положи его туда или забери из бакета: "
                          "python tools/hub/hub.py pull --files")
        else:
            used.add(name)

    def need_list(value, where, what):
        if isinstance(value, list):
            return value
        errors.append(f"{where}: нужен список {what}")
        return []

    def need_object(value, where, what):
        if not isinstance(value, dict):
            errors.append(f"{where}: нужен объект {what}")
        return isinstance(value, dict)

    def known_keys(item, kind, where):
        for name in item:
            if name not in KNOWN_KEYS[kind]:
                guess = difflib.get_close_matches(str(name), KNOWN_KEYS[kind], n=1)
                hint = f" — может, {guess[0]}?" if guess else ""
                warnings.append(f"{where}: незнакомый ключ «{name}», страница его не читает{hint}")

    known_keys(hub, "hub", "hub.json")
    need_text(hub.get("cohort"), "cohort")
    # Как otherCohort в js/hub.js: названия сравниваются точно, после обрезки пробелов
    ours, theirs = str(hub.get("cohort") or "").strip(), race_cohort()
    if ours and theirs and ours != theirs:
        warnings.append(f"cohort: «{ours}», а в data/cohort-1.json — «{theirs}»: "
                        "прогресс потока, выбор себя и «В зачёт прогресса» страница не покажет")
    author = hub.get("author")
    if author is not None:
        if not isinstance(author, dict):
            errors.append("author: нужен объект {name, avatar}")
        else:
            known_keys(author, "author", "author")
            need_text(author.get("name"), "author.name")
    links = hub.get("links", {})
    if not isinstance(links, dict):
        errors.append("links: нужен объект {имя: ссылка}")
    else:
        known_keys(links, "links", "links")
        for name, url in links.items():
            need_url(url, f"links.{name}")
    # Страница берёт название недели по номеру: из строки вместо списка вышла бы одна буква
    for index, week in enumerate(need_list(hub.get("weeks", []), "weeks", "названий недель")):
        if not isinstance(week, str):
            errors.append(f"weeks[{index}]: нужен текст — название недели")

    lessons = hub.get("lessons")
    if not isinstance(lessons, list) or not lessons:
        errors.append("lessons: нужен непустой список")
        lessons = []
    numbers = set()
    for index, lesson in enumerate(lessons):
        where = f"lessons[{index}]"
        if not need_object(lesson, where, "урока {n, date, title, …}"):
            continue
        number = lesson.get("n")
        if not isinstance(number, int) or number < 1:
            errors.append(f"{where}.n: нужен номер урока")
        else:
            where = f"урок {number}"
            if number in numbers:
                errors.append(f"{where}: номер повторяется")
            numbers.add(number)
        known_keys(lesson, "lesson", where)
        need_text(lesson.get("title"), f"{where}.title")
        # date.fromisoformat с Python 3.11 берёт и 20261211, а страница понимает только ГГГГ-ММ-ДД
        day = lesson.get("date")
        if not isinstance(day, str) or not DATE_RE.match(day):
            errors.append(f"{where}.date: нужна дата ГГГГ-ММ-ДД")
            day = None
        else:
            try:
                day = date.fromisoformat(day)
            except ValueError:
                errors.append(f"{where}.date: такой даты нет — {day}")
                day = None
        if "week" in lesson and (not isinstance(lesson["week"], int) or lesson["week"] < 1):
            errors.append(f"{where}.week: нужен номер недели")
        for point in need_list(lesson.get("points", []), f"{where}.points", "пунктов"):
            need_text(point, f"{where}.points")

        for position, material in enumerate(need_list(lesson.get("materials", []), f"{where}.materials", "материалов")):
            spot = f"{where}.materials[{position}]"
            if not need_object(material, spot, "{type, title, file или url}"):
                continue
            known_keys(material, "material", spot)
            if material.get("type") not in MATERIAL_TYPES:
                errors.append(f"{spot}.type: один из {', '.join(sorted(MATERIAL_TYPES))}")
            need_text(material.get("title"), f"{spot}.title")
            if ("file" in material) == ("url" in material):
                errors.append(f"{spot}: нужно одно из двух — file или url")
            elif "url" in material:
                need_url(material["url"], f"{spot}.url")
            if material.get("type") == "clip" and not str(material.get("file", "")).lower().endswith(".mp4"):
                errors.append(f"{spot}: выжимка (clip) играет прямо на странице — нужен file с роликом .mp4")

        for position, extra in enumerate(need_list(lesson.get("extras", []), f"{where}.extras", "карточек")):
            spot = f"{where}.extras[{position}]"
            if not need_object(extra, spot, "{kind, title, url, image}"):
                continue
            known_keys(extra, "extra", spot)
            need_text(extra.get("title"), f"{spot}.title")
            need_url(extra.get("url"), f"{spot}.url")

        homework = lesson.get("homework")
        if homework is not None and need_object(homework, f"{where}.homework", "{text, due, submit}"):
            known_keys(homework, "homework", f"{where}.homework")
            need_text(homework.get("text"), f"{where}.homework.text")
            for url in LINK_IN_TEXT_RE.findall(str(homework.get("text", ""))):
                vpn_only(url, f"{where}.homework.text")
            if "submit" in homework:
                need_url(homework["submit"], f"{where}.homework.submit")

        chapters = need_list(lesson["chapters"], f"{where}.chapters", "глав [{t, title}]") if "chapters" in lesson else []
        for position, chapter in enumerate(chapters):
            spot = f"{where}.chapters[{position}]"
            if not need_object(chapter, spot, "{t, title}"):
                continue
            if not isinstance(chapter.get("t"), str) or not CHAPTER_TIME_RE.match(chapter["t"]):
                errors.append(f"{spot}.t: нужно время ЧЧ:ММ:СС или ММ:СС")
            need_text(chapter.get("title"), f"{spot}.title")

        # Как isOpen в js/hub.js: без материалов, карточек и домашки вкладка заперта
        opened = lesson.get("materials") or lesson.get("extras") or lesson.get("homework")
        if day and day < today and not opened:
            warnings.append(f"{where} прошёл {day.day} {MONTHS[day.month - 1]}, а вкладка под замком")

    for index, item in enumerate(need_list(hub.get("useful", []), "useful", "карточек")):
        if not need_object(item, f"useful[{index}]", "{kind, title, url, image}"):
            continue
        known_keys(item, "useful", f"useful[{index}]")
        need_text(item.get("title"), f"useful[{index}].title")
        need_url(item.get("url"), f"useful[{index}].url")

    for where, name in hub_files(hub):
        need_file(name, where)

    files = directory / "files"
    if files.exists():
        for path in sorted(files.iterdir()):
            if path.is_file() and path.name not in used:
                warnings.append(f"files/{path.name}: не упомянут в hub.json — в бакет не уйдёт")
    # Одна и та же ссылка в тексте домашки не должна повторять предупреждение
    return errors, list(dict.fromkeys(warnings)), used


def report(errors, warnings):
    for line in warnings:
        print(f"  ! {line}")
    for line in errors:
        print(f"  ✗ {line}")


def yc_bin():
    candidates = (os.environ.get("YC_BIN"), shutil.which("yc"), Path.home() / "yandex-cloud" / "bin" / "yc.exe")
    for candidate in candidates:
        if candidate and Path(candidate).exists():
            return str(candidate)
    raise SystemExit("не нашёл yc — задай путь в переменной YC_BIN")


def upload(local, key, cache_control):
    """Один файл с явным ключом через «/»: рекурсивная заливка с Windows ломает ключи."""
    content_type = CONTENT_TYPES.get(local.suffix.lower(), "application/octet-stream")
    subprocess.run(
        [yc_bin(), "storage", "s3", "cp", str(local), f"s3://{BUCKET}/{key}",
         "--content-type", content_type, "--cache-control", cache_control],
        check=True, stdout=subprocess.DEVNULL,
    )


def remote_size(url):
    """Размер файла на сайте, None — если его там нет."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD"), timeout=30) as response:
            return int(response.headers.get("Content-Length", -1))
    except urllib.error.HTTPError as error:
        if error.code in (403, 404):
            return None
        raise


def fetch(url):
    """Содержимое файла с сайта, None — если его там нет."""
    try:
        with urllib.request.urlopen(f"{url}?t={secrets.token_hex(4)}", timeout=60) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        if error.code in (403, 404):
            return None
        raise


def parse_remote(data):
    """Боевой hub.json; None — если сайт отдал не объект JSON (например, страницу ошибки)."""
    try:
        value = json.loads(data)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def without_stamp(hub):
    return {name: value for name, value in hub.items() if name != "updated"}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_synced(directory):
    path = directory / SYNCED
    return path.read_text(encoding="utf-8").strip() if path.exists() else None


def mark_synced(directory, data):
    """Запомнить, какой hub.json сейчас в бакете: push по нему узнаёт правки из другой копии."""
    (directory / SYNCED).write_text(digest(data) + "\n", encoding="utf-8", newline="\n")


def keep_copy(directory, data):
    """Сохранить боевой hub.json перед заменой: текст урока, который затёрли, иначе не вернуть."""
    folder = directory / HISTORY
    folder.mkdir(exist_ok=True)
    name = f"{datetime.now(timezone.utc):%Y-%m-%dT%H-%M-%S-%f}.json"
    (folder / name).write_bytes(data)
    return name


def and_list(names):
    return names[0] if len(names) == 1 else f"{', '.join(names[:-1])} и {names[-1]}"


def hub_diff(remote, local):
    """Чем боевой hub.json отличается от локального — по урокам, словами."""

    def by_number(hub):
        lessons = hub.get("lessons") if isinstance(hub, dict) else None
        if not isinstance(lessons, list):
            return {}
        return {item["n"]: item for item in lessons if isinstance(item, dict) and isinstance(item.get("n"), int)}

    def filled(lesson, name):
        return lesson.get(name) not in (None, "", [], {})

    lines = []
    there, here = by_number(remote), by_number(local)
    for number in sorted(set(there) | set(here)):
        if number not in here:
            lines.append(f"в бакете есть урок {number}, локально его нет")
            continue
        if number not in there:
            lines.append(f"локально есть урок {number}, в бакете его нет")
            continue
        old, new = there[number], here[number]
        names = list(LESSON_PARTS) + sorted((set(old) | set(new)) - set(LESSON_PARTS) - {"n"})
        only_there = [LESSON_PARTS.get(name, name) for name in names if filled(old, name) and not filled(new, name)]
        only_here = [LESSON_PARTS.get(name, name) for name in names if filled(new, name) and not filled(old, name)]
        changed = [LESSON_PARTS.get(name, name) for name in names
                   if filled(old, name) and filled(new, name) and old[name] != new[name]]
        if only_there:
            lines.append(f"в бакете у урока {number} есть {and_list(only_there)}, локально нет")
        if changed:
            lines.append(f"у урока {number} различаются: {', '.join(changed)}")
        if only_here:
            lines.append(f"локально у урока {number} есть {and_list(only_here)}, в бакете нет")

    if isinstance(remote, dict) and isinstance(local, dict):
        rest = sorted((set(remote) | set(local)) - {"lessons", "updated"})
        changed = [ROOT_PARTS.get(name, name) for name in rest if remote.get(name) != local.get(name)]
        if changed:
            lines.append(f"вне уроков различаются: {', '.join(changed)}")
    return lines or ["различаются мелочи — например, порядок уроков"]


def guard_bucket(remote, hub, directory, overwrite):
    """hub.json в бакете меняли не из этой копии: показать, что пропадёт, и без --overwrite не заливать."""
    found = hub_diff(remote, hub) if remote is not None else ["hub.json в бакете не читается как JSON"]
    lines = "\n".join(f"  - {line}" for line in found)
    fresh = read_synced(directory) is None
    if overwrite:
        # Без .synced не узнать, чьи это правки, — может, свои
        why = "эта папка с бакетом ещё не сверялась, различия" if fresh else "а его меняли из другой рабочей копии"
        print(f"  ! затираю hub.json в бакете локальным (--overwrite), {why}:\n{lines}")
        return
    if fresh:
        why = "эта папка ещё не сверялась с бакетом (нет файла .synced), а hub.json в бакете отличается от локального"
    else:
        why = "hub.json в бакете поменяли после последнего pull или push из этой папки — похоже, из другой рабочей копии"
    # Нечитаемый боевой hub.json забирать бессмысленно — его можно только затереть
    take = ("забрать боевой: python tools/hub/hub.py pull --force --files (локальные правки пропадут — перенеси их заново)\n"
            if remote is not None else "")
    raise SystemExit(
        f"не заливаю: {why}\n{lines}\n{take}"
        "затереть боевой локальным: python tools/hub/hub.py push --overwrite"
    )


def guard_files(names, directory, overwrite):
    """Бакет менялся не из этой копии, а файлы там другого размера: может, их обновили — без --overwrite не затирать."""
    listed = ", ".join(names)
    if overwrite:
        print(f"  ! затираю файлы в бакете локальными (--overwrite): {listed}")
        return
    if read_synced(directory) is None:
        why = "эта папка ещё не сверялась с бакетом (нет файла .synced)"
    else:
        why = "бакет обновляли после последнего pull или push из этой папки — похоже, из другой рабочей копии"
    raise SystemExit(
        f"не заливаю: {why}, а эти файлы там другого размера, чем здесь: {listed}\n"
        "забрать боевые: python tools/hub/hub.py pull --force --files (эти файлы заменятся боевыми — свои положи заново)\n"
        "затереть боевые локальными: python tools/hub/hub.py push --overwrite"
    )


def megabytes(size):
    return f"{size / 1e6:.1f} МБ"


def cmd_init(args):
    existing = hub_dirs()
    if existing:
        raise SystemExit(
            f"хаб уже есть: live/hub/{existing[0].name}\n"
            "для нового потока сначала убери старую папку из live/hub — у нового хаба будет новый ключ"
        )
    alphabet = string.ascii_letters + string.digits
    directory = HUB_ROOT / "".join(secrets.choice(alphabet) for _ in range(22))
    (directory / "files").mkdir(parents=True)
    save(directory, SKELETON)
    print(f"создан {directory / 'hub.json'}")
    print(f"ссылка после push: {link(directory)}")


def cmd_link(args):
    directory = hub_dir(args.key)
    if args.lesson is not None:
        find_lesson(load(directory), args.lesson)
    print(link(directory, args.lesson))


def cmd_check(args):
    directory = hub_dir(args.key)
    errors, warnings, used = check(load(directory), directory)
    report(errors, warnings)
    if errors:
        raise SystemExit(1)
    print(f"hub.json в порядке, файлов: {len(used)}")


def cmd_homework(args):
    directory = hub_dir(args.key)
    hub = load(directory)
    lesson = find_lesson(hub, args.lesson)
    if args.show:
        homework = lesson.get("homework") or {}
        if not homework.get("text"):
            raise SystemExit(f"у урока {args.lesson} домашки нет")
        for name, value in (("срок", homework.get("due")), ("сдавать", homework.get("submit"))):
            if value:
                print(f"{name}: {value}", file=sys.stderr)
        print(homework["text"])
        return
    if args.clear:
        lesson.pop("homework", None)
    else:
        homework = lesson.get("homework") or {}
        if args.file:
            if not Path(args.file).is_file():
                raise SystemExit(f"нет файла {args.file}")
            try:
                homework["text"] = Path(args.file).read_text(encoding="utf-8-sig").strip()
            except UnicodeDecodeError:
                raise SystemExit(f"{args.file} не в UTF-8 — пересохрани его в UTF-8")
        if args.due is not None:
            homework["due"] = args.due
        if args.submit is not None:
            homework["submit"] = args.submit
        lesson["homework"] = {name: value for name, value in homework.items() if value}
    save(directory, hub)
    print(f"урок {args.lesson}: домашка {'убрана' if args.clear else 'записана'} — дальше check и push")


def cmd_chapters(args):
    directory = hub_dir(args.key)
    hub = load(directory)
    lesson = find_lesson(hub, args.lesson)
    if args.clear:
        lesson.pop("chapters", None)
        save(directory, hub)
        print(f"урок {args.lesson}: оглавление убрано — дальше check и push")
        return
    materials = lesson.get("materials")
    names = [m["file"] for m in (materials if isinstance(materials, list) else [])
             if isinstance(m, dict) and m.get("type") == "text" and str(m.get("file", "")).lower().endswith(".md")]
    if not names:
        raise SystemExit(f"у урока {args.lesson} нет расшифровки — материала типа text с файлом .md")
    # Конспект может стоять перед расшифровкой: берётся первый файл, где есть оглавление
    chapters, skipped, trouble = None, [], []
    for name in names:
        path = directory / "files" / name
        if not path.is_file():
            trouble.append(f"нет файла files/{name} — забери файлы: python tools/hub/hub.py pull --files")
            continue
        try:
            chapters = toc_chapters(path.read_text(encoding="utf-8-sig"), skipped)
        except UnicodeDecodeError:
            trouble.append(f"files/{name} не в UTF-8 — пересохрани его в UTF-8")
            continue
        if chapters is not None:
            break
    if chapters is None:
        raise SystemExit(trouble[0] if trouble else
                         f"в {and_list([f'files/{name}' for name in names])} нет раздела «## Оглавление»")
    examples = "; ".join(f"«{line if len(line) <= 70 else line[:69] + '…'}»" for line in skipped[:3])
    if not chapters:
        raise SystemExit(f"в разделе «## Оглавление» файла files/{name} нет строк вида «- **00:46:52** — тема»"
                         + (f"\nне прочитались: {examples}" if examples else ""))
    lesson["chapters"] = chapters
    save(directory, hub)
    print(f"урок {args.lesson}: записано глав — {len(chapters)}, дальше check и push")
    if skipped:
        print(f"  ! в оглавлении пропущено строк — {len(skipped)}, не похожих на «- **00:46:52** — тема»: {examples}")


def cmd_push(args):
    directory = hub_dir(args.key)
    hub = load(directory)
    errors, warnings, used = check(hub, directory)
    report(errors, warnings)
    if errors:
        raise SystemExit(1)

    prefix = f"live/hub/{directory.name}"
    # Сверка с бакетом — до заливки файлов, чтобы при отказе ничего не уехало
    remote = fetch(f"{SITE}/{prefix}/hub.json")
    there = None if remote is None else parse_remote(remote)
    same = there is not None and without_stamp(there) == without_stamp(hub)
    # Бакет менялся после последнего pull или push из этой папки (или она с ним ещё не сверялась)
    moved = remote is not None and digest(remote) != read_synced(directory)
    if moved and not same:
        guard_bucket(there, hub, directory, args.overwrite)

    sizes = {name: remote_size(f"{SITE}/{prefix}/files/{name}") for name in sorted(used)}
    # Файл другой копии может поменяться и при том же hub.json: в нём сменится только дата
    differ = [name for name, size in sizes.items() if size not in (None, (directory / "files" / name).stat().st_size)]
    if moved and differ:
        guard_files(differ, directory, args.overwrite)

    changed = False
    for name, size in sizes.items():
        local = directory / "files" / name
        if not args.force and size == local.stat().st_size:
            print(f"  = {name}")
            continue
        changed = True
        print(f"  ↑ {name} ({megabytes(local.stat().st_size)})")
        if not args.dry_run:
            upload(local, f"{prefix}/files/{name}", "public, max-age=86400")

    if same and not changed:
        print("в бакете уже то же самое — заливать нечего")
        if not args.dry_run:
            mark_synced(directory, remote)
    else:
        print("  ↑ hub.json")
        if there is not None and not same:
            print("\n".join(f"    - {line}" for line in hub_diff(there, hub)))
        if not args.dry_run:
            copy = keep_copy(directory, remote) if remote is not None and not same else None
            hub["updated"] = date.today().isoformat()
            save(directory, hub)
            upload(directory / "hub.json", f"{prefix}/hub.json", "no-cache")
            # yc принял файл — в бакете он; запоздалое чтение ниже не должно выдать свой push за чужой
            mark_synced(directory, (directory / "hub.json").read_bytes())
            if fetch(f"{SITE}/{prefix}/hub.json") != (directory / "hub.json").read_bytes():
                raise SystemExit("залил, но сайт отдаёт другой hub.json — проверь бакет")
            if copy:
                print(f"вернуть прежнее: cp live/hub/*/{HISTORY}/{copy} live/hub/*/hub.json, затем push")
    if args.dry_run:
        print("это была проверка (--dry-run): в бакет ничего не ушло")
    print(link(directory))


def cmd_pull(args):
    directory = hub_dir(args.key)
    prefix = f"{SITE}/live/hub/{directory.name}"
    remote = fetch(f"{prefix}/hub.json")
    if remote is None:
        raise SystemExit("в бакете нет хаба с таким ключом")
    target = directory / "hub.json"
    # Локальные правки не трогаем; с --files докачиваем только недостающие файлы — например, после pull --force.
    # Файл, который не меняли после последнего pull или push, — не правки: он просто отстал от другой машины
    edited = target.exists() and digest(target.read_bytes()) != read_synced(directory)
    keep = edited and target.read_bytes() != remote and not args.force
    if keep and not args.files:
        raise SystemExit(
            "локальный hub.json отличается от боевого — возможно, в нём незалитые правки\n"
            "затереть локальный боевым: pull --force"
        )
    hub = load(directory) if keep else parse_remote(remote)
    if hub is None:
        raise SystemExit("hub.json в бакете не читается как JSON — ничего не забираю\n"
                         "залить локальный поверх: python tools/hub/hub.py push --overwrite")
    (directory / "files").mkdir(parents=True, exist_ok=True)
    if keep:
        print("локальный hub.json отличается от боевого — его не трогаю, забираю только файлы, которых нет\n"
              "затереть локальный боевым: pull --force --files")
    else:
        target.write_bytes(remote)
        mark_synced(directory, remote)
        print(f"hub.json → {target}")
    if args.files:
        # Имя из бакета становится путём на диске, поэтому только безопасные имена
        names = {name for _, name in hub_files(hub) if isinstance(name, str) and FILE_RE.match(name)}
        for name in sorted(names):
            local = directory / "files" / name
            if local.exists() and (keep or local.stat().st_size == remote_size(f"{prefix}/files/{name}")):
                continue
            data = fetch(f"{prefix}/files/{name}")
            if data is None:
                print(f"  ! files/{name}: в бакете нет")
                continue
            local.write_bytes(data)
            print(f"  ↓ {name} ({megabytes(len(data))})")


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Хаб потока: данные главной страницы")
    parser.add_argument("--key", help="ключ хаба, если в live/hub их несколько или папки ещё нет")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("init", help="создать ключ и заготовку hub.json").set_defaults(run=cmd_init)
    link_parser = commands.add_parser("link", help="ссылка для учеников; с номером урока — сразу на урок")
    link_parser.add_argument("lesson", type=int, nargs="?", help="номер урока")
    link_parser.set_defaults(run=cmd_link)
    commands.add_parser("check", help="проверить hub.json и файлы").set_defaults(run=cmd_check)

    homework = commands.add_parser("homework", help="записать домашку урока из файла .md")
    homework.add_argument("lesson", type=int, help="номер урока")
    homework.add_argument("file", nargs="?", help="файл с текстом домашки (разметка как в Telegram)")
    homework.add_argument("--due", help="срок сдачи, например «до пятницы»")
    homework.add_argument("--submit", help="ссылка, куда сдавать")
    homework.add_argument("--clear", action="store_true", help="убрать домашку урока")
    homework.add_argument("--show", action="store_true", help="напечатать текст домашки, ничего не меняя")
    homework.set_defaults(run=cmd_homework)

    chapters = commands.add_parser("chapters", help="оглавление урока из раздела «## Оглавление» его расшифровки")
    chapters.add_argument("lesson", type=int, help="номер урока")
    chapters.add_argument("--clear", action="store_true", help="убрать оглавление урока")
    chapters.set_defaults(run=cmd_chapters)

    push = commands.add_parser("push", help="залить в бакет то, что изменилось")
    push.add_argument("--dry-run", action="store_true", help="показать, что уйдёт, и ничего не заливать")
    push.add_argument("--force", action="store_true", help="перезалить файлы, даже если размер совпал")
    push.add_argument("--overwrite", action="store_true",
                      help="затереть боевой hub.json локальным, даже если его меняли из другой копии")
    push.set_defaults(run=cmd_push)

    pull = commands.add_parser("pull", help="забрать hub.json из бакета")
    pull.add_argument("--files", action="store_true", help="забрать и файлы уроков")
    pull.add_argument("--force", action="store_true", help="затереть локальный hub.json боевым")
    pull.set_defaults(run=cmd_pull)

    progress.add_commands(commands, progress.Bucket(SITE, BUCKET, yc_bin), DATA)

    args = parser.parse_args(argv)
    try:
        args.run(args)
    except subprocess.CalledProcessError as error:
        # Что успело уехать, повторный push сверит по размеру и не повторит
        raise SystemExit(f"yc не смог залить файл (код {error.returncode}), его сообщение выше — "
                         "повтори push: что уже залито, второй раз не поедет")
    except urllib.error.HTTPError as error:
        raise SystemExit(f"сайт ответил {error.code} — повтори позже")
    except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
        raise SystemExit(f"сайт не отвечает ({getattr(error, 'reason', error)}) — проверь сеть и повтори")


if __name__ == "__main__":
    main()
