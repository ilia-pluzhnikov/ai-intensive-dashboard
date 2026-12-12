const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {
  lessonTasks, renderTasks,
  missingTasks, pointsOutOf, meMemory, findMe, choosable, renderChooser, renderMeCard,
  renderProgress, renderChecks, sectionLesson,
  keyCandidates, formatDate, weekday, isOpen, pickLesson, nextLesson, copyText,
  materialHref, parseHomework, renderInline, homeworkText, renderTabs, renderLesson, renderChapters, renderDragon, renderRace,
  renderUseful, keyFromLink, findHub, renderGate, renderTrouble, otherCohort,
  parseCallTime, moscowNow, callHeading, localCallTime, lessonMemory, lockedNote, loadFonts, renderRunner,
  timecodeSeconds, momentUrl, chapterCount,
  settleKeys, searchWithKey, forgetKey, linkFromAddress, localDays, moscowClock,
} = require('../js/hub.js');
const Race = require('../js/race.js');

const KEY = 'Abc123Abc123Abc123Abc1';
const BASE = `./live/hub/${KEY}/`;

const lessons = [
  { n: 1, week: 1, date: '2026-12-01', title: 'Первый', materials: [{ type: 'video', title: 'Запись', url: 'https://youtu.be/x' }] },
  { n: 2, week: 1, date: '2026-12-04', title: 'Второй', homework: { text: 'Сделай' } },
  { n: 3, week: 2, date: '2026-12-08', title: 'Третий' },
  { n: 4, week: 2, date: '2026-12-11', title: 'Четвёртый' },
];

// The calls are set in Moscow time: a moment there → { date, minutes }
const CALL = { start: 17 * 60, end: 19 * 60 };
const msk = (date, clock) => moscowNow(new Date(`${date}T${clock}:00+03:00`));

test('keyCandidates: the key from the link goes first, the remembered one second', () => {
  const other = 'Zzz999Zzz999Zzz999Zzz9';
  assert.deepEqual(keyCandidates(KEY, other), [KEY, other]);
});

test('keyCandidates: the same key is tried once', () => {
  assert.deepEqual(keyCandidates(KEY, KEY), [KEY]);
});

test('keyCandidates: anything that is not a plain key is dropped', () => {
  assert.deepEqual(keyCandidates('../../data', null), []);
  assert.deepEqual(keyCandidates('short', 'has space in it 1234567'), []);
  assert.deepEqual(keyCandidates(null, KEY), [KEY]);
});

test('keyFromLink: a dot or a bracket glued on from the message is dropped', () => {
  assert.equal(keyFromLink(KEY), KEY);
  assert.equal(keyFromLink(`${KEY}.`), KEY);
  assert.equal(keyFromLink(`${KEY})`), KEY);
  assert.equal(keyFromLink(`${KEY} — вот`), KEY);
  assert.equal(keyFromLink('.abc'), null);
  assert.equal(keyFromLink(''), null);
  assert.equal(keyFromLink(null), null);
});

// A fake fetch: every key gets its own answer
const OTHER = 'Zzz999Zzz999Zzz999Zzz9';
const answer = (status, body) => () => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
});
const fetcher = answers => async key => {
  const reply = answers[key];
  if (!reply) throw new Error(`unexpected key: ${key}`);
  return reply();
};
const HUB = { cohort: 'Поток', lessons: [] };

test('findHub: the first key that answers with a hub opens it', async () => {
  const found = await findHub([KEY, OTHER], fetcher({ [KEY]: answer(200, HUB) }));
  assert.equal(found.status, 'ok');
  assert.equal(found.key, KEY);
  assert.deepEqual(found.hub, HUB);
  assert.deepEqual(found.denied, []);
});

test('findHub: a refused key is reported, the next one still opens the hub', async () => {
  const found = await findHub([KEY, OTHER], fetcher({ [KEY]: answer(404), [OTHER]: answer(200, HUB) }));
  assert.equal(found.status, 'ok');
  assert.equal(found.key, OTHER);
  assert.deepEqual(found.denied, [KEY]);
});

test('findHub: 403 and 404 on every key — the link is dead', async () => {
  const found = await findHub([KEY, OTHER], fetcher({ [KEY]: answer(404), [OTHER]: answer(403) }));
  assert.equal(found.status, 'denied');
  assert.deepEqual(found.denied, [KEY, OTHER]);
});

test('findHub: 503 is a failure, not a refusal — the key is not reported', async () => {
  const found = await findHub([KEY], fetcher({ [KEY]: answer(503) }));
  assert.equal(found.status, 'failed');
  assert.deepEqual(found.denied, []);
  const mixed = await findHub([KEY, OTHER], fetcher({ [KEY]: answer(404), [OTHER]: answer(500) }));
  assert.equal(mixed.status, 'failed');
  assert.deepEqual(mixed.denied, [KEY]);
});

test('findHub: a network error is a failure', async () => {
  const found = await findHub([KEY], async () => { throw new TypeError('Failed to fetch'); });
  assert.equal(found.status, 'failed');
  assert.equal(found.cause, 'network');
  assert.deepEqual(found.denied, []);
});

test('findHub: a server error and the network read apart, so the note blames the right one', async () => {
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(500) }))).cause, 'server');
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(200, { lessons: 'нет' }) }))).cause, 'server');
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(200, '{"lessons": [') }))).cause, 'network');
});

test('findHub: a key that fails ends the search — the link of a new cohort never falls back to the old hub', async () => {
  const asked = [];
  const found = await findHub([KEY, OTHER], async key => {
    asked.push(key);
    return key === KEY ? answer(503)() : answer(200, HUB)();
  });
  assert.equal(found.status, 'failed');
  assert.deepEqual(asked, [KEY]);
});

test('findHub: no answer in time is a failure, so the page offers to try again', async () => {
  const started = Date.now();
  const found = await findHub([KEY, OTHER], () => new Promise(() => {}), 30);
  assert.equal(found.status, 'failed');
  assert.equal(found.cause, 'network');
  assert.ok(Date.now() - started < 1000);
  const body = await findHub([KEY], async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }), 30);
  assert.equal(body.status, 'failed');
});

test('settleKeys: the key that opened is remembered, only a refusal forgets one', () => {
  const ok = { status: 'ok', key: KEY, hub: HUB, denied: [] };
  assert.deepEqual(settleKeys(ok), { forget: [], remember: KEY });
  // the link is dead, the remembered key still opens its hub
  assert.deepEqual(settleKeys({ status: 'ok', key: OTHER, hub: HUB, denied: [KEY] }),
    { forget: [KEY], remember: OTHER });
  // a failed load forgets nothing and remembers nothing
  assert.deepEqual(settleKeys({ status: 'failed', denied: [], error: new Error('x') }),
    { forget: [], remember: null });
  assert.deepEqual(settleKeys({ status: 'denied', denied: [KEY, OTHER] }),
    { forget: [KEY, OTHER], remember: null });
  assert.deepEqual(settleKeys({ status: 'none', denied: [] }), { forget: [], remember: null });
});

test('searchWithKey: the address carries the key that opened the hub — copied from the browser, it opens for anyone', () => {
  const OTHER = 'Zzz999Zzz999Zzz999Zzz9';
  assert.equal(searchWithKey('', KEY), `?k=${KEY}`);
  assert.equal(searchWithKey(`?k=${KEY}`, KEY), `?k=${KEY}`);
  // A dead key from the link, or one with a dot glued on, gives way to the one that worked
  assert.equal(searchWithKey(`?k=${OTHER}.`, KEY), `?k=${KEY}`);
  assert.equal(searchWithKey(`?now=2026-12-16&k=${OTHER}`, KEY), `?k=${KEY}&now=2026-12-16`);
});

test('forgetKey: a refused key leaves the device whole — the key and every record named after it', () => {
  const store = new Map([
    ['hub-key', KEY], [`hub-lesson:${KEY}`, '3'], [`hub-latest:${KEY}`, '3'], [`hub-me:${KEY}`, 'ann'],
    [`hub-lesson:${OTHER}`, '2'],
  ]);
  const storage = {
    getItem: name => (store.has(name) ? store.get(name) : null),
    setItem: (name, value) => (value ? store.set(name, value) : store.delete(name)),
  };
  forgetKey(storage, KEY);
  assert.deepEqual([...store.keys()], [`hub-lesson:${OTHER}`]);
  // another hub's key stays remembered when a link of a dead one is refused
  store.set('hub-key', OTHER);
  forgetKey(storage, KEY);
  assert.equal(store.get('hub-key'), OTHER);
});

test('findHub: broken JSON or a body that is not a hub is a failure', async () => {
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(200, '{"lessons": [') }))).status, 'failed');
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(200, { lessons: 'нет' }) }))).status, 'failed');
  assert.equal((await findHub([KEY], fetcher({ [KEY]: answer(200, null) }))).status, 'failed');
});

test('findHub: no keys at all — none, and nothing is fetched', async () => {
  let asked = 0;
  const found = await findHub([], async () => { asked += 1; });
  assert.equal(found.status, 'none');
  assert.deepEqual(found.denied, []);
  assert.equal(asked, 0);
});

test('renderGate: a dead link and no link at all read differently, neither sends in a circle', () => {
  const dead = renderGate('denied');
  const none = renderGate('none');
  assert.ok(dead.includes('Эта ссылка перестала работать'));
  assert.ok(none.includes('Открой её оттуда'));
  assert.ok(!none.includes('перестала'));
  for (const html of [dead, none]) {
    assert.ok(html.includes('class="gate__card"'));
    // the hub is the root page: a link to "./" would bring back this same card
    assert.ok(!html.includes('<a '));
    assert.ok(html.includes('<h1 tabindex="-1">'), 'takes the focus after a retry');
  }
});

test('renderTrouble: a failed load and a broken page both offer to try again', () => {
  const failed = renderTrouble('failed');
  const broken = renderTrouble('broken');
  assert.ok(failed.includes('Материалы не загрузились'));
  assert.ok(failed.includes('Похоже, подвела сеть'));
  assert.ok(broken.includes('Страница не собралась'));
  assert.ok(broken.includes('Напиши мне&nbsp;— починю'));
  for (const html of [failed, broken]) {
    assert.ok(html.includes('class="gate__card"'));
    assert.ok(/<button class="btn[^"]*" type="button" data-retry>Повторить<\/button>/.test(html));
  }
});

test('renderTrouble: a server that answered with an error is not the student\'s network', () => {
  const html = renderTrouble('server');
  assert.ok(html.includes('Материалы не загрузились'));
  assert.ok(html.includes('Сервер ответил ошибкой'));
  assert.ok(!html.includes('сеть'));
  assert.ok(html.includes('data-retry'));
});

test('formatDate and weekday read an ISO date without timezone shifts', () => {
  assert.equal(formatDate('2026-12-08'), '8 декабря');
  assert.equal(formatDate('2026-12-08', true), '8 дек');
  assert.equal(weekday('2026-12-08'), 'вторник');
  assert.equal(weekday('2026-12-11', true), 'Пт');
  assert.equal(formatDate('nope'), '');
  assert.equal(weekday(undefined), '');
});

test('isOpen: materials or homework open a lesson, a bare title does not', () => {
  assert.equal(isOpen(lessons[0]), true);
  assert.equal(isOpen(lessons[1]), true);
  assert.equal(isOpen(lessons[2]), false);
  assert.equal(isOpen({ materials: [] }), false);
  assert.equal(isOpen({ extras: [{ title: 'Тренажёр', url: 'https://claude.ai/artifact/x' }] }), true);
});

