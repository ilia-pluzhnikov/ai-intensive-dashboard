const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// js/dashboard.js is a browser script, not a module: it runs here in a sandbox
// with just enough of a page to draw the track and the table into strings
function dashboard(data) {
  const elements = {};
  const element = () => ({ innerHTML: '', textContent: '' });
  const sandbox = {
    Race: require('../js/race.js'),
    DragonRig: { buildRig: () => '<div class="dragon-rig"></div>' },
    URLSearchParams,
    location: { search: '?now=2026-12-10' },
    window: { matchMedia: () => ({ matches: true }) }, // less motion: no intro, no hunter
    document: {
      addEventListener() {},
      getElementById: id => (elements[id] = elements[id] || element()),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'js', 'dashboard.js'), 'utf8'), sandbox);
  sandbox.data = data;
  vm.runInContext('cohortData = data; renderDashboard();', sandbox);
  return { track: elements['progress-track'].innerHTML, table: elements['checkins-table'].innerHTML };
}

const HOSTILE = '<img src=x onerror="window.__pwned=1">';
const data = {
  cohort: 'Поток',
  startDate: '2026-12-01',
  endDate: '2026-12-25',
  students: [
    { id: 'ann', name: 'Аня · ann_nick', avatar: 'Avatar Female 1.webp' },
    { id: 'bob', name: HOSTILE, avatar: 'Avatar Male 1.webp' },
    { id: 'cat', name: 'Кот', avatar: 'x.webp" onerror="window.__pwned=1' },
  ],
  weeks: [{ week: 1, title: 'Старт', sections: [{ type: 'call', title: 'Созвон', tasks: [{ id: 'a', title: 'Был', points: 5 }] }] }],
  checkins: { ann: ['a'] },
};

test('dashboard: a name with markup is text on the track and in the table', () => {
  const { track, table } = dashboard(data);
  for (const html of [track, table]) {
    assert.ok(!html.includes('<img src=x'), 'no tag from the name');
    assert.ok(!html.includes('onerror="'), 'no live handler');
  }
  assert.ok(track.includes('<div class="name">&lt;img src=x onerror=&quot;window.__pwned=1&quot;&gt;</div>'));
  assert.ok(track.includes('alt="&lt;img src=x onerror=&quot;window.__pwned=1&quot;&gt;"'));
});

test('dashboard: titles of weeks, sections and tasks are text, never markup', () => {
  const hostile = {
    ...data,
    weeks: [{
      week: HOSTILE,
      title: HOSTILE,
      sections: [
        { type: 'call', title: HOSTILE, date: HOSTILE, tasks: [{ id: 'a', title: HOSTILE, points: 5 }] },
        { type: 'homework', title: HOSTILE, tasks: [{ id: 'b', title: HOSTILE, points: 2 }] },
      ],
    }],
  };
  const { track, table } = dashboard(hostile);
  for (const html of [track, table]) {
    assert.ok(!html.includes('<img src=x'), 'no tag from a title');
    assert.ok(!html.includes('onerror="'), 'no live handler');
  }
  assert.ok(table.includes('НЕДЕЛЯ &lt;img src=x'));
  assert.ok(track.includes('Week &lt;img src=x'));
});

// Track markers that wear the crown
const crowns = html => (html.match(/<div class="crown">/g) || []).length;

test('dashboard: the crown goes by the rule of the hub — a running leader with points beyond the head start', () => {
  const field = {
    ...data,
    students: [
      { id: 'ann', name: 'Аня', avatar: 'Avatar Female 1.webp' },
      { id: 'bob', name: 'Боб', avatar: 'Avatar Male 1.webp' },
      { id: 'gone', name: 'Гена', avatar: 'Avatar Male 2.webp', dropped: true },
    ],
    weeks: [{ week: 1, title: 'Старт', sections: [{ type: 'call', title: 'Созвон', tasks: [
      { id: 'a', title: 'Был', points: 5 }, { id: 'b', title: 'Сделал', points: 3 },
    ] }] }],
    checkins: {},
  };
  assert.equal(crowns(dashboard(field).track), 0, 'nobody has done anything yet');
  // the dropped student has the most points: the crown goes to the best of the rest
  const ahead = dashboard({ ...field, checkins: { gone: ['a', 'b'], ann: ['a'] } }).track;
  assert.equal(crowns(ahead), 1);
  assert.ok(/class="student-marker state-[a-z]+ leader[\s\S]*?<div class="name">Аня<\/div>/.test(ahead));
});

test('dashboard: an avatar is a file name from the pool, encoded; anything else draws no picture', () => {
  const { track } = dashboard(data);
  assert.ok(track.includes('src="./assets/avatars/Avatar%20Female%201.webp"'));
  assert.ok(track.includes('src="./assets/avatars/Avatar%20Male%201.webp"'));
  assert.ok(!track.includes('onerror="'));
  assert.ok(!track.includes('x.webp'));
  assert.equal((track.match(/<img src="\.\/assets\/avatars\//g) || []).length, 2);
});
