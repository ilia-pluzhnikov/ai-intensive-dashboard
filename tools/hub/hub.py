"""Хаб потока (hub.html): записи, материалы и домашки по секретной ссылке.

Данные хаба приватные, а репозиторий публичный, поэтому в git они не попадают.
Рабочая копия лежит в live/hub/<ключ>/ (live/ в .gitignore), боевая — в бакете
по тому же пути. Ключ — имя папки; он же стоит в ссылке для учеников (?k=<ключ>).

    python tools/hub/hub.py init               создать ключ и заготовку hub.json
    python tools/hub/hub.py link               ссылка для учеников
    python tools/hub/hub.py check              проверить hub.json и файлы
    python tools/hub/hub.py homework 3 hw.md --due "до пятницы" --submit URL
    python tools/hub/hub.py push [--dry-run]   залить в бакет то, что изменилось
    python tools/hub/hub.py pull [--files]     забрать hub.json (и файлы) из бакета

hub.json правится руками; длинный текст домашки проще внести командой homework.
push не затирает hub.json, который в бакете поменяли из другой рабочей копии:
рядом с hub.json лежит .synced — sha256 боевого hub.json после последнего pull
или push. Залить свой поверх чужих правок: push --overwrite.
Файлы уроков кладутся в live/hub/<ключ>/files/ и упоминаются в hub.json:
materials[].file, author.avatar, extras[].image, useful[].image.
"""
import argparse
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
import urllib.request
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HUB_ROOT = ROOT / "live" / "hub"
BUCKET = "students.ilia-pro-ai.com"
SITE = "https://students.ilia-pro-ai.com"

KEY_RE = re.compile(r"^[A-Za-z0-9]{16,64}$")
FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
URL_RE = re.compile(r"^https?://[^\s\"'<>]+$")

MATERIAL_TYPES = {"video", "slides", "pdf", "text", "clip", "link"}

# sha256 боевого hub.json после последнего pull или push этой копии; в бакет не уходит
SYNCED = ".synced"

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
        raise SystemExit("хаба нет: python tools/hub/hub.py init (или pull --key <ключ>)")
    if len(found) > 1:
        raise SystemExit("в live/hub несколько хабов — укажи --key")
    return found[0]


def load(directory):
    path = directory / "hub.json"
    if not path.exists():
        raise SystemExit(f"нет {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def dump(hub):
    return json.dumps(hub, ensure_ascii=False, indent=2) + "\n"


def save(directory, hub):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "hub.json").write_text(dump(hub), encoding="utf-8", newline="\n")


def link(directory):
    return f"{SITE}/hub.html?k={directory.name}"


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