test('pickLesson: the first visit opens the newest open lesson', () => {
  assert.equal(pickLesson(lessons, {}), 2);
  assert.equal(pickLesson(lessons), 2);
  assert.equal(pickLesson(lessons.slice().reverse(), {}), 2);
  assert.equal(pickLesson(lessons.slice(2), { linked: '3' }), null);
});

test('pickLesson: the lesson from the link wins when it is open', () => {
  assert.equal(pickLesson(lessons, { linked: '1', remembered: '2', seen: '2' }), 1);
  assert.equal(pickLesson(lessons, { linked: '1' }), 1);
});

test('pickLesson: a lesson newer than any seen beats the remembered tab', () => {
  assert.equal(pickLesson(lessons, { remembered: '1', seen: '1' }), 2);
});

test('pickLesson: nothing new since last time — the tab the student was on', () => {
  assert.equal(pickLesson(lessons, { remembered: '1', seen: '2' }), 1);
});

test('pickLesson: a locked or unknown lesson is never selected', () => {
  assert.equal(pickLesson(lessons, { linked: '3', remembered: '1', seen: '2' }), 1);
  assert.equal(pickLesson(lessons, { linked: '99', seen: '2' }), 2);
  assert.equal(pickLesson(lessons, { linked: 'nope', remembered: '3', seen: '2' }), 2);
  assert.equal(pickLesson(lessons, { remembered: '1', seen: 'мусор' }), 2);
});

test('linkFromAddress: #lesson-N is a link, unless the page wrote it itself as the tab of last time', () => {
  assert.equal(linkFromAddress('#lesson-2', null), '2');
  assert.equal(linkFromAddress('#lesson-2', { hubTab: 3 }), '2');
  assert.equal(linkFromAddress('#lesson-2', { hubTab: 2 }), null);
  assert.equal(linkFromAddress('#lesson-x', null), null);
  assert.equal(linkFromAddress('', null), null);
  // a tab written by the page then loses to a lesson newer than any seen
  const fresh = lessons.map(l => (l.n === 4 ? { ...l, homework: { text: 'Хук' } } : l));
  assert.equal(pickLesson(fresh, { linked: linkFromAddress('#lesson-2', { hubTab: 2 }), remembered: '2', seen: '3' }), 4);
  assert.equal(pickLesson(fresh, { linked: linkFromAddress('#lesson-2', null), remembered: '2', seen: '3' }), 2);
});

// A fake localStorage: what was written, and nothing else
const fakeStorage = () => {
  const map = new Map();
  return { map, getItem: name => (map.has(name) ? map.get(name) : null), setItem: (name, value) => map.set(name, value) };
};

test('lessonMemory: each hub keeps its own tab and its own newest lesson seen', () => {
  const storage = fakeStorage();
  const mine = lessonMemory(storage, KEY);
  const other = lessonMemory(storage, OTHER);
  mine.remember(3);
  assert.equal(mine.tab(), '3');
  assert.equal(mine.seen(), '3');
  assert.equal(other.tab(), null);
  assert.equal(other.seen(), null);
  assert.deepEqual([...storage.map.keys()].sort(), [`hub-latest:${KEY}`, `hub-lesson:${KEY}`]);
});

test('lessonMemory: the newest lesson seen only grows, the old shared key is not read', () => {
  const storage = fakeStorage();
  storage.setItem('hub-lesson', '2');
  const memory = lessonMemory(storage, KEY);
  assert.equal(memory.tab(), null);
  memory.remember(3);
  memory.remember(1);
  assert.equal(memory.tab(), '1');
  assert.equal(memory.seen(), '3');
});

test('lockedNote: until its call is over — when it opens; after it — the recording is on its way', () => {
  assert.equal(lockedNote(lessons[3], msk('2026-12-09', '12:00'), CALL), 'Урок 4 откроется после созвона 11 декабря');
  assert.equal(lockedNote(lessons[3], msk('2026-12-11', '18:59'), CALL), 'Урок 4 откроется после созвона 11 декабря');
  assert.equal(lockedNote(lessons[3], msk('2026-12-11', '19:00'), CALL), 'Урок 4 откроется, когда появится запись');
  assert.equal(lockedNote(lessons[3], msk('2026-12-11', '23:50'), CALL), 'Урок 4 откроется, когда появится запись');
  assert.equal(lockedNote(lessons[3], msk('2026-12-12', '09:00'), CALL), 'Урок 4 откроется, когда появится запись');
  assert.equal(lockedNote({ n: 5 }, msk('2026-12-12', '09:00'), CALL), 'Урок 5 откроется после созвона');
});

test('lockedNote: a call time that does not read lasts the whole day', () => {
  assert.equal(lockedNote(lessons[3], msk('2026-12-11', '23:50'), null), 'Урок 4 откроется после созвона 11 декабря');
  assert.equal(lockedNote(lessons[3], msk('2026-12-12', '00:00'), null), 'Урок 4 откроется, когда появится запись');
});

test('parseCallTime: "17:00–19:00 МСК" → minutes of the Moscow day, anything else → null', () => {
  assert.deepEqual(parseCallTime('17:00–19:00 МСК'), CALL);
  assert.deepEqual(parseCallTime('9:30 - 11:00'), { start: 570, end: 660 });
  assert.deepEqual(parseCallTime('17.00—19.00'), CALL);
  assert.equal(parseCallTime('вечером'), null);
  assert.equal(parseCallTime('19:00–17:00 МСК'), null);
  assert.equal(parseCallTime('25:00–26:00'), null);
  assert.equal(parseCallTime(''), null);
  assert.equal(parseCallTime(undefined), null);
});

test('moscowNow: the day and the minute in Moscow, whatever the zone of the moment', () => {
  assert.deepEqual(moscowNow(new Date('2026-12-11T14:00:00Z')), { date: '2026-12-11', minutes: 17 * 60 });
  assert.deepEqual(moscowNow(new Date('2026-12-11T22:30:00Z')), { date: '2026-12-12', minutes: 90 });
  assert.deepEqual(moscowNow(new Date('2026-12-12T00:30:00+10:00')), { date: '2026-12-11', minutes: 17 * 60 + 30 });
});

test('nextLesson: the first lesson whose call is not over yet, open or not', () => {
  assert.equal(nextLesson(lessons, msk('2026-12-05', '12:00'), CALL), 3);
  assert.equal(nextLesson(lessons, msk('2026-12-08', '18:59'), CALL), 3);
  assert.equal(nextLesson(lessons, msk('2026-12-09', '12:00'), CALL), 4);
  assert.equal(nextLesson(lessons, msk('2026-12-12', '12:00'), CALL), null);
});

test('nextLesson: homework posted ahead of the call does not move the call', () => {
  const early = lessons.map(l => (l.n === 3 ? { ...l, homework: { text: 'Заранее' } } : l));
  assert.equal(nextLesson(early, msk('2026-12-05', '12:00'), CALL), 3);
  assert.equal(nextLesson(early, msk('2026-12-08', '17:30'), CALL), 3);
});

test('nextLesson: once the call is over the next lesson is up, the same evening', () => {
  assert.equal(nextLesson(lessons, msk('2026-12-08', '19:00'), CALL), 4);
  assert.equal(nextLesson(lessons, msk('2026-12-08', '23:00'), CALL), 4);
});

test('nextLesson: a call time that does not read lasts the whole day', () => {
  assert.equal(nextLesson(lessons, msk('2026-12-08', '23:59'), null), 3);
  assert.equal(nextLesson(lessons, msk('2026-12-09', '00:00'), null), 4);
});

test('nextLesson: a device in UTC+10 past its midnight still sees the call of the Moscow day', () => {
  // 00:30 on the 12th in UTC+10 is 17:30 on the 11th in Moscow: lesson 4 is on air
  assert.equal(nextLesson(lessons, moscowNow(new Date('2026-12-12T00:30:00+10:00')), CALL), 4);
  // 09:30 on the 9th in UTC+10 is still the 9th in Moscow, 02:30: the call of the 8th is over
  assert.equal(nextLesson(lessons, moscowNow(new Date('2026-12-09T09:30:00+10:00')), CALL), 4);
});

