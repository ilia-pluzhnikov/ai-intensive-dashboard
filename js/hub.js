/**
 * Hub (index.html): recordings, materials and homework of the cohort
 *
 * The hub is private. Its data lives in the bucket at live/hub/<key>/hub.json
 * (files next to it, in files/), and the key arrives in the link: ?k=<key>.
 * Without a working key the page shows nothing but a note. A key that worked
 * is remembered in localStorage and, once it surely is, removed from the
 * address bar, so it never shows on a shared screen. Only a refusal (403/404)
 * forgets a key; a failed load offers to try again. The data is written by
 * tools/hub/hub.py.
 *
 * Lessons are tabs: exactly one is selected, a lesson that has nothing to
 * show yet is locked. A lesson new to the student opens first, otherwise the
 * tab they were on; both are remembered per hub. Homework reads as
 * a chat: messages from the teacher, the student's move beside them.
 *
 * The dragon race is drawn here in the site's own style from the live data
 * the admin page saves (live/data.json); the math is js/race.js. The dragon
 * is a cutout rig (layers and pivots: tools/hub/dragon_cut.py, motion:
 * css/hub.css); its shots come from the hunter in js/dragon.js.
 *
 * A student may mark themselves on the track. The choice stays on the device,
 * per hub, and never leaves the browser; it lights their lane, opens a card of
 * the tasks with no mark yet and puts marks on the lesson's tasks.
 *
 * Pure helpers are covered by tests/hub.test.js; the browser gets window.Hub.
 */
