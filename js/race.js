/**
 * RACE — the math of the dragon chase
 *
 * One source for both pages that draw the race: the dashboard (index.html)
 * and the hub (hub.html). Pure functions over the cohort data
 * (live/data.json); covered by tests/race.test.js. The browser gets window.Race.
 */
(function (root) {
  // The dragon starts slowly and speeds up towards the end of the cohort
  const DRAGON_EXPONENT = 1.5;
  // It stops at 90%, not 100%: the last stretch is a rescue zone
  const DRAGON_MAX = 90;
  // Head start for every student
  const BONUS_POINTS = 10;

  /** Every task of the cohort, flat, each with its week number; points are always a number */
  function allTasks(data) {
    const tasks = [];
    (data.weeks || []).forEach(week => {
      (week.sections || []).forEach(section => {
        (section.tasks || []).forEach(task => {
          // a string in the data would glue the sum together and land in the markup as is
          const points = Number(task.points);
          tasks.push({ ...task, points: Number.isFinite(points) ? points : 0, week: week.week });
        });
      });
    });
    return tasks;
  }

  /** Points a student has: checked tasks plus the head start */
  function studentPoints(data, studentId) {
    const checkins = (data.checkins || {})[studentId] || [];
    return allTasks(data)
      .filter(task => checkins.includes(task.id))
      .reduce((sum, task) => sum + task.points, 0) + BONUS_POINTS;
  }

  /** Points that count as 100%: optional tasks are a bonus on top, not part of the maximum */
  function maxPoints(data) {
    return allTasks(data)
      .filter(task => !task.optional)
      .reduce((sum, task) => sum + task.points, 0) + BONUS_POINTS;
  }

  /** Where the dragon is on the track, 0..DRAGON_MAX (%), by the calendar of the cohort */
  function dragonPosition(data, now) {
    const start = new Date(data.startDate + 'T00:00:00');
    const end = new Date(data.endDate + 'T23:59:59');
    if (now <= start) return 0;
    if (now >= end) return DRAGON_MAX;
    const elapsed = (now - start) / (end - start); // 0..1
    return Math.max(0, Math.pow(elapsed, DRAGON_EXPONENT) * DRAGON_MAX - 10);
  }

  /** The cohort is over once its last day has passed: the track then shows the final standings */
  function isOver(data, now) {
    return now > new Date(`${data.endDate}T23:59:59.999`);
  }

  /** Where a student is on the track, 0..100 (%); bonus tasks never carry past the finish */
  function studentPosition(data, studentId) {
    return Math.min(100, (studentPoints(data, studentId) / maxPoints(data)) * 100);
  }

  /** dropped / victory / fresh / stressed / bitten — by how close the dragon is */
  function studentState(data, studentId, now) {
    const student = (data.students || []).find(s => s.id === studentId);
    if (student && student.dropped) return 'dropped';

    const position = studentPosition(data, studentId);
    const dragon = dragonPosition(data, now);
    if (position >= 100) return 'victory';
    if (dragon < 5) return 'fresh'; // the cohort has just started

    const ratio = position / dragon;
    if (ratio >= 0.9) return 'fresh';
    if (ratio >= 0.6) return 'stressed';
    return 'bitten';
  }

  /** The field as it stands: students from the leader down, each with points, position and state */
  function standings(data, now) {
    const rows = (data.students || []).map(student => ({
      student,
      points: studentPoints(data, student.id),
      position: studentPosition(data, student.id),
      state: studentState(data, student.id, now),
    })).sort((a, b) => b.points - a.points);
    // The crown goes to a runner who has done something: the head start alone wins nothing
    const running = rows.filter(row => row.state !== 'dropped');
    const top = Math.max(0, ...running.map(row => row.points));
    return rows.map(row => ({ ...row, leader: row.state !== 'dropped' && row.points === top && top > BONUS_POINTS }));
  }

  const api = {
    DRAGON_MAX, BONUS_POINTS,
    allTasks, studentPoints, maxPoints, dragonPosition, studentPosition, studentState, standings, isOver,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Race = api;
})(typeof window !== 'undefined' ? window : globalThis);