test('callHeading: the day of the call says today, then that it is on; the date names the day once', () => {
  const lesson = lessons[3];
  assert.deepEqual(callHeading(lesson, msk('2026-12-09', '12:00'), CALL),
    { label: 'Следующий созвон', date: 'Пт, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '10:00'), CALL),
    { label: 'Сегодня созвон', date: 'Пт, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '17:00'), CALL),
    { label: 'Созвон идёт сейчас', date: 'Пт, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '18:00'), null),
    { label: 'Сегодня созвон', date: 'Пт, 11 декабря' });
});

test('callHeading: "today" only when the call falls on the device\'s own day', () => {
  const lesson = lessons[3];
  // New York, Thursday the 10th, 18:00: Moscow already has the 11th, the call is tomorrow morning here
  const west = localDays('2026-12-11', CALL, new Date('2026-12-10T18:00:00-05:00'), () => -5 * 60);
  assert.deepEqual(callHeading(lesson, moscowNow(new Date('2026-12-10T18:00:00-05:00')), CALL, west),
    { label: 'Следующий созвон', date: 'Пт, 11 декабря' });
  // Vladivostok, the 11th, 08:00: the call starts here at midnight, on the 12th
  const east = localDays('2026-12-11', CALL, new Date('2026-12-11T08:00:00+10:00'), () => 10 * 60);
  assert.equal(callHeading(lesson, moscowNow(new Date('2026-12-11T08:00:00+10:00')), CALL, east).label, 'Следующий созвон');
  // Vladivostok, the 12th, 00:30: on air is on air wherever the device is
  const late = localDays('2026-12-11', CALL, new Date('2026-12-12T00:30:00+10:00'), () => 10 * 60);
  assert.equal(callHeading(lesson, moscowNow(new Date('2026-12-12T00:30:00+10:00')), CALL, late).label, 'Созвон идёт сейчас');
  // Bangkok, the 11th, 10:00: the same day both here and there
  const same = localDays('2026-12-11', CALL, new Date('2026-12-11T10:00:00+07:00'), () => 7 * 60);
  assert.equal(callHeading(lesson, moscowNow(new Date('2026-12-11T10:00:00+07:00')), CALL, same).label, 'Сегодня созвон');
});

test('localDays: the device\'s day now and the day the call starts on by its clock', () => {
  assert.deepEqual(localDays('2026-12-11', CALL, new Date('2026-12-10T18:00:00-05:00'), () => -5 * 60),
    { today: '2026-12-10', callDay: '2026-12-11' });
  assert.deepEqual(localDays('2026-12-11', CALL, new Date('2026-12-11T08:00:00+10:00'), () => 10 * 60),
    { today: '2026-12-11', callDay: '2026-12-12' });
  assert.deepEqual(localDays('2026-12-11', CALL, new Date('2026-12-11T10:00:00+03:00'), () => 3 * 60),
    { today: '2026-12-11', callDay: '2026-12-11' });
  assert.equal(localDays('2026-12-11', null, new Date(), () => 0), null);
  assert.equal(localDays('скоро', CALL, new Date(), () => 0), null);
});

test('localCallTime: the call in the device\'s own clock, nothing for Moscow time', () => {
  assert.equal(localCallTime('2026-12-11', CALL, () => 7 * 60), '21:00–23:00');
  assert.equal(localCallTime('2026-12-11', CALL, () => 3 * 60), '');
  assert.equal(localCallTime('2026-12-11', CALL, () => 0), '14:00–16:00');
  assert.equal(localCallTime('2026-12-11', null, () => 7 * 60), '');
  assert.equal(localCallTime('нет', CALL, () => 7 * 60), '');
});

test('localCallTime: past local midnight the line names the local day, the number held to its month', () => {
  assert.equal(localCallTime('2026-12-11', CALL, () => 10 * 60), '00:00–02:00, 12 декабря');
  assert.equal(localCallTime('2026-12-11', { start: 22 * 60, end: 23 * 60 + 30 }, () => 4 * 60), '23:00–00:30');
});

test('moscowClock: the race counts days as Moscow does, whatever the zone of the device', () => {
  const clock = moscowClock(new Date('2026-12-25T15:00:00Z'));
  assert.deepEqual([clock.getFullYear(), clock.getMonth(), clock.getDate(), clock.getHours(), clock.getMinutes()],
    [2026, 11, 25, 18, 0]);
  const cohort = { startDate: '2026-12-01', endDate: '2026-12-25' };
  // 18:00 on the last day in Moscow is past midnight in Vladivostok: the cohort is not over yet
  assert.equal(Race.isOver(cohort, moscowClock(new Date('2026-12-26T01:00:00+10:00'))), false);
  assert.equal(Race.isOver(cohort, moscowClock(new Date('2026-12-26T00:30:00+03:00'))), true);
});

test('materialHref: a hub file resolves under the key, an odd name is refused', () => {
  assert.equal(materialHref({ file: 'lesson-1-visual.pdf' }, BASE), `${BASE}files/lesson-1-visual.pdf`);
  assert.equal(materialHref({ file: '../hub.json' }, BASE), null);
  assert.equal(materialHref({ file: 'a/b.pdf' }, BASE), null);
});

test('materialHref: only http(s) links pass', () => {
  assert.equal(materialHref({ url: 'https://youtu.be/x' }, BASE), 'https://youtu.be/x');
  assert.equal(materialHref({ url: 'javascript:alert(1)' }, BASE), null);
  assert.equal(materialHref({}, BASE), null);
});

test('renderInline: markup is escaped before anything else', () => {
  const html = renderInline('<img src=x onerror=alert(1)> & "кавычки"');
  assert.ok(!html.includes('<img'));
  assert.ok(html.includes('&lt;img'));
  assert.ok(html.includes('&amp;'));
});

test('renderInline: bold, italic, code and a line break', () => {
  assert.equal(renderInline('**жирно** __курсив__ `git pull`\nдальше'),
    '<strong>жирно</strong> <em>курсив</em> <code>git pull</code><br>дальше');
});

test('renderInline: a labelled link keeps formatting inside its label', () => {
  const html = renderInline('[**Презентация**](https://figma.com/deck/a?b=1&c=2)');
  assert.ok(html.includes('href="https://figma.com/deck/a?b=1&amp;c=2"'));
  assert.ok(html.includes('<strong>Презентация</strong></a>'));
});

test('renderInline: a bare link stops before sentence punctuation', () => {
  const html = renderInline('Смотри https://claude.com/download.');
  assert.ok(html.includes('href="https://claude.com/download"'));
  assert.ok(html.endsWith('</a>.'));
});

test('renderInline: underscores inside an address are not italics', () => {
  const html = renderInline('https://example.com/a__b__c и __курсив__');
  assert.ok(html.includes('href="https://example.com/a__b__c"'));
  assert.ok(html.includes('<em>курсив</em>'));
});

test('renderInline: only http(s) becomes a link', () => {
  assert.ok(!renderInline('[жми](javascript:alert(1))').includes('<a '));
});

test('parseHomework: a line of dashes starts a new message, even glued to the text above', () => {
  const messages = parseHomework('до\nещё\n————————\n\nпосле');
  assert.deepEqual(messages, [
    [{ type: 'text', lines: ['до', 'ещё'] }],
    [{ type: 'text', lines: ['после'] }],
  ]);
});

test('parseHomework: a bold line on its own is a heading and opens a message', () => {
  const messages = parseHomework('Вступление\n\n**✅ Обязательно**\n\nТекст\n\n**🧩 Практика**\n\nЕщё');
  assert.deepEqual(messages.map(m => m[0]), [
    { type: 'text', lines: ['Вступление'] },
    { type: 'heading', text: '✅ Обязательно' },
    { type: 'heading', text: '🧩 Практика' },
  ]);
});

test('parseHomework: numbered lines are steps; the lines under a step are its details', () => {
  const [message] = parseHomework('1. **Подключите Git** \nПопросите агента\nПокажите скрин\n\n2. **Проверьте секреты**\n\n**3. Поставьте редактор**\nЛюбой');
  assert.equal(message.length, 1);
  assert.deepEqual(message[0].items, [
    { n: 1, lead: '**Подключите Git**', body: ['Попросите агента', 'Покажите скрин'] },
    { n: 2, lead: '**Проверьте секреты**', body: [] },
    { n: 3, lead: '**Поставьте редактор**', body: ['Любой'] },
  ]);
});

test('parseHomework: steps on consecutive lines, an intro above them stays in the same message', () => {
  const messages = parseHomework('У кого-то это уже есть\n\n1. Создайте аккаунт\n2. Установите Claude');
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].map(block => block.type), ['text', 'steps']);
  assert.deepEqual(messages[0][1].items.map(item => item.n), [1, 2]);
});

test('parseHomework: bullets, and plain text after a list under a heading is the next message', () => {
  const messages = parseHomework('**⭐ Со звёздочкой**\n\n- **Первый деплой:** выложите\n- Настройте statusline\n\nЕсли застрянете — пишите\n\nИ ещё');
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0][1], { type: 'bullets', items: ['**Первый деплой:** выложите', 'Настройте statusline'] });
  assert.deepEqual(messages[1].map(block => block.lines[0]), ['Если застрянете — пишите', 'И ещё']);
});

const NESTED = [
  '**⭐ Со звёздочкой**', '',
  '- **Хуки:** по желанию',
  '- **Режим Ultracode**',
  '  Для больших задач',
  '  - **В Claude Code:** введите `/effort ultracode`',
  '    и дайте задачу',
  '  - **В Codex:** выберите Ultra',
  '  **Учтите:** расходует больше токенов',
  '- Последний',
].join('\n');

test('homework: indented points stay inside their bullet, the line after them belongs to the bullet again', () => {
  const [[, list]] = parseHomework(NESTED);
  assert.equal(list.type, 'bullets');
  assert.equal(list.items.length, 3);
  const html = renderLesson({ n: 4, title: 'Т', homework: { text: NESTED } }, {}, BASE);
  assert.ok(html.includes('<li><strong>Режим Ultracode</strong><br>Для больших задач'
    + '<ul class="bullets"><li><strong>В Claude Code:</strong> введите <code>/effort ultracode</code><br>и дайте задачу</li>'
    + '<li><strong>В Codex:</strong> выберите Ultra</li></ul>'
    + '<strong>Учтите:</strong> расходует больше токенов</li><li>Последний</li>'));
});

test('homework: indented points stay inside their step and do not break the numbering', () => {
  const text = '1. **Шаг**\nСначала\n   - раз\n   - два\nПотом\n\n2. **Второй**\n\n   - после пустой строки\n\n   И хвост';
  const [message] = parseHomework(text);
  assert.deepEqual(message.map(block => block.type), ['steps']);
  assert.deepEqual(message[0].items.map(item => item.n), [1, 2]);
  const html = renderLesson({ n: 4, title: 'Т', homework: { text } }, {}, BASE);
  assert.ok(html.includes('<p class="steps__more">Сначала</p><ul class="bullets"><li>раз</li><li>два</li></ul><p class="steps__more">Потом</p>'));
  assert.ok(html.includes('<ul class="bullets"><li>после пустой строки</li></ul><p class="steps__more">И хвост</p>'));
});

test('homework: a bullet that is not indented under a step is a list of its own, as before', () => {
  const [message] = parseHomework('1. Шаг\n- отдельно');
  assert.deepEqual(message.map(block => block.type), ['steps', 'bullets']);
});

test('css: the grid of a numbered step does not reach the points inside it', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'hub.css'), 'utf8');
  assert.ok(!/\.steps li\b/.test(css));
});

test('parseHomework: a number in the middle of a line or a year is not a step', () => {
  const [message] = parseHomework('Сделайте 2-3 штуки\n2026. Год агентов');
  assert.deepEqual(message, [{ type: 'text', lines: ['Сделайте 2-3 штуки', '2026. Год агентов'] }]);
});

test('homeworkText: what goes to the clipboard for the agent', () => {
  const lesson = { n: 3, title: 'Git', homework: { due: 'до пятницы', text: '**1.** Подключи Git' } };
  assert.equal(homeworkText(lesson), 'Домашка к уроку 3: Git\n\nСрок: до пятницы\n\n**1.** Подключи Git');
  assert.equal(homeworkText({ n: 1, title: 'Старт', homework: { text: 'Сделай' } }),
    'Домашка к уроку 1: Старт\n\nСделай');
});

test('copyText: the first way that works is enough, the rest are not tried', async () => {
  const tried = [];
  const ok = await copyText('домашка', [
    async text => { tried.push(['clipboard', text]); return true; },
    () => { tried.push(['command']); return true; },
  ]);
  assert.equal(ok, true);
  assert.deepEqual(tried, [['clipboard', 'домашка']]);
});

test('copyText: a refused or missing clipboard falls back to the next way', async () => {
  assert.equal(await copyText('x', [async () => { throw new Error('denied'); }, () => true]), true);
  const missing = {};
  assert.equal(await copyText('x', [text => missing.clipboard.writeText(text), () => true]), true);
});

test('copyText: nothing worked — false, so the text is shown by hand', async () => {
  assert.equal(await copyText('x', [async () => { throw new Error('denied'); }, () => false]), false);
  assert.equal(await copyText('x', []), false);
});

test('renderLesson: the reply card has a live region that repeats the copy feedback', () => {
  const html = renderLesson({ n: 2, title: 'Второй', homework: { text: 'Сделай' } }, {}, BASE);
  const reply = html.slice(html.indexOf('class="chat__reply"'));
  assert.ok(/<p class="sr-only" role="status"><\/p>/.test(reply));
});

test('renderTabs: exactly one tab is selected, and only it is in the tab order', () => {
  const html = renderTabs(lessons, 2, msk('2026-12-05', '12:00'), CALL);
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
  assert.equal((html.match(/tabindex="0"/g) || []).length, 1);
  assert.ok(/id="tab-2" data-lesson="2"\s+aria-selected="true" aria-controls="lesson-panel" tabindex="0"/.test(html));
  assert.ok(/id="tab-1" data-lesson="1"\s+aria-selected="false" aria-controls="lesson-panel" tabindex="-1"/.test(html));
});

test('renderTabs: a locked tab is aria-disabled, out of the tab order, and says when it opens', () => {
  const html = renderTabs(lessons, 1, msk('2026-12-05', '12:00'), CALL);
  const locked = html.slice(html.indexOf('id="tab-3"'), html.indexOf('id="tab-4"'));
  assert.ok(locked.includes('aria-disabled="true"'));
  assert.ok(!/\sdisabled[\s>]/.test(locked));
  assert.ok(locked.includes('tabindex="-1"'));
  assert.ok(!locked.includes('data-lesson'));
  assert.ok(locked.includes('title="Урок 3 откроется после созвона 8 декабря"'));
  assert.ok(locked.includes('8 дек'));
});

