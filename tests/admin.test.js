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

test('admin save: a password that passes saves at once, nothing is asked', async () => {
  const page = admin({ answers: [200], replies: [] });
  await page.save();
  assert.equal(page.sent.length, 1);
  assert.equal(page.prompts.length, 0);
  assert.equal(page.unsaved(), false);
});
