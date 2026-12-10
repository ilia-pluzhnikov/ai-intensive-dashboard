const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DRAGON_MAX, BONUS_POINTS,
  allTasks, studentPoints, maxPoints, dragonPosition, studentPosition, studentState, standings, isOver,
} = require('../js/race.js');

// 40 points that count, 5 optional on top; with the head start the maximum is 50
const data = {
  startDate: '2026-12-01',
  endDate: '2026-12-25',
  students: [
    { id: 'ann', name: 'Аня' },
    { id: 'bob', name: 'Боб' },
    { id: 'cat', name: 'Катя' },
    { id: 'dan', name: 'Дан', dropped: true },
  ],
  weeks: [
    { week: 1, sections: [{ tasks: [{ id: 'a', points: 10 }, { id: 'b', points: 10 }] }] },
    { week: 2, sections: [{ tasks: [{ id: 'c', points: 20 }, { id: 'bonus', points: 5, optional: true }] }] },
  ],
  checkins: {
    ann: ['a', 'b', 'c', 'bonus'],
    bob: ['a'],
    dan: ['a', 'b'],
  },
};

const at = iso => new Date(`${iso}T12:00:00`);

test('allTasks: tasks of every week come flat, each with its week', () => {
  assert.deepEqual(allTasks(data).map(t => `${t.id}:${t.week}`), ['a:1', 'b:1', 'c:2', 'bonus:2']);
});

test('points: checked tasks plus the head start; optional tasks stay out of the maximum', () => {
  assert.equal(maxPoints(data), 40 + BONUS_POINTS);
  assert.equal(studentPoints(data, 'bob'), 10 + BONUS_POINTS);
  assert.equal(studentPoints(data, 'cat'), BONUS_POINTS);
  assert.equal(studentPoints(data, 'ann'), 45 + BONUS_POINTS);
});

test('studentPosition: a share of the maximum, never past the finish', () => {
  assert.equal(studentPosition(data, 'bob'), 40);
  assert.equal(studentPosition(data, 'cat'), 20);
  assert.equal(studentPosition(data, 'ann'), 100);
});

test('dragonPosition: still before the start, slow at first, capped after the end', () => {
  assert.equal(dragonPosition(data, at('2026-11-30')), 0);
  assert.equal(dragonPosition(data, at('2026-12-03')), 0);
  const mid = dragonPosition(data, at('2026-12-13'));
  assert.ok(mid > 20 && mid < 25, `середина потока: ${mid}`);
  assert.equal(dragonPosition(data, at('2026-12-26')), DRAGON_MAX);
});

test('dragonPosition: it only moves forward', () => {
  const days = ['2026-12-05', '2026-12-10', '2026-12-15', '2026-12-20', '2026-12-25'];
  const positions = days.map(day => dragonPosition(data, at(day)));
  assert.deepEqual(positions, positions.slice().sort((a, b) => a - b));
});

test('isOver: the cohort is over once the last day has passed, not before', () => {
  assert.equal(isOver(data, at('2026-12-10')), false);
  assert.equal(isOver(data, new Date('2026-12-25T23:59:30')), false);
  assert.equal(isOver(data, new Date('2026-12-26T00:00:00')), true);
  assert.equal(isOver(data, at('2027-01-10')), true);
  assert.equal(isOver({ ...data, endDate: undefined }, at('2027-01-10')), false);
});

test('studentState: fresh while the dragon is far, then stressed, then bitten', () => {
  assert.equal(studentState(data, 'cat', at('2026-12-02')), 'fresh'); // the cohort has just started
  assert.equal(studentState(data, 'bob', at('2026-12-13')), 'fresh');
  assert.equal(studentState(data, 'cat', at('2026-12-15')), 'stressed');
  assert.equal(studentState(data, 'cat', at('2026-12-24')), 'bitten');
});

test('studentState: the finish and a dropped student do not depend on the dragon', () => {
  assert.equal(studentState(data, 'ann', at('2026-12-24')), 'victory');
  assert.equal(studentState(data, 'dan', at('2026-12-02')), 'dropped');
});

test('standings: from the leader down, and only a running student leads', () => {
  const rows = standings(data, at('2026-12-13'));
  assert.deepEqual(rows.map(r => r.student.id), ['ann', 'dan', 'bob', 'cat']);
  assert.deepEqual(rows.filter(r => r.leader).map(r => r.student.id), ['ann']);
  assert.equal(rows[1].state, 'dropped');
  assert.equal(rows[2].position, 40);
});

test('standings: nobody leads before anyone has points', () => {
  const rows = standings({ ...data, checkins: {} }, at('2026-12-13'));
  assert.equal(rows.length, 4);
  assert.ok(rows.every(row => row.points === BONUS_POINTS));
  assert.deepEqual(rows.filter(r => r.leader), []);
  assert.deepEqual(standings({ ...data, students: [] }, at('2026-12-13')), []);
});

test('standings: a dropped student with the most points leaves the crown to the best of the rest', () => {
  const rows = standings({ ...data, checkins: { dan: ['a', 'b', 'c'], bob: ['a'] } }, at('2026-12-13'));
  assert.equal(rows[0].student.id, 'dan');
  assert.deepEqual(rows.filter(r => r.leader).map(r => r.student.id), ['bob']);
});

test('points: whatever is in task.points, the sum is a number', () => {
  const odd = {
    ...data,
    weeks: [{ week: 1, sections: [{ tasks: [
      { id: 'a', points: '5' },
      { id: 'b', points: '<img src=x onerror=alert(1)>' },
      { id: 'c' },
      { id: 'd', points: 10 },
    ] }] }],
    checkins: { ann: ['a', 'b', 'c', 'd'] },
  };
  assert.deepEqual(allTasks(odd).map(t => t.points), [5, 0, 0, 10]);
  assert.equal(studentPoints(odd, 'ann'), 15 + BONUS_POINTS);
  assert.equal(maxPoints(odd), 15 + BONUS_POINTS);
  assert.equal(standings(odd, at('2026-12-13'))[0].points, 15 + BONUS_POINTS);
});