test('renderTabs: after its call a locked tab waits for the recording', () => {
  const html = renderTabs(lessons, 1, msk('2026-12-09', '12:00'), CALL);
  assert.ok(html.includes('title="Урок 3 откроется, когда появится запись"'));
  assert.ok(html.includes('title="Урок 4 откроется после созвона 11 декабря"'));
  assert.ok(renderTabs(lessons, 1, msk('2026-12-11', '20:30'), CALL).includes('title="Урок 4 откроется, когда появится запись"'));
});

test('css: a press on a locked tab says when it opens, so the cursor does not forbid it', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'hub.css'), 'utf8');
  const rule = /\.tab\[aria-disabled="true"\] \{([^}]*)\}/.exec(css);
  assert.ok(rule);
  assert.ok(!rule[1].includes('not-allowed'));
});

test('renderTabs: under the tabs an empty status line waits for a press on a locked one', () => {
  const html = renderTabs(lessons, 1, msk('2026-12-05', '12:00'), CALL);
  assert.ok(/<\/div>\s*<p class="tabs__hint" id="tabs-hint" role="status"><\/p>$/.test(html.trim()));
});

test('renderLesson: the head names the lesson, its week and its day', () => {
  const html = renderLesson(lessons[0], { weeks: ['Настройка'] }, BASE);
  assert.ok(html.includes('Урок 1 · Неделя 1 · Настройка'));
  assert.ok(html.includes('1 декабря, вторник'));
  assert.ok(html.includes('<h3 class="lesson__title">Первый</h3>'));
});

test('renderLesson: materials come first, the homework is the last block', () => {
  const html = renderLesson({
    n: 1,
    title: 'Первый',
    points: ['Раз', 'Два'],
    materials: [{ type: 'video', title: 'Запись', url: 'https://youtu.be/x' }],
    homework: { text: 'Сделай', due: 'до пятницы', submit: 'https://t.me/c/1/3' },
  }, {}, BASE);
  const order = ['Материалы', 'Коротко об', 'Домашка'].map(title => html.indexOf(`block__title">${title}`));
  assert.ok(order.every(at => at > 0));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b));
  assert.ok(html.includes('data-copy-hw="1"'));
  assert.ok(html.includes('Сдать в&nbsp;чате'));
  assert.ok(html.includes('до пятницы'));
});

test('renderLesson: extras stand as their own block between the recap and the homework', () => {
  const html = renderLesson({
    n: 3,
    title: 'Git',
    points: ['Раз'],
    extras: [
      { kind: 'Тренажёр', title: 'Git-дерево', note: 'Песочница', url: 'https://claude.ai/artifact/x', image: 'lesson-3-git-tree.webp' },
      { title: 'Без картинки', url: 'https://example.com/' },
      { title: 'Плохая', url: 'javascript:alert(1)' },
    ],
    homework: { text: 'Сделай' },
  }, {}, BASE);
  const order = ['Коротко об', 'Полезное к', 'Домашка'].map(title => html.indexOf(`block__title">${title}`));
  assert.ok(order.every(at => at > 0));
  assert.deepEqual(order, order.slice().sort((a, b) => a - b));
  assert.ok(html.includes(`<span class="extra__pic"><img src="${BASE}files/lesson-3-git-tree.webp"`));
  assert.ok(html.includes('class="extra extra--plain" href="https://example.com/"'));
  assert.ok(!html.includes('Плохая'));
});

test('renderLesson: a lesson without extras has no such block', () => {
  assert.ok(!renderLesson({ n: 1, title: 'Старт', homework: { text: 'Сделай' } }, {}, BASE).includes('Полезное к'));
});

test('renderLesson: the homework is a chat — the author, bubbles, numbered steps', () => {
  const lesson = {
    n: 3,
    title: 'Git',
    homework: { text: '**✅ Обязательно**\n\n1. **Подключите Git**\nПопросите агента\n\n————\n\nПишите, если что' },
  };
  const html = renderLesson(lesson, { author: { name: 'Илья', avatar: 'author.webp' } }, BASE);
  assert.equal((html.match(/class="bubble"/g) || []).length, 2);
  assert.equal((html.match(/bubble__author/g) || []).length, 1);
  assert.ok(html.includes(`<img src="${BASE}files/author.webp"`));
  assert.ok(html.includes('<h5 class="bubble__title">✅ Обязательно</h5>'));
  assert.ok(html.includes('<span class="steps__n">1</span>'));
  assert.ok(html.includes('<p><strong>Подключите Git</strong></p>'));
  assert.ok(html.includes('<p class="steps__more">Попросите агента</p>'));
});

test('renderLesson: without an author photo the chat shows the first letter of the name', () => {
  const html = renderLesson({ n: 1, title: 'Старт', homework: { text: 'Сделай' } }, { author: { name: 'анна' } }, BASE);
  assert.ok(/class="chat__avatar"[^>]*>А</.test(html));
  assert.ok(html.includes('<p class="bubble__author">анна</p>'));
});

test('renderLesson: a text file downloads, a clip plays in place, a bad material is skipped', () => {
  const html = renderLesson({
    n: 1,
    title: 'Первый',
    materials: [
      { type: 'text', title: 'Расшифровка', file: 'lesson-1-transcript.md' },
      { type: 'clip', title: 'Выжимка', file: 'lesson-1-recap.mp4' },
      { type: 'link', title: 'Плохая', url: 'javascript:alert(1)' },
    ],
  }, {}, BASE);
  assert.ok(html.includes('download="lesson-1-transcript.md"'));
  assert.ok(html.includes(`<video controls preload="metadata" src="${BASE}files/lesson-1-recap.mp4">`));
  // the clip's title stands above its player, not under it
  assert.ok(html.indexOf('class="clip__title">Выжимка') < html.indexOf('<video'));
  assert.ok(!html.includes('clip__note'), 'no note in the data — no empty line for it');
  assert.ok(!html.includes('Плохая'));
  assert.ok(html.includes('домашки нет'));
});

test('renderLesson: points beside a clip — its title heads the right column, on one line with the block title', () => {
  const html = renderLesson({
    n: 1,
    title: 'Первый',
    points: ['Главное'],
    materials: [
      { type: 'clip', title: 'Выжимка', note: 'Подпись', file: 'lesson-1-recap.mp4' },
      { type: 'clip', title: 'Вторая', file: 'lesson-1-more.mp4' },
    ],
  }, {}, BASE);
  assert.ok(html.includes('brief--pair'));
  assert.ok(html.includes('<p class="brief__lead">Выжимка</p>'));
  // the first clip is not titled twice, the next one keeps its own title
  assert.ok(!html.includes('class="clip__title">Выжимка'));
  assert.ok(html.includes('aria-label="Выжимка"'));
  assert.ok(html.includes('class="clip__title">Вторая'));
  // one column on a phone reads in source order: title, points, the clip's title, its note, the player
  const order = ['Коротко об', 'Главное', 'brief__lead', 'Подпись', '<video'].map(s => html.indexOf(s));
  assert.deepEqual([...order].sort((a, b) => a - b), order);
  assert.ok(html.includes('<span class="clip__note">Подпись</span>'));
});

test('renderLesson: nothing in the data can inject markup', () => {
  const html = renderLesson({
    n: 1,
    title: '<script>x</script>',
    points: ['<img src=x>'],
    homework: { text: 'ок', due: '<b>завтра</b>' },
  }, { weeks: ['<i>Неделя</i>'] }, BASE);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<b>'));
  assert.ok(!html.includes('<i>'));
});

test('timecodeSeconds: hours, minutes and seconds of a recording → seconds', () => {
  assert.equal(timecodeSeconds('00:46:52'), 2812);
  assert.equal(timecodeSeconds('02:30:00'), 9000);
  assert.equal(timecodeSeconds('1:02:03'), 3723);
  assert.equal(timecodeSeconds('46:52'), 2812);
  assert.equal(timecodeSeconds('00:00'), 0);
  assert.equal(timecodeSeconds(' 00:01:05 '), 65);
});

test('timecodeSeconds: anything that is not a time of the recording → null', () => {
  for (const odd of ['', '46', '00:61:00', '00:10:75', '75:30', '1:2:3', 'полчаса', '00:46:52; x', null, undefined]) {
    assert.equal(timecodeSeconds(odd), null, String(odd));
  }
});

test('momentUrl: a YouTube link of either kind gets t in seconds, the rest of the link stays', () => {
  assert.equal(momentUrl('https://youtu.be/abc123', 2812), 'https://youtu.be/abc123?t=2812');
  assert.equal(momentUrl('https://youtu.be/abc123?si=Xy_1', 65), 'https://youtu.be/abc123?si=Xy_1&t=65');
  assert.equal(momentUrl('https://www.youtube.com/watch?v=abc123&list=PL1', 2812),
    'https://www.youtube.com/watch?v=abc123&list=PL1&t=2812');
  assert.equal(momentUrl('https://youtube.com/watch?v=abc123', 0), 'https://youtube.com/watch?v=abc123&t=0');
  assert.equal(momentUrl('https://m.youtube.com/watch?v=abc123#top', 10), 'https://m.youtube.com/watch?v=abc123&t=10#top');
});

test('momentUrl: a time already in the link gives way to the chapter\'s', () => {
  assert.equal(momentUrl('https://www.youtube.com/watch?v=abc123&t=90s', 2812), 'https://www.youtube.com/watch?v=abc123&t=2812');
});

test('momentUrl: not YouTube, not http(s) or no time — null', () => {
  assert.equal(momentUrl('https://vimeo.com/123', 60), null);
  assert.equal(momentUrl('https://notyoutube.com/watch?v=abc', 60), null);
  assert.equal(momentUrl('https://youtube.com.example.org/watch?v=abc', 60), null);
  assert.equal(momentUrl('javascript:alert(1)//youtu.be/x', 60), null);
  assert.equal(momentUrl('https://youtu.be/abc', null), null);
  assert.equal(momentUrl(undefined, 60), null);
});

test('chapterCount: the word agrees with the number — 1 глава, 2 главы, 5 глав', () => {
  const said = [1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 28, 101, 111].map(chapterCount);
  assert.deepEqual(said, ['1 глава', '2 главы', '4 главы', '5 глав', '11 глав', '12 глав', '14 глав',
    '21 глава', '22 главы', '25 глав', '28 глав', '101 глава', '111 глав']);
});

const withChapters = (extra = {}) => ({
  n: 3,
  title: 'Третий',
  materials: [
    { type: 'slides', title: 'Презентация', url: 'https://www.figma.com/deck/x' },
    { type: 'video', title: 'Запись', url: 'https://youtu.be/rec?si=s1' },
  ],
  chapters: [
    { t: '00:00:00', title: 'Начало' },
    { t: '00:46:52', title: 'Git <и> история' },
    { t: '1:02:52', title: 'Push и pull' },
  ],
  ...extra,
});

