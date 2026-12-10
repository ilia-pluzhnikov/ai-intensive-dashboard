const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  lessonTasks, renderTasks,
  keyCandidates, formatDate, weekday, isOpen, pickLesson, nextLesson, copyText,
  materialHref, parseHomework, renderInline, homeworkText, renderTabs, renderLesson, renderDragon, renderRace,
  renderUseful, keyFromLink, findHub, renderGate, renderTrouble, otherCohort,
  parseCallTime, moscowNow, callHeading, localCallTime, lessonMemory, lockedNote, loadFonts, renderRunner,
  timecodeSeconds, momentUrl, chapterCount,
} = require('../js/hub.js');

const KEY = 'Abc123Abc123Abc123Abc1';
const BASE = `./live/hub/${KEY}/`;

const lessons = [
  { n: 1, week: 1, date: '2026-12-01', title: 'Первый', materials: [{ type: 'video', title: 'Запись', url: 'https://youtu.be/x' }] },
  { n: 2, week: 1, date: '2026-12-04', title: 'Второй', homework: { text: 'Сделай' } },
  { n: 3, week: 2, date: '2026-12-08', title: 'Третий' },
  { n: 4, week: 2, date: '2026-12-11', title: 'Четвёртый' },
];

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
  assert.deepEqual(found.denied, []);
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