(function (root) {
  const KEY_RE = /^[A-Za-z0-9]{16,64}$/;
  const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
  const URL_RE = /^https?:\/\/[^\s"'<>]+$/;
  const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
  const STORE_KEY = 'hub-key';
  // Per hub: these and ":<key>" name the tab a student was on and the newest lesson they saw
  const STORE_LESSON = 'hub-lesson';
  const STORE_LATEST = 'hub-latest';
  // Per hub too: the id of the student who chose themselves on the track, on this device only
  const STORE_ME = 'hub-me';

  // The race: live data only. The repo copy has no checkins and would draw everyone at zero
  const RACE_URL = './live/data.json';
  const AVATAR_PATH = './assets/avatars/';
  // What waits at the finish, under the track
  const PRIZE = 'Ученик с&nbsp;самым большим количеством баллов забирает $100 на&nbsp;подписку';
  const AVATAR_RE = /^[\w .()-]+\.(?:webp|png|jpe?g)$/i;
  // From this position (%) the name hangs left of the avatar, so it never runs past the finish
  const NAME_FLIP_AT = 55;
  // From this position (%) the dragon's tag hangs left of its line, clear of the finish tag;
  // on a phone the two would meet at about 63%
  const FRONT_NEAR_AT = 60;
  // The run from the start line takes this long; the dragon holds fire until it ends
  const INTRO_MS = 2600;
  // The drawer's head is fully shrunk once its body has scrolled this far (px)
  const SHRINK_PX = 120;
  const STATE_NOTES = {
    fresh: 'впереди дракона',
    stressed: 'дракон близко',
    bitten: 'дракон догнал',
    victory: 'на финише',
    dropped: 'выбыл',
  };

  const Race = typeof module !== 'undefined' && module.exports ? require('./race.js') : root.Race;

  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const MONTHS_SHORT = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const WEEKDAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  const WEEKDAYS_SHORT = ['Вс', 'Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];

  // Outline icons, 24×24, stroke = currentColor (design system §9)
  const ICONS = {
    play: '<circle cx="12" cy="12" r="9"/><path d="M10 8.5l5.5 3.5-5.5 3.5z"/>',
    slides: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 16v4M8 20h8"/>',
    file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
    text: '<path d="M4 6h16M4 12h16M4 18h10"/>',
    link: '<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>',
    out: '<path d="M7 17L17 7M8 7h9v9"/>',
    down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    crown: '<path d="M4 19h16M5 15L3.5 7l5 3.5L12 5l3.5 5.5 5-3.5L19 15z"/>',
    flag: '<path d="M6 21V4M6 4h11l-2.5 4 2.5 4H6"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    // a task of the chosen student: marked — a tick in a circle, not yet — an empty circle
    done: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16.2 9.5"/>',
    todo: '<circle cx="12" cy="12" r="8"/>',
  };

  // Material type → icon of its tile; "clip" is an inline player, not a tile
  const MATERIAL_ICONS = { video: 'play', slides: 'slides', pdf: 'file', text: 'text', link: 'link' };

  const EXTERNAL = 'target="_blank" rel="noopener noreferrer"';

  // Google Fonts; index.html only warms up the connections (preconnect)
  const FONTS_URL = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600&family=Montserrat:wght@700&display=swap';

  /**
   * The fonts' stylesheet, added by the script: a <link> in index.html would hold
   * the page, this script included, until Google answers. Until then the text
   * shows in a fallback font
   */
  function loadFonts(doc) {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = FONTS_URL;
    doc.head.append(link);
  }

  function esc(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function icon(name, extra) {
    return `<svg class="ico${extra ? ` ${extra}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" `
      + `stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  }

  /** Keys worth trying: the one from the link first, then the remembered one */
  function keyCandidates(fromLink, stored) {
    const valid = [fromLink, stored].filter(k => typeof k === 'string' && KEY_RE.test(k));
    return [...new Set(valid)];
  }

  /** ?k= → its leading letters and digits: a dot or a bracket glued on from the chat message is not the key */
  function keyFromLink(raw) {
    const match = /^[A-Za-z0-9]+/.exec(raw || '');
    return match ? match[0] : null;
  }

  // A load that hangs on a poor mobile network gives up after this long and offers to try again
  const LOAD_MS = 15000;

  /** The promise, or a failure once `ms` have passed without an answer */
  function within(promise, ms) {
    let timer;
    const late = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer in ${ms} ms`)), ms);
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  }

  /**
   * Tries the keys in turn; fetchHub(key) answers as fetch does. A key opens
   * the hub (ok), is refused — 403 or 404, the link is dead — or fails: the
   * network, no answer in time, any other status, broken JSON. A refusal moves
   * on to the next key; a failure ends the search, so a flaky network never
   * passes for a dead link and the link of a new cohort never falls back to
   * the remembered hub of an old one. `cause` of a failure: server (it answered
   * with an error) or network. `denied` lists the refused keys: only those are
   * safe to forget; none without keys.
   */
  async function findHub(keys, fetchHub, wait = LOAD_MS) {
    const denied = [];
    const read = async key => {
      const response = await fetchHub(key);
      if (response.status === 403 || response.status === 404) return { refused: true };
      if (!response.ok) return { status: response.status };
      return { hub: await response.json() };
    };
    for (const key of keys) {
      let got;
      try {
        got = await within(read(key), wait);
      } catch (error) {
        return { status: 'failed', cause: 'network', denied, error };
      }
      if (got.refused) {
        denied.push(key);
        continue;
      }
      if (got.status) return { status: 'failed', cause: 'server', denied, error: new Error(`HTTP ${got.status}`) };
      const { hub } = got;
      if (hub && typeof hub === 'object' && Array.isArray(hub.lessons)) return { status: 'ok', key, hub, denied };
      return { status: 'failed', cause: 'server', denied, error: new Error('hub.json has no lessons') };
    }
    return { status: denied.length ? 'denied' : 'none', denied };
  }

  /**
   * What a load leaves on the device: the keys to forget — refused ones only, a
   * failed load forgets nothing — the key to remember and whether the link's key
   * may leave the address: once it opened the hub or was refused, never while it
   * merely failed, so a reload tries it again
   */
  function settleKeys(found, fromLink) {
    const ok = found.status === 'ok';
    return {
      forget: found.denied.slice(),
      remember: ok ? found.key : null,
      hide: ok && (!fromLink || fromLink === found.key || found.denied.includes(fromLink)),
    };
  }

  /** "2026-12-08" → "8 декабря" (short: "8 дек") */
  function formatDate(iso, short) {
    const m = ISO_RE.exec(iso || '');
    const month = m && (short ? MONTHS_SHORT : MONTHS)[Number(m[2]) - 1];
    return month ? `${Number(m[3])} ${month}` : '';
  }

  /** "2026-12-08" → "вторник" (short: "Вт"); counted in UTC, so no timezone shifts the day */
  function weekday(iso, short) {
    const m = ISO_RE.exec(iso || '');
    if (!m) return '';
    const day = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))).getUTCDay();
    return (short ? WEEKDAYS_SHORT : WEEKDAYS)[day];
  }

  /** A lesson is open once it has anything to show; until then its tab is locked */
  function isOpen(lesson) {
    return (lesson.materials || []).length > 0 || (lesson.extras || []).length > 0 || Boolean(lesson.homework);
  }

  /**
   * The tab selected on arrival: the open lesson from the link; else the newest
   * open lesson when it is newer than any this student has seen (a first visit
   * included); else the tab they were on last time; else the newest open one.
   * `seen` is the highest open lesson they have seen, as lessonMemory keeps it
   */
  function pickLesson(lessons, { linked, remembered, seen } = {}) {
    const open = lessons.filter(isOpen);
    const find = n => (n === null || n === undefined || n === '' ? null : open.find(l => Number(l.n) === Number(n)));
    const newest = open.reduce((top, l) => (!top || Number(l.n) > Number(top.n) ? l : top), null);
    const fresh = newest && !(Number(seen) >= Number(newest.n)) ? newest : null;
    const lesson = find(linked) || fresh || find(remembered) || newest;
    return lesson ? Number(lesson.n) : null;
  }

  /**
   * #lesson-3 in the address → "3", a link to the lesson. Null when the page wrote
   * it itself: a press on a tab marks its own hash in history.state ({ hubTab }),
   * and a reload or a restored browser tab must still open a lesson newer than any seen
   */
  function linkFromAddress(hash, state) {
    const match = /^#lesson-(\d+)$/.exec(hash || '');
    if (!match) return null;
    return state && Number(state.hubTab) === Number(match[1]) ? null : match[1];
  }

  /**
   * What a student saw in one hub, kept apart from other hubs: the tab they were
   * on and the highest open lesson they have seen. `storage` reads and writes as
   * localStorage does
   */
  function lessonMemory(storage, key) {
    const tabName = `${STORE_LESSON}:${key}`;
    const seenName = `${STORE_LATEST}:${key}`;
    return {
      tab: () => storage.getItem(tabName),
      seen: () => storage.getItem(seenName),
      remember(n) {
        storage.setItem(tabName, String(Number(n)));
        if (!(Number(storage.getItem(seenName)) >= Number(n))) storage.setItem(seenName, String(Number(n)));
      },
    };
  }

  /** Who looks at this hub on this device: the id of the student they chose; null forgets it */
  function meMemory(storage, key) {
    const name = `${STORE_ME}:${key}`;
    return {
      get: () => storage.getItem(name) || null,
      set: id => storage.setItem(name, id ? String(id) : null),
    };
  }

  /**
   * A refused key leaves the device whole: the remembered key, when it is this one,
   * and every record named after it. `storage` reads and writes as writeStored does
   */
  function forgetKey(storage, key) {
    if (storage.getItem(STORE_KEY) === key) storage.setItem(STORE_KEY, null);
    [STORE_LESSON, STORE_LATEST, STORE_ME].forEach(name => storage.setItem(`${name}:${key}`, null));
  }

  // Moscow keeps UTC+3 all year: the calls are set in its time
  const MSK_OFFSET = 3 * 60;
  const pad2 = n => String(n).padStart(2, '0');

  /** The lesson's call is behind us in Moscow; a call time that does not read lasts all day */
  function callOver(lesson, now, call) {
    if (!ISO_RE.test(lesson.date || '') || !now) return false;
    return lesson.date < now.date || (lesson.date === now.date && Boolean(call) && now.minutes >= call.end);
  }

  /**
   * Why a locked tab does not open: until its call is over — when it will; after
   * it — the recording is on its way. `now` is the Moscow moment (moscowNow)
   */
  function lockedNote(lesson, now, call) {
    const n = Number(lesson.n);
    const when = formatDate(lesson.date);
    if (when && callOver(lesson, now, call)) return `Урок ${n} откроется, когда появится запись`;
    return `Урок ${n} откроется после созвона${when ? ` ${when}` : ''}`;
  }

  /** "17:00–19:00 МСК" → { start, end } in minutes of the Moscow day; null when it does not read */
  function parseCallTime(text) {
    const m = /(\d{1,2})[:.](\d{2})\s*[–—-]\s*(\d{1,2})[:.](\d{2})/.exec(text || '');
    if (!m) return null;
    const [h1, m1, h2, m2] = m.slice(1).map(Number);
    const start = h1 * 60 + m1;
    const end = h2 * 60 + m2;
    if (h1 > 23 || h2 > 24 || m1 > 59 || m2 > 59 || end <= start || end > 24 * 60) return null;
    return { start, end };
  }

  /** A moment → the day ("2026-12-11") and the minute of that day in Moscow, whatever the device's zone */
  function moscowNow(moment) {
    const t = new Date(moment.getTime() + MSK_OFFSET * 60000);
    return {
      date: `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`,
      minutes: t.getUTCHours() * 60 + t.getUTCMinutes(),
    };
  }

  /**
   * The upcoming call: the first lesson whose call is not over in Moscow, open or not —
   * homework posted ahead must not skip the call. A call time that does not read lasts all day
   */
  function nextLesson(lessons, now, call) {
    const lesson = lessons.find(l => ISO_RE.test(l.date || '') && !callOver(l, now, call));
    return lesson ? lesson.n : null;
  }

  /**
   * The head of the hero card: what the call is to today, and its day. "Сегодня"
   * holds for the student too: only when the call starts on the device's own day
   * (`here`, localDays; without it the device keeps Moscow's day)
   */
  function callHeading(lesson, now, call, here) {
    const date = `${weekday(lesson.date, true)}, ${formatDate(lesson.date)}`;
    if (lesson.date !== now.date) return { label: 'Следующий созвон', date };
    if (call && now.minutes >= call.start) return { label: 'Созвон идёт сейчас', date };
    const today = !here || here.today === here.callDay;
    return { label: today ? 'Сегодня созвон' : 'Следующий созвон', date };
  }

  /**
   * The device's own day now and the day the call starts on by its clock;
   * null when the call time did not read. offsetOf(moment) as in localCallTime
   */
  function localDays(iso, call, moment, offsetOf) {
    const m = ISO_RE.exec(iso || '');
    if (!m || !call) return null;
    const start = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + (call.start - MSK_OFFSET) * 60000;
    const day = utc => new Date(utc + offsetOf(new Date(utc)) * 60000).toISOString().slice(0, 10);
    return { today: day(moment.getTime()), callDay: day(start) };
  }

  /**
   * A moment → a date whose own clock shows Moscow time. The race math reads
   * dates by the device's clock; fed this, it counts the days of the cohort as
   * the calls do, so the track is not over while the last call is still on
   */
  function moscowClock(moment) {
    const t = new Date(moment.getTime() + MSK_OFFSET * 60000);
    return new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(),
      t.getUTCHours(), t.getUTCMinutes(), t.getUTCSeconds(), t.getUTCMilliseconds());
  }

  /**
   * The call by the device's clock: "21:00–23:00", with the day when it falls on
   * another one; '' when the device keeps Moscow time or the time did not read.
   * offsetOf(moment) is the device's offset from UTC in minutes, east positive
   */
  function localCallTime(iso, call, offsetOf) {
    const m = ISO_RE.exec(iso || '');
    if (!m || !call) return '';
    const day = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    const startUtc = day + (call.start - MSK_OFFSET) * 60000;
    const endUtc = day + (call.end - MSK_OFFSET) * 60000;
    const offset = offsetOf(new Date(startUtc));
    if (offset === MSK_OFFSET) return '';
    const local = (utc, shift) => new Date(utc + shift * 60000);
    const clock = t => `${pad2(t.getUTCHours())}:${pad2(t.getUTCMinutes())}`;
    const start = local(startUtc, offset);
    const startIso = start.toISOString().slice(0, 10);
    const time = `${clock(start)}–${clock(local(endUtc, offsetOf(new Date(endUtc))))}`;
    // the number keeps to its month when the line wraps
    return startIso === iso ? time : `${time}, ${formatDate(startIso).replace(' ', ' ')}`;
  }

  /** Where a material leads: a file of the hub or an external http(s) link */
  function materialHref(material, base) {
    if (material.file) return FILE_RE.test(material.file) ? `${base}files/${material.file}` : null;
    return URL_RE.test(material.url || '') ? material.url : null;
  }

  // ЧЧ:ММ:СС or ММ:СС; with hours the minutes take two digits
  const TIMECODE_RE = /^(?:(\d{1,2}):([0-5]\d)|([0-5]?\d)):([0-5]\d)$/;
  const YOUTUBE_HOST_RE = /^(?:youtu\.be|(?:[\w-]+\.)?youtube\.com)$/i;

  /** "00:46:52" → 2812, the second of the recording a chapter starts at; null when it does not read */
  function timecodeSeconds(t) {
    const m = TIMECODE_RE.exec(String(t || '').trim());
    if (!m) return null;
    return Number(m[1] || 0) * 3600 + Number(m[2] || m[3]) * 60 + Number(m[4]);
  }

  /**
   * The recording at a given second: YouTube (youtu.be or youtube.com) takes
   * t in seconds; the URL API keeps the rest of the link. Null for any other
   * address — a chapter then stays plain text
   */
  function momentUrl(url, seconds) {
    if (!URL_RE.test(url || '') || !Number.isFinite(seconds) || seconds < 0) return null;
    let link;
    try {
      link = new URL(url);
    } catch (error) {
      return null;
    }
    if (!YOUTUBE_HOST_RE.test(link.hostname)) return null;
    link.searchParams.set('t', String(Math.floor(seconds)));
    return link.href;
  }

  /** "28 глав": the word agrees with the number — 1 глава, 2 главы, 5 глав */
  function chapterCount(n) {
    const tens = n % 100;
    const ones = n % 10;
    let word = 'глав';
    if (tens < 11 || tens > 14) {
      if (ones === 1) word = 'глава';
      else if (ones >= 2 && ones <= 4) word = 'главы';
    }
    return `${n} ${word}`;
  }

  const RULE_RE = /^[—–-]{3,}$/;
  const STEP_RE = /^(\*\*)?(\d{1,2})[.)]\s+(.+)$/;
  const BULLET_RE = /^[-•]\s+(.+)$/;
  const HEADING_RE = /^\*\*([^*]{1,80})\*\*$/;

  /**
   * Homework text → messages of a chat, each a list of blocks:
   *   { type: 'heading', text }            a paragraph that is one bold line
   *   { type: 'steps', items: [{ n, lead, body }] }   lines that start with "1."
   *   { type: 'bullets', items }           lines that start with "- "
   * An indented "- " is a point inside the item above it, so is the rest of its lines:
   * the item keeps them as lines of its own, listItem draws them
   *   { type: 'text', lines }              everything else
   * A line of dashes or a heading starts a new message; so does plain text
   * that follows a list under a heading — that is already the next thought.
   */
  function parseHomework(source) {
    const text = String(source).replace(/\u0000/g, '').replace(/\r\n?/g, '\n')
      // a line of dashes stands alone, even when it is glued to the paragraph above
      .replace(/^[ \t]*[—–-]{3,}[ \t]*$/gm, '\n\n———\n\n');
    const messages = [];
    let message = null;
    const open = () => { message = []; messages.push(message); };

    const add = block => {
      if (!message) open();
      let last = message[message.length - 1];
      const afterList = last && (last.type === 'steps' || last.type === 'bullets');
      if (block.type === 'text' && afterList && message[0].type === 'heading') {
        open();
        last = null;
      }
      // steps split by blank lines are still one list
      if (last && last.type === block.type && block.type !== 'text') last.items.push(...block.items);
      else message.push(block);
    };

    // One more line of a list's last item
    const goOn = (list, line) => {
      const at = list.items.length - 1;
      if (list.type === 'steps') list.items[at].body.push(line);
      else list.items[at] += `\n${line}`;
    };
    const isList = block => Boolean(block) && (block.type === 'steps' || block.type === 'bullets');

    text.split(/\n{2,}/).forEach(paragraph => {
      const raw = paragraph.split('\n').filter(line => line.trim());
      const lines = raw.map(line => line.trim());
      if (!lines.length) return;
      if (lines.length === 1 && RULE_RE.test(lines[0])) {
        message = null;
        return;
      }
      if (lines.length === 1 && HEADING_RE.test(lines[0]) && !STEP_RE.test(lines[0])) {
        open();
        message.push({ type: 'heading', text: HEADING_RE.exec(lines[0])[1].trim() });
        return;
      }
      const blocks = [];
      // How far the point inside an item is indented: a line further right goes on with it
      let inner = -1;
      lines.forEach((line, i) => {
        const indent = /^\s*/.exec(raw[i])[0].replace(/\t/g, '    ').length;
        // A blank line does not end an item: an indented paragraph under it is still its part
        const last = blocks[blocks.length - 1] || (indent >= 2 && message ? message[message.length - 1] : undefined);
        const step = STEP_RE.exec(line);
        const bullet = BULLET_RE.exec(line);
        if (indent >= 2 && isList(last) && !step) {
          if (bullet) inner = indent;
          else if (indent <= inner) inner = -1;
          goOn(last, bullet ? `- ${bullet[1]}` : `${inner >= 0 ? '  ' : ''}${line}`);
          return;
        }
        inner = -1;
        if (step) {
          // "**7. Title**" keeps its bold, the number moves to the badge
          const item = { n: Number(step[2]), lead: (step[1] || '') + step[3], body: [] };
          if (last && last.type === 'steps') last.items.push(item);
          else blocks.push({ type: 'steps', items: [item] });
        } else if (bullet) {
          if (last && last.type === 'bullets') last.items.push(bullet[1]);
          else blocks.push({ type: 'bullets', items: [bullet[1]] });
        } else if (isList(last)) goOn(last, line);
        else if (last && last.type === 'text') last.lines.push(line);
        else blocks.push({ type: 'text', lines: [line] });
      });
      blocks.forEach(add);
    });
    return messages.filter(blocks => blocks.length);
  }

  /**
   * The lines of a list's item: text and the points inside it, in their order. "- " starts
   * a point, a line with a space ahead goes on with it (parseHomework); `text` wraps the rest
   */
  function listItem(lines, text) {
    const parts = [];
    lines.forEach(line => {
      const last = parts[parts.length - 1];
      const point = /^- (.*)$/.exec(line);
      if (point && last && last.points) last.points.push(point[1]);
      else if (point) parts.push({ points: [point[1]] });
      else if (/^ /.test(line) && last && last.points) last.points[last.points.length - 1] += `\n${line.trim()}`;
      else if (last && last.lines) last.lines.push(line.trim());
      else parts.push({ lines: [line.trim()] });
    });
    return parts.map(part => (part.points
      ? `<ul class="bullets">${part.points.map(point => `<li>${renderInline(point)}</li>`).join('')}</ul>`
      : text(renderInline(part.lines.join('\n'))))).join('');
  }

  function renderBlock(block) {
    if (block.type === 'heading') return `<h5 class="bubble__title">${renderInline(block.text)}</h5>`;
    if (block.type === 'steps') {
      return `<ol class="steps">${block.items.map(item => `
        <li value="${item.n}">
          <span class="steps__n">${item.n}</span>
          <div class="steps__body">
            <p>${renderInline(item.lead)}</p>
            ${listItem(item.body, html => `<p class="steps__more">${html}</p>`)}
          </div>
        </li>`).join('')}</ol>`;
    }
    if (block.type === 'bullets') {
      return `<ul class="bullets">${block.items.map(item => `<li>${listItem(item.split('\n'), html => html)}</li>`).join('')}</ul>`;
    }
    return `<p>${renderInline(block.lines.join('\n'))}</p>`;
  }

  /**
   * Telegram-flavoured markdown inside one block → HTML: **bold**, __italic__,
   * `code`, [label](url), bare links, a line break. Everything is escaped
   * first; only http(s) links become anchors.
   */
  function renderInline(text) {
    // Finished pieces wait in the stash, out of reach of the rules that follow:
    // "__" inside a link address must not turn into italics
    const stash = [];
    const keep = html => `\u0000${stash.push(html) - 1}\u0000`;
    const anchor = url => `<a href="${url}" ${EXTERNAL}>`;

    let html = esc(text);
    html = html.replace(/`([^`\n]+)`/g, (_, code) => keep(`<code>${code}</code>`));
    html = html.replace(
      /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|https?:\/\/[^\s<]+/g,
      (match, label, url) => {
        if (url) return `${keep(anchor(url))}${label}${keep('</a>')}`;
        // Sentence punctuation right after a bare link is not part of it
        const tail = (/(?:[.,;:!?)]|&quot;|&#039;)+$/.exec(match) || [''])[0];
        const bare = tail ? match.slice(0, -tail.length) : match;
        return keep(`${anchor(bare)}${bare}</a>`) + tail;
      }
    );
    html = html.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__([^_\n]+)__/g, '<em>$1</em>');
    html = html.replace(/\n/g, '<br>');
    return html.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[Number(i)]);
  }

  /** What the "copy for the agent" button puts on the clipboard */
  function homeworkText(lesson) {
    const hw = lesson.homework;
    const head = `Домашка к уроку ${lesson.n}: ${lesson.title}`;
    return [head, hw.due ? `Срок: ${hw.due}` : '', hw.text].filter(Boolean).join('\n\n');
  }

  /** Tries the ways to copy in turn; true once one worked. A way may throw or answer false */
  async function copyText(text, ways) {
    for (const way of ways) {
      try {
        if (await way(text)) return true;
      } catch (error) { /* the next way */ }
    }
    return false;
  }

  // ---- Markup ----

  /** `when` is the head of the call card (callHeading) and `local`, the call by the device's clock */
  function renderHero(hub, next, when) {
    const links = hub.links || {};
    const quick = [['playlist', 'Плейлист записей'], ['chat', 'Чат потока']]
      .filter(([name]) => URL_RE.test(links[name] || ''))
      .map(([name, title]) => `<a class="text-btn" href="${esc(links[name])}" ${EXTERNAL}>${title} ${icon('out')}</a>`)
      .join('');
    const local = next && when.local ? `<span class="next-card__local">по&nbsp;твоему времени ${esc(when.local)}</span>` : '';
    const call = next ? `
      <p class="next-card__label">${when.label}</p>
      <p class="next-card__date">${when.date}</p>
      ${hub.callTime ? `<p class="next-card__time">${esc(hub.callTime)}${local}</p>` : ''}
      <p class="next-card__topic">${esc(next.title)}</p>` : '';
    const card = call || quick ? `
      <aside class="next-card" aria-label="${next ? when.label : 'Ссылки потока'}">
        ${call}
        ${quick ? `<div class="next-card__links">${quick}</div>` : ''}
      </aside>` : '';

    return `
      <section class="hero">
        <div class="container hero__grid">
          <div>
            <p class="eyebrow">AI Advanced${hub.cohort ? ` · ${esc(hub.cohort)}` : ''}</p>
            <h1>Материалы потока</h1>
            <p class="hero__lead">Записи созвонов, материалы к&nbsp;ним, домашки и&nbsp;прогресс потока&nbsp;— всё в&nbsp;одном месте</p>
          </div>
          ${card}
        </div>
      </section>`;
  }

  /**
   * One tab per lesson; a lesson that is not open yet is a tab under a lock. It
   * is aria-disabled rather than disabled, so a press on it can say when it opens:
   * the line under the tabs. `now` is the Moscow moment, `call` the call's time
   */
  function renderTabs(lessons, selected, now, call) {
    const tabs = lessons.map(lesson => {
      const n = Number(lesson.n);
      const date = formatDate(lesson.date, true);
      if (!isOpen(lesson)) {
        return `
          <button class="tab" type="button" role="tab" id="tab-${n}" aria-selected="false" aria-disabled="true" tabindex="-1"
            data-locked="${n}" title="${esc(lockedNote(lesson, now, call))}">
            <span class="tab__name">Урок ${n}</span>
            <span class="tab__date">${icon('lock')}${date}</span>
          </button>`;
      }
      const on = n === Number(selected);
      return `
        <button class="tab" type="button" role="tab" id="tab-${n}" data-lesson="${n}"
          aria-selected="${on}" aria-controls="lesson-panel" tabindex="${on ? 0 : -1}">
          <span class="tab__name">Урок ${n}</span>
          <span class="tab__date">${date}</span>
        </button>`;
    });
    return `<div class="tabs" role="tablist" aria-label="Уроки потока">${tabs.join('')}</div>
          <p class="tabs__hint" id="tabs-hint" role="status"></p>`;
  }

  /**
   * titled: false when the clip's title already stands as the heading of its column;
   * chapters: how many the recording has — its tile then carries the way to them
   */
  function renderMaterial(material, base, { titled = true, chapters = 0 } = {}) {
    const href = materialHref(material, base);
    if (!href) return '';

    if (material.type === 'clip') {
      // Title, then what it is, then the player
      const caption = [
        titled ? `<strong class="clip__title">${esc(material.title)}</strong>` : '',
        material.note ? `<span class="clip__note">${esc(material.note)}</span>` : '',
      ].join('');
      return `
        <figure class="clip"${titled ? '' : ` aria-label="${esc(material.title)}"`}>
          ${caption ? `<figcaption class="clip__caption">${caption}</figcaption>` : ''}
          <video controls preload="metadata" src="${esc(href)}"></video>
        </figure>`;
    }

    // A text file is taken along to the agent, the rest opens in a new tab
    const download = Boolean(material.file) && material.type === 'text';
    const tileIcon = `<span class="mat__icon">${icon(MATERIAL_ICONS[material.type] || 'link')}</span>`;
    const note = material.note ? `<span class="mat__note">${esc(material.note)}</span>` : '';

    // A link cannot hold a button: the tile is a box, its link covers it whole from under the button
    if (chapters) {
      return `
      <div class="mat mat--rec">
        ${tileIcon}
        <span class="mat__text">
          <a class="mat__title mat__link" href="${esc(href)}" ${EXTERNAL}>${esc(material.title)}</a>
          ${note}
          ${chaptersButton(chapters)}
        </span>
        ${icon('out', 'mat__go')}
      </div>`;
    }

    return `
      <a class="mat" href="${esc(href)}" ${download ? `download="${esc(material.file)}"` : EXTERNAL}>
        ${tileIcon}
        <span class="mat__text">
          <span class="mat__title">${esc(material.title)}</span>
          ${note}
        </span>
        ${icon(download ? 'down' : 'out', 'mat__go')}
      </a>`;
  }

  /** The recording's chapters; one without a time that reads or without a title is left out */
  function lessonChapters(lesson) {
    return (Array.isArray(lesson.chapters) ? lesson.chapters : [])
      .filter(c => c && timecodeSeconds(c.t) !== null && String(c.title || '').trim());
  }

  /** The recording the chapters belong to: the first video with a link */
  function recordingOf(lesson) {
    return (lesson.materials || []).find(m => m.type === 'video' && URL_RE.test(m.url || ''));
  }

  function chaptersButton(count) {
    return `<button class="text-btn mat__chapters" type="button" data-chapters-open aria-haspopup="dialog" aria-controls="chapters">Оглавление&nbsp;· ${chapterCount(count)}</button>`;
  }

  /**
   * What the chapters' dialog holds: a call runs for hours, a row leads to its moment of
   * the recording when that is on YouTube; otherwise the rows are plain text
   */
  function renderChapters(lesson) {
    const chapters = lessonChapters(lesson);
    if (!chapters.length) return '';
    const video = recordingOf(lesson);
    const hrefs = chapters.map(c => (video ? momentUrl(video.url, timecodeSeconds(c.t)) : null));
    const rows = chapters.map((c, i) => {
      const inner = `<span class="chapters__t">${esc(String(c.t).trim())}</span><span class="chapters__title">${esc(String(c.title).trim())}</span>`;
      return hrefs[i]
        ? `<li><a class="chapters__row" href="${esc(hrefs[i])}" ${EXTERNAL}>${inner}</a></li>`
        : `<li><span class="chapters__row">${inner}</span></li>`;
    });
    return `
        <div class="drawer__head">
          <div class="drawer__heading">
            <h2 class="drawer__title" id="chapters-title" tabindex="-1" autofocus>Оглавление записи</h2>
            <p class="drawer__lead">${chapterCount(chapters.length)}${hrefs.some(Boolean) ? '. Нажми на&nbsp;тему&nbsp;— запись откроется с&nbsp;этого места' : ''}</p>
          </div>
          <button class="drawer__close" type="button" aria-label="Закрыть">${icon('close')}</button>
        </div>
        <div class="drawer__body">
          <ol class="chapters__list">${rows.join('')}</ol>
        </div>`;
  }

  /** A picture that lives with the hub's files: the frame of an extra, the cover of an article */
  function renderPicture(item, base, className) {
    const src = item.image ? materialHref({ file: item.image }, base) : null;
    return src ? `<span class="${className}"><img src="${esc(src)}" alt="" loading="lazy"></span>` : '';
  }

  /** Extras of a lesson: things worth a try besides the homework — a trainer, a demo; each with a frame */
  function renderExtras(lesson, base) {
    const cards = (lesson.extras || []).filter(extra => URL_RE.test(extra.url || '')).map(extra => {
      const picture = renderPicture(extra, base, 'extra__pic');
      return `
        <a class="extra${picture ? '' : ' extra--plain'}" href="${esc(extra.url)}" ${EXTERNAL}>
          ${picture}
          <span class="extra__text">
            ${extra.kind ? `<span class="kind-label">${esc(extra.kind)}</span>` : ''}
            <span class="extra__title">${esc(extra.title)}</span>
            ${extra.note ? `<span class="extra__note">${esc(extra.note)}</span>` : ''}
            <span class="extra__go">Открыть ${icon('out')}</span>
          </span>
        </a>`;
    });
    if (!cards.length) return '';
    return `
      <section class="block">
        <h4 class="block__title">Полезное к&nbsp;уроку</h4>
        <div class="extras">${cards.join('')}</div>
      </section>`;
  }

  /** Homework as a chat: the teacher's messages on the left, the student's move on the right */
  function renderHomework(lesson, hub, base) {
    const hw = lesson.homework;
    if (!hw) {
      return `
        <section class="block">
          <h4 class="block__title">Домашка</h4>
          <p class="chat__none">К&nbsp;этому уроку домашки нет</p>
        </section>`;
    }
    const n = Number(lesson.n);
    const author = (hub && hub.author) || {};
    const name = String(author.name || 'Илья').trim();
    const photo = author.avatar ? materialHref({ file: author.avatar }, base) : null;
    const face = photo
      ? `<img src="${esc(photo)}" alt="" width="44" height="44">`
      : esc(name.charAt(0).toUpperCase());
    const bubbles = parseHomework(hw.text || '').map((blocks, index) => `
      <div class="bubble">
        ${index === 0 ? `<p class="bubble__author">${esc(name)}</p>` : ''}
        ${blocks.map(renderBlock).join('')}
      </div>`).join('');
    const submit = URL_RE.test(hw.submit || '')
      ? `<a class="btn btn--primary" href="${esc(hw.submit)}" ${EXTERNAL}>Сдать в&nbsp;чате</a>`
      : '';
    return `
      <section class="block" aria-label="Домашка к уроку ${n}">
        <div class="block__head">
          <h4 class="block__title">Домашка</h4>
          ${hw.due ? `<span class="pill">${esc(hw.due)}</span>` : ''}
        </div>
        <div class="chat">
          <div class="chat__thread">
            <span class="chat__avatar" aria-hidden="true">${face}</span>
            <div class="chat__messages">${bubbles}</div>
          </div>
          <div class="chat__reply">
            ${submit}
            <button class="btn btn--secondary" type="button" data-copy-hw="${n}">Скопировать для агента</button>
            <p class="chat__hint">Задание копируется текстом: отдай его агенту вместе с&nbsp;расшифровкой созвона</p>
            <p class="sr-only" role="status"></p>
          </div>
        </div>
      </section>`;
  }

  /** The panel of the selected tab, top to bottom: what the lesson is, materials, a recap, extras, homework */
  function renderLesson(lesson, hub, base) {
    const n = Number(lesson.n);
    const week = Number(lesson.week) || 0;
    const weekName = week ? ((hub && hub.weeks) || [])[week - 1] : '';
    const eyebrow = [`Урок ${n}`, week ? `Неделя ${week}` : '', weekName].filter(Boolean).map(esc).join(' · ');
    const when = [formatDate(lesson.date), weekday(lesson.date)].filter(Boolean).join(', ');

    const materials = lesson.materials || [];
    const chapters = lessonChapters(lesson).length;
    const recording = recordingOf(lesson);
    const tiles = materials.filter(m => m.type !== 'clip')
      .map(m => renderMaterial(m, base, { chapters: m === recording ? chapters : 0 })).join('');
    const points = (lesson.points || []).map(p => `<li>${esc(p)}</li>`).join('');
    const playable = materials.filter(m => m.type === 'clip' && materialHref(m, base));
    // Points beside a clip: the first clip's title heads the right column, on one line with the block's title
    const pair = Boolean(points) && playable.length > 0;
    const clips = playable.map((m, i) => renderMaterial(m, base, { titled: !(pair && i === 0) })).join('');

    return `
      <header class="lesson__head">
        <div>
          <p class="eyebrow">${eyebrow}</p>
          <h3 class="lesson__title">${esc(lesson.title)}</h3>
        </div>
        ${when ? `<span class="pill">${when}</span>` : ''}
      </header>
      ${tiles || chapters ? `
      <section class="block">
        <h4 class="block__title">Материалы</h4>
        ${tiles ? `<div class="mats">${tiles}</div>` : ''}
        ${chapters && !recording ? `<p class="mats__more">${chaptersButton(chapters)}</p>` : ''}
      </section>` : ''}
      ${pair ? `
      <section class="block">
        <div class="brief brief--pair">
          <h4 class="block__title">Коротко об&nbsp;уроке</h4>
          <ul class="list">${points}</ul>
          <p class="brief__lead">${esc(playable[0].title)}</p>
          <div class="brief__clips">${clips}</div>
        </div>
      </section>` : points || clips ? `
      <section class="block">
        <h4 class="block__title">Коротко об&nbsp;уроке</h4>
        <div class="brief brief--solo">
          ${points ? `<ul class="list">${points}</ul>` : ''}
          ${clips ? `<div class="brief__clips">${clips}</div>` : ''}
        </div>
      </section>` : ''}
      ${renderExtras(lesson, base)}
      ${renderHomework(lesson, hub, base)}`;
  }

  function renderLessons(hub, lessons, selected, base, now, call) {
    const lesson = lessons.find(l => Number(l.n) === Number(selected));
    const panel = lesson
      ? renderLesson(lesson, hub, base)
      : '<p class="lesson__empty">Материалы появятся здесь после первого созвона</p>';
    return `
      <section class="section section--first" id="lessons">
        <div class="container">
          <h2 class="sr-only">Уроки</h2>
          ${renderTabs(lessons, selected, now, call)}
          <div class="lesson" id="lesson-panel" role="tabpanel"${lesson ? ` aria-labelledby="tab-${Number(selected)}"` : ''}>
            ${panel}
          </div>
        </div>
      </section>`;
  }

  /**
   * The cohort's progress lives off the page: a bubble in the corner opens a drawer —
   * from the side on a computer, from below on a phone — with the prize, the race, the
   * chosen student's card and the checkin table. The race is drawn into it at once;
   * the dragon runs in when the drawer first opens and shoots only while it is open
   */
  function renderProgress() {
    return `
      <button class="fab" type="button" id="progress-fab" data-progress-open aria-haspopup="dialog" aria-controls="progress">
        <img class="fab__gift" src="assets/hub/gift.webp" alt="" aria-hidden="true">
        <span class="fab__text">Прогресс<span class="fab__more"> потока</span></span>
        <span class="fab__alarm" hidden></span>
      </button>
      <dialog class="drawer" id="progress" aria-labelledby="progress-title">
        <div class="drawer__head">
          <div class="drawer__heading">
            <h2 class="drawer__title" id="progress-title" tabindex="-1" autofocus>Прогресс потока</h2>
            <p class="race__prize"><img src="assets/hub/gift.webp" alt="" aria-hidden="true">${PRIZE}</p>
          </div>
          <button class="drawer__close" type="button" aria-label="Закрыть">${icon('close')}</button>
        </div>
        <div class="drawer__body">
          <div class="race" id="race" aria-busy="true"><p class="race__note">Собираю трек…</p></div>
          <section class="checks" id="checks" aria-labelledby="checks-title" hidden></section>
        </div>
      </dialog>`;
  }

  /** A student's face: their avatar file, or the first letter of the name when the file is not one of ours */
  function avatarFace(student) {
    const first = String(student.name || '').split(' · ')[0];
    return AVATAR_RE.test(student.avatar || '')
      ? `<img src="${AVATAR_PATH}${encodeURIComponent(student.avatar)}" alt="" loading="lazy">`
      : esc(first.trim().charAt(0).toUpperCase());
  }

  /** One runner: the avatar sits at the student's position, the name hangs beside it */
  function renderRunner(row, index, max) {
    const { student, points, position, state, leader } = row;
    const [first, nick] = String(student.name || '').split(' · ');
    const dropped = state === 'dropped';
    // Points come out of live/data.json: as numbers they can carry no markup
    const who = dropped ? `<span class="sr-only">${esc(first)}, ${STATE_NOTES.dropped}</span>` : `
        <span class="race__who">
          <span class="race__name">${esc(first)}${nick ? ` <span class="race__nick">${esc(nick)}</span>` : ''}</span>
          <span class="race__pts">${Number(points)}/${Number(max)}</span>
          <span class="sr-only">, ${STATE_NOTES[state]}</span>
        </span>`;
    return `
      <li class="race__lane" data-student="${esc(student.id || '')}">
        <div class="student-marker state-${state}${leader ? ' is-leader' : ''}${position >= NAME_FLIP_AT ? ' is-flipped' : ''}"
             data-state="${state}" data-progress="${position.toFixed(2)}" style="--pos: ${position.toFixed(2)}%; --i: ${index}">
          <span class="race__face">
            <span class="avatar">${avatarFace(student)}</span>
            ${leader ? `<span class="race__crown">${icon('crown')}</span>` : ''}
          </span>${who}
        </div>
      </li>`;
  }

  /**
   * The dragon: a cutout rig. Paint order is the layer order in
   * tools/hub/dragon_cut.py. The hunter (js/dragon.js) turns .head-aim and
   * shoots from .eye, so the flame and the eyelid ride on the head.
   * `position` (%) is how far it has run: a screen reader hears it instead of the tags.
   */
  function renderDragon(position) {
    const label = Number.isFinite(position) ? `Дракон прошёл ${Math.round(position)} % трека` : 'Дракон';
    return `
            <div class="dragon-rig" role="img" aria-label="${label}">
              <div class="part tail"></div>
              <div class="part leg-far"></div>
              <div class="part leg-near"></div>
              <div class="part arm"></div>
              <div class="part body"></div>
              <div class="part wing"></div>
              <div class="head-aim"><div class="head-idle">
                <div class="part head"></div>
                <div class="part eyelid"></div>
                <span class="eye"></span>
                <div class="part flame"></div>
              </div></div>
            </div>`;
  }

  /**
   * The race: lanes of students from the leader down, the dragon's front by
   * the calendar. Class names of the markers and of the rig are the ones the
   * hunter (js/dragon.js) looks for. Once the cohort is over the track is
   * the final standings: .is-over keeps the hunter and the alarm quiet.
   */
  function renderRace(data, now) {
    const rows = Race.standings(data, now);
    const max = Race.maxPoints(data);
    const dragon = Race.dragonPosition(data, now);
    const over = Race.isOver(data, now);
    const weeks = (data.weeks || []).map(week => `<span>Неделя ${Number(week.week)}</span>`).join('');
    return `
      <div class="race__weeks" aria-hidden="true">${weeks}</div>
      <div class="race__field">
        <div class="race__track${over ? ' is-over' : ''}" style="--dragon: ${dragon.toFixed(2)}%; --weeks: ${Math.max(1, (data.weeks || []).length)}">
          <div class="race__heat"></div>
          <div class="race__front${dragon >= FRONT_NEAR_AT ? ' is-near' : ''}"><span class="race__tag" aria-hidden="true">дракон</span></div>
          <div class="race__finish"><span class="race__tag" aria-hidden="true">${icon('flag')}<span class="race__tag-text">финиш</span></span></div>
          <img class="race__gift" src="assets/hub/gift.webp" alt="" aria-hidden="true">
          <ol class="race__lanes">${rows.map((row, index) => renderRunner(row, index, max)).join('')}</ol>
          <div class="race__dragon">${renderDragon(dragon)}
          </div>
        </div>
      </div>${over ? `
      <p class="race__over">Поток завершён — на&nbsp;треке итог на&nbsp;${formatDate(data.endDate)}</p>` : ''}`;
  }

  /** The race belongs to another cohort: both the hub and the data name theirs, and the names differ */
  function otherCohort(hubCohort, dataCohort) {
    const ours = String(hubCohort || '').trim();
    const theirs = String(dataCohort || '').trim();
    return Boolean(ours && theirs) && ours !== theirs;
  }

  /**
   * What of lesson N counts in the race: the tasks of the homework sections
   * after its call ("after": "call-N"; a call may have more than one), in the
   * order of the data. Titles as they are, ★ included; points always a number
   */
  function lessonTasks(data, n) {
    const after = `call-${Number(n)}`;
    const tasks = [];
    (Array.isArray(data && data.weeks) ? data.weeks : []).forEach(week => {
      ((week && week.sections) || []).forEach(section => {
        if (!section || section.type !== 'homework' || section.after !== after) return;
        (section.tasks || []).forEach(task => {
          if (!task || task.id === undefined || task.id === null || task.id === '') return;
          const points = Number(task.points);
          tasks.push({
            id: String(task.id),
            title: String(task.title || ''),
            points: Number.isFinite(points) ? points : 0,
            optional: Boolean(task.optional),
          });
        });
      });
    });
    return tasks;
  }

  /** The chosen student's mark on a task: a sign for the eye, words for a screen reader */
  function renderMark(done) {
    return done
      ? `<span class="task__mark is-done">${icon('done')}<span class="sr-only">Засчитано: </span></span>`
      : `<span class="task__mark is-todo">${icon('todo')}<span class="sr-only">Ещё не засчитано: </span></span>`;
  }

  /** A student to choose from, as on the track: the avatar, the name, the nick quieter */
  function renderWho(student) {
    const [first, nick] = String(student.name || '').split(' · ');
    return `
            <li><button class="who__pick" type="button" data-me="${esc(student.id)}">
              <span class="who__face" aria-hidden="true">${avatarFace(student)}</span>
              <span class="who__name">${esc(first.trim())}${nick ? ` <span class="who__nick">${esc(nick.trim())}</span>` : ''}</span>
            </button></li>`;
  }

  /**
   * Who the student is, asked under the tasks. Nobody chosen: the question; asked:
   * everyone still running to choose from; chosen: whose marks these are — the face,
   * the name and the nick, in a chip: no case to put the name in — and a quiet way back.
   * `chosen` is the student, or just true when the page does not say who
   */
  function renderChooser(chosen, { people = [], picking = false } = {}) {
    if (chosen) {
      const back = '<button class="text-btn" type="button" data-me-reset>Это не&nbsp;я</button>';
      if (typeof chosen !== 'object') return `<p class="tasks__me">${back}</p>`;
      const [first, nick] = String(chosen.name || '').split(' · ');
      return `
        <p class="tasks__me tasks__me--chosen">
          <span class="tasks__for">Отметки показаны для:</span>
          <span class="me-chip"><span class="who__face" aria-hidden="true">${avatarFace(chosen)}</span><span class="me-chip__name">${esc(first.trim())}${nick ? ` <span class="who__nick">${esc(nick.trim())}</span>` : ''}</span></span>
          ${back}
        </p>`;
    }
    if (!people.length) return '';
    if (!picking) {
      return '<p class="tasks__me"><button class="text-btn tasks__ask" type="button" data-me-ask>Что из&nbsp;этого у&nbsp;меня засчитано?</button></p>';
    }
    return `
        <div class="who" role="group" aria-labelledby="who-title">
          <p class="who__title" id="who-title">Кто ты? Выбери себя — это устройство запомнит</p>
          <ul class="who__list">${people.map(renderWho).join('')}
          </ul>
          <button class="text-btn" type="button" data-me-cancel>Отмена</button>
        </div>`;
  }

  /**
   * The lesson's tasks under its homework: what the teacher checks off. Each row
   * carries the task's id and keeps a spot on the left for a mark of the student's own.
   * `checked` — the ids the chosen student has marks for: then every row says
   * counted or not yet, and the head tallies the required tasks. Without it, no marks.
   * `chooser` — who may be chosen and whether the choice is open (renderChooser);
   * without it the block asks nothing
   */
  function renderTasks(tasks, checked, chooser) {
    if (!tasks.length) return '';
    const marks = checked ? new Set(Array.from(checked, String)) : null;
    const rows = tasks.map(task => `
          <li class="task" data-task="${esc(task.id)}">
            ${marks ? renderMark(marks.has(String(task.id))) : '<span class="task__mark" aria-hidden="true"></span>'}
            <span class="task__title">${esc(task.title)}</span>
            <span class="task__meta">${task.optional ? '<span class="kind-label">бонус</span>' : ''}<span class="task__pts">+${Number(task.points) || 0}</span></span>
          </li>`).join('');
    // Bonus tasks stay out of the tally, as they stay out of the race's maximum
    const required = tasks.filter(task => !task.optional);
    const title = '<h4 class="block__title" tabindex="-1">В зачёт прогресса</h4>';
    const head = marks && required.length ? `<div class="block__head">
          ${title}
          <span class="pill">Засчитано ${required.filter(task => marks.has(String(task.id))).length} из ${required.length}</span>
        </div>` : title;
    return `
      <section class="block tasks">
        ${head}
        <ul class="tasks__list">${rows}
        </ul>${chooser ? renderChooser(marks ? chooser.me || true : null, chooser) : ''}
        <p class="tasks__note">Засчитывает Илья после проверки сдачи</p>
      </section>`;
  }

  /**
   * What a student has no mark for yet, by lesson: the required tasks of every
   * lesson open on the hub whose call day (its date in hub.json) is today or
   * earlier, Moscow time. A locked lesson has no homework to hand in yet, even on
   * its day. Bonus tasks, the calls themselves and tasks after no call are never
   * asked for; a lesson with nothing left is left out
   */
  function missingTasks(data, studentId, lessons, today) {
    const done = doneSet(data, studentId);
    return dueLessons(lessons, today)
      .map(n => ({ n, tasks: lessonTasks(data, n).filter(task => !task.optional && !done.has(task.id)) }))
      .filter(group => group.tasks.length);
  }

  /** The numbers of the lessons whose homework is due: open on the hub, their call day today or earlier */
  function dueLessons(lessons, today) {
    return (Array.isArray(lessons) ? lessons : [])
      .filter(lesson => lesson && ISO_RE.test(lesson.date || '') && typeof today === 'string' && lesson.date <= today
        && isOpen(lesson))
      .map(lesson => Number(lesson.n))
      .sort((a, b) => a - b);
  }

  /** A student's marks as a set of task ids; none when the data has no list for them */
  function doneSet(data, studentId) {
    const checkins = data && data.checkins && data.checkins[studentId];
    return new Set((Array.isArray(checkins) ? checkins : []).map(String));
  }

  /** The lesson a section of the race belongs to: its own call ("call-3") or the call it follows */
  function sectionLesson(section) {
    const ref = section && (section.type === 'call' ? section.id : section.after);
    const match = /^call-(\d+)$/.exec(String(ref || ''));
    return match ? Number(match[1]) : null;
  }

  /** A section's label: its title from the data; untitled — what it is by its lesson */
  function sectionLabel(section) {
    const title = String(section.title || '').trim();
    const n = sectionLesson(section);
    const label = title || (n === null ? 'Задания' : section.type === 'call' ? `Созвон #${n}` : `Домашка после созвона #${n}`);
    const date = section.type === 'call' && section.date ? ` · ${String(section.date).trim()}` : '';
    return esc(label + date);
  }

  /** Everyone still running: the chosen student first, then as on the track, the leader first */
  function checkPeople(data, now, meId) {
    const rows = Race.standings(data, now).filter(row => row.state !== 'dropped');
    const isMe = row => meId !== null && meId !== undefined && String(row.student.id) === String(meId);
    return [...rows.filter(isMe), ...rows.filter(row => !isMe(row))];
  }

  /** A student's column head: the face, the name, the nick (or "ты"), the points */
  function renderCheckPerson(row, points, max, mine) {
    const [first, nick] = String(row.student.name || '').split(' · ');
    const second = mine ? '<span class="race__you">ты</span>' : nick ? esc(nick.trim()) : '';
    return `
              <th scope="col" class="checks__person${mine ? ' is-me' : ''}" title="${esc(String(row.student.name || '').trim())}">
                <span class="checks__face" aria-hidden="true">${avatarFace(row.student)}</span>
                <span class="checks__name">${esc(first.trim())}</span>
                <span class="checks__nick">${second}</span>
                <span class="checks__pts"><span class="sr-only">Баллов: </span>${Number(points) || 0}/${Number(max) || 0}</span>
              </th>`;
  }

  /**
   * The checkin table in the drawer: every task of the cohort, by week and by call,
   * against everyone still running — a tick where Илья has marked it. The chosen
   * student's column goes first and is lit. Tasks of a lesson whose call has not
   * come yet (its date in hub.json after today, Moscow time) are dimmed: an empty
   * mark there is no debt. Nobody running — nothing to show
   */
  function renderChecks(data, { me = null, today = '', lessons = [], now } = {}) {
    const people = data && Array.isArray(data.students) ? checkPeople(data, now, me) : [];
    if (!people.length) return '';
    const max = Race.maxPoints(data);
    const marks = people.map(row => doneSet(data, row.student.id));
    const mine = people.map(row => me !== null && me !== undefined && String(row.student.id) === String(me));
    const span = people.length + 1;
    const dates = new Map((Array.isArray(lessons) ? lessons : [])
      .filter(lesson => lesson && ISO_RE.test(lesson.date || ''))
      .map(lesson => [Number(lesson.n), lesson.date]));
    const ahead = n => n !== null && dates.has(n) && ISO_RE.test(today || '') && dates.get(n) > today;

    const head = people.map((row, i) => renderCheckPerson(row, Race.studentPoints(data, row.student.id), max, mine[i])).join('');
    const cell = (done, lit) => `<td class="checks__cell${lit ? ' is-me' : ''}${done ? ' is-done' : ''}">`
      + `${done ? icon('done') : '<span class="checks__dot" aria-hidden="true"></span>'}`
      + `<span class="sr-only">${done ? 'засчитано' : 'нет'}</span></td>`;

    const groups = (Array.isArray(data.weeks) ? data.weeks : []).map(week => {
      const sections = ((week && week.sections) || []).map(section => {
        const tasks = ((section && section.tasks) || [])
          .filter(task => task && task.id !== undefined && task.id !== null && task.id !== '');
        if (!tasks.length) return '';
        const later = ahead(sectionLesson(section));
        const rows = tasks.map(task => {
          const id = String(task.id);
          const points = Number(task.points);
          return `
            <tr class="checks__row">
              <th scope="row" class="checks__task"><span class="checks__line">
                <span class="checks__what">${esc(task.title || '')}</span>
                <span class="checks__meta">${task.optional ? '<span class="kind-label">бонус</span>' : ''}<span class="task__pts">+${Number.isFinite(points) ? points : 0}</span></span>
              </span></th>
              ${people.map((row, i) => cell(marks[i].has(id), mine[i])).join('')}
            </tr>`;
        }).join('');
        return `
          <tbody class="checks__group${later ? ' is-ahead' : ''}">
            <tr class="checks__section"><th scope="rowgroup" colspan="${span}"><span class="checks__label">${sectionLabel(section)}${later ? ' <span class="checks__soon">впереди</span>' : ''}</span></th></tr>${rows}
          </tbody>`;
      }).join('');
      if (!sections) return '';
      const title = String((week && week.title) || '').trim();
      return `
          <tbody class="checks__week">
            <tr><th scope="rowgroup" colspan="${span}"><span class="checks__label">Неделя ${esc(week.week)}${title ? ` · ${esc(title)}` : ''}</span></th></tr>
          </tbody>${sections}`;
    }).join('');

    return `
        <h3 class="checks__title" id="checks-title">Таблица чекинов</h3>
        <p class="checks__lead">Все задания потока и&nbsp;что из&nbsp;них кому засчитано</p>
        <div class="checks__scroll" role="region" aria-labelledby="checks-title" tabindex="0">
          <table class="checks__table">
            <thead>
              <tr>
                <th scope="col" class="checks__corner"><span class="sr-only">Задание</span></th>${head}
              </tr>
            </thead>${groups}
          </table>
        </div>`;
  }

  /**
   * "Баллов: 19 из 61". The word is a label before the numbers: it never has to agree
   * with them (из 61 балла, из 50 баллов), so it stays the same for every cohort
   */
  function pointsOutOf(points, max) {
    return `<span class="me-card__unit">Баллов:</span> ${Number(points) || 0} из&nbsp;${Number(max) || 0}`;
  }

  /** The student an id names, while they are in the race: a dropped one cannot be chosen */
  function findMe(data, id) {
    if (id === null || id === undefined || id === '') return null;
    const student = ((data && data.students) || []).find(s => s && String(s.id) === String(id));
    return student && !student.dropped ? student : null;
  }

  /** Everyone still running, to choose oneself from: by name, as people look for their own */
  function choosable(data) {
    return ((data && data.students) || [])
      .filter(student => findMe(data, student && student.id))
      .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ru'));
  }

  const ME_NOTES = {
    fresh: 'Ты впереди дракона',
    stressed: 'Дракон близко — пара заданий вернёт отрыв',
    bitten: 'Дракон догнал. Его можно обогнать: начни с заданий ниже',
    victory: 'Ты на финише',
  };
  // Nothing left without a mark: the line promises no tasks below
  const ME_NOTES_CLEAR = {
    stressed: 'Дракон близко, но всё сданное уже засчитано — отрыв вернут следующие задания',
    bitten: 'Дракон догнал, но всё сданное уже засчитано — обогнать его помогут следующие задания',
  };

  /**
   * The chosen student's card under the race: points, a line on the chase, the
   * tasks of past lessons with no mark yet (missingTasks). Once the cohort is
   * over the dragon is not mentioned; the finish still is
   */
  function renderMeCard({ student, points, max, state, over, missing }) {
    const known = Object.prototype.hasOwnProperty.call(ME_NOTES, state);
    const clear = !(missing || []).length && Object.prototype.hasOwnProperty.call(ME_NOTES_CLEAR, state);
    const note = known && (!over || state === 'victory') ? (clear ? ME_NOTES_CLEAR : ME_NOTES)[state] : '';
    const [first, nick] = String(student.name || '').split(' · ');
    const groups = (missing || []).map(group => {
      const n = Number(group.n);
      const rows = group.tasks.map(task => `
              <li class="task">
                <span class="task__mark is-todo" aria-hidden="true">${icon('todo')}</span>
                <span class="task__title">${esc(task.title)}</span>
                <span class="task__meta"><span class="task__pts">+${Number(task.points) || 0}</span></span>
              </li>`).join('');
      return `
          <div class="me-card__group">
            <a class="text-btn" href="#lesson-${n}" data-goto="${n}">Урок ${n}</a>
            <ul class="tasks__list">${rows}
            </ul>
          </div>`;
    }).join('');
    return `
        <div class="me-card__score">
          <p class="eyebrow">${esc(first)}${nick ? ` <span class="me-card__nick">${esc(nick)}</span>` : ''}</p>
          <p class="me-card__points">${pointsOutOf(points, max)}</p>
          ${note ? `<p class="me-card__state state-${state}">${note}</p>` : ''}
          <button class="text-btn me-card__reset" type="button" data-me-reset>Это не&nbsp;я</button>
        </div>
        <div class="me-card__todo">
          <h3 class="me-card__title">Тебе осталось сдать</h3>
          ${groups || '<p class="me-card__done">Всё сданное засчитано</p>'}
        </div>
        <p class="me-card__note">Галочки ставит Илья после проверки сдачи — если сдал недавно, они появятся позже</p>`;
  }

  /** Useful: cards with a cover when the hub has a picture for them, plain text cards otherwise */
  function renderUseful(useful, base) {
    const cards = (useful || []).filter(u => URL_RE.test(u.url || '')).map(u => {
      const picture = renderPicture(u, base, 'card__pic');
      return `
      <a class="card${picture ? ' card--pic' : ''}" href="${esc(u.url)}" ${EXTERNAL}>
        ${picture}
        <span class="card__body">
          <span class="card__top">
            <span class="kind-label">${esc(u.kind || 'Ссылка')}</span>
            ${icon('out', 'card__go')}
          </span>
          <h3 class="card__title">${esc(u.title)}</h3>
          ${u.note ? `<p class="card__note">${esc(u.note)}</p>` : ''}
        </span>
      </a>`;
    });
    if (!cards.length) return '';
    return `
      <section class="section" id="useful">
        <div class="container">
          <div class="section__head">
            <p class="eyebrow">Полезное</p>
            <h2 class="section-title">Что почитать</h2>
          </div>
          <div class="cards">${cards.join('')}</div>
        </div>
      </section>`;
  }

  /** No way in: the bucket refused the key (denied) or there is no key at all (none) */
  function renderGate(reason) {
    const why = reason === 'denied'
      ? 'Эта ссылка перестала работать&nbsp;— возьми свежую там&nbsp;же'
      : 'Открой её оттуда&nbsp;— страница запомнит её на&nbsp;этом&nbsp;устройстве';
    return `
      <section class="gate">
        <div class="container">
          <div class="gate__card">
            <h1 tabindex="-1">Страница для учеников потока</h1>
            <p>Материалы и&nbsp;прогресс открываются по&nbsp;ссылке из&nbsp;чата потока. ${why}</p>
          </div>
        </div>
      </section>`;
  }

  const TROUBLES = {
    failed: ['Материалы не загрузились', 'Похоже, подвела сеть. Проверь интернет и&nbsp;попробуй ещё&nbsp;раз'],
    server: ['Материалы не загрузились', 'Сервер ответил ошибкой&nbsp;— попробуй ещё раз через&nbsp;минуту'],
    broken: ['Страница не собралась', 'Материалы загрузились, но&nbsp;что-то сломалось на&nbsp;странице. Напиши мне&nbsp;— починю'],
  };

  /** Trouble on the way, not a dead link: the network or the server failed, or the page did not build; the key stays */
  function renderTrouble(kind) {
    const [title, text] = TROUBLES[kind] || TROUBLES.failed;
    return `
      <section class="gate">
        <div class="container">
          <div class="gate__card">
            <h1>${title}</h1>
            <p>${text}</p>
            <button class="btn btn--primary btn--sm" type="button" data-retry>Повторить</button>
          </div>
        </div>
      </section>`;
  }

  // ---- Browser only below ----

  /** "Now" for the calls; ?now=YYYY-MM-DD previews another day — its noon in Moscow */
  function callNow(params) {
    const preview = params.get('now');
    return ISO_RE.test(preview || '') ? new Date(`${preview}T12:00:00+03:00`) : new Date();
  }

  /** "Now" for the dragon clock, by Moscow time as the calls; ?now=YYYY-MM-DD previews another day */
  function raceNow(params) {
    const preview = params.get('now');
    return ISO_RE.test(preview || '') ? new Date(`${preview}T12:00:00`) : moscowClock(new Date());
  }

  // One request per page: the race and anything else drawn from the same data share it
  let racePromise = null;

  /** The live race data, or null when it did not come; every caller gets the same promise */
  function loadRace() {
    if (!racePromise) racePromise = fetchRace();
    return racePromise;
  }

  async function fetchRace() {
    try {
      const response = await fetch(RACE_URL, { cache: 'no-cache' });
      if (!response.ok) return null;
      const data = await response.json();
      if (data && Array.isArray(data.students) && Array.isArray(data.weeks)) return data;
    } catch (error) {
      console.error('Race data failed to load:', error);
    }
    return null;
  }

  /**
   * Everyone waits at the start line until the race comes into view (the drawer
   * opens), then runs to today's positions — the dragon at a faster beat; after
   * that it may shoot, unless the cohort is over, and only while `shown()` says
   * the race is in sight. Less motion asked for — positions are final at once,
   * the dragon stands still and holds fire. `cohort` is the hub's own: an old hub
   * must not show the race of the next cohort.
   */
  async function mountRace(race, params, cohort, shown = () => true) {
    const data = await loadRace();
    race.removeAttribute('aria-busy');
    if (!data) {
      race.innerHTML = '<p class="race__note">Трек сейчас не загрузился — попробуй обновить страницу</p>';
      return;
    }
    if (otherCohort(cohort, data.cohort)) {
      race.innerHTML = '<p class="race__note">Этот поток завершён&nbsp;— его прогресс здесь больше не&nbsp;показывается</p>';
      return;
    }
    const now = raceNow(params);
    const over = Race.isOver(data, now);
    const moving = 'IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    race.classList.toggle('is-waiting', moving);
    race.innerHTML = renderRace(data, now);
    if (!moving) return;

    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      race.classList.replace('is-waiting', 'is-running');
      setTimeout(() => {
        race.classList.remove('is-running');
        if (over || !root.DragonRig) return;
        root.hunter = root.DragonRig.createHunter(race.querySelector('.race__track'));
        if (shown()) root.hunter.start();
      }, INTRO_MS);
    }, { threshold: 0.3 });
    observer.observe(race);
  }

  /**
   * A modal dialog that slides in and away (.drawer in css/hub.css): the cohort's progress, the
   * recording's chapters. The cross, Esc and a press beside it close it. The page under it is out
   * of reach and stands still, the focus comes back to what opened it
   */
  function slidingDialog(dialog, { opened = () => {}, closed = () => {} } = {}) {
    const still = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let opener = null;
    // While it slides away: the fallback timer and the listener for the end of the slide
    let leaving = null;
    let ended = null;

    const open = from => {
      if (dialog.open) return;
      opener = from;
      dialog.showModal();
      // Every time from the top: a closed dialog keeps the place it was left at
      const body = dialog.querySelector('.drawer__body');
      if (body) body.scrollTop = 0;
      document.documentElement.classList.add('is-locked');
      opened();
    };

    // Whatever closed it — the cross, a second Esc, a lesson asked for — the page comes back
    const settle = () => {
      clearTimeout(leaving);
      leaving = null;
      if (ended) dialog.removeEventListener('animationend', ended);
      ended = null;
      dialog.classList.remove('is-closing');
      document.documentElement.classList.remove('is-locked');
      closed();
    };
    dialog.addEventListener('close', settle);

    // It slides away, then closes; `atOnce` — no slide, the focus left to the caller
    const shut = atOnce => {
      if (!dialog.open || (leaving && !atOnce)) return;
      const back = atOnce ? null : opener;
      const finish = () => {
        if (dialog.open) dialog.close();
        settle();
        // Browsers that do not give the focus back by themselves
        if (back && back.isConnected && (!document.activeElement || document.activeElement === document.body)) {
          back.focus({ preventScroll: true });
        }
      };
      if (atOnce || still()) {
        finish();
        return;
      }
      // Only the dialog's own slide counts: the avatars and the gift inside animate too
      ended = event => {
        if (event.target === dialog && /^drawer-to/.test(event.animationName)) finish();
      };
      dialog.classList.add('is-closing');
      dialog.addEventListener('animationend', ended);
      // A browser that plays no animation still closes it
      leaving = setTimeout(finish, 400);
    };

    // Esc slides it away like the cross does
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      shut();
    });

    // A press that starts and ends beside the panel closes it: selecting text inside does not
    let downBeside = false;
    dialog.addEventListener('pointerdown', event => { downBeside = event.target === dialog; });
    dialog.addEventListener('click', event => {
      if (event.target.closest('.drawer__close') || (event.target === dialog && downBeside)) shut();
    });

    return { open, shut };
  }

  function mount(main, hub, base, params, key) {
    const lessons = (hub.lessons || []).slice().sort((a, b) => a.n - b.n);
    const byNumber = n => lessons.find(l => Number(l.n) === Number(n));
    const moment = callNow(params);
    const now = moscowNow(moment);
    const call = parseCallTime(hub.callTime);
    const next = byNumber(nextLesson(lessons, now, call));
    const offsetOf = date => -date.getTimezoneOffset();
    const when = next && {
      ...callHeading(next, now, call, localDays(next.date, call, moment, offsetOf)),
      local: localCallTime(next.date, call, offsetOf),
    };

    // The lesson from the link wins, then a lesson newer than any seen, then the tab of last time.
    // A hash the page wrote itself is that tab of last time, not a link
    const memory = lessonMemory({ getItem: readStored, setItem: writeStored }, key);
    const hashed = linkFromAddress(location.hash, null);
    const linked = linkFromAddress(location.hash, history.state);
    const selected = pickLesson(lessons, { linked, remembered: memory.tab(), seen: memory.seen() });
    let current = selected;

    // Who is looking, once they chose themselves on the track: kept per hub on this
    // device; without storage the choice lives until the page reloads
    const meStore = meMemory({ getItem: readStored, setItem: writeStored }, key);
    let me = meStore.get();
    // The chosen student's marks, or null while nobody is chosen: the tasks then carry none
    const marksOf = data => {
      if (!findMe(data, me)) return null;
      const list = data.checkins && data.checkins[me];
      return Array.isArray(list) ? list : [];
    };
    // The list of names to choose oneself from is open under the tasks
    let picking = false;
    // Lights the chosen lane and fills the card under the race, once the track is drawn
    let paintMe = () => {};

    main.innerHTML = renderHero(hub, next, when)
      + renderLessons(hub, lessons, selected, base, now, call)
      + renderUseful(hub.useful, base)
      + renderProgress()
      + '<dialog class="drawer drawer--pop" id="chapters" aria-labelledby="chapters-title"></dialog>';
    // The bubble stands over the page's corner: the footer makes room for it
    document.body.classList.add('has-fab');

    const section = main.querySelector('#lessons');
    const panel = main.querySelector('#lesson-panel');
    const hint = main.querySelector('#tabs-hint');
    const tabs = [...main.querySelectorAll('.tab[data-lesson]')];
    // The arrow keys walk the locked tabs too: from the keyboard they say when they open
    const allTabs = [...main.querySelectorAll('.tab')];

    // A locked lesson asked for, by a press or by a link, says when it opens; true if it did
    const explain = n => {
      const lesson = byNumber(n);
      hint.textContent = lesson && !isOpen(lesson) ? lockedNote(lesson, now, call) : '';
      return Boolean(hint.textContent);
    };

    // The address names the selected tab, so the link to a lesson can be copied;
    // history.state marks the hash as the page's own (linkFromAddress)
    const pointAt = n => {
      history.replaceState(n ? { hubTab: Number(n) } : null, '',
        `${location.pathname}${location.search}${n ? `#lesson-${Number(n)}` : ''}`);
    };

    // The lesson's tasks with the chosen student's marks and the question of who they are
    const tasksHtml = (data, n) => renderTasks(lessonTasks(data, n), marksOf(data), { people: choosable(data), picking, me: findMe(data, me) });
    const refreshTasks = data => {
      const block = panel.querySelector('.tasks');
      if (block) block.outerHTML = tasksHtml(data, current);
    };

    // The race's tasks of the lesson join its panel, under the homework, once the race
    // data is here: the panel never waits for them. A newer panel makes an older answer stale
    let tasksTurn = 0;
    const showTasks = n => {
      const turn = ++tasksTurn;
      loadRace().then(data => {
        if (turn !== tasksTurn || !data || otherCohort(hub.cohort, data.cohort)) return;
        // A reader already past the panel keeps their place: not every browser anchors the
        // scroll (Safari); those that do have moved it by now and leave no shift
        const before = panel.getBoundingClientRect().bottom;
        const passed = before < 0;
        panel.insertAdjacentHTML('beforeend', tasksHtml(data, n));
        const shift = panel.getBoundingClientRect().bottom - before;
        if (passed && Math.abs(shift) >= 1) window.scrollBy(0, shift);
      });
    };

    const select = n => {
      const lesson = byNumber(n);
      if (!lesson || !isOpen(lesson)) return false;
      tabs.forEach(tab => {
        const on = Number(tab.dataset.lesson) === Number(lesson.n);
        tab.setAttribute('aria-selected', String(on));
        tab.tabIndex = on ? 0 : -1;
      });
      chapters.shut(true);
      panel.innerHTML = renderLesson(lesson, hub, base);
      picking = false;
      showTasks(lesson.n);
      panel.setAttribute('aria-labelledby', `tab-${Number(lesson.n)}`);
      hint.textContent = '';
      memory.remember(lesson.n);
      current = Number(lesson.n);
      return true;
    };

    // An open tab, even the one already selected, puts the hint of a locked one away
    const choose = tab => {
      hint.textContent = '';
      if (tab.getAttribute('aria-selected') === 'true') return;
      if (select(tab.dataset.lesson)) pointAt(tab.dataset.lesson);
    };

    main.addEventListener('click', event => {
      const tab = event.target.closest('.tab[data-lesson]');
      if (tab) {
        choose(tab);
        return;
      }
      const locked = event.target.closest('.tab[data-locked]');
      if (locked) {
        explain(locked.dataset.locked);
        return;
      }
      const toc = event.target.closest('[data-chapters-open]');
      if (toc) {
        chaptersDialog.innerHTML = renderChapters(byNumber(current));
        chapters.open(toc);
        return;
      }
      const copy = event.target.closest('[data-copy-hw]');
      if (copy) copyHomework(copy, byNumber(copy.dataset.copyHw));
      const own = event.target.closest('[data-me-ask], [data-me], [data-me-cancel], [data-me-reset]');
      if (own) whoAmI(own, event.detail === 0);
    });

    const chaptersDialog = main.querySelector('#chapters');
    const chapters = slidingDialog(chaptersDialog);

    /**
     * Who is looking: asked under the lesson's tasks. The question opens the list of
     * names, a name answers it: the tasks get marks, the lane gets "ты", the card under
     * the race says what is left. Kept per hub on this device; without storage the choice
     * lives until the page reloads. Nothing leaves the browser: the race data is public anyway
     */
    const whoAmI = (button, keyboard) => loadRace().then(data => {
      if (!data) return;
      const fromCard = Boolean(button.closest('.me-card'));
      if (button.hasAttribute('data-me-ask')) picking = true;
      else if (button.hasAttribute('data-me-cancel')) picking = false;
      else {
        me = button.hasAttribute('data-me') ? button.dataset.me : null;
        meStore.set(me);
        picking = false;
        paintMe();
      }
      refreshTasks(data);
      // "Это не я" in the drawer: the card is gone, the focus stays in the drawer, on its title
      if (fromCard) {
        drawer.querySelector('.drawer__title').focus();
        return;
      }
      // The focus goes where the answer is; a click leaves the page where it is
      const block = panel.querySelector('.tasks');
      if (!block) return;
      const target = picking ? block.querySelector('.who__pick')
        : findMe(data, me) ? block.querySelector('.block__title')
          : block.querySelector('[data-me-ask]');
      if (target) target.focus({ preventScroll: !keyboard });
    });

    // Esc puts the list of names away; with a dialog open it closes the dialog instead
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !picking || drawer.open || chaptersDialog.open) return;
      const cancel = panel.querySelector('[data-me-cancel]');
      if (cancel) whoAmI(cancel, true);
    });

    // Arrow keys walk the tabs, as in any tab list: an open one is selected,
    // a locked one takes the focus and says when it opens, the selection stays
    main.querySelector('.tabs').addEventListener('keydown', event => {
      const at = allTabs.indexOf(document.activeElement);
      if (at < 0) return;
      const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: allTabs.length - 1 }[event.key];
      if (to === undefined) return;
      event.preventDefault();
      const tab = allTabs[(to + allTabs.length) % allTabs.length];
      tab.focus();
      if (tab.dataset.locked) explain(tab.dataset.locked);
      else choose(tab);
    });

    // A link to a locked or unknown lesson leaves the address naming the tab shown instead
    window.addEventListener('hashchange', () => {
      const n = linkFromAddress(location.hash, null);
      if (!n) return;
      if (select(n)) section.scrollIntoView();
      else {
        explain(n);
        pointAt(current);
      }
    });

    /**
     * The progress drawer: the bubble and "Прогресс" in the menu open it.
     * The dragon shoots only while it is open
     */
    const drawer = main.querySelector('#progress');
    const drawerBody = drawer.querySelector('.drawer__body');
    const fab = main.querySelector('#progress-fab');
    const progress = slidingDialog(drawer, {
      opened: () => {
        shrinkHead();
        if (root.hunter) root.hunter.start();
      },
      closed: () => { if (root.hunter) root.hunter.stop(); },
    });

    /**
     * The head follows the scroll: over the first SHRINK_PX of it the title shrinks to a plain
     * heading and the prize line folds away (--shrink, 0 → 1, in css/hub.css); back at the top
     * it is whole again. Only when there is plenty to scroll: otherwise the head growing back
     * would take the room it gave and the two would rock
     */
    const shrinkHead = () => {
      const room = drawerBody.scrollHeight - drawerBody.clientHeight;
      const share = room > SHRINK_PX * 2 ? Math.min(1, Math.max(0, drawerBody.scrollTop / SHRINK_PX)) : 0;
      drawer.style.setProperty('--shrink', share.toFixed(3));
    };
    let shrinking = false;
    drawerBody.addEventListener('scroll', () => {
      if (shrinking) return;
      shrinking = true;
      requestAnimationFrame(() => {
        shrinking = false;
        shrinkHead();
      });
    }, { passive: true });

    document.addEventListener('click', event => {
      const from = event.target.closest('[data-progress-open]');
      if (from) progress.open(from);
    });

    // A lesson asked for from the student's card: its tab opens, takes the focus and comes into
    // view; a locked one says when it opens. The same hash in the address would fire nothing
    const openLesson = n => {
      if (select(n)) {
        pointAt(n);
        const tab = tabs.find(t => Number(t.dataset.lesson) === Number(n));
        if (tab) tab.focus({ preventScroll: true });
      } else explain(n);
      section.scrollIntoView();
    };

    /**
     * The chosen student in the drawer, once the track is drawn: their lane gets a band and
     * "ты", the card under the race says how they do and what is left to hand in, their column
     * leads the checkin table, lit; in danger the bubble shows a dot of the danger's colour.
     * Who they are is asked under the lesson's tasks (whoAmI)
     */
    const mountMe = data => {
      const race = main.querySelector('#race');
      if (!race.querySelector('.race__track')) return;
      const day = raceNow(params);
      race.insertAdjacentHTML('afterend', '<section class="me-card" aria-label="Твой прогресс" hidden></section>');
      const card = race.nextElementSibling;
      const checks = main.querySelector('#checks');
      const alarm = fab.querySelector('.fab__alarm');

      paintMe = () => {
        const student = findMe(data, me);
        race.querySelectorAll('.race__lane').forEach(lane => {
          const mine = Boolean(student) && lane.dataset.student === String(student.id);
          const tag = lane.querySelector('.race__you');
          const name = lane.querySelector('.race__name');
          lane.classList.toggle('is-me', mine);
          if (mine && !tag && name) name.insertAdjacentHTML('afterend', '<span class="race__you">ты</span>');
          if (!mine && tag) tag.remove();
        });
        card.hidden = !student;
        card.innerHTML = student ? renderMeCard({
          student,
          points: Race.studentPoints(data, student.id),
          max: Race.maxPoints(data),
          state: Race.studentState(data, student.id, day),
          over: Race.isOver(data, day),
          missing: missingTasks(data, student.id, lessons, now.date),
        }) : '';
        checks.innerHTML = renderChecks(data, { me: student ? student.id : null, today: now.date, lessons, now: day });
        checks.hidden = !checks.innerHTML;
        const state = student ? Race.studentState(data, student.id, day) : '';
        const danger = (state === 'stressed' || state === 'bitten') && !Race.isOver(data, day);
        alarm.hidden = !danger;
        alarm.className = `fab__alarm${danger ? ` state-${state}` : ''}`;
        alarm.innerHTML = danger ? `<span class="sr-only">: ты — ${STATE_NOTES[state]}</span>` : '';
      };

      // A lesson from the card: the drawer gets out of the way at once, the lesson comes into view
      card.addEventListener('click', event => {
        const link = event.target.closest('[data-goto]');
        if (!link) return;
        event.preventDefault();
        progress.shut(true);
        openLesson(link.dataset.goto);
      });

      paintMe();
    };

    if (selected) memory.remember(selected);
    if (selected) showTasks(selected);
    if (linked && Number(linked) === selected) section.scrollIntoView();
    else if (linked) {
      if (explain(linked)) section.scrollIntoView();
      pointAt(selected);
    } else if (hashed && Number(hashed) !== selected) pointAt(selected);

    mountRace(main.querySelector('#race'), params, hub.cohort, () => drawer.open)
      .then(loadRace)
      .then(data => { if (data) mountMe(data); });

    const links = hub.links || {};
    if (URL_RE.test(links.library || '')) document.getElementById('library-link').href = links.library;
    document.getElementById('nav-useful').hidden = !main.querySelector('#useful');
    document.getElementById('hub-nav').hidden = false;
    document.getElementById('footer-meta').textContent = [
      hub.cohort, hub.period, hub.updated ? `обновлено ${formatDate(hub.updated)}` : '',
    ].filter(Boolean).join(' · ');
    if (hub.cohort) document.title = `Материалы — ${hub.cohort} — AI Практикум`;
  }

  const COPY_MISSED = 'Не получилось скопировать — текст выделен, скопируй его сам';

  // Ways to copy, best first: the clipboard (absent off https), then the old copy command
  const COPY_WAYS = [
    text => navigator.clipboard.writeText(text).then(() => true),
    copyByCommand,
  ];

  /** The old way: a hidden textarea with the text selected, then the copy command */
  function copyByCommand(text) {
    const focused = document.activeElement;
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.setAttribute('aria-hidden', 'true');
    area.style.cssText = 'position: fixed; top: 0; left: 0; opacity: 0; pointer-events: none';
    document.body.append(area);
    try {
      area.focus({ preventScroll: true });
      area.select();
      return document.execCommand('copy');
    } finally {
      area.remove();
      if (focused && focused.focus) focused.focus({ preventScroll: true });
    }
  }

  /** Nothing could copy: the text stands in the card, selected, for the student to copy by hand */
  function showManualCopy(button, text) {
    let manual = button.parentElement.querySelector('.chat__manual');
    if (!manual) {
      manual = document.createElement('label');
      manual.className = 'chat__manual';
      manual.innerHTML = `<span>${esc(COPY_MISSED)}</span><textarea readonly rows="6"></textarea>`;
      button.after(manual);
    }
    const field = manual.querySelector('textarea');
    field.value = text;
    field.focus();
    field.setSelectionRange(0, text.length);
    // selecting scrolls to the end; the start of the task is what should show
    field.scrollTop = 0;
  }

  async function copyHomework(button, lesson) {
    // The label is taken once: a second press must not mistake "Скопировано" for it
    if (!button.dataset.label) button.dataset.label = button.textContent;
    const label = button.dataset.label;
    const status = button.parentElement.querySelector('[role="status"]');
    const text = homeworkText(lesson);
    const copied = await copyText(text, COPY_WAYS);
    clearTimeout(Number(button.dataset.timer));

    if (!copied) {
      button.textContent = label;
      showManualCopy(button, text);
      if (status) status.textContent = COPY_MISSED;
      return;
    }
    const manual = button.parentElement.querySelector('.chat__manual');
    if (manual) manual.remove();
    button.textContent = 'Скопировано';
    if (status) status.textContent = 'Скопировано';
    button.dataset.timer = String(setTimeout(() => {
      button.textContent = label;
      if (status) status.textContent = '';
    }, 1800));
  }

  function readStored(name) {
    try { return localStorage.getItem(name); } catch (error) { return null; }
  }

  function writeStored(name, value) {
    try {
      if (value) localStorage.setItem(name, value);
      else localStorage.removeItem(name);
    } catch (error) { /* private mode: the link itself still works */ }
  }

  /** The key leaves the address bar once it is remembered */
  function hideKey(params) {
    if (!params.has('k')) return;
    const rest = new URLSearchParams(params);
    rest.delete('k');
    const query = rest.toString();
    // history.state says whose the hash is (linkFromAddress): it stays as it was
    history.replaceState(history.state, '', location.pathname + (query ? `?${query}` : '') + location.hash);
  }

  async function init() {
    const main = document.getElementById('hub');
    if (!main) return;
    // "Открываю материалы…" from index.html: it comes back while a retry loads
    const waiting = main.innerHTML;
    const params = new URLSearchParams(location.search);
    const fromLink = keyFromLink(params.get('k'));

    const trouble = kind => {
      main.innerHTML = renderTrouble(kind);
      main.querySelector('[data-retry]').addEventListener('click', () => {
        // A page that broke while building may hold half of its handlers: start it afresh
        if (kind === 'broken') {
          location.reload();
          return;
        }
        main.innerHTML = waiting;
        // The focus lands where the page now is: the retry again, else the lesson tabs or the gate's title
        open().then(() => {
          const target = main.querySelector('[data-retry], .tab[aria-selected="true"], .gate__card h1[tabindex]');
          if (target) target.focus({ preventScroll: true });
        });
      });
    };

    const open = async () => {
      const stored = readStored(STORE_KEY);
      const found = await findHub(keyCandidates(fromLink, stored),
        key => fetch(`./live/hub/${key}/hub.json`, { cache: 'no-cache' }));
      const settled = settleKeys(found, fromLink);
      // Only a refusal says a key is dead; a failed load keeps it
      settled.forget.forEach(key => forgetKey({ getItem: readStored, setItem: writeStored }, key));

      if (found.status === 'failed') {
        console.warn('Hub failed to load:', found.error);
        trouble(found.cause === 'server' ? 'server' : 'failed');
        return;
      }
      if (found.status !== 'ok') {
        main.innerHTML = renderGate(found.status);
        return;
      }
      try {
        mount(main, found.hub, `./live/hub/${found.key}/`, params, found.key);
      } catch (error) {
        console.error('Hub failed to mount:', error);
        trouble('broken');
        return;
      }
      writeStored(STORE_KEY, settled.remember);
      // The key leaves the address only once it is surely remembered
      if (settled.hide && readStored(STORE_KEY) === found.key) hideKey(params);
    };

    await open();
  }

  const api = {
    lessonTasks, renderTasks,
    missingTasks, pointsOutOf, meMemory, findMe, choosable, renderChooser, renderMeCard,
    renderProgress, renderChecks, sectionLesson,
    keyCandidates, formatDate, weekday, isOpen, pickLesson, nextLesson, copyText,
    materialHref, parseHomework, renderInline, homeworkText, renderTabs, renderLesson, renderChapters, renderDragon, renderRace,
    renderUseful, keyFromLink, findHub, renderGate, renderTrouble, otherCohort,
    parseCallTime, moscowNow, callHeading, localCallTime, lessonMemory, lockedNote, loadFonts, renderRunner,
    timecodeSeconds, momentUrl, chapterCount,
    settleKeys, forgetKey, linkFromAddress, localDays, moscowClock,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else {
    root.Hub = api;
    // At once, before the data is asked for: the gate and the notes get the fonts too
    loadFonts(document);
    document.addEventListener('DOMContentLoaded', init);
  }
})(typeof window !== 'undefined' ? window : globalThis);