test('renderLesson: the way to the chapters stands on the tile of the recording, the tile still opens the recording', () => {
  const html = renderLesson(withChapters({ homework: { text: 'Сделай' } }), {}, BASE);
  const tile = html.slice(html.indexOf('<div class="mat mat--rec">'), html.indexOf('</section>'));
  assert.ok(tile.includes('<a class="mat__title mat__link" href="https://youtu.be/rec?si=s1" target="_blank" rel="noopener noreferrer">Запись</a>'));
  assert.ok(/<button class="text-btn mat__chapters" type="button" data-chapters-open aria-haspopup="dialog" aria-controls="chapters">Оглавление&nbsp;· 3 главы<\/button>/.test(tile));
  assert.equal((html.match(/data-chapters-open/g) || []).length, 1);
  // A button inside a link is not valid: no link of the lesson holds one
  for (const [link] of html.matchAll(/<a\b[\s\S]*?<\/a>/g)) assert.ok(!link.includes('<button'));
  // The other tiles are links as a whole
  assert.ok(html.includes('<a class="mat" href="https://www.figma.com/deck/x"'));
  // The chapters themselves are in the dialog, not on the page
  assert.ok(!html.includes('chapters__row'));
});

test('css: the link of the recording covers its tile, the way to the chapters lies above it', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'hub.css'), 'utf8');
  assert.ok(/\.mat--rec \{[^}]*position: relative/.test(css));
  assert.ok(/\.mat__link::after \{[^}]*position: absolute;[^}]*inset: 0/.test(css));
  assert.ok(/\.mat__chapters \{[^}]*position: relative;[^}]*z-index: 1/.test(css));
});

test('renderChapters: a title, how many there are, a way to close; a chapter leads to its moment of the recording', () => {
  const html = renderChapters(withChapters());
  assert.ok(html.includes('<h2 class="drawer__title" id="chapters-title" tabindex="-1" autofocus>Оглавление записи</h2>'));
  assert.ok(html.includes('3 главы. Нажми на&nbsp;тему'));
  assert.ok(html.includes('<button class="drawer__close" type="button" aria-label="Закрыть">'));
  assert.ok(html.includes('<a class="chapters__row" href="https://youtu.be/rec?si=s1&amp;t=2812" target="_blank" rel="noopener noreferrer">'));
  assert.ok(html.includes('href="https://youtu.be/rec?si=s1&amp;t=0"'));
  assert.ok(html.includes('href="https://youtu.be/rec?si=s1&amp;t=3772"'));
  assert.ok(html.includes('<span class="chapters__t">00:46:52</span><span class="chapters__title">Git &lt;и&gt; история</span>'));
});

test('chapters: no recording, or one that is not on YouTube — the rows are plain text and nothing invites to press them', () => {
  const vimeo = withChapters({ materials: [{ type: 'video', title: 'Запись', url: 'https://vimeo.com/1' }] });
  const none = withChapters({ materials: [{ type: 'text', title: 'Расшифровка', file: 'lesson-3-transcript.md' }] });
  for (const lesson of [vimeo, none]) {
    const html = renderChapters(lesson);
    assert.equal((html.match(/<span class="chapters__row">/g) || []).length, 3);
    assert.ok(!html.includes('<a class="chapters__row"'));
    assert.ok(html.includes('3 главы') && !html.includes('Нажми'));
  }
  // Without a tile of a recording the way to them stands under the tiles
  assert.ok(renderLesson(vimeo, {}, BASE).includes('class="mat mat--rec"'));
  const bare = renderLesson(none, {}, BASE);
  assert.ok(!bare.includes('mat--rec'));
  assert.ok(/<\/div>\s*<p class="mats__more"><button class="text-btn mat__chapters"/.test(bare));
});

test('chapters: the first video with a link is the recording they point into and the tile they stand on', () => {
  const lesson = withChapters({
    materials: [
      { type: 'video', title: 'Файлом', file: 'lesson-3-recap.mp4' },
      { type: 'video', title: 'Запись', url: 'https://www.youtube.com/watch?v=first' },
      { type: 'video', title: 'Ещё одна', url: 'https://youtu.be/second' },
    ],
  });
  const html = renderChapters(lesson);
  assert.ok(html.includes('href="https://www.youtube.com/watch?v=first&amp;t=2812"'));
  assert.ok(!html.includes('second'));
  const page = renderLesson(lesson, {}, BASE);
  assert.equal((page.match(/mat--rec/g) || []).length, 1);
  assert.ok(page.includes('<a class="mat__title mat__link" href="https://www.youtube.com/watch?v=first"'));
});

test('chapters: none — no way to them and no dialog; a chapter without a time or a title is left out', () => {
  for (const chapters of [undefined, [], 'нет']) {
    assert.ok(!renderLesson(withChapters({ chapters }), {}, BASE).includes('chapters'));
    assert.equal(renderChapters(withChapters({ chapters })), '');
  }
  const lesson = withChapters({
    chapters: [{ t: '00:10:00', title: 'Есть' }, { t: 'потом', title: 'Без времени' }, { t: '00:20:00', title: ' ' }, null],
  });
  assert.ok(renderLesson(lesson, {}, BASE).includes('· 1 глава<'));
  const html = renderChapters(lesson);
  assert.equal((html.match(/class="chapters__row"/g) || []).length, 1);
  assert.ok(!html.includes('Без времени'));
});

test('renderLesson: chapters with no tiles still get the materials block', () => {
  const html = renderLesson(withChapters({ materials: [] }), {}, BASE);
  assert.ok(html.includes('block__title">Материалы'));
  assert.ok(!html.includes('class="mats"'));
  assert.ok(html.includes('data-chapters-open'));
});

const race = {
  startDate: '2026-12-01',
  endDate: '2026-12-25',
  students: [
    { id: 'ann', name: 'Аня · ann_nick', avatar: 'Avatar Female 1.webp' },
    { id: 'bob', name: 'Боб', avatar: '../../etc/passwd' },
    { id: 'dan', name: '<b>Дан</b>', avatar: 'Avatar Male 1.webp', dropped: true },
  ],
  weeks: [
    { week: 1, sections: [{ tasks: [{ id: 'a', points: 20 }] }] },
    { week: 2, sections: [{ tasks: [{ id: 'b', points: 20 }] }] },
  ],
  checkins: { ann: ['a', 'b'], dan: ['a'] },
};

test('renderRace: lanes from the leader down, markers carry what the hunter reads', () => {
  const html = renderRace(race, new Date('2026-12-20T12:00:00'));
  assert.equal((html.match(/class="race__lane"/g) || []).length, 3);
  assert.ok(html.indexOf('Аня') < html.indexOf('Боб'));
  assert.ok(html.includes('data-state="victory" data-progress="100.00" style="--pos: 100.00%; --i: 0"'));
  assert.ok(html.includes('state-bitten'));
  assert.ok(html.includes('<span class="race__nick">ann_nick</span>'));
  assert.ok(html.includes('<span class="race__pts">50/50</span>'));
  assert.ok(html.includes('class="dragon-rig"') && html.includes('class="head-aim"') && html.includes('class="eye"'));
  assert.ok(html.includes('--weeks: 2'));
});

test('renderRace: only the leader wears the crown and hangs the name to the left near the finish', () => {
  const html = renderRace(race, new Date('2026-12-20T12:00:00'));
  assert.equal((html.match(/race__crown/g) || []).length, 1);
  assert.ok(/state-victory is-leader is-flipped/.test(html));
});

test('renderRace: an odd avatar name gives a letter, a dropped student has no name on the track', () => {
  const html = renderRace(race, new Date('2026-12-20T12:00:00'));
  assert.ok(html.includes('src="./assets/avatars/Avatar%20Female%201.webp"'));
  assert.ok(!html.includes('passwd'));
  assert.ok(/<span class="avatar">Б<\/span>/.test(html));
  assert.ok(!html.includes('<b>'));
  assert.ok(html.includes('&lt;b&gt;Дан&lt;/b&gt;, выбыл'));
});

test('renderRunner: the points and the maximum go into the lane as numbers, never as markup', () => {
  const row = { student: { name: 'Аня' }, points: '<img src=x onerror=alert(1)>', position: 10, state: 'fresh', leader: false };
  const html = renderRunner(row, 0, '<b>50</b>');
  assert.ok(!html.includes('<img') && !html.includes('<b>') && !html.includes('onerror'));
  assert.ok(renderRunner({ ...row, points: '12' }, 0, '50').includes('<span class="race__pts">12/50</span>'));
});

test('renderRace: the dragon stands at the start before the cohort begins', () => {
  assert.ok(renderRace(race, new Date('2026-11-20T12:00:00')).includes('--dragon: 0.00%'));
});

test('renderRace: near the finish the dragon tag hangs left of its line', () => {
  const early = renderRace(race, new Date('2026-12-10T12:00:00'));
  assert.ok(early.includes('<div class="race__front">'));
  for (const day of ['2026-12-22', '2026-12-25', '2027-01-10']) {
    assert.ok(renderRace(race, new Date(`${day}T12:00:00`)).includes('<div class="race__front is-near">'), day);
  }
});

test('renderRace: the tags are for the eye, the rig tells how far the dragon has run', () => {
  const html = renderRace(race, new Date('2026-12-22T12:00:00'));
  assert.equal((html.match(/<span class="race__tag" aria-hidden="true">/g) || []).length, 2);
  assert.ok(html.includes('class="dragon-rig" role="img" aria-label="Дракон прошёл 62 % трека"'));
  assert.ok(renderRace(race, new Date('2026-11-20T12:00:00')).includes('aria-label="Дракон прошёл 0 % трека"'));
});

test('renderRace: after the last day the track is over and says what it shows', () => {
  const running = renderRace(race, new Date('2026-12-25T12:00:00'));
  assert.ok(running.includes('<div class="race__track" '));
  assert.ok(!running.includes('Поток завершён'));
  const over = renderRace(race, new Date('2027-01-10T12:00:00'));
  assert.ok(over.includes('<div class="race__track is-over" '));
  const track = over.indexOf('class="race__track');
  const note = over.indexOf('<p class="race__over">Поток завершён — на&nbsp;треке итог на&nbsp;25 декабря</p>');
  assert.ok(track > 0 && note > track);
});

test('renderRace: no legend under the track; the prize is told under the block title, not on the track', () => {
  const html = renderRace(race, new Date('2026-12-20T12:00:00'));
  assert.ok(!html.includes('race__legend'));
  assert.ok(!html.includes('race__prize'));
});

test('otherCohort: only two names that differ make the race someone else\'s', () => {
  assert.equal(otherCohort('Поток #9', 'Поток #10'), true);
  assert.equal(otherCohort('Поток #9', 'Поток #9'), false);
  assert.equal(otherCohort(' Поток #9 ', 'Поток #9'), false);
  assert.equal(otherCohort('', 'Поток #10'), false);
  assert.equal(otherCohort(undefined, 'Поток #10'), false);
  assert.equal(otherCohort('Поток #9', undefined), false);
});

// Race data as the admin writes it: a call, then the homework after it; one call may have two such sections
const scored = {
  weeks: [
    { week: 1, sections: [
      { type: 'call', id: 'call-1', tasks: [{ id: 'call-1-present', title: 'Присутствие', points: 1 }] },
      { type: 'homework', after: 'call-1', tasks: [
        { id: 'acc', title: 'Аккаунт создан', points: 1 },
        { id: 'idea', title: '★ Идея сформулирована', points: '2' },
      ] },
      { type: 'homework', after: 'call-2', tasks: [{ id: 'md', title: 'Файл инструкций', points: 2, optional: true }] },
    ] },
    { week: 2, sections: [
      { type: 'homework', after: 'call-1', tasks: [{ id: 'late', title: 'Ещё одно', points: 'много' }, { title: 'Без id', points: 1 }] },
      { type: 'homework', title: 'Без созвона', tasks: [{ id: 'free', title: 'Лимиты', points: 4 }] },
      { type: 'homework', after: 'call-11', tasks: [{ id: 'eleven', title: 'Одиннадцатый', points: 1 }] },
    ] },
  ],
};

