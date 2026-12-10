const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');

test('admin-x-y-z.html: the typed password is compared with nothing, only an empty one is refused', () => {
  const html = fs.readFileSync(path.join(root, 'admin-x-y-z.html'), 'utf8');
  assert.ok(!/pwd\s*[!=]==?\s*['"`\d]/.test(html), 'no literal to compare with');
  assert.ok(html.includes('if (!pwd) {'));
  assert.ok(html.includes('window.ADMIN_PASSWORD = pwd;'));
});

// js/admin.js is a browser script, not a module: it runs here in a sandbox where
// the save function answers with the given statuses and each prompt gets the given reply
function admin({ answers, replies }) {
  const sent = [];
  const notes = [];
  const prompts = [];
  const button = { textContent: '', disabled: false, classList: { add() {}, remove() {} } };
  const sandbox = {
    console: { log() {}, error() {} },
    setTimeout: () => 0,
    addEventListener() {},
    prompt: message => { prompts.push(message); return replies.shift(); },
    fetch: async (url, options) => {
      sent.push(JSON.parse(options.body));
      const status = answers.shift();
      return { status, ok: status >= 200 && status < 300 };
    },
    document: {
      addEventListener() {},
      getElementById: id => (id === 'save-btn' ? button : null),
      querySelector: () => null,
      createElement: () => ({ remove() {} }),
      body: { appendChild: note => notes.push(note.textContent) },
    },
    ADMIN_PASSWORD: 'typed-first',
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js', 'admin.js'), 'utf8'), sandbox);
  vm.runInContext('cohortData = { checkins: { ann: ["a"] } }; hasChanges = true;', sandbox);
  return {
    save: () => vm.runInContext('saveData()', sandbox),
    unsaved: () => vm.runInContext('hasChanges', sandbox),
    sent, notes, prompts, button,
  };
}

test('admin save: a refused password is asked again and the save is retried once with it', async () => {
  const page = admin({ answers: [403, 200], replies: ['typed-again'] });
  await page.save();
  assert.deepEqual(page.sent.map(body => body.password), ['typed-first', 'typed-again']);
  assert.deepEqual(page.sent[1].data, { checkins: { ann: ['a'] } });
  assert.equal(page.prompts.length, 1);
  assert.ok(page.prompts[0].startsWith('Пароль не подошёл'));
  assert.equal(page.unsaved(), false);
});

test('admin save: refused twice — one retry only, the checkins stay unsaved', async () => {
  const page = admin({ answers: [403, 403], replies: ['typed-again'] });
  await page.save();
  assert.equal(page.sent.length, 2);
  assert.deepEqual(page.notes, ['Пароль не подошёл']);
  assert.equal(page.unsaved(), true);
  assert.equal(page.button.textContent, '💾 СОХРАНИТЬ *');
  assert.equal(page.button.disabled, false);
});

test('admin save: no new password given — no retry, the checkins stay unsaved', async () => {
  for (const reply of [null, '']) {
    const page = admin({ answers: [403], replies: [reply] });
    await page.save();
    assert.equal(page.sent.length, 1);
    assert.deepEqual(page.notes, ['Пароль не подошёл']);
    assert.equal(page.unsaved(), true);
  }
});

// The table of the admin drawn into a string, from the given data; a click on a cell is handed
// to the listener the page put on the document, as a browser would
function adminTable(data) {
  const table = { innerHTML: '' };
  const listeners = [];
  const sandbox = {
    console: { log() {}, error() {} },
    setTimeout: () => 0,
    addEventListener() {},
    document: {
      addEventListener: (type, listener) => listeners.push({ type, listener }),
      getElementById: id => (id === 'checkins-table' ? table : { textContent: '', classList: { add() {}, remove() {} } }),
    },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, 'js', 'admin.js'), 'utf8'), sandbox);
  sandbox.data = data;
  vm.runInContext('cohortData = data; renderTable();', sandbox);
  const click = cell => listeners.filter(l => l.type === 'click').forEach(l => l.listener({
    target: { closest: selector => (selector === 'td[data-task]' ? cell : null) },
  }));
  return { html: () => table.innerHTML, click, checkins: () => vm.runInContext('cohortData.checkins', sandbox) };
}

const HOSTILE = '<img src=x onerror="window.__pwned=1">';

test('admin table: titles, dates and points from the data are text, never markup', () => {
  const { html } = adminTable({
    students: [{ id: 'ann', name: 'Аня' }],
    weeks: [{
      week: HOSTILE,
      title: HOSTILE,
      sections: [
        { type: 'call', title: HOSTILE, date: HOSTILE, tasks: [{ id: 'a', title: HOSTILE, points: HOSTILE }] },
        { type: 'homework', title: HOSTILE, tasks: [{ id: 'b', title: HOSTILE, points: 2 }] },
      ],
    }],
    checkins: {},
  });
  assert.ok(!html().includes('<img src=x'), 'no tag from the data');
  assert.ok(!html().includes('onerror="'), 'no live handler');
  assert.ok(html().includes('(+0)'), 'points are a number');
});

test('admin table: a cell names its student and task in data attributes, a click toggles the checkin', () => {
  const page = adminTable({
    students: [{ id: "x');alert(1);('", name: 'Аня' }],
    weeks: [{ week: 1, title: 'Старт', sections: [{ type: 'call', title: 'Созвон', tasks: [{ id: 'a', title: 'Был', points: 1 }] }] }],
    checkins: {},
  });
  assert.ok(!/\sonclick="toggleCheckin/.test(page.html()), 'no handler built from the data');
  assert.ok(page.html().includes('data-student="x&#039;);alert(1);(&#039;" data-task="a"'));
  page.click({ dataset: { student: "x');alert(1);('", task: 'a' } });
  assert.deepEqual(JSON.parse(JSON.stringify(page.checkins())), { "x');alert(1);('": ['a'] });
});

test('admin save: a password that passes saves at once, nothing is asked', async () => {
  const page = admin({ answers: [200], replies: [] });
  await page.save();
  assert.equal(page.sent.length, 1);
  assert.equal(page.prompts.length, 0);
  assert.equal(page.unsaved(), false);
});
