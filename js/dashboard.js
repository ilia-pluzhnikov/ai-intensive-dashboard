/**
 * DRAGON CHASE - Dashboard Logic
 */

// Live data: written to the bucket by the save function (yandex/save-function)
const DATA_URL = './live/data.json';
const FALLBACK_URL = './data/cohort-1.json';

// Avatar path prefix
const AVATAR_PATH = './assets/avatars/';
// An avatar is a picture's file name from the pool, nothing else: live/data.json is
// written by the admin's save and must not carry markup here (same rule in js/hub.js)
const AVATAR_RE = /^[\w .()-]+\.(?:webp|png|jpe?g)$/i;

// Intro replay: everyone runs from the start line to today's positions
const INTRO_MS = 2000;
const INTRO_STAGGER_MS = 80;

// From this position (%) the name hangs left of the avatar, so it never runs past the finish
const NAME_FLIP_AT = 75;

let cohortData = null;
let hunter = null;
let introPlayed = false;
const REDUCED_MOTION = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Load live cohort data (with fallback to the JSON file from the repo)
 */
async function loadData() {
  try {
    let response = await fetch(DATA_URL + '?t=' + Date.now());
    if (!response.ok) {
      console.log('Live data not available, using fallback JSON');
      response = await fetch(FALLBACK_URL);
    }
    cohortData = await response.json();
    renderDashboard();
  } catch (error) {
    console.error('Failed to load data:', error);
    document.body.innerHTML = '<div class="container"><h1>ERROR LOADING DATA</h1></div>';
  }
}

// Ник после « · » идёт в шапке таблицы второй строкой мелким шрифтом (.student-nick);
// длиннее NICK_MAX — обрезается с «…», чтобы 10+ столбцов влезали в экран
const NICK_MAX = 14;

/**
 * «Елена · nikitina_len» → «Елена» + мелкий ник второй строкой; HTML уже экранирован
 */
function studentHeader(name) {
  const [first, nick] = name.split(' · ');
  if (!nick) return escapeHtml(name);
  const shown = nick.length > NICK_MAX ? `${nick.slice(0, NICK_MAX)}…` : nick;
  return `${escapeHtml(first)}<span class="student-nick">${escapeHtml(shown)}</span>`;
}

/**
 * Escape HTML and render light markdown: URLs → links, **bold**, \n → <br>
 */
function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function renderRichText(str) {
  let safe = escapeHtml(str);
  safe = safe.replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
  safe = safe.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  safe = safe.replace(/\n/g, '<br>');
  return safe;
}

// The race math (points, positions, states) is shared with the hub: js/race.js
const getStudentPoints = studentId => Race.studentPoints(cohortData, studentId);
const getMaxPoints = () => Race.maxPoints(cohortData);
const getDragonPosition = () => Race.dragonPosition(cohortData, getNow());
const getStudentPosition = studentId => Race.studentPosition(cohortData, studentId);
const getStudentState = studentId => Race.studentState(cohortData, studentId, getNow());

/**
 * "Now" for the dragon clock; ?now=YYYY-MM-DD previews another day of the cohort
 */
function getNow() {
  const param = new URLSearchParams(location.search).get('now');
  if (param && /^\d{4}-\d{2}-\d{2}$/.test(param)) {
    const date = new Date(param + 'T12:00:00');
    if (!isNaN(date)) return date;
  }
  return new Date();
}

/**
 * Render the progress bar
 */