test('lessonTasks: the homework sections after call N, in order, across weeks and sections', () => {
  assert.deepEqual(lessonTasks(scored, 1), [
    { id: 'acc', title: 'Аккаунт создан', points: 1, optional: false },
    { id: 'idea', title: '★ Идея сформулирована', points: 2, optional: false },
    { id: 'late', title: 'Ещё одно', points: 0, optional: false },
  ]);
  assert.deepEqual(lessonTasks(scored, '2'), [{ id: 'md', title: 'Файл инструкций', points: 2, optional: true }]);
  assert.deepEqual(lessonTasks(scored, 11).map(task => task.id), ['eleven']);
});

test('lessonTasks: the call itself, a section after no call, another lesson — none of them count', () => {
  const ids = lessonTasks(scored, 1).map(task => task.id);
  assert.ok(!ids.includes('call-1-present'));
  assert.ok(!ids.includes('free'));
  assert.ok(!ids.includes('eleven'));
  assert.deepEqual(lessonTasks(scored, 3), []);
});

test('lessonTasks: no data or odd data — no tasks, nothing thrown', () => {
  assert.deepEqual(lessonTasks(null, 1), []);
  assert.deepEqual(lessonTasks({}, 1), []);
  assert.deepEqual(lessonTasks({ weeks: 'нет' }, 1), []);
  assert.deepEqual(lessonTasks({ weeks: [null, { sections: [null, { type: 'homework', after: 'call-1', tasks: [null] }] }] }, 1), []);
});