def check(hub, directory):
    """Проверить hub.json: (ошибки, предупреждения, имена упомянутых файлов)."""
    errors, warnings, used = [], [], set()

    def need_text(value, where):
        if not isinstance(value, str) or not value.strip():
            errors.append(f"{where}: нужен непустой текст")

    def need_url(value, where):
        if not isinstance(value, str) or not URL_RE.match(value):
            errors.append(f"{where}: нужна ссылка http(s)")

    def need_file(name, where):
        if not isinstance(name, str) or not FILE_RE.match(name):
            errors.append(f"{where}: в имени только латиница, цифры, точка, дефис и подчёркивание")
        elif not (directory / "files" / name).is_file():
            errors.append(f"{where}: нет файла files/{name}")
        else:
            used.add(name)

    need_text(hub.get("cohort"), "cohort")
    author = hub.get("author")
    if author is not None:
        if not isinstance(author, dict):
            errors.append("author: нужен объект {name, avatar}")
        else:
            need_text(author.get("name"), "author.name")
    links = hub.get("links", {})
    if not isinstance(links, dict):
        errors.append("links: нужен объект {имя: ссылка}")
    else:
        for name, url in links.items():
            need_url(url, f"links.{name}")

    lessons = hub.get("lessons")
    if not isinstance(lessons, list) or not lessons:
        errors.append("lessons: нужен непустой список")
        lessons = []
    numbers = set()
    for index, lesson in enumerate(lessons):
        where = f"lessons[{index}]"
        number = lesson.get("n")
        if not isinstance(number, int) or number < 1:
            errors.append(f"{where}.n: нужен номер урока")
        else:
            where = f"урок {number}"
            if number in numbers:
                errors.append(f"{where}: номер повторяется")
            numbers.add(number)
        need_text(lesson.get("title"), f"{where}.title")
        try:
            date.fromisoformat(lesson.get("date"))
        except (TypeError, ValueError):
            errors.append(f"{where}.date: нужна дата ГГГГ-ММ-ДД")
        if "week" in lesson and (not isinstance(lesson["week"], int) or lesson["week"] < 1):
            errors.append(f"{where}.week: нужен номер недели")
        for point in lesson.get("points", []):
            need_text(point, f"{where}.points")

        for position, material in enumerate(lesson.get("materials", [])):
            spot = f"{where}.materials[{position}]"
            if material.get("type") not in MATERIAL_TYPES:
                errors.append(f"{spot}.type: один из {', '.join(sorted(MATERIAL_TYPES))}")
            need_text(material.get("title"), f"{spot}.title")
            if ("file" in material) == ("url" in material):
                errors.append(f"{spot}: нужно одно из двух — file или url")
            elif "url" in material:
                need_url(material["url"], f"{spot}.url")

        for position, extra in enumerate(lesson.get("extras", [])):
            spot = f"{where}.extras[{position}]"
            need_text(extra.get("title"), f"{spot}.title")
            need_url(extra.get("url"), f"{spot}.url")

        homework = lesson.get("homework")
        if homework is not None:
            need_text(homework.get("text"), f"{where}.homework.text")
            if "submit" in homework:
                need_url(homework["submit"], f"{where}.homework.submit")

    for index, item in enumerate(hub.get("useful", [])):
        need_text(item.get("title"), f"useful[{index}].title")
        need_url(item.get("url"), f"useful[{index}].url")

    for where, name in hub_files(hub):
        need_file(name, where)

    files = directory / "files"
    if files.exists():
        for path in sorted(files.iterdir()):
            if path.is_file() and path.name not in used:
                warnings.append(f"files/{path.name}: не упомянут в hub.json — в бакет не уйдёт")
    return errors, warnings, used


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
    lines = "\n".join(f"  - {line}" for line in hub_diff(remote, hub))
    if overwrite:
        print(f"  ! затираю hub.json в бакете локальным (--overwrite), а там есть чужие правки:\n{lines}")
        return
    if read_synced(directory) is None:
        why = "эта папка ещё не сверялась с бакетом (нет файла .synced), а hub.json в бакете отличается от локального"
    else:
        why = "hub.json в бакете поменяли после последнего pull или push из этой папки — похоже, из другой рабочей копии"
    raise SystemExit(
        f"не заливаю: {why}\n{lines}\n"
        "забрать боевой: python tools/hub/hub.py pull --force (локальные правки пропадут — перенеси их заново)\n"
        "затереть боевой локальным: python tools/hub/hub.py push --overwrite"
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
    print(link(hub_dir(args.key)))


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
    lesson = next((item for item in hub.get("lessons", []) if item.get("n") == args.lesson), None)
    if lesson is None:
        raise SystemExit(f"урока {args.lesson} нет в hub.json")
    if args.clear:
        lesson.pop("homework", None)
    else:
        homework = lesson.get("homework") or {}
        if args.file:
            homework["text"] = Path(args.file).read_text(encoding="utf-8").strip()
        if args.due is not None:
            homework["due"] = args.due
        if args.submit is not None:
            homework["submit"] = args.submit
        lesson["homework"] = {name: value for name, value in homework.items() if value}
    save(directory, hub)
    print(f"урок {args.lesson}: домашка {'убрана' if args.clear else 'записана'} — дальше check и push")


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
    same = remote is not None and without_stamp(json.loads(remote)) == without_stamp(hub)
    if remote is not None and not same and digest(remote) != read_synced(directory):
        guard_bucket(json.loads(remote), hub, directory, args.overwrite)

    changed = False
    for name in sorted(used):
        local = directory / "files" / name
        if not args.force and remote_size(f"{SITE}/{prefix}/files/{name}") == local.stat().st_size:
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
        if not args.dry_run:
            hub["updated"] = date.today().isoformat()
            save(directory, hub)
            upload(directory / "hub.json", f"{prefix}/hub.json", "no-cache")
            if fetch(f"{SITE}/{prefix}/hub.json") != (directory / "hub.json").read_bytes():
                raise SystemExit("залил, но сайт отдаёт другой hub.json — проверь бакет")
            mark_synced(directory, (directory / "hub.json").read_bytes())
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
    if target.exists() and target.read_bytes() != remote and not args.force:
        raise SystemExit(
            "локальный hub.json отличается от боевого — возможно, в нём незалитые правки\n"
            "затереть локальный боевым: pull --force"
        )
    hub = json.loads(remote)
    (directory / "files").mkdir(parents=True, exist_ok=True)
    target.write_bytes(remote)
    mark_synced(directory, remote)
    print(f"hub.json → {target}")
    if args.files:
        # Имя из бакета становится путём на диске, поэтому только безопасные имена
        names = {name for _, name in hub_files(hub) if isinstance(name, str) and FILE_RE.match(name)}
        for name in sorted(names):
            local = directory / "files" / name
            if local.exists() and local.stat().st_size == remote_size(f"{prefix}/files/{name}"):
                continue
            data = fetch(f"{prefix}/files/{name}")
            if data is None:
                print(f"  ! files/{name}: в бакете нет")
                continue
            local.write_bytes(data)
            print(f"  ↓ {name} ({megabytes(len(data))})")


def main(argv=None):
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description="Хаб потока: данные для hub.html")
    parser.add_argument("--key", help="ключ хаба, если в live/hub их несколько или папки ещё нет")
    commands = parser.add_subparsers(dest="command", required=True)

    commands.add_parser("init", help="создать ключ и заготовку hub.json").set_defaults(run=cmd_init)
    commands.add_parser("link", help="ссылка для учеников").set_defaults(run=cmd_link)
    commands.add_parser("check", help="проверить hub.json и файлы").set_defaults(run=cmd_check)

    homework = commands.add_parser("homework", help="записать домашку урока из файла .md")
    homework.add_argument("lesson", type=int, help="номер урока")
    homework.add_argument("file", nargs="?", help="файл с текстом домашки (разметка как в Telegram)")
    homework.add_argument("--due", help="срок сдачи, например «до пятницы»")
    homework.add_argument("--submit", help="ссылка, куда сдавать")
    homework.add_argument("--clear", action="store_true", help="убрать домашку урока")
    homework.set_defaults(run=cmd_homework)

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

    args = parser.parse_args(argv)
    args.run(args)


if __name__ == "__main__":
    main()