function renderProgressBar() {
  const track = document.getElementById('progress-track');
  if (!track) return;
  if (hunter) hunter.stop();

  const dragonPos = getDragonPosition();
  const playIntro = !introPlayed && !REDUCED_MOTION;
  introPlayed = true;

  // The rig never pokes past the finish line, even at DRAGON_MAX after the cohort ends;
  // the danger zone reaches its eye (--rig-w, --dragon-reach: css/dragon-rig.css)
  const dragonLeft = pos => `min(${pos}%, 100% - var(--rig-w))`;
  const dangerWidth = pos => `calc(${dragonLeft(pos)} + var(--dragon-reach))`;
  const safeWidth = pos => `calc(90% - ${dragonLeft(pos)} - var(--dragon-reach))`;

  let html = `
    <div class="danger-zone" style="width: ${dangerWidth(playIntro ? 0 : dragonPos)}"
         data-final-width="${dangerWidth(dragonPos)}"></div>
    <div class="safe-zone" style="width: ${safeWidth(playIntro ? 0 : dragonPos)}"
         data-final-width="${safeWidth(dragonPos)}"></div>
    <img class="safe-zone-gift" src="assets/gift_only.png" alt="Приз">
    <div class="zone-label danger">Danger Zone</div>
    <div class="zone-label safe">Safe Zone</div>
    <div class="week-markers">
      ${cohortData.weeks.map(w => `<div class="week-marker">Week ${escapeHtml(w.week)}</div>`).join('')}
    </div>
    <div class="finish-line"></div>
  `;

  // Sort students by points (descending) — leader on top, slowest near dragon
  const sortedStudents = [...cohortData.students].sort((a, b) =>
    getStudentPoints(b.id) - getStudentPoints(a.id)
  );

  // The crown by the rule of the hub (js/race.js): a running leader with points beyond the head start
  const leaders = new Set(Race.standings(cohortData, getNow()).filter(row => row.leader).map(row => row.student.id));

  html += '<div class="student-lanes">';
  sortedStudents.forEach((student, i) => {
    const pos = getStudentPosition(student.id);
    const state = getStudentState(student.id);
    const avatarSrc = AVATAR_RE.test(student.avatar || '') ? AVATAR_PATH + encodeURIComponent(student.avatar) : null;
    const name = escapeHtml(student.name);
    const isLeader = leaders.has(student.id);

    const isDropped = state === 'dropped';
    const inDanger = !isDropped && (state === 'stressed' || state === 'bitten');
    // Dropped students and zero-length runs stay put: no transition, no transitionend
    const runs = playIntro && pos > 0 && !isDropped;
    html += `
      <div class="student-lane">
        <div class="student-marker state-${state} ${isLeader && !isDropped ? 'leader' : ''} ${runs ? 'running' : ''} ${pos >= NAME_FLIP_AT ? 'name-left' : ''}"
             data-state="${state}" data-progress="${pos}" data-final-left="${pos}%" style="left: ${runs ? 0 : pos}%; --i: ${i}">
          <div class="avatar">
            ${avatarSrc ? `<img src="${avatarSrc}" alt="${name}">` : ''}
          </div>
          ${isDropped ? '' : `<div class="name">${name}</div>`}
          ${isDropped ? '<div class="skull">💀</div>' : ''}
          ${isLeader && !isDropped ? '<div class="crown">👑</div>' : ''}
          ${inDanger ? '<div class="panic">😱</div>' : ''}
        </div>
      </div>
    `;
  });
  html += '</div>';

  // Living dragon: cutout rig (js/dragon.js)
  html += `
    <div class="dragon-lane">
      <div class="dragon" style="left: ${dragonLeft(playIntro ? 0 : dragonPos)}" data-final-left="${dragonLeft(dragonPos)}">
        ${DragonRig.buildRig()}
      </div>
    </div>
  `;

  track.innerHTML = html;
  if (playIntro) playIntroRun(track, dragonPos > 0);
  else startHunting(track);
}

/**
 * Intro replay: markers start at the line, then transition to data-final-* values
 */
function playIntroRun(track, dragonMoves) {
  const dragon = track.querySelector('.dragon');
  const rig = track.querySelector('.dragon-rig');
  track.style.setProperty('--intro-ms', INTRO_MS + 'ms');
  track.style.setProperty('--intro-stagger', INTRO_STAGGER_MS + 'ms');
  track.classList.add('intro');
  if (dragonMoves) rig.classList.add('is-walking');

  // Each runner stops hopping when its own run ends
  track.querySelectorAll('.student-marker.running').forEach(marker => {
    marker.addEventListener('transitionend', e => {
      if (e.target === marker && e.propertyName === 'left') marker.classList.remove('running');
    });
  });
  dragon.addEventListener('transitionend', e => {
    if (e.target === dragon && e.propertyName === 'left') rig.classList.remove('is-walking');
  });

  // Two frames: let the start positions paint before moving to the real ones
  requestAnimationFrame(() => requestAnimationFrame(() => {
    track.querySelectorAll('[data-final-left]').forEach(el => { el.style.left = el.dataset.finalLeft; });
    track.querySelectorAll('[data-final-width]').forEach(el => { el.style.width = el.dataset.finalWidth; });
  }));

  // Safety net for runs that never fire transitionend; the laser waits for the intro
  const total = INTRO_MS + cohortData.students.length * INTRO_STAGGER_MS + 100;
  setTimeout(() => {
    track.classList.remove('intro');
    rig.classList.remove('is-walking');
    track.querySelectorAll('.student-marker.running').forEach(m => m.classList.remove('running'));
    startHunting(track);
  }, total);
}