test('renderTasks: a heading, a row per task with its id and points, a bonus mark on the optional ones', () => {
  const html = renderTasks(lessonTasks(scored, 1).concat(lessonTasks(scored, 2)));
  assert.ok(html.includes('<h4 class="block__title" tabindex="-1">В зачёт прогресса</h4>'));
  assert.equal((html.match(/<li class="task" data-task="/g) || []).length, 4);
  assert.equal((html.match(/<span class="task__mark" aria-hidden="true"><\/span>/g) || []).length, 4);
  assert.ok(/data-task="idea">[\s\S]*★ Идея сформулирована[\s\S]*<span class="task__pts">\+2<\/span>/.test(html));
  assert.equal((html.match(/>бонус</g) || []).length, 1);
  assert.ok(/data-task="md">[\s\S]*>бонус</.test(html));
  assert.ok(html.includes('<p class="tasks__note">Засчитывает Илья после проверки сдачи</p>'));
  // without a chooser the block asks nothing
  assert.ok(!html.includes('data-me'));
});

test('renderTasks: no tasks — no block at all', () => {
  assert.equal(renderTasks([]), '');
});

test('renderTasks: nothing from the race data can inject markup', () => {
  const html = renderTasks([{ id: '"><img src=x onerror=alert(1)>', title: '<b>Задание</b>', points: '<i>5</i>', optional: false }]);
  assert.ok(!html.includes('<img') && !html.includes('<b>') && !html.includes('<i>'));
  assert.ok(html.includes('&lt;b&gt;Задание&lt;/b&gt;'));
});

test('renderTasks: with the student\'s marks every row says marked or not, in a sign and in words', () => {
  const html = renderTasks(lessonTasks(scored, 1).concat(lessonTasks(scored, 2)), new Set(['idea', 'md']));
  assert.ok(!html.includes('<span class="task__mark" aria-hidden="true"></span>'));
  assert.equal((html.match(/<span class="task__mark is-done">/g) || []).length, 2);
  assert.equal((html.match(/<span class="task__mark is-todo">/g) || []).length, 2);
  assert.ok(/data-task="idea">\s*<span class="task__mark is-done"><svg[^>]*aria-hidden="true"[\s\S]*?<\/svg><span class="sr-only">Засчитано: <\/span><\/span>/.test(html));
  assert.ok(/data-task="acc">\s*<span class="task__mark is-todo"><svg[\s\S]*?<\/svg><span class="sr-only">Ещё не засчитано: <\/span><\/span>/.test(html));
  // the sign differs, not only its colour
  const sign = cls => /<span class="task__mark (?:is-done|is-todo)"><svg[^>]*>([\s\S]*?)<\/svg>/.exec(html.slice(html.indexOf(cls)))[1];
  assert.notEqual(sign('is-done'), sign('is-todo'));
});

test('renderTasks: the tally above the list counts the required tasks only', () => {
  const html = renderTasks(lessonTasks(scored, 1).concat(lessonTasks(scored, 2)), ['idea', 'md']);
  assert.ok(/<div class="block__head">\s*<h4 class="block__title" tabindex="-1">В зачёт прогресса<\/h4>\s*<span class="pill">Засчитано 1 из 3<\/span>\s*<\/div>/.test(html));
  assert.ok(html.indexOf('Засчитано 1 из 3') < html.indexOf('class="tasks__list"'));
  assert.ok(renderTasks(lessonTasks(scored, 1), []).includes('<span class="pill">Засчитано 0 из 3</span>'));
});

test('renderTasks: only bonus tasks — marks, but no tally; no marks given — the block as before', () => {
  const bonus = renderTasks(lessonTasks(scored, 2), []);
  assert.ok(bonus.includes('task__mark is-todo'));
  assert.ok(!bonus.includes('class="pill"') && !bonus.includes('block__head'));
  for (const none of [undefined, null]) {
    const html = renderTasks(lessonTasks(scored, 1), none);
    assert.equal(html, renderTasks(lessonTasks(scored, 1)));
    assert.ok(!html.includes('block__head') && !html.includes('is-done') && !html.includes('is-todo'));
  }
});

// A cohort as the hub sees it: the race data and the lessons with the days of their calls
const own = {
  students: [
    { id: 'ann', name: 'Аня · ann_nick', avatar: 'Avatar Female 1.webp' },
    { id: 'bob', name: 'Боб' },
    { id: 'gone', name: 'Гена', dropped: true },
  ],
  weeks: [
    { week: 1, sections: [
      { type: 'call', id: 'call-1', tasks: [{ id: 'call-1-present', title: 'Присутствие', points: 1 }] },
      { type: 'homework', after: 'call-1', tasks: [
        { id: 'acc', title: 'Аккаунт создан', points: 1 },
        { id: 'idea', title: '★ Идея', points: 2 },
        { id: 'plus', title: 'Бонусное', points: 2, optional: true },
      ] },
      { type: 'homework', after: 'call-2', tasks: [{ id: 'md', title: 'Файл инструкций', points: 2 }] },
    ] },
    { week: 2, sections: [
      { type: 'homework', after: 'call-3', tasks: [{ id: 'git', title: 'Репозиторий', points: 1 }] },
      { type: 'homework', title: 'Без созвона', tasks: [{ id: 'free', title: 'Лимиты', points: 4 }] },
      { type: 'homework', after: 'call-4', tasks: [{ id: 'hook', title: 'Хук', points: 2 }] },
    ] },
  ],
  checkins: { ann: ['acc', 'md'], bob: ['acc', 'idea', 'md', 'git'] },
};
// Lessons 1–3 are open on the hub, lesson 4 is still under a lock
const called = [
  { n: 3, date: '2026-12-08', homework: { text: 'Git' } },
  { n: 1, date: '2026-12-01', materials: [{ type: 'video', title: 'Запись', url: 'https://youtu.be/x' }] },
  { n: 2, date: '2026-12-04', homework: { text: 'Инструкции' } },
  { n: 4, date: '2026-12-11' },
];
const opened = called.map(lesson => (lesson.n === 4 ? { ...lesson, homework: { text: 'Хук' } } : lesson));

test('missingTasks: required tasks without a mark, by lesson, for the lessons whose day has come', () => {
  assert.deepEqual(missingTasks(own, 'ann', called, '2026-12-10'), [
    { n: 1, tasks: [{ id: 'idea', title: '★ Идея', points: 2, optional: false }] },
    { n: 3, tasks: [{ id: 'git', title: 'Репозиторий', points: 1, optional: false }] },
  ]);
});

test('missingTasks: only a lesson open on the hub, and not before its day — a locked one waits, even on its day', () => {
  assert.deepEqual(missingTasks(own, 'ann', called, '2026-12-07').map(group => group.n), [1]);
  assert.deepEqual(missingTasks(own, 'ann', called, '2026-12-08').map(group => group.n), [1, 3]);
  assert.deepEqual(missingTasks(own, 'ann', called, '2026-12-11').map(group => group.n), [1, 3]);
  assert.deepEqual(missingTasks(own, 'ann', called, '2026-12-15').map(group => group.n), [1, 3]);
  // homework posted ahead of the call is not asked for before the call's day
  assert.deepEqual(missingTasks(own, 'ann', opened, '2026-12-10').map(group => group.n), [1, 3]);
  assert.deepEqual(missingTasks(own, 'ann', opened, '2026-12-11').map(group => group.n), [1, 3, 4]);
});

test('missingTasks: bonus tasks, the call itself and tasks after no call are never asked for', () => {
  const ids = missingTasks(own, 'nobody', opened, '2026-12-31').flatMap(group => group.tasks.map(task => task.id));
  assert.deepEqual(ids, ['acc', 'idea', 'md', 'git', 'hook']);
});

test('missingTasks: everything marked — nothing left; odd input — nothing, never a throw', () => {
  assert.deepEqual(missingTasks(own, 'bob', called, '2026-12-10'), []);
  assert.deepEqual(missingTasks(null, 'ann', called, '2026-12-10'), []);
  assert.deepEqual(missingTasks(own, 'ann', null, '2026-12-10'), []);
  assert.deepEqual(missingTasks(own, 'ann', called, undefined), []);
  assert.deepEqual(missingTasks({ ...own, checkins: { ann: 'acc' } }, 'ann', [called[1]], '2026-12-10')
    .flatMap(group => group.tasks.map(task => task.id)), ['acc', 'idea']);
  assert.deepEqual(missingTasks(own, 'ann', [{ n: 3, date: 'скоро' }, { n: 1 }, null], '2026-12-31'), []);
});

test('pointsOutOf: "Баллов:" is a label before the numbers, the same for any maximum', () => {
  const label = '<span class="me-card__unit">Баллов:</span> ';
  assert.equal(pointsOutOf(19, 61), `${label}19 из&nbsp;61`);
  assert.equal(pointsOutOf(10, 50), `${label}10 из&nbsp;50`);
  assert.equal(pointsOutOf(0, 1), `${label}0 из&nbsp;1`);
  // Never a word that agrees with the number, and never a word "очки"
  for (const max of [1, 4, 11, 21, 50, 61, 111, 121]) assert.ok(!/очк|балла\b/.test(pointsOutOf(5, max)), String(max));
  assert.equal(pointsOutOf('<b>', '<i>62</i>'), `${label}0 из&nbsp;0`);
});

test('meMemory: each hub keeps its own choice under hub-me:<key>, and forgets it', () => {
  const store = new Map();
  const storage = {
    getItem: name => (store.has(name) ? store.get(name) : null),
    setItem: (name, value) => (value ? store.set(name, value) : store.delete(name)),
  };
  const ours = meMemory(storage, KEY);
  const theirs = meMemory(storage, OTHER);
  assert.equal(ours.get(), null);
  ours.set('ann');
  theirs.set('bob');
  assert.equal(store.get(`hub-me:${KEY}`), 'ann');
  assert.equal(ours.get(), 'ann');
  assert.equal(theirs.get(), 'bob');
  ours.set(null);
  assert.equal(ours.get(), null);
  assert.ok(!store.has(`hub-me:${KEY}`));
  assert.equal(theirs.get(), 'bob');
});

test('findMe: a running student by id; a dropped, unknown or empty one is nobody', () => {
  assert.equal(findMe(own, 'ann').name, 'Аня · ann_nick');
  assert.equal(findMe(own, 'gone'), null);
  assert.equal(findMe(own, 'nobody'), null);
  assert.equal(findMe(own, null), null);
  assert.equal(findMe(own, ''), null);
  assert.equal(findMe(null, 'ann'), null);
});

test('choosable: everyone still running, by name; a dropped student is not offered', () => {
  assert.deepEqual(choosable(own).map(s => s.id), own.students.filter(s => !s.dropped).map(s => s.id)
    .sort((a, b) => findMe(own, a).name.localeCompare(findMe(own, b).name, 'ru')));
  assert.ok(!choosable(own).some(s => s.id === 'gone'));
  assert.deepEqual(choosable(null), []);
});

test('renderChooser: nobody chosen — the question; asked — the names; chosen — a way back', () => {
  const people = choosable(own);
  const ask = renderChooser(false, { people });
  assert.ok(ask.includes('data-me-ask'));
  assert.ok(ask.includes('Что из&nbsp;этого у&nbsp;меня засчитано?'));
  const open = renderChooser(false, { people, picking: true });
  assert.ok(open.includes('Кто ты? Выбери себя — это устройство запомнит'));
  assert.equal((open.match(/data-me="/g) || []).length, people.length);
  assert.ok(open.includes('data-me="ann"') && open.includes('<span class="who__nick">ann_nick</span>'));
  assert.ok(open.includes('data-me-cancel'));
  assert.ok(!open.includes('data-me-ask'));
  const chosen = renderChooser(true, { people });
  assert.ok(chosen.includes('data-me-reset') && chosen.includes('Это не&nbsp;я'));
  assert.ok(!chosen.includes('me-chip'));
  // nobody to choose — nothing to ask
  assert.equal(renderChooser(false, { people: [] }), '');
});

test('renderChooser: chosen — says whose marks these are: the face, the name and the nick, then the way back', () => {
  const html = renderChooser(own.students[0], { people: choosable(own) });
  assert.ok(html.includes('<span class="tasks__for">Отметки показаны для:</span>'));
  assert.ok(html.includes('<span class="me-chip__name">Аня <span class="who__nick">ann_nick</span></span>'));
  assert.ok(html.includes('<img src="./assets/avatars/Avatar%20Female%201.webp" alt="" loading="lazy">'));
  assert.ok(html.indexOf('me-chip') < html.indexOf('data-me-reset'));
  assert.ok(!html.includes('data-me-ask') && !html.includes('data-me="'));
  // No nick, no avatar file: the first letter stands for the face
  const bob = renderChooser(own.students[1], { people: choosable(own) });
  assert.ok(bob.includes('<span class="me-chip__name">Боб</span>') && bob.includes('aria-hidden="true">Б</span>'));
});

test('renderChooser: nothing from the data can inject markup', () => {
  const html = renderChooser(false, { people: [{ id: '"><img src=x>', name: '<b>Дан</b> · <i>nick</i>', avatar: 'x.png" onerror="1' }], picking: true });
  assert.ok(!/<(?:b|i)\b/.test(html) && !html.includes('<img src=x>') && !html.includes('onerror'));
  const chosen = renderChooser({ id: 'x', name: '<b>Дан</b> · <i>nick</i>', avatar: 'x.png" onerror="1' });
  assert.ok(chosen.includes('me-chip') && !/<(?:b|i)\b/.test(chosen) && !chosen.includes('onerror'));
});

test('renderTasks: the chooser sits under the list, the note about who counts stays last', () => {
  const tasks = lessonTasks(scored, 1);
  const asked = renderTasks(tasks, null, { people: choosable(own) });
  assert.ok(asked.indexOf('class="tasks__list"') < asked.indexOf('data-me-ask'));
  assert.ok(asked.indexOf('data-me-ask') < asked.indexOf('tasks__note'));
  const mine = renderTasks(tasks, ['idea'], { people: choosable(own) });
  assert.ok(mine.includes('data-me-reset') && !mine.includes('data-me-ask'));
  // Told who it is, the block names them above the way back
  const named = renderTasks(tasks, ['idea'], { people: choosable(own), me: own.students[0] });
  assert.ok(named.indexOf('me-chip') > named.indexOf('class="tasks__list"'));
  assert.ok(named.includes('Аня <span class="who__nick">ann_nick</span>'));
  // No marks given — nobody named, whoever is passed
  assert.ok(!renderTasks(tasks, null, { people: choosable(own), me: own.students[0] }).includes('me-chip'));
});

test('renderRace: every lane names its student for the choice of oneself, the look stays', () => {
  const html = renderRace(race, new Date('2026-12-20T12:00:00'));
  assert.ok(html.includes('<li class="race__lane" data-student="ann">'));
  assert.ok(html.includes('<li class="race__lane" data-student="dan">'));
  assert.ok(renderRunner({ student: { id: '"><x', name: 'Аня' }, points: 10, position: 10, state: 'fresh', leader: false }, 0, 50)
    .includes('data-student="&quot;&gt;&lt;x"'));
});

const card = (over = {}) => renderMeCard({
  student: own.students[0], points: 19, max: 61, state: 'fresh', over: false,
  missing: missingTasks(own, 'ann', called, '2026-12-10'), ...over,
});

test('renderMeCard: the points, worded by the number, and who the card is for — the nick as on the track', () => {
  const html = card();
  assert.ok(html.includes('<p class="me-card__points"><span class="me-card__unit">Баллов:</span> 19 из&nbsp;61</p>'));
  assert.ok(html.includes('<p class="eyebrow">Аня <span class="me-card__nick">ann_nick</span></p>'));
  assert.ok(card({ student: own.students[1] }).includes('<p class="eyebrow">Боб</p>'));
});

test('renderMeCard: a line for each state of the chase', () => {
  assert.ok(card({ state: 'fresh' }).includes('Ты впереди дракона'));
  assert.ok(card({ state: 'stressed' }).includes('Дракон близко — пара заданий вернёт отрыв'));
  assert.ok(card({ state: 'bitten' }).includes('Дракон догнал. Его можно обогнать: начни с заданий ниже'));
  assert.ok(card({ state: 'victory' }).includes('Ты на финише'));
  assert.ok(/class="me-card__state state-bitten"/.test(card({ state: 'bitten' })));
});

test('renderMeCard: nothing left to mark — the chase line promises no tasks below', () => {
  const stressed = card({ state: 'stressed', missing: [] });
  const bitten = card({ state: 'bitten', missing: [] });
  assert.ok(stressed.includes('Дракон близко, но всё сданное уже засчитано — отрыв вернут следующие задания'));
  assert.ok(bitten.includes('Дракон догнал, но всё сданное уже засчитано — обогнать его помогут следующие задания'));
  for (const html of [stressed, bitten]) assert.ok(!html.includes('ниже'));
  assert.ok(card({ state: 'fresh', missing: [] }).includes('Ты впереди дракона'));
  assert.ok(!/дракон/i.test(card({ state: 'bitten', missing: [], over: true })));
});

test('renderMeCard: once the cohort is over there is no word about the dragon, the finish stays', () => {
  for (const state of ['fresh', 'stressed', 'bitten']) {
    const html = card({ state, over: true });
    assert.ok(!/дракон/i.test(html), state);
    assert.ok(!html.includes('me-card__state'), state);
  }
  assert.ok(card({ state: 'victory', over: true }).includes('Ты на финише'));
});

test('renderMeCard: what is not marked yet, by lesson; the lesson is a link to its tab', () => {
  const html = card();
  assert.ok(html.includes('Тебе осталось сдать'));
  assert.ok(html.includes('data-me-reset'));
  assert.ok(html.includes('<a class="text-btn" href="#lesson-1" data-goto="1">Урок 1</a>'));
  assert.ok(html.includes('<a class="text-btn" href="#lesson-3" data-goto="3">Урок 3</a>'));
  assert.ok(!html.includes('Урок 2'));
  assert.ok(html.indexOf('Урок 1') < html.indexOf('★ Идея') && html.indexOf('★ Идея') < html.indexOf('Урок 3'));
  assert.ok(/★ Идея<\/span>[\s\S]*?<span class="task__pts">\+2<\/span>/.test(html));
  assert.ok(!html.includes('Всё сданное засчитано'));
});

test('renderMeCard: nothing left — says so; the quiet line about the marks is always there', () => {
  const html = card({ missing: [] });
  assert.ok(html.includes('Всё сданное засчитано'));
  assert.ok(!html.includes('data-goto'));
  for (const one of [html, card()]) {
    assert.ok(one.includes('Галочки ставит Илья после проверки сдачи — если сдал недавно, они появятся позже'));
  }
});

test('renderMeCard: nothing from the data can inject markup', () => {
  const html = card({
    student: { id: 'x', name: '<b>Аня</b>' },
    points: '<i>1</i>',
    max: '<i>2</i>',
    state: '<script>',
    missing: [{ n: '<b>1</b>', tasks: [{ id: 'x', title: '<img src=x onerror=alert(1)>', points: '<u>2</u>' }] }],
  });
  assert.ok(!/<(?:b|i|u|img|script)\b/.test(html));
});

// The checkin table counts the race day: the standings put the leader first
const DAY = new Date('2026-12-10T12:00:00');
const checks = (over = {}) => renderChecks(own, { today: '2026-12-10', lessons: called, now: DAY, ...over });
// A student's column: the n-th cell (from 0) of every task row
const column = (html, n) => [...html.matchAll(/<tr class="checks__row">([\s\S]*?)<\/tr>/g)]
  .map(match => [...match[1].matchAll(/<td class="checks__cell([^"]*)"/g)][n][1]);

test('sectionLesson: a call by its id, homework by the call it follows, anything else — none', () => {
  assert.equal(sectionLesson({ type: 'call', id: 'call-3' }), 3);
  assert.equal(sectionLesson({ type: 'homework', after: 'call-7' }), 7);
  assert.equal(sectionLesson({ type: 'call', id: 'consultation' }), null);
  assert.equal(sectionLesson({ type: 'homework' }), null);
  assert.equal(sectionLesson(null), null);
});

test('renderChecks: a column per runner — the leader first, the dropped left out — with the points', () => {
  const html = checks();
  const heads = [...html.matchAll(/<th scope="col" class="checks__person[^"]*" title="([^"]*)">/g)].map(match => match[1]);
  assert.deepEqual(heads, ['Боб', 'Аня · ann_nick']);
  assert.ok(html.includes('<span class="checks__name">Аня</span>\n                <span class="checks__nick">ann_nick</span>'));
  const max = Race.maxPoints(own);
  assert.ok(html.includes(`<span class="sr-only">Баллов: </span>${Race.studentPoints(own, 'ann')}/${max}</span>`));
  assert.ok(!html.includes('Гена'));
});

test('renderChecks: every task with an id, by week and by section; a tick where it is marked', () => {
  const html = checks();
  const rows = [...html.matchAll(/<tr class="checks__row">/g)].length;
  assert.equal(rows, 8);
  // Боб is the first column: acc, idea, md, git — four ticks
  assert.deepEqual(column(html, 0).map(cls => cls.includes('is-done')), [false, true, true, false, true, true, false, false]);
  assert.equal((html.match(/<span class="sr-only">засчитано<\/span>/g) || []).length, 6);
  assert.ok(html.includes('<span class="checks__label">Неделя 1</span>'));
  assert.ok(html.includes('<span class="checks__label">Созвон #1</span>'));
  assert.ok(html.includes('<span class="checks__label">Домашка после созвона #2</span>'));
  assert.ok(html.includes('<span class="checks__label">Без созвона</span>'));
  assert.ok(/Бонусное<\/span>\s*<span class="checks__meta"><span class="kind-label">бонус<\/span><span class="task__pts">\+2<\/span>/.test(html));
});

test('renderChecks: titles, weeks and dates from the data; a call shows its date', () => {
  const titled = { ...own, weeks: [{ week: 1, title: 'НАСТРОЙКА', sections: [
    { type: 'call', id: 'call-1', title: 'СОЗВОН #1', date: '1 декабря', tasks: [{ id: 'p', title: 'Был', points: 1 }] },
  ] }] };
  const html = renderChecks(titled, { now: DAY });
  assert.ok(html.includes('<span class="checks__label">Неделя 1 · НАСТРОЙКА</span>'));
  assert.ok(html.includes('<span class="checks__label">СОЗВОН #1 · 1 декабря</span>'));
});

test('renderChecks: the chosen student goes first, lit, with "ты" instead of the nick', () => {
  const html = checks({ me: 'ann' });
  const heads = [...html.matchAll(/<th scope="col" class="checks__person([^"]*)" title="([^"]*)">/g)];
  assert.deepEqual(heads.map(match => [match[1], match[2]]), [[' is-me', 'Аня · ann_nick'], ['', 'Боб']]);
  assert.ok(html.includes('<span class="checks__nick"><span class="race__you">ты</span></span>'));
  assert.ok(column(html, 0).every(cls => cls.includes('is-me')));
  assert.ok(column(html, 1).every(cls => !cls.includes('is-me')));
  // Nobody chosen, a dropped one or an unknown id: nobody is lit
  for (const me of [null, 'gone', 'nobody']) assert.ok(!checks({ me }).includes('is-me'), String(me));
});

test('renderChecks: a lesson whose call has not come yet is dimmed and says so; a section of no lesson never', () => {
  const html = checks();
  const groups = [...html.matchAll(/<tbody class="checks__group([^"]*)">\s*<tr class="checks__section"><th[^>]*><span class="checks__label">([^<]*)/g)]
    .map(match => [match[2].trim(), match[1]]);
  assert.deepEqual(groups, [
    ['Созвон #1', ''], ['Домашка после созвона #1', ''], ['Домашка после созвона #2', ''],
    ['Домашка после созвона #3', ''], ['Без созвона', ''], ['Домашка после созвона #4', ' is-ahead'],
  ]);
  assert.equal((html.match(/checks__soon/g) || []).length, 1);
  // On the day of the call it is no longer ahead
  assert.ok(!checks({ today: '2026-12-11' }).includes('is-ahead'));
  // No day or no dates: nothing is dimmed
  assert.ok(!checks({ today: '' }).includes('is-ahead'));
  assert.ok(!checks({ lessons: null }).includes('is-ahead'));
});

test('renderChecks: nobody running or no data — nothing; odd tasks are skipped, never a throw', () => {
  assert.equal(renderChecks({ ...own, students: [own.students[2]] }, { now: DAY }), '');
  assert.equal(renderChecks(null, { now: DAY }), '');
  // The race reads the same data: what it survives, the table survives too
  const odd = { ...own, weeks: [{ week: 1, sections: [{ type: 'call' }, { type: 'homework', tasks: [{ title: 'без id' }, { id: '' }] }] }, {}] };
  assert.equal(renderChecks(odd, { now: DAY }).includes('checks__row'), false);
});

test('renderChecks: nothing from the data can inject markup', () => {
  const evil = {
    students: [{ id: '<x>', name: '<b>Аня</b> · <i>nick</i>', avatar: '"><img src=x>' }],
    weeks: [{ week: '<b>1</b>', title: '<i>w</i>', sections: [
      { type: 'call', id: 'call-1', title: '<b>t</b>', date: '<i>d</i>', tasks: [{ id: '<x>', title: '<img src=x onerror=alert(1)>', points: '<u>2</u>' }] },
    ] }],
    checkins: { '<x>': ['<x>'] },
  };
  const html = renderChecks(evil, { me: '<x>', now: DAY });
  assert.ok(html.includes('checks__row'));
  assert.ok(!/<(?:b|i|u)\b|<img src=x/.test(html));
});

test('renderProgress: a bubble that opens the drawer; in the drawer the prize, the race, the checkins, a way to close', () => {
  const html = renderProgress();
  assert.ok(/<button class="fab" type="button" id="progress-fab" data-progress-open aria-haspopup="dialog" aria-controls="progress">/.test(html));
  assert.ok(html.includes('Прогресс<span class="fab__more"> потока</span>'));
  assert.ok(html.includes('<dialog class="drawer" id="progress" aria-labelledby="progress-title">'));
  assert.ok(html.includes('id="progress-title" tabindex="-1" autofocus>Прогресс потока</h2>'));
  assert.ok(html.includes('<button class="drawer__close" type="button" aria-label="Закрыть">'));
  assert.ok(html.includes('забирает $100 на&nbsp;подписку'));
  // The race goes first, the checkin table after it
  assert.ok(html.indexOf('id="race"') < html.indexOf('id="checks"'));
  assert.ok(html.includes('<section class="checks" id="checks" aria-labelledby="checks-title" hidden></section>'));
  assert.ok(!html.includes('href="./"'));
});

test('index.html: "Прогресс" in the menu opens the drawer, it is no anchor to a section', () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(page.includes('<button class="nav__btn" type="button" data-progress-open aria-haspopup="dialog" aria-controls="progress">Прогресс</button>'));
  assert.ok(!page.includes('href="#progress"'));
});

test('renderDragon: every part of the rig has its layer file and its rule in the generated css', () => {
  const html = renderDragon();
  const parts = [...html.matchAll(/class="part ([\w-]+)"/g)].map(match => match[1]);
  assert.deepEqual(parts, ['tail', 'leg-far', 'leg-near', 'arm', 'body', 'wing', 'head', 'eyelid', 'flame']);
  const root = path.join(__dirname, '..');
  const css = fs.readFileSync(path.join(root, 'css', 'hub-dragon-rig.css'), 'utf8');
  for (const part of parts) {
    assert.ok(fs.existsSync(path.join(root, 'assets', 'hub', 'dragon', `${part}.webp`)), `no layer file: ${part}`);
    assert.ok(css.includes(`.part.${part} {`), `no rule: ${part}`);
  }
});

test('renderDragon: the eye, the eyelid and the flame ride on the head the hunter turns', () => {
  const head = /class="head-aim"><div class="head-idle">([\s\S]*?)<\/div><\/div>\s*<\/div>\s*$/.exec(renderDragon());
  assert.ok(head);
  for (const name of ['class="part head"', 'class="part eyelid"', 'class="eye"', 'class="part flame"']) {
    assert.ok(head[1].includes(name), name);
  }
});

test('renderUseful: nothing to show — no section at all', () => {
  assert.equal(renderUseful([], BASE), '');
  assert.equal(renderUseful([{ title: 'x', url: 'ftp://nope' }], BASE), '');
  assert.ok(renderUseful([{ title: 'Статья', url: 'https://habr.com/' }], BASE).includes('id="useful"'));
});

test('renderUseful: a card with a picture shows it as a cover, an odd file name is ignored', () => {
  const html = renderUseful([
    { kind: 'Статья · Хабр', title: 'С обложкой', url: 'https://habr.com/ru/articles/1/', image: 'article-1.webp' },
    { title: 'Без обложки', url: 'https://habr.com/ru/articles/2/' },
    { title: 'Чужой путь', url: 'https://habr.com/ru/articles/3/', image: '../hub.json' },
  ], BASE);
  assert.equal((html.match(/class="card card--pic"/g) || []).length, 1);
  assert.ok(html.includes(`<span class="card__pic"><img src="${BASE}files/article-1.webp"`));
  assert.ok(!html.includes('hub.json'));
});

const FONTS_URL = 'https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=Inter:wght@400;500;600&family=Montserrat:wght@700&display=swap';

test('loadFonts: the fonts\' stylesheet is added by the script, once, at the same address', () => {
  const added = [];
  const doc = { createElement: tag => ({ tag }), head: { append: element => added.push(element) } };
  loadFonts(doc);
  assert.deepEqual(added, [{ tag: 'link', rel: 'stylesheet', href: FONTS_URL }]);
});

test('index.html: nothing in the head waits for Google, the connections are still warmed up', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const links = html.match(/<link\b[^>]*>/g) || [];
  assert.ok(!links.some(link => /rel="stylesheet"/.test(link) && /fonts\.googleapis\.com/.test(link)));
  assert.ok(links.some(link => /rel="preconnect"/.test(link) && link.includes('https://fonts.googleapis.com/')));
  assert.ok(links.some(link => /rel="preconnect"/.test(link) && link.includes('https://fonts.gstatic.com/')));
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
});

test('index.html: the line while the materials load is a status a screen reader hears', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  assert.ok(html.includes('<p class="hub-wait" role="status">Открываю материалы…</p>'));
});

test('css: on a phone the buttons of the gate and of trouble are a finger tall', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'css', 'hub.css'), 'utf8');
  const phone = css.slice(css.indexOf('@media (max-width: 768px)'), css.indexOf('@media (max-width: 480px)'));
  assert.ok(/\.gate__card \.btn \{[^}]*min-height: 44px/.test(phone));
});

test('index.html: the content policy comes first in the head and allows only what the page uses', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(policy);
  assert.equal(policy[1], "default-src 'self'; script-src 'self'; "
    + "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
    + "img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'");
  assert.ok(policy.index < html.search(/<link\b|<script\b/), 'before anything it governs');
  assert.ok(html.includes('<meta name="referrer" content="same-origin">'));
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), 'no inline scripts');
});