test('renderGate: a dead link and no link at all read differently, both lead to the race', () => {
  const dead = renderGate('denied');
  const none = renderGate('none');
  assert.ok(dead.includes('Эта ссылка перестала работать'));
  assert.ok(none.includes('Открой её оттуда'));
  assert.ok(!none.includes('перестала'));
  for (const html of [dead, none]) {
    assert.ok(html.includes('class="gate__card"'));
    assert.ok(html.includes('Посмотреть гонку от&nbsp;дракона'));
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

test('lockedNote: before and on the day of the call — when it opens; after it — the recording is on its way', () => {
  assert.equal(lockedNote(lessons[3], '2026-12-09'), 'Урок 4 откроется после созвона 11 декабря');
  assert.equal(lockedNote(lessons[3], '2026-12-11'), 'Урок 4 откроется после созвона 11 декабря');
  assert.equal(lockedNote(lessons[3], '2026-12-12'), 'Урок 4 откроется, когда появится запись');
  assert.equal(lockedNote({ n: 5 }, '2026-12-12'), 'Урок 5 откроется после созвона');
});

const CALL = { start: 17 * 60, end: 19 * 60 };
const msk = (date, clock) => moscowNow(new Date(`${date}T${clock}:00+03:00`));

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

test('callHeading: the day of the call says today, then that it is on', () => {
  const lesson = lessons[3];
  assert.deepEqual(callHeading(lesson, msk('2026-12-09', '12:00'), CALL),
    { label: 'Следующий созвон', date: 'Пт, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '10:00'), CALL),
    { label: 'Сегодня созвон', date: 'Сегодня, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '17:00'), CALL),
    { label: 'Созвон идёт сейчас', date: 'Сегодня, 11 декабря' });
  assert.deepEqual(callHeading(lesson, msk('2026-12-11', '18:00'), null),
    { label: 'Сегодня созвон', date: 'Сегодня, 11 декабря' });
});

test('localCallTime: the call in the device\'s own clock, nothing for Moscow time', () => {
  assert.equal(localCallTime('2026-12-11', CALL, () => 7 * 60), '21:00–23:00');
  assert.equal(localCallTime('2026-12-11', CALL, () => 3 * 60), '');
  assert.equal(localCallTime('2026-12-11', CALL, () => 0), '14:00–16:00');
  assert.equal(localCallTime('2026-12-11', null, () => 7 * 60), '');
  assert.equal(localCallTime('нет', CALL, () => 7 * 60), '');
});

test('localCallTime: past local midnight the line names the local day', () => {
  assert.equal(localCallTime('2026-12-11', CALL, () => 10 * 60), '00:00–02:00, 12 декабря');
  assert.equal(localCallTime('2026-12-11', { start: 22 * 60, end: 23 * 60 + 30 }, () => 4 * 60), '23:00–00:30');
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
  const html = renderTabs(lessons, 2, '2026-12-05');
  assert.equal((html.match(/aria-selected="true"/g) || []).length, 1);
  assert.equal((html.match(/tabindex="0"/g) || []).length, 1);
  assert.ok(/id="tab-2" data-lesson="2"\s+aria-selected="true" aria-controls="lesson-panel" tabindex="0"/.test(html));
  assert.ok(/id="tab-1" data-lesson="1"\s+aria-selected="false" aria-controls="lesson-panel" tabindex="-1"/.test(html));
});

test('renderTabs: a locked tab is aria-disabled, out of the tab order, and says when it opens', () => {
  const html = renderTabs(lessons, 1, '2026-12-05');
  const locked = html.slice(html.indexOf('id="tab-3"'), html.indexOf('id="tab-4"'));
  assert.ok(locked.includes('aria-disabled="true"'));
  assert.ok(!/\sdisabled[\s>]/.test(locked));
  assert.ok(locked.includes('tabindex="-1"'));
  assert.ok(!locked.includes('data-lesson'));
  assert.ok(locked.includes('title="Урок 3 откроется после созвона 8 декабря"'));
  assert.ok(locked.includes('8 дек'));
});

test('renderTabs: after the date of its call a locked tab waits for the recording', () => {
  const html = renderTabs(lessons, 1, '2026-12-09');
  assert.ok(html.includes('title="Урок 3 откроется, когда появится запись"'));
  assert.ok(html.includes('title="Урок 4 откроется после созвона 11 декабря"'));
});

test('renderTabs: under the tabs an empty status line waits for a press on a locked one', () => {
  const html = renderTabs(lessons, 1, '2026-12-05');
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
  assert.ok(!html.includes('Плохая'));
  assert.ok(html.includes('домашки нет'));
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

test('renderLesson: the chapters fold under the tiles, inside the materials', () => {
  const html = renderLesson(withChapters({ homework: { text: 'Сделай' } }), {}, BASE);
  const mats = html.indexOf('class="mats"');
  const folded = html.indexOf('<details class="chapters">');
  const next = html.indexOf('block__title">Домашка');
  assert.ok(mats > 0 && folded > mats && next > folded);
  assert.ok(!/<details class="chapters" open/.test(html));
  assert.ok(/<summary class="chapters__toggle">[\s\S]*Оглавление записи[\s\S]*· 3 главы[\s\S]*<\/summary>/.test(html));
});

test('renderLesson: a chapter leads to its moment of the recording, in a new tab', () => {
  const html = renderLesson(withChapters(), {}, BASE);
  assert.ok(html.includes('<a class="chapters__row" href="https://youtu.be/rec?si=s1&amp;t=2812" target="_blank" rel="noopener noreferrer">'));
  assert.ok(html.includes('href="https://youtu.be/rec?si=s1&amp;t=0"'));
  assert.ok(html.includes('href="https://youtu.be/rec?si=s1&amp;t=3772"'));
  assert.ok(html.includes('<span class="chapters__t">00:46:52</span><span class="chapters__title">Git &lt;и&gt; история</span>'));
});

test('renderLesson: no recording, or one that is not on YouTube — the chapters are plain text', () => {
  const vimeo = renderLesson(withChapters({ materials: [{ type: 'video', title: 'Запись', url: 'https://vimeo.com/1' }] }), {}, BASE);
  const none = renderLesson(withChapters({ materials: [{ type: 'text', title: 'Расшифровка', file: 'lesson-3-transcript.md' }] }), {}, BASE);
  for (const html of [vimeo, none]) {
    assert.ok(html.includes('<details class="chapters">'));
    assert.equal((html.match(/<span class="chapters__row">/g) || []).length, 3);
    assert.ok(!html.includes('<a class="chapters__row"'));
  }
});

test('renderLesson: the first video with a link is the recording the chapters point into', () => {
  const html = renderLesson(withChapters({
    materials: [
      { type: 'video', title: 'Файлом', file: 'lesson-3-recap.mp4' },
      { type: 'video', title: 'Запись', url: 'https://www.youtube.com/watch?v=first' },
      { type: 'video', title: 'Ещё одна', url: 'https://youtu.be/second' },
    ],
  }), {}, BASE);
  assert.ok(html.includes('href="https://www.youtube.com/watch?v=first&amp;t=2812"'));
  assert.ok(!html.includes('second&amp;t='));
});

test('renderLesson: no chapters — no table of contents; a chapter without a time or a title is left out', () => {
  assert.ok(!renderLesson(withChapters({ chapters: undefined }), {}, BASE).includes('chapters'));
  assert.ok(!renderLesson(withChapters({ chapters: [] }), {}, BASE).includes('chapters'));
  assert.ok(!renderLesson(withChapters({ chapters: 'нет' }), {}, BASE).includes('chapters'));
  const html = renderLesson(withChapters({
    chapters: [{ t: '00:10:00', title: 'Есть' }, { t: 'потом', title: 'Без времени' }, { t: '00:20:00', title: ' ' }, null],
  }), {}, BASE);
  assert.ok(html.includes('· 1 глава'));
  assert.equal((html.match(/class="chapters__row"/g) || []).length, 1);
  assert.ok(!html.includes('Без времени'));
});

test('renderLesson: chapters with no tiles still get the materials block', () => {
  const html = renderLesson(withChapters({ materials: [] }), {}, BASE);
  assert.ok(html.includes('block__title">Материалы'));
  assert.ok(!html.includes('class="mats"'));
  assert.ok(html.includes('<details class="chapters">'));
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
  const legend = over.indexOf('class="race__legend"');
  const note = over.indexOf('<p class="race__over">Поток завершён — на&nbsp;треке итог на&nbsp;25 декабря</p>');
  assert.ok(legend > 0 && note > legend);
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
  assert.ok(html.includes('<h4 class="block__title">В зачёт гонки</h4>'));
  assert.equal((html.match(/<li class="task" data-task="/g) || []).length, 4);
  assert.equal((html.match(/<span class="task__mark" aria-hidden="true"><\/span>/g) || []).length, 4);
  assert.ok(/data-task="idea">[\s\S]*★ Идея сформулирована[\s\S]*<span class="task__pts">\+2<\/span>/.test(html));
  assert.equal((html.match(/>бонус</g) || []).length, 1);
  assert.ok(/data-task="md">[\s\S]*>бонус</.test(html));
  assert.ok(html.includes('<p class="tasks__note">Отмечает Илья после проверки сдачи</p>'));
});

test('renderTasks: no tasks — no block at all', () => {
  assert.equal(renderTasks([]), '');
});

test('renderTasks: nothing from the race data can inject markup', () => {
  const html = renderTasks([{ id: '"><img src=x onerror=alert(1)>', title: '<b>Задание</b>', points: '<i>5</i>', optional: false }]);
  assert.ok(!html.includes('<img') && !html.includes('<b>') && !html.includes('<i>'));
  assert.ok(html.includes('&lt;b&gt;Задание&lt;/b&gt;'));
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

test('hub.html: nothing in the head waits for Google, the connections are still warmed up', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'hub.html'), 'utf8');
  const links = html.match(/<link\b[^>]*>/g) || [];
  assert.ok(!links.some(link => /rel="stylesheet"/.test(link) && /fonts\.googleapis\.com/.test(link)));
  assert.ok(links.some(link => /rel="preconnect"/.test(link) && link.includes('https://fonts.googleapis.com/')));
  assert.ok(links.some(link => /rel="preconnect"/.test(link) && link.includes('https://fonts.gstatic.com/')));
  assert.ok(!/\son[a-z]+=/i.test(html), 'no inline handlers');
});

test('hub.html: the content policy comes first in the head and allows only what the page uses', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'hub.html'), 'utf8');
  const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html);
  assert.ok(policy);
  assert.equal(policy[1], "default-src 'self'; script-src 'self'; "
    + "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; "
    + "img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'");
  assert.ok(policy.index < html.search(/<link\b|<script\b/), 'before anything it governs');
  assert.ok(html.includes('<meta name="referrer" content="same-origin">'));
  assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/.test(html), 'no inline scripts');
});