/**
 * Laser hunter (js/dragon.js); off when the viewer asked for less motion
 */
function startHunting(track) {
  if (REDUCED_MOTION) return;
  hunter = DragonRig.createHunter(track);
  hunter.start();
}

/**
 * Render the checkins table with new structure
 */
function renderCheckinsTable() {
  const table = document.getElementById('checkins-table');
  if (!table) return;

  const maxPoints = getMaxPoints();
  const studentCount = cohortData.students.length;

  let html = `
    <thead>
      <tr>
        <th class="task-col"></th>
        ${cohortData.students.map(s => `<th class="student-col ${s.dropped ? 'dropped' : ''}" title="${escapeHtml(s.name)}">${s.dropped ? '💀' : studentHeader(s.name)}</th>`).join('')}
      </tr>
    </thead>
    <tbody>
  `;

  cohortData.weeks.forEach(week => {
    // Week header
    html += `
      <tr class="week-header">
        <td colspan="${studentCount + 1}">НЕДЕЛЯ ${escapeHtml(week.week)}: ${escapeHtml(week.title)}</td>
      </tr>
    `;

    week.sections.forEach(section => {
      if (section.type === 'call') {
        // Call section - boxed header
        const dateStr = section.date ? ` (${escapeHtml(section.date)})` : '';
        html += `
          <tr class="call-header">
            <td class="call-title">${escapeHtml(section.title)}${dateStr}</td>
            ${cohortData.students.map(() => '<td></td>').join('')}
          </tr>
        `;

        // Call tasks (usually just attendance)
        section.tasks.forEach(task => {
          html += renderTaskRow(task);
        });
      } else if (section.type === 'homework') {
        // Homework section - indented
        html += `
          <tr class="homework-header">
            <td class="homework-title" colspan="${studentCount + 1}">${escapeHtml(section.title)}:</td>
          </tr>
        `;

        if (section.description && section.description.trim()) {
          html += `
            <tr class="homework-description">
              <td colspan="${studentCount + 1}">${renderRichText(section.description)}</td>
            </tr>
          `;
        }

        section.tasks.forEach(task => {
          html += renderTaskRow(task, true);
        });
      }
    });
  });

  // Totals row
  html += `
    <tr class="totals-row">
      <td><strong>ИТОГО</strong></td>
      ${cohortData.students.map(student => {
        const points = getStudentPoints(student.id);
        return `<td class="total-score">${points}/${maxPoints}</td>`;
      }).join('')}
    </tr>
  `;

  html += `</tbody>`;
  table.innerHTML = html;
}

/**
 * Render a single task row
 */
function renderTaskRow(task, indent = false) {
  let html = `<tr class="${indent ? 'homework-task' : 'call-task'}">`;
  const optBadge = task.optional
    ? ' <span class="opt-badge" title="Опционально — не входит в максимум баллов, но даёт бонусные баллы">опционально</span>'
    : '';
  html += `<td class="task-name ${indent ? 'indented' : ''}">${escapeHtml(task.title)}${optBadge}</td>`;

  cohortData.students.forEach(student => {
    const checkins = cohortData.checkins[student.id] || [];
    const done = checkins.includes(task.id);
    html += `
      <td>
        <span class="check ${done ? 'done' : 'pending'}">${done ? '✓' : '○'}</span>
      </td>
    `;
  });

  html += `</tr>`;
  return html;
}

/**
 * Render entire dashboard
 */
function renderDashboard() {
  document.getElementById('cohort-name').textContent = cohortData.cohort;

  const start = new Date(cohortData.startDate).toLocaleDateString('ru-RU');
  const end = new Date(cohortData.endDate).toLocaleDateString('ru-RU');
  document.getElementById('cohort-dates').textContent = `${start} — ${end}`;

  renderProgressBar();
  renderCheckinsTable();
}

/**
 * A student who has opened the hub on this device gets a way back to it (js/hub.js keeps the key)
 */
function showHubLink() {
  const link = document.getElementById('hub-link');
  try {
    if (link && localStorage.getItem('hub-key')) link.hidden = false;
  } catch (error) { /* storage is off: no link */ }
}

// Initialize
document.addEventListener('DOMContentLoaded', () => {
  showHubLink();
  loadData();
});