test('hub.html: a link given out before the move lands on the root with its key and lesson', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'hub.html'), 'utf8');
  const script = /<script>([\s\S]+?)<\/script>/.exec(html);
  const go = (search, hash, state = null) => {
    let to = null;
    vm.runInNewContext(script[1], { history: { state }, location: { search, hash, replace: url => { to = url; } } });
    return to;
  };
  assert.equal(go(`?k=${KEY}`, '#lesson-3'), `./?k=${KEY}#lesson-3`);
  assert.equal(go('', ''), './');
  // a tab left open on the old address: the lesson it was on is no link, a newer one may open
  assert.equal(go('', '#lesson-2', { hubTab: 2 }), './');
  assert.equal(go('', '#lesson-3', { hubTab: 2 }), './#lesson-3');
  assert.ok(html.includes('<meta name="referrer" content="same-origin">'));
  assert.ok(html.includes('<meta name="robots" content="noindex, nofollow">'));
});

test('pages: every script, style and picture they name is in the project', () => {
  const root = path.join(__dirname, '..');
  for (const page of ['index.html', 'admin-x-y-z.html', 'hub.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    for (const [, file] of html.matchAll(/(?:href|src)="\.\/([^"?#]+)"/g)) {
      assert.ok(fs.existsSync(path.join(root, file)), `${page} → ${file}`);
    }
  }
});
