// FZK-Haus sunlight page: the time bar (date, time, sun readouts), views, the floor maps of sun hours and daylight,
// the room report and standards, the sun at one point, solar gain, the surroundings, a tabbed panel (Rooms, Point)
// and a Methods dialog.
// State lives in the URL hash:
// #2026-03-21T10:00/ground, plus /hours or /daylight with a map on and /p=x,y,z (scene metres) for an analysed point.
import { parseCityGML } from '../parser.js';
import { sunPosition, sunTimes, sunPath, solarTime } from '../sun.js';
import { locateModel, zonedTimeToDate, dateToZonedTime, browserTimeZone } from '../geo.js';
import { SolarScene } from './scene.js';
import { SunHours, daySamples, SAMPLE_STEP, GRID_SPACING, yearGridSamples, YEAR_GRID_STEP, monthGroups, WINTER_GROUPS } from './sunhours.js';
import { hoursColors, hoursGradient, HOURS_MAX, HOURS_YEAR_MAX, NO_SUN } from './hoursramp.js';
import { findWindows, standardPoints, evaluateRooms, compass, EN17037, DIN5034 } from './rooms.js';
import { skySamples, yearSamples, yearCarpet, hourLine, skyOpen, YEAR_STEP, SLOTS } from './point.js';
import { drawSky, skyAt, drawCarpet, carpetAxes, monthName } from './pointcard.js';
import { floorZ } from './sunhours.js';
import { SolarGain, GAIN_STEP, glassPoints } from './gain.js';
import {
  buildDaylightGrid, filterGrid, patchArray, roomSurfaces, irc as roomIrc, vscFromMask, dfStats, dfColors,
  DF_RAMP, DF_LABELS, PATCH, LIGHT_T, WORK_PLANE, DAYLIGHT_SPACING,
} from './daylight.js';
import { lineChart, barChart } from './charts.js';
import { SURROUNDINGS, surroundings, surroundingsParts, surroundingsTriangles } from './context.js';
import { windowOutlines } from './shafts.js';
import fzkUrl from '../../samples/OGC-v3_FZK-Haus_LOD3_interior.gml?url';

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, '0');
const duration = (min) => {
  const h = Math.floor(min / 60), m = Math.round(min % 60);
  return h ? `${h} h${m ? ` ${pad(m)} min` : ''}` : `${m} min`;
};
const hhmm = (minutes) => `${pad(Math.floor(minutes / 60) % 24)}:${pad(Math.floor(minutes % 60))}`;
const VIEWS = ['outside', 'ground', 'attic'];
const LAST_MINUTE = 1435; // slider range: 00:00 … 23:55

const state = {
  date: `${new Date().getFullYear()}-03-21`, // YYYY-MM-DD
  minutes: 600, // local clock time, minutes after midnight (may be fractional while playing)
  view: 'outside',
  playing: false,
  hours: false, // sun-hours map on
  hoursYear: false, // the sun-hours map shows the whole year instead of the selected day
  daylight: false, // daylight map on (never together with the sun-hours map)
  env: 'open', // surroundings scenario (context.js)
  point: null, // [x, y, z] in scene coordinates: the analysed point
  eye: -1, // room the camera stands in at eye level, or -1
};
let place = null; // { lat, lon, timeZone }
let day = null; // sun times and path of state.date, recomputed when the date changes
let scene = null;
let sunHours = null; // SunHours: floor grid + worker
let hoursResult = null; // result shown on the map (for state.date), or null
let wallResult = null; // the same for the inside walls, or null
let yearHours = null; // { year, minutes, groups, sunUp, ms, samples }: direct sun over the year on the floor grid
let yearRun = null; // { year, promise } while it is computed
let windows = []; // findWindows()
let standards = null; // { year, rooms: evaluateRooms() }
let selectedRoom = -1;
let houseModel = null; // parseCityGML() result
let gain = null; // SolarGain
let gainYear = null; // { year, days: 12 day results (21st of each month) }
let gainDayChart = null; // lineChart() handle in the room card
let daylight = null; // { grid, sc, surfaces, ms, rays } once computed; DF values follow the glass share
let daylightRun = null; // promise of the computation
let envGeneration = 0; // bumped when the surroundings change: results of an older generation are dropped

// ---- URL hash -------------------------------------------------------------------------------------------------

/** The date may be left out (e.g. `#env=street` from the viewer's start screen): the default day and time stay. */
function readHash() {
  const rest = location.hash.slice(1).split('/').filter(Boolean);
  if (!rest.length) return;
  const m = rest[0].match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?$/);
  if (m) {
    rest.shift();
    if (!Number.isNaN(Date.parse(m[1]))) state.date = m[1];
    if (m[2] != null) state.minutes = Math.min(LAST_MINUTE, Number(m[2]) * 60 + Number(m[3]));
  }
  state.hours = false;
  state.hoursYear = false;
  state.daylight = false;
  state.env = 'open';
  state.point = null;
  state.eye = -1;
  for (const part of rest) {
    if (VIEWS.includes(part)) state.view = part;
    else if (part === 'hours') state.hours = true;
    else if (part === 'hours=year') { state.hours = true; state.hoursYear = true; }
    else if (part === 'daylight') state.daylight = !state.hours;
    else if (part.startsWith('env=')) state.env = surroundings(part.slice(4)).id;
    else if (/^eye=\d+$/.test(part)) state.eye = Number(part.slice(4)) - 1;
    else if (part.startsWith('p=')) {
      const p = part.slice(2).split(',').map(Number);
      if (p.length === 3 && p.every(Number.isFinite)) state.point = p;
    }
  }
}

function writeHash() {
  const point = state.point ? `/p=${state.point.map((v) => v.toFixed(2)).join(',')}` : '';
  history.replaceState(null, '', `#${state.date}T${hhmm(state.minutes)}/${state.view}${state.eye >= 0 ? `/eye=${state.eye + 1}` : ''}${state.hours ? (state.hoursYear ? '/hours=year' : '/hours') : ''}${state.daylight ? '/daylight' : ''}${state.env !== 'open' ? `/env=${state.env}` : ''}${point}`);
}

// ---- Time helpers ---------------------------------------------------------------------------------------------

const dateParts = (date = state.date) => { const [year, month, day] = date.split('-').map(Number); return { year, month, day }; };
/** A local clock time (minutes after midnight, may be fractional) on a date as an instant. */
const instantOn = (date, minutes) => {
  const whole = Math.floor(minutes);
  const d = zonedTimeToDate({ ...dateParts(date), hour: Math.floor(whole / 60), minute: whole % 60 }, place.timeZone);
  return new Date(d.getTime() + (minutes - whole) * 60000);
};
const instantAt = (minutes) => instantOn(state.date, minutes);
const localMinutes = (date) => { const z = dateToZonedTime(date, place.timeZone); return z.hour * 60 + z.minute + date.getUTCSeconds() / 60; };

let zoneFormat = null;
function zoneLabel(date) {
  zoneFormat ||= new Intl.DateTimeFormat('en-GB', { timeZone: place.timeZone, timeZoneName: 'short' });
  return zoneFormat.formatToParts(date).find((p) => p.type === 'timeZoneName')?.value || place.timeZone;
}

// ---- Day: sun times, path, slider track ---------------------------------------------------------------------

function computeDay() {
  const { year, month, day: d } = dateParts();
  const times = sunTimes(year, month, d, place.lat, place.lon);
  const start = instantAt(0), end = instantAt(24 * 60 - 1);
  const path = sunPath(start, end, 10, place.lat, place.lon);
  day = {
    times,
    path,
    rise: times.sunrise ? localMinutes(times.sunrise) : null,
    set: times.sunset ? localMinutes(times.sunset) : null,
  };
  scene.setSunPath(path.map((p) => p.vector));
  drawTrack();
  const len = times.sunrise ? (times.sunset - times.sunrise) / 60000 : times.polar === 'day' ? 1440 : 0;
  $('day-length').textContent = `${Math.floor(len / 60)} h ${pad(Math.round(len % 60))} min`;
  for (const b of document.querySelectorAll('.presets .chip')) b.classList.toggle('active', state.date.endsWith(b.dataset.date));
}

function drawTrack() {
  const pct = (m) => (m / LAST_MINUTE) * 100;
  const night = '#0f1318', twilight = '#3a4654', light = '#8aa2b8';
  let bg;
  if (day.rise != null && day.set != null) {
    const r = pct(day.rise), s = pct(day.set);
    bg = `linear-gradient(to right, ${night} 0%, ${night} ${r - 2.5}%, ${twilight} ${r}%, ${light} ${r + 3}%, ` +
      `${light} ${s - 3}%, ${twilight} ${s}%, ${night} ${s + 2.5}%, ${night} 100%)`;
  } else bg = day.times.polar === 'day' ? light : night;
  $('time').style.background = bg;

  const ticks = $('ticks');
  ticks.textContent = '';
  const add = (m, text, cls = '') => {
    const s = document.createElement('span');
    s.style.left = `${pct(m)}%`;
    s.textContent = text;
    if (cls) s.className = cls;
    ticks.append(s);
  };
  const marks = [day.rise, day.set].filter((m) => m != null);
  for (let h = 0; h <= 24; h += 3) {
    const m = Math.min(h * 60, LAST_MINUTE);
    if (marks.every((x) => Math.abs(x - m) > 50)) add(m, pad(h));
  }
  if (day.rise != null) add(day.rise, `↑ ${hhmm(day.rise)}`, 'sunmark');
  if (day.set != null) add(day.set, `↓ ${hhmm(day.set)}`, 'sunmark');
}

// ---- Current time: light, readouts ---------------------------------------------------------------------------

function update() {
  const instant = instantAt(state.minutes);
  const pos = sunPosition(instant, place.lat, place.lon);
  scene.setSun(pos);
  $('tb-time').textContent = hhmm(state.minutes);
  $('tb-zone').textContent = zoneLabel(instant);
  $('solar-time').textContent = hhmm(solarTime(instant, place.lon));
  $('azimuth').textContent = `${pos.azimuth.toFixed(1)}°`;
  $('altitude').textContent = `${pos.altitude.toFixed(1)}°`;
  $('night-note').hidden = pos.altitude > 0;
  const slider = $('time');
  if (document.activeElement !== slider) slider.value = String(Math.round(state.minutes / 5) * 5);
  pointSky?.setSun(pos.azimuth, pos.altitude);
  placeCross();
  gainDayChart?.setCursor(state.minutes);
}

function setMinutes(m, { hash = true } = {}) {
  state.minutes = Math.min(LAST_MINUTE, Math.max(0, m));
  update();
  if (hash) writeHash();
}

/** A date in another year: the year map follows (when it was computed, or is being computed, for the old year). */
function yearChanged() {
  const y = dateParts().year;
  if ((yearHours && yearHours.year !== y) || (yearRun && yearRun.year !== y)) refreshYearHours();
}

function setDate(date) {
  if (Number.isNaN(Date.parse(date))) return;
  state.date = date;
  $('date').value = date;
  computeDay();
  update();
  if (state.hours) refreshHours();
  if (standards && standards.year !== dateParts().year) refreshStandards();
  if (gainYear && gainYear.year !== dateParts().year) refreshGain();
  yearChanged();
  renderCard();
  pointDayChanged();
  writeHash();
}

function setView(view, animate = true) {
  state.view = view;
  state.eye = -1;
  syncEye();
  checkRadios($('views'), 'view', view);
  scene.setView(view, animate);
  writeHash();
}

// ---- Eye level in a room ---------------------------------------------------------------------------------------

/**
 * Where to stand in a room and what to look at: 1.6 m above the floor, looking at the middle of the room's largest
 * window, from the floor point farthest from that window that sees it straight and has at least 0.6 m of free
 * space around it at hip and eye height and nothing under it but the floor (walls, stairs, furniture as shown). Without a window: the room's most open
 * point, looking along the room.
 */
function eyePose(r) {
  const g = sunHours.grid, room = g.rooms[r], z = room.floorZ;
  const cells = [];
  for (let i = 0; i < g.room.length; i++) if (g.room[i] === r) cells.push(i);
  const at = (i, h) => [g.points[3 * i], g.points[3 * i + 1], z + h];
  const DIRS = Array.from({ length: 8 }, (_, k) => [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4), 0]);
  const clearance = (i) => scene.reach(at(i, 1.6), [0, 0, -1]) < 1.55 ? 0 // over a table, a step
    : Math.min(...[1.0, 1.6].flatMap((h) => DIRS.map((d) => scene.reach(at(i, h), d))));
  const w = windows.filter((x) => x.room === r).sort((a, b) => b.area - a.area)[0];
  if (w) {
    const look = [w.centre[0], w.centre[1], z + (w.sill + w.head) / 2];
    // Farthest first; the first that sees the window and has room to stand wins.
    const order = cells.map((i) => [i, Math.hypot(g.points[3 * i] - look[0], g.points[3 * i + 1] - look[1])]).sort((a, b) => b[1] - a[1]);
    for (const [i] of order) {
      const p = at(i, 1.6), d = [look[0] - p[0], look[1] - p[1], look[2] - p[2]], len = Math.hypot(...d);
      if (clearance(i) < 0.6) continue;
      if (scene.reach(p, d.map((v) => v / len)) < len - 0.35) continue; // something in between (the reveal: 0.35)
      return { eye: p, look };
    }
  }
  // No window, or no such spot: the most open point, looking along the room's longer side.
  let best = cells[0], bestC = -1;
  for (const i of cells) { const c = clearance(i); if (c > bestC) { bestC = c; best = i; } }
  const eye = at(best, 1.6);
  let sx = 0, sy = 0, sxx = 0, syy = 0;
  for (const i of cells) { const x = g.points[3 * i], y = g.points[3 * i + 1]; sx += x; sy += y; sxx += x * x; syy += y * y; }
  const n = cells.length, along = sxx / n - (sx / n) ** 2 >= syy / n - (sy / n) ** 2 ? [1, 0] : [0, 1];
  return { eye, look: [eye[0] + along[0], eye[1] + along[1], eye[2]] };
}

function enterEye(r, animate = true) {
  const room = sunHours.grid.rooms[r];
  if (!room) return;
  state.eye = r;
  state.view = floorName(room) === 'attic' ? 'attic' : 'ground';
  checkRadios($('views'), 'view', null);
  const { eye, look } = eyePose(r);
  scene.setEye(eye, look, animate);
  syncEye();
  writeHash();
  if (selectedRoom !== r) selectRoom(r); // the room's page beside it (an address or a key may have brought us here)
}

function syncEye() {
  const on = state.eye >= 0, exit = $('eye-exit');
  exit.hidden = !on;
  if (on) exit.textContent = `✕ Leave ${sunHours.grid.rooms[state.eye].name}`;
}

// ---- Page controls: radio groups, panel tabs, display menu, Methods -------------------------------------------

/** Marks the button whose data-<key> is value as the checked one of a radio group (roving tab stop). */
function checkRadios(box, key, value) {
  const all = [...box.querySelectorAll(`[data-${key}]`)];
  for (const b of all) {
    const on = b.dataset[key] === value;
    b.setAttribute('aria-checked', String(on));
    b.tabIndex = on ? 0 : -1;
  }
  if (!all.some((b) => b.dataset[key] === value) && all[0]) all[0].tabIndex = 0; // none checked: still reachable
}

/** Arrow keys move along a radio group and pick; they do not move the time. */
function arrowRadios(box, key, pick) {
  box.addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const items = [...box.querySelectorAll(`[data-${key}]`)];
    const i = items.findIndex((b) => b.getAttribute('aria-checked') === 'true');
    const next = items[(i + d + items.length) % items.length];
    pick(next.dataset[key]);
    next.focus();
  });
}

const PANELS = ['rooms', 'point'];
function selectPanel(name) {
  for (const p of PANELS) {
    const on = p === name, tab = $(`ptab-${p}`);
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    $(`panel-${p}`).hidden = !on;
  }
}

function wirePanel() {
  for (const p of PANELS) $(`ptab-${p}`).addEventListener('click', () => selectPanel(p));
  document.querySelector('.ptabs').addEventListener('keydown', (e) => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    const i = PANELS.findIndex((p) => $(`ptab-${p}`).getAttribute('aria-selected') === 'true');
    const next = PANELS[(i + d + PANELS.length) % PANELS.length];
    selectPanel(next);
    $(`ptab-${next}`).focus();
  });
  // Display menu: furniture and sun path
  const open = $('display-open'), menu = $('display-menu');
  const showMenu = (on) => { menu.hidden = !on; open.setAttribute('aria-expanded', String(on)); };
  open.addEventListener('click', () => showMenu(menu.hidden));
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !e.target.closest('.view-corner')) showMenu(false); });
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); showMenu(false); open.focus(); } });
  // Methods dialog, optionally at one section
  const dialog = $('methods');
  const showMethods = (section) => {
    dialog.showModal();
    for (const s of dialog.querySelectorAll('section')) s.classList.toggle('flash', s.id === section);
    if (section) $(section).scrollIntoView({ block: 'start' });
    else dialog.querySelector('.methods-body').scrollTop = 0;
  };
  $('methods-open').addEventListener('click', () => showMethods(null));
  $('methods-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); }); // backdrop
  for (const b of document.querySelectorAll('[data-methods]')) b.addEventListener('click', () => showMethods(b.dataset.methods));
}

// ---- Floor maps: none, sun hours, daylight ---------------------------------------------------------------------

const mapName = () => (state.hours ? 'hours' : state.daylight ? 'daylight' : 'none');
function syncMap() {
  checkRadios($('map-seg'), 'map', mapName());
  $('hours-body').hidden = !state.hours;
  checkRadios($('hours-span'), 'span', state.hoursYear ? 'year' : 'day');
  $('daylight-body').hidden = !state.daylight;
}
function setMap(name) {
  if (name === mapName()) return;
  if (name === 'hours') setHours(true);
  else if (name === 'daylight') setDaylight(true);
  else if (state.hours) setHours(false);
  else setDaylight(false);
}

// ---- Sun-hours map ------------------------------------------------------------------------------------------

function initHoursLegend() {
  $('hours-gradient').style.background = hoursGradient();
  $('hours-zero').style.background = NO_SUN;
  hoursTicks();
}

/** Scale ticks: 0–5 h for a day, 0–500 h for the year. */
function hoursTicks() {
  const ticks = $('hours-ticks'), max = state.hoursYear ? HOURS_YEAR_MAX : HOURS_MAX, step = max / 5;
  ticks.textContent = '';
  for (let h = 0; h <= max; h += step) {
    const s = document.createElement('span');
    s.style.left = `${(h / max) * 100}%`;
    s.textContent = h === max ? `${h}+ h` : String(h);
    ticks.append(s);
  }
}

function setHoursSpan(span) {
  const year = span === 'year';
  if (year === state.hoursYear) return;
  state.hoursYear = year;
  syncMap();
  refreshHours();
  writeHash();
}

function setHours(on) {
  if (on && state.daylight) setDaylight(false, false);
  state.hours = on;
  syncMap();
  if (on && state.view === 'outside') setView('ground'); // the map lies under the roof
  refreshHours();
  writeHash();
}

async function refreshHours() {
  hoursResult = null;
  wallResult = null;
  hideTip();
  if (!state.hours) { sunHours.cancel(); scene.setHoursColors(null); scene.setHoursWallColors(null); return; }
  hoursTicks();
  if (state.hoursYear) { refreshYearMap(); return; }
  const date = state.date;
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  $('hours-date').textContent = `Hours of direct sun, ${label}`;
  const samples = daySamples(instantAt, place.lat, place.lon, SAMPLE_STEP);
  const bar = $('hours-bar'), progress = $('hours-progress');
  const shown = setTimeout(() => { progress.hidden = false; }, 150); // cached days come back at once: no flash
  bar.style.width = '0';
  $('hours-progress-text').textContent = 'Computing…';
  scene.setHoursColors(null);
  scene.setHoursWallColors(null);
  $('hours-note').textContent = '';
  // Floors first, then walls: the floor (about 45 % of the points) fills the first part of one bar.
  const nFloor = sunHours.grid.points.length, share = nFloor / (nFloor + sunHours.wallGrid.points.length);
  const show = (f, what) => {
    bar.style.width = `${Math.round(f * 100)}%`;
    $('hours-progress-text').textContent = `Computing ${what}… ${Math.round(f * 100)}%`;
  };
  let result, walls;
  try {
    result = await sunHours.compute(date, samples, SAMPLE_STEP, (f) => show(f * share, 'floors'));
    if (result && date === state.date && state.hours) {
      hoursResult = result;
      scene.setHoursColors(hoursColors(result.minutes));
      show(share, 'walls');
      walls = await sunHours.computeWalls(date, samples, SAMPLE_STEP, (f) => show(share + f * (1 - share), 'walls'));
    }
  } catch (err) {
    console.error(err);
    $('hours-progress-text').textContent = `Could not compute: ${err.message}`;
    return;
  } finally {
    clearTimeout(shown);
  }
  if (!result || !walls || date !== state.date || !state.hours) return; // replaced by a newer request
  progress.hidden = true;
  wallResult = walls;
  scene.setHoursWallColors(hoursColors(walls.minutes));
  renderCard();
  const n = sunHours.grid.points.length / 3, nw = sunHours.wallGrid.points.length / 3;
  $('hours-note').textContent = `Hours of direct sun on the chosen day (0–${HOURS_MAX} h scale; grey = none). ` +
    `${n.toLocaleString('en-GB')} points on the room floors and ${nw.toLocaleString('en-GB')} on the inside walls ` +
    `(window reveals included), every ${GRID_SPACING * 100} cm, 1 cm off the surface; ` +
    `sun every ${SAMPLE_STEP} min (${result.samples} positions on ${fmtDate(date)}). Walls, roof, slabs, reveals and the ` +
    `surroundings block; glass does not; furniture is ignored. Computed in ${((result.ms + walls.ms) / 1000).toFixed(1)} s.`;
}

// ---- Sun hours over the year ----------------------------------------------------------------------------------

const YEAR_LIT = 50; // hours a year: a floor point with at least this much counts as reached by the sun

/**
 * Direct sun over the year of the selected date on the floor grid, once per year and surroundings; then the
 * rooms table and the card. Resolves to yearHours, or null when a newer year or other surroundings replaced it.
 */
function refreshYearHours(onProgress = null) {
  const year = dateParts().year, gen = envGeneration;
  if (yearHours?.year === year) return Promise.resolve(yearHours);
  if (yearRun?.year === year && yearRun.gen === gen) {
    if (onProgress) yearRun.listeners.push(onProgress);
    return yearRun.promise;
  }
  yearHours = null;
  const listeners = onProgress ? [onProgress] : [];
  const promise = (async () => {
    const ys = yearGridSamples(year, instantOn, place.lat, place.lon);
    const r = await sunHours.computeYear(year, ys, (f) => { for (const l of listeners) l(f); });
    if (!r || year !== dateParts().year || gen !== envGeneration) return null;
    yearHours = { year, ...r, sunUp: ys.sunUp };
    return yearHours;
  })();
  const run = { year, gen, listeners, promise };
  yearRun = run;
  promise.then((y) => {
    if (yearRun === run) yearRun = null;
    if (y) { renderRooms(); renderCard(); }
  }, (err) => { if (yearRun === run) yearRun = null; console.error(err); });
  renderRooms();
  return promise;
}

/** The year's figures of a room's floor: hours a year (mean, most), the share of the floor with YEAR_LIT h, winter, months. */
function roomYear(r) {
  const y = yearHours;
  if (!y) return null;
  const g = sunHours.grid, G = 36, months = new Array(12).fill(0);
  let n = 0, sum = 0, max = 0, lit = 0, winter = 0;
  for (let i = 0; i < g.room.length; i++) {
    if (g.room[i] !== r) continue;
    const m = y.minutes[i];
    n++; sum += m; max = Math.max(max, m);
    if (m >= YEAR_LIT * 60) lit++;
    for (const k of WINTER_GROUPS) winter += y.groups[i * G + k];
    for (let mo = 0; mo < 12; mo++) for (const k of monthGroups(mo)) months[mo] += y.groups[i * G + k];
  }
  if (!n) return null;
  return { year: y.year, mean: sum / n / 60, max: max / 60, lit: lit / n, winter: winter / n / 60, months: months.map((v) => v / n / 60), possible: sum / n / y.sunUp };
}

async function refreshYearMap() {
  const year = dateParts().year;
  $('hours-date').textContent = `Hours of direct sun in ${year}`;
  const bar = $('hours-bar'), progress = $('hours-progress');
  const shown = setTimeout(() => { progress.hidden = false; }, 150); // a computed year comes back at once
  bar.style.width = '0';
  $('hours-progress-text').textContent = 'Computing the year…';
  scene.setHoursColors(null);
  scene.setHoursWallColors(null);
  $('hours-note').textContent = '';
  let y;
  try {
    y = await refreshYearHours((f) => {
      bar.style.width = `${Math.round(f * 100)}%`;
      $('hours-progress-text').textContent = `Computing the year… ${Math.round(f * 100)}%`;
    });
  } catch (err) {
    console.error(err);
    $('hours-progress-text').textContent = `Could not compute: ${err.message}`;
    return;
  } finally {
    clearTimeout(shown);
  }
  if (!y || !state.hours || !state.hoursYear || y.year !== dateParts().year) return; // replaced
  progress.hidden = true;
  hoursResult = y;
  scene.setHoursColors(hoursColors(y.minutes, HOURS_YEAR_MAX));
  const n = sunHours.grid.points.length / 3;
  $('hours-note').textContent = `Hours of direct sun over ${y.year} on the room floors (0–${HOURS_YEAR_MAX} h scale; grey = none), ` +
    `clear sky all year: the possible sun, not the sun to expect with clouds. ${n.toLocaleString('en-GB')} points every ` +
    `${GRID_SPACING * 100} cm. Each month is cut into three periods (1–10, 11–20, 21–end); the middle day of each stands ` +
    `for its period, with the sun every ${YEAR_GRID_STEP} min (${y.samples.toLocaleString('en-GB')} positions in the year). ` +
    `Checked against every 5 minutes of all 365 days on one point in ten: room means within 3 %. ` +
    `The sun is above the horizon ${Math.round(y.sunUp / 60).toLocaleString('en-GB')} h of the year. Walls, roof, slabs, ` +
    `reveals and the surroundings block; glass does not; furniture is ignored. The inside walls get no year map. ` +
    `Computed in ${(y.ms / 1000).toFixed(1)} s.`;
}

// ---- Surroundings -------------------------------------------------------------------------------------------

function initSurroundings() {
  const box = $('env-chips');
  for (const s of SURROUNDINGS) {
    const b = document.createElement('button');
    b.dataset.env = s.id;
    b.setAttribute('role', 'radio');
    b.textContent = s.name;
    b.title = s.note;
    b.addEventListener('click', () => { if (s.id !== state.env) setSurroundings(s.id); });
    box.append(b);
  }
  arrowRadios(box, 'env', (id) => { if (id !== state.env) setSurroundings(id); });
  applySurroundings();
}

/** Chips, note, scene and rays for state.env (no recomputation). */
function applySurroundings() {
  const s = surroundings(state.env);
  checkRadios($('env-chips'), 'env', s.id);
  $('env-note').textContent = `${s.name}: ${s.note}`;
  scene.setSurroundings(surroundingsParts(s.id));
  sunHours.setSurroundings(surroundingsTriangles(s.id));
}

/** New surroundings: every analysis is recomputed against them. */
function setSurroundings(id, hash = true) {
  state.env = surroundings(id).id;
  envGeneration++;
  applySurroundings(); // cancels the worker's requests in flight
  hoursResult = null;
  wallResult = null;
  yearHours = null;
  yearRun = null;
  standards = null;
  gainYear = null;
  gain?.reset();
  daylight = null;
  daylightRun = null;
  renderRooms();
  renderCard();
  refreshStandards().then(() => refreshGain()).then(() => computeDaylight()).then(() => { renderRooms(); renderCard(); refreshYearHours(); }, () => {});
  if (state.hours) refreshHours();
  if (state.daylight) refreshDaylightMap();
  if (state.point) setPoint(state.point);
  if (state.view === 'outside') scene.setView('outside'); // frame the new neighbours
  if (hash) writeHash();
}

// ---- Daylight --------------------------------------------------------------------------------------------------

/** Sky component of every working-plane point, once: it depends on neither the date nor the time. */
function computeDaylight() {
  ensureGain();
  const gen = envGeneration;
  daylightRun ??= (async () => {
    const grid0 = buildDaylightGrid(houseModel, scene.origin);
    // A point the vertical ray leaves without hitting anything is above the roof (low attic edges): dropped.
    const up = await sunHours.computePoints(grid0.points, [{ minute: 0, vector: [0, 0, 1] }], 1, 'daylight');
    if (!up) throw new Error('cancelled');
    const grid = filterGrid(grid0, Array.from(up.mask, (m) => !m));
    const patches = patchArray(glassPoints(houseModel, scene.origin, windows, PATCH), windows);
    const bar = $('daylight-bar');
    const r = await sunHours.computeDaylight(grid.points, patches, (f) => {
      bar.style.width = `${Math.round(f * 100)}%`;
      $('daylight-progress-text').textContent = `Computing… ${Math.round(f * 100)}%`;
    });
    if (!r) throw new Error('cancelled');
    await gain.init(); // window sky masks (VSC)
    if (gen !== envGeneration) throw new Error('cancelled');
    daylight = { grid, sc: r.sc, ms: r.ms, rays: r.rays, patches: patches.length / 7, surfaces: roomSurfaces(houseModel, scene.origin, grid, windows) };
    scene.setDaylightGrid(grid);
    return daylight;
  })();
  const run = daylightRun;
  run.catch(() => { if (daylightRun === run) daylightRun = null; });
  return run;
}

/** DF (%) per point and the IRC per room, with the current glass share. */
function daylightValues() {
  const share = gain.glassShare;
  const ircs = daylight.grid.rooms.map((room, r) => roomIrc(daylight.surfaces[r], daylight.surfaces[r].windowArea * share));
  const df = Float32Array.from(daylight.sc, (sc, i) => sc * 100 * LIGHT_T * share + ircs[daylight.grid.room[i]]);
  return { df, ircs };
}

function roomDaylight(r) {
  if (!daylight) return null;
  const { df, ircs } = daylightValues();
  const v = [];
  for (let i = 0; i < df.length; i++) if (daylight.grid.room[i] === r) v.push(df[i]);
  const st = dfStats(v);
  return st && { ...st, irc: ircs[r] };
}

const windowVsc = (wi) => vscFromMask(gain.skyMask, windows[wi].normal, wi * 90 * 360);

function initDaylightLegend() {
  const ul = $('df-legend');
  DF_RAMP.forEach((c, k) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="swatch" style="background:${c}"></span>${DF_LABELS[k]}`;
    ul.append(li);
  });
  ul.setAttribute('aria-label', `Daylight factor classes in per cent: ${DF_LABELS.join(', ')}`);
}

function setDaylight(on, hash = true) {
  if (on && state.hours) setHours(false);
  state.daylight = on;
  syncMap();
  if (on && state.view === 'outside') setView('ground');
  refreshDaylightMap();
  if (hash) writeHash();
}

async function refreshDaylightMap() {
  hideTip();
  if (!state.daylight) { scene.setDaylightColors(null); return; }
  const progress = $('daylight-progress');
  const shown = setTimeout(() => { progress.hidden = false; }, 150);
  try {
    await computeDaylight();
  } catch (err) {
    if (err.message !== 'cancelled') { console.error(err); $('daylight-progress-text').textContent = `Could not compute: ${err.message}`; }
    return;
  } finally {
    clearTimeout(shown);
  }
  progress.hidden = true;
  // A surroundings switch during the wait clears `daylight` and draws the map again itself.
  if (!state.daylight || !daylight) return;
  scene.setDaylightColors(dfColors(daylightValues().df));
  $('daylight-note').textContent = `Daylight factor: the share of the outdoor light from an overcast sky that reaches a point indoors; it does not depend on date or time. ` +
    `${daylight.grid.room.length.toLocaleString('en-GB')} points every ${DAYLIGHT_SPACING * 100} cm, ` +
    `${WORK_PLANE} m above the floors. CIE overcast sky through ${daylight.patches.toLocaleString('en-GB')} glass patches ` +
    `(${(daylight.rays / 1e6).toFixed(1)} M rays, ${(daylight.ms / 1000).toFixed(1)} s) plus the reflected light of each room ` +
    `(BRE split-flux: floor ${0.2}, walls ${0.5}, ceiling ${0.7}). Glass light transmittance ${LIGHT_T}, ` +
    `${Math.round(gain.glassShare * 100)} % glass. Light reflected by the ground and neighbours outside is not counted; furniture ignored.`;
}

const tip = () => $('hours-tip');
function hideTip() { tip().hidden = true; }
let tipFrame = 0;
function placeTip(e) {
  const t = tip(), r = $('view').getBoundingClientRect();
  t.style.left = `${e.clientX - r.left}px`;
  t.style.top = `${e.clientY - r.top}px`;
  t.hidden = false;
}

function daylightTip(e) {
  const cell = scene.pickDaylightCell(e.clientX, e.clientY);
  if (cell < 0) { hideTip(); return; }
  const g = daylight.grid, r = g.room[cell], room = g.rooms[r];
  const { df, ircs } = daylightValues();
  const skyPart = df[cell] - ircs[r];
  tip().innerHTML = `<div>Daylight factor <b>${df[cell].toFixed(1)} %</b></div><div class="muted">${esc(room.name)} · sky ${skyPart.toFixed(1)} % + reflected ${ircs[r].toFixed(1)} %</div>`;
  placeTip(e);
}

function onPointerMove(e) {
  if (state.daylight && daylight && !e.buttons && !picking) {
    cancelAnimationFrame(tipFrame);
    tipFrame = requestAnimationFrame(() => daylightTip(e));
    return;
  }
  if (!hoursResult || e.buttons || picking) { hideTip(); return; }
  cancelAnimationFrame(tipFrame);
  tipFrame = requestAnimationFrame(() => {
    const pick = scene.pickHours(e.clientX, e.clientY);
    const res = pick && (pick.wall ? wallResult : hoursResult);
    if (!res) { hideTip(); return; }
    const { cell } = pick, g = sunHours.grid, room = g.rooms[(pick.wall ? sunHours.wallGrid : g).room[cell]];
    const min = res.minutes[cell];
    const floor = (room.floorZ > Math.min(...g.rooms.map((r) => r.floorZ)) + 1 ? 'attic' : 'ground floor') + (pick.wall ? ', wall' : '');
    const t = tip();
    t.innerHTML = '';
    const head = document.createElement('div');
    const sub = document.createElement('div');
    sub.className = 'muted';
    if (res.groups) { // the year map
      let winter = 0;
      for (const k of WINTER_GROUPS) winter += res.groups[cell * 36 + k];
      head.innerHTML = min > 0 ? `<b>${Math.round(min / 60).toLocaleString('en-GB')} h</b> of direct sun in ${res.year}` : `<b>No direct sun</b> in ${res.year}`;
      sub.textContent = `${room.name}, ${floor}` + (min > 0
        ? ` · ${((min / res.sunUp) * 100).toFixed(1)} % of the possible · ${Math.round(winter / 60)} h from 21 Sep to 20 Mar` : '');
    } else {
      head.innerHTML = min > 0 ? `<b>${duration(min)}</b> of direct sun` : '<b>No direct sun</b> on this day';
      const half = SAMPLE_STEP / 2;
      sub.textContent = `${room.name}, ${floor}` + (min > 0
        ? ` · first ${hhmm(res.first[cell] - half)}, last ${hhmm(res.last[cell] + half)}` : '');
    }
    t.append(head, sub);
    const r = $('view').getBoundingClientRect();
    t.style.left = `${e.clientX - r.left}px`;
    t.style.top = `${e.clientY - r.top}px`;
    t.hidden = false;
  });
}

// ---- Rooms: standards, card, table -------------------------------------------------------------------

const STANDARD_STEP = 1; // minutes between sun samples for the window reference points (few points: cheap)
const fmtDate = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const mark = (ok) => (ok == null ? '<span class="na" aria-hidden="true">–</span>'
  : ok ? '<span class="ok" aria-hidden="true">✓</span>' : '<span class="no" aria-hidden="true">✗</span>');
const floorName = (room) => (room.floorZ > Math.min(...sunHours.grid.rooms.map((r) => r.floorZ)) + 1 ? 'attic' : 'ground floor');

/** Hours of sun at the windows' reference points on the standards' days of the selected year. */
async function refreshStandards() {
  const year = dateParts().year, gen = envGeneration;
  const points = standardPoints(windows);
  const days = {};
  for (const day of new Set([EN17037.day, ...DIN5034.days.map((d) => d.day)])) {
    const date = `${year}-${day}`;
    const samples = daySamples((m) => instantOn(date, m), place.lat, place.lon, STANDARD_STEP);
    const r = await sunHours.computePoints(points, samples, STANDARD_STEP);
    if (!r) return; // replaced by a newer request
    days[day] = { samples, step: STANDARD_STEP, mask: r.mask };
  }
  if (gen !== envGeneration) return; // the surroundings changed meanwhile
  standards = { year, rooms: evaluateRooms(sunHours.grid, windows, days, place.lat) };
  renderRooms();
  renderCard();
}

const enText = (en) => (en.level ? `${en.level}` : 'Not met');
/** The rooms table: standards, summer sun load (bar + W/m²) and mean daylight factor, filled in as they arrive. */
function renderRooms() {
  const g = sunHours.grid;
  const tbody = $('rooms-table').tBodies[0];
  tbody.textContent = '';
  const peaks = g.rooms.map((room, r) => (gainYear && roomWindows(r).length ? summerPeak(r) : null));
  const maxPeak = Math.max(1, ...peaks.map((p) => p?.wm2 ?? 0));
  g.rooms.forEach((room, r) => {
    const st = standards?.rooms[r];
    const tr = document.createElement('tr');
    tr.tabIndex = 0;
    tr.dataset.room = r;
    const en = !st ? '…' : st.en ? `${mark(!!st.en.level)} ${enText(st.en)}` : `${mark(null)} no window`;
    const din = !st ? '…' : st.din ? mark(st.din.pass) : mark(null); // the row's label says met / not met
    const peak = peaks[r];
    const load = peak ? `<span class="load"><span class="bar" style="width:${Math.round((peak.wm2 / maxPeak) * 26)}px"></span>${Math.round(peak.wm2)}</span>`
      : gainYear || !st?.en ? '–' : '…';
    const d = roomDaylight(r);
    const df = d ? d.mean.toFixed(1) : daylightRun ? '…' : '–';
    const yr = roomYear(r);
    const sunYear = yr ? String(Math.round(yr.mean)) : yearRun ? '…' : '–';
    tr.innerHTML = `<td>${esc(room.name)}</td><td>${en}</td><td title="${!st?.din ? '' : st.din.pass ? 'Met' : 'Not met'}">${din}</td><td class="num">${sunYear}</td><td class="num">${load}</td><td class="num">${df}</td>`;
    tr.setAttribute('aria-label', `${room.name}: EN 17037 ${!st ? 'pending' : st.en ? enText(st.en) : 'no window'}; ` +
      `DIN 5034-1 ${!st ? 'pending' : st.din ? (st.din.pass ? 'met' : 'not met') : 'no window'}` +
      (yr ? `; ${Math.round(yr.mean)} hours of direct sun a year on the floor` : '') +
      (peak ? `; summer peak ${Math.round(peak.wm2)} watts per square metre` : '') + (d ? `; mean daylight factor ${d.mean.toFixed(1)} per cent` : ''));
    tbody.append(tr);
  });
  if (!standards) return;
  const enMin = EN17037.minAltitude(place.lat);
  $('rules').textContent =
    `EN 17037: hours of sun on ${fmtDate(`${standards.year}-${EN17037.day}`)} at the inside of each window, 1.2 m above the floor; ` +
    `sun below ${enMin.toFixed(0)}° not counted (approximate: interpolated from the standard's table). ` +
    `Minimum 1.5 h, medium 3 h, high 4 h. DIN 5034-1 (2011): 4 h on 21 Mar or 1 h on 17 Jan at the window centre in the ` +
    `facade, sun above 6°. A room with several windows counts the minutes when the sun reaches at least one. ` +
    `Clear sky; the chosen surroundings count, furniture is ignored. Informative only: rules taken from secondary sources.`;
}

/** Opens a room's page in the Rooms tab (or, for the open room, goes back to the list). */
function selectRoom(r) {
  const back = r === selectedRoom;
  selectedRoom = back ? -1 : r;
  $('rooms-list').hidden = selectedRoom >= 0;
  $('room-page').hidden = selectedRoom < 0;
  if (!back) selectPanel('rooms');
  const g = sunHours.grid;
  if (selectedRoom < 0) scene.setRoomHighlight(g, null);
  else {
    const cells = [];
    for (let i = 0; i < g.room.length; i++) if (g.room[i] === selectedRoom) cells.push(i);
    scene.setRoomHighlight(g, cells, windows.filter((w) => w.room === selectedRoom).map((w) => w.enPoint));
    const floor = floorName(g.rooms[selectedRoom]) === 'attic' ? 'attic' : 'ground';
    if (state.eye >= 0) { if (state.eye !== selectedRoom) enterEye(selectedRoom); } // walk into the room picked
    else if (state.view !== floor) setView(floor);
  }
  renderCard();
  if (back) $('rooms-table').tBodies[0].rows[r]?.focus({ preventScroll: true });
  else $('panel-rooms').scrollTop = 0;
}

let cardRequest = 0;
async function renderCard() {
  const card = $('room-card');
  if (selectedRoom < 0) return;
  const g = sunHours.grid, room = g.rooms[selectedRoom], r = selectedRoom;
  const st = standards?.rooms[r];
  const ws = windows.filter((w) => w.room === r);
  const glass = ws.reduce((a, w) => a + w.area, 0);
  const date = state.date;
  const id = ++cardRequest;
  // The selected day's floor figures come from the sun-hours grid (cached per date; shared with the map).
  const day = sunHours.cache.get(date);
  let floorHtml = '<dd>…</dd>';
  if (day) {
    let n = 0, sum = 0, max = 0, lit = 0, first = Infinity, last = -Infinity;
    for (let i = 0; i < g.room.length; i++) {
      if (g.room[i] !== r) continue;
      const m = day.minutes[i];
      n++; sum += m; max = Math.max(max, m);
      if (m > 0) { lit++; first = Math.min(first, day.first[i]); last = Math.max(last, day.last[i]); }
    }
    const half = SAMPLE_STEP / 2;
    floorHtml = `<dt>Floor reached by sun</dt><dd>${Math.round((lit / n) * 100)} %</dd>` +
      `<dt>Mean on the floor</dt><dd>${duration(sum / n)}</dd><dt>Most on the floor</dt><dd>${duration(max)}</dd>` +
      (lit ? `<dt>First / last sun</dt><dd>${hhmm(first - half)} / ${hhmm(last + half)}</dd>` : '');
  }
  const wallDay = sunHours.wallCache.get(date), wg = sunHours.wallGrid;
  if (wg.rooms[r].count) {
    let n = 0, lit = 0;
    if (wallDay) for (let i = 0; i < wg.room.length; i++) if (wg.room[i] === r) { n++; if (wallDay.minutes[i] > 0) lit++; }
    floorHtml += `<dt>Walls reached by sun</dt><dd>${wallDay ? `${Math.round((lit / n) * 100)} %` : '…'}</dd>`;
  }
  let stdHtml = '<p class="small muted">No windows: not assessed.</p>';
  if (!ws.length) stdHtml = '<p class="small muted">No windows (doors only): not assessed.</p>';
  else if (!st) stdHtml = '<p class="small muted">Computing…</p>';
  else {
    const dinLines = st.din.days.map((d) => `${fmtDate(`${standards.year}-${d.day}`)} ${duration(d.minutes)} (needs ${d.hours} h)`).join(' · ');
    stdHtml = `<ul>
      <li>${mark(!!st.en.level)} <span><b>EN 17037</b>: ${enText(st.en)}</span></li>
      <li class="why">${duration(st.en.minutes)} at the window on ${fmtDate(`${standards.year}-${EN17037.day}`)}, sun above ${st.en.minAltitude.toFixed(0)}°</li>
      <li>${mark(st.din.pass)} <span><b>DIN 5034-1</b>: ${st.din.pass ? 'Met' : 'Not met'}</span></li>
      <li class="why">${dinLines}</li></ul>`;
  }
  card.innerHTML = `<div class="card-head"><h3>${esc(room.name)}</h3><span class="muted small">${floorName(room)}</span></div>
    <dl><dt>Floor area</dt><dd>${room.area.toFixed(1)} m²</dd>
      <dt>Windows</dt><dd>${ws.length ? ws.map((w) => `${compass(w.azimuth)} ${w.area.toFixed(2)} m²`).join('<br>') : '–'}</dd>
      ${ws.length ? `<dt>Glass / floor</dt><dd>${Math.round((glass / room.area) * 100)} %</dd>` : ''}</dl>
    <div><h4>${fmtDate(date)} (selected day)</h4><dl>${floorHtml}</dl></div>
    ${yearHtml(r)}
    <div><h4>Standards</h4>${stdHtml}</div>
    ${daylightHtml(r, ws)}
    ${ws.length ? `<div class="gain"><h4>Solar gain through the windows · clear sky</h4><div id="gain-body"><p class="small muted">Computing…</p></div></div>` : ''}`;
  const yr = roomYear(r);
  if (yr) {
    barChart($('sun-year'), {
      values: yr.months, fmt: (v) => `${Math.round(v)} h`, labels: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
      highlight: dateParts().month - 1, readout: $('sun-year-readout'), title: 'Mean on the floor per month',
    });
  }
  gainDayChart = null;
  const gainDay = ws.length && gain ? gain.days.get(`${date}|${GAIN_STEP}`) : null;
  if (gainDay) renderGain(r, gainDay);
  if (!day) {
    const result = await sunHours.compute(date, daySamples(instantAt, place.lat, place.lon, SAMPLE_STEP), SAMPLE_STEP);
    if (result && id === cardRequest) renderCard();
    return;
  }
  if (!wallDay && wg.rooms[r].count) {
    const result = await sunHours.computeWalls(date, daySamples(instantAt, place.lat, place.lon, SAMPLE_STEP), SAMPLE_STEP);
    if (result && id === cardRequest) renderCard();
    return;
  }
  if (ws.length && gain && !gainDay) {
    try { await gain.day(date); } catch { return; }
    if (id === cardRequest) renderCard();
  }
}

/** The room card's year section: direct sun on the floor over the year, clear sky. */
function yearHtml(r) {
  const yr = roomYear(r), year = dateParts().year;
  const head = `<h4>${year} · whole year, clear sky</h4>`;
  if (!yr) return `<div>${head}<p class="small muted">${yearRun ? 'Computing…' : 'Not computed yet.'}</p></div>`;
  const h = (v) => `${Math.round(v).toLocaleString('en-GB')} h`;
  return `<div>${head}<dl>
      <dt>Mean on the floor</dt><dd>${h(yr.mean)}</dd>
      <dt>Share of the possible sun</dt><dd>${(yr.possible * 100).toFixed(1)} %</dd>
      <dt>21 Sep – 20 Mar</dt><dd>${h(yr.winter)}</dd>
      <dt>Most on the floor</dt><dd>${h(yr.max)}</dd>
      <dt>Floor with ≥ ${YEAR_LIT} h</dt><dd>${Math.round(yr.lit * 100)} %</dd></dl>
    <div class="readout" id="sun-year-readout"></div><svg class="chart" id="sun-year" role="img"
      aria-label="Mean hours of direct sun on the floor of the room per month"></svg>
    <p class="small"><button class="link small" data-methods="m-hours">How it's computed</button></p></div>`;
}

function daylightHtml(r, ws) {
  const d = roomDaylight(r);
  if (!d) return `<div><h4>Daylight · overcast sky</h4><p class="small muted">${daylightRun ? 'Computing…' : 'Not computed yet.'}</p></div>`;
  const vsc = windows.map((w, i) => (w.room === r ? `${compass(w.azimuth)} ${windowVsc(i).toFixed(1)} %` : null)).filter(Boolean);
  return `<div><h4>Daylight · overcast sky, ${WORK_PLANE} m above the floor</h4><dl>
      <dt>Daylight factor</dt><dd>mean ${d.mean.toFixed(1)} % · median ${d.median.toFixed(1)} %</dd>
      <dt>Lowest</dt><dd>${d.min.toFixed(1)} %</dd>
      <dt>Area ≥ 2 %</dt><dd>${Math.round(d.share2 * 100)} %</dd>
      <dt>Reflected part</dt><dd>${d.irc.toFixed(1)} %${ws.length ? '' : ' (no window of its own)'}</dd>
      ${vsc.length ? `<dt>Window VSC</dt><dd>${vsc.join('<br>')}</dd>` : ''}</dl>
    <p class="small"><button class="link small" data-methods="m-daylight">How it's computed</button></p></div>`;
}

const fmtW = (w, short) => (w >= 1000 ? `${(w / 1000).toFixed(short ? 1 : 2)} kW` : `${Math.round(w)} W`);
const fmtKwh = (k, short) => `${k >= 100 || short ? Math.round(k) : k.toFixed(1)} kWh`;
const roomWindows = (r) => windows.map((w, i) => (w.room === r ? i : -1)).filter((i) => i >= 0);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();

/** Monthly kWh (clear sky) of a room: the 21st's day total × days in the month. */
function roomMonths(r) {
  if (!gainYear) return null;
  const idx = roomWindows(r);
  return gainYear.days.map((d, m) => SolarGain.kwh(gain.roomProfile(d, idx), d.step) * daysInMonth(gainYear.year, m));
}

/** Peak W per m² of floor on 21 July and when. */
function summerPeak(r) {
  if (!gainYear) return null;
  const d = gainYear.days[6], prof = gain.roomProfile(d, roomWindows(r));
  let i = 0;
  prof.forEach((v, k) => { if (v > prof[i]) i = k; });
  return { wm2: prof[i] / sunHours.grid.rooms[r].area, minute: d.minutes[i], w: prof[i] };
}

function renderGain(r, gainDay) {
  const body = $('gain-body');
  if (!body) return;
  const prof = gain.roomProfile(gainDay, roomWindows(r));
  let peak = 0;
  prof.forEach((v, k) => { if (v > prof[peak]) peak = k; });
  const months = roomMonths(r);
  const sum = (ms) => ms.reduce((a, m) => a + months[m], 0);
  body.innerHTML = `<div class="readout" id="gain-day-readout"></div><svg class="chart" id="gain-day" role="img"
      aria-label="Solar gain of the room through the day, in watts"></svg>
    <dl><dt>${fmtDate(state.date)}</dt><dd>${fmtKwh(SolarGain.kwh(prof, gainDay.step))}</dd>
      <dt>Peak</dt><dd>${prof[peak] > 0 ? `${fmtW(prof[peak])} at ${hhmm(gainDay.minutes[peak])}` : '–'}</dd></dl>
    ${months ? `<div class="readout" id="gain-year-readout"></div><svg class="chart" id="gain-year" role="img"
      aria-label="Solar gain of the room per month, in kilowatt-hours"></svg>
    <dl><dt>Dec–Feb</dt><dd>${fmtKwh(sum([11, 0, 1]))}</dd><dt>Jun–Aug</dt><dd>${fmtKwh(sum([5, 6, 7]))}</dd>
      <dt>Year</dt><dd>${fmtKwh(sum([...Array(12).keys()]))}</dd></dl>` : '<p class="small muted">Computing the year…</p>'}
    <p class="small"><button class="link small" data-methods="m-gain">How it's computed</button></p>`;
  gainDayChart = lineChart($('gain-day'), {
    minutes: gainDay.minutes, values: Array.from(prof), fmt: fmtW, cursor: state.minutes, readout: $('gain-day-readout'),
    label: (m) => `${hhmm(m - gainDay.step / 2)}–${hhmm(m + gainDay.step / 2)}`,
  });
  if (months) {
    barChart($('gain-year'), {
      values: months, fmt: fmtKwh, labels: ['J', 'F', 'M', 'A', 'M', 'J', 'J', 'A', 'S', 'O', 'N', 'D'],
      highlight: dateParts().month - 1, readout: $('gain-year-readout'), title: 'Per month (from the 21st × days)',
    });
  }
}

function ensureGain() {
  gain ??= new SolarGain({ model: houseModel, origin: scene.origin, windows, sunHours, place, instantOn });
  return gain;
}

/** Gains for the year of the selected date: sky view, 12 days; then the ranking and the card. */
async function refreshGain() {
  ensureGain();
  const year = dateParts().year, gen = envGeneration;
  gainYear = null;
  renderRooms();
  let days;
  try { days = await gain.year(year); } catch { return; }
  if (year !== dateParts().year || gen !== envGeneration) return;
  gainYear = { year, days };
  renderRooms();
  renderCard();
}

// ---- Sun at a point ------------------------------------------------------------------------------------------

let picking = false;
let pointSky = null; // drawSky() handle for the current point
let pointMask = null; // sky mask of the current point
let pointYear = null; // { year, days, carpet, hours, monthHours, sunUpHours } for the current point
let pointRequest = 0;
const SURFACE_WORDS = { FloorSurface: 'on the floor', InteriorWallSurface: 'on a wall', WallSurface: 'on a wall',
  BuildingFurniture: 'on furniture', CeilingSurface: 'on the ceiling', BuildingInstallation: 'on the stairs or a fitting',
  GroundSurface: 'on the ground', RoofSurface: 'on the roof', DoorSurface: 'on a door' };

function setPicking(on) {
  picking = on;
  if (on) selectPanel('point');
  $('pick-point').setAttribute('aria-pressed', String(on));
  $('pick-note').hidden = !on;
  $('view').classList.toggle('picking', on);
  hideTip();
}

/** Room under a scene point (floor below it), with the height above that floor. */
function roomOfPoint(p) {
  let best = null;
  sunHours.grid.rooms.forEach((room) => {
    const z = floorZ(room.tris, p[0], p[1]);
    if (z != null && z <= p[2] + 0.02 && (!best || z > best.z)) best = { room, z };
  });
  return best;
}

async function setPoint(p, surface = null) {
  state.point = p;
  writeHash();
  scene.setPointMarker(p);
  const card = $('point-card');
  $('point-empty').hidden = !!p;
  if (!p) { card.hidden = true; pointSky = null; pointMask = null; pointYear = null; return; }
  card.hidden = false;
  selectPanel('point');
  const where = roomOfPoint(p);
  $('pc-where').textContent = (where ? `${where.room.name}, ${floorName(where.room)}, ${(p[2] - where.z).toFixed(2)} m above the floor`
    : 'Outside the rooms') + (surface ? ` · ${SURFACE_WORDS[surface] || 'on a surface'}` : '');
  const id = ++pointRequest;
  $('pc-busy').hidden = false;
  $('pc-summary').textContent = '';
  const pts = new Float32Array(p);
  const sky = await sunHours.computePoints(pts, skySamples(), 1, 'sky');
  if (!sky || id !== pointRequest) return;
  pointMask = sky.mask;
  drawPointSky();
  await computePointYear(id);
}

async function computePointYear(id = pointRequest) {
  const year = dateParts().year;
  const ys = yearSamples(year, place.lat, place.lon, place.timeZone);
  $('pc-busy').hidden = false;
  const r = await sunHours.computePoints(new Float32Array(state.point), ys.samples, YEAR_STEP, 'year');
  if (!r || id !== pointRequest) return;
  pointYear = { year, days: ys.days, ...yearCarpet(ys, r.mask) };
  $('pc-busy').hidden = true;
  drawCarpet($('pc-canvas'), pointYear.carpet, pointYear.days);
  carpetAxes(document.querySelector('.carpet-x'), document.querySelector('.carpet-y'), year, pointYear.days);
  pointDayChanged();
}

function drawPointSky() {
  const { year } = dateParts();
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const date = `${year}-${pad(m)}-21`;
    const points = sunPath(instantOn(date, 0), instantOn(date, 1439), 5, place.lat, place.lon);
    const label = { 6: '21 Jun', 3: '21 Mar · Sep', 12: '21 Dec' }[m] || '';
    months.push({ month: m, label, points });
  }
  const hourLines = [];
  for (let h = 4; h <= 20; h++) hourLines.push({ hour: h, points: hourLine(h, place.lat) });
  pointSky = drawSky($('pc-svg'), { mask: pointMask, months, hourLines });
  pointDayChanged();
  update();
}

/** Selected day changed: today's path on the sky, the crosshair and the summary. */
function pointDayChanged() {
  if (!state.point) return;
  if (pointSky && day) pointSky.setToday(day.path);
  if (pointYear && pointYear.year !== dateParts().year) { computePointYear(); return; }
  placeCross();
  if (!pointYear) return;
  const d = dayOfYear();
  let todayMin = 0;
  for (let s = 0; s < SLOTS; s++) if (pointYear.carpet[d * SLOTS + s] === 2) todayMin += YEAR_STEP;
  const mh = pointYear.monthHours;
  const most = mh.indexOf(Math.max(...mh)), least = mh.indexOf(Math.min(...mh));
  const share = pointYear.sunUpHours ? Math.round((pointYear.hours / pointYear.sunUpHours) * 100) : 0;
  $('pc-summary').innerHTML = `<b>${Math.round(pointYear.hours).toLocaleString('en-GB')} h</b> of direct sun in ${pointYear.year} ` +
    `(${share} % of the hours the sun is up). Most in ${monthName(most)} (${Math.round(mh[most])} h), least in ${monthName(least)} (${Math.round(mh[least])} h). ` +
    `${fmtDate(state.date)}: <b>${todayMin ? duration(todayMin) : 'none'}</b>.`;
}

const dayOfYear = () => { const { year, month, day: d } = dateParts(); return (Date.UTC(year, month - 1, d) - Date.UTC(year, 0, 1)) / 864e5; };

function placeCross() {
  if (!pointYear) return;
  $('pc-cross-x').style.left = `${((dayOfYear() + 0.5) / pointYear.days) * 100}%`;
  $('pc-cross-y').style.top = `${(state.minutes / 1440) * 100}%`;
}

function pointTip(e, html) {
  const t = $('pc-tip');
  if (!html) { t.hidden = true; return; }
  const r = $('point-card').getBoundingClientRect();
  t.innerHTML = html;
  t.style.left = `${e.clientX - r.left}px`;
  t.style.top = `${e.clientY - r.top}px`;
  t.hidden = false;
}

function carpetCell(e) {
  if (!pointYear) return null;
  const r = $('pc-plot').getBoundingClientRect();
  const d = Math.floor(((e.clientX - r.left) / r.width) * pointYear.days);
  const s = Math.floor(((e.clientY - r.top) / r.height) * SLOTS);
  if (d < 0 || d >= pointYear.days || s < 0 || s >= SLOTS) return null;
  const date = new Date(Date.UTC(pointYear.year, 0, 1 + d)).toISOString().slice(0, 10);
  return { d, s, date, minute: s * YEAR_STEP, state: pointYear.carpet[d * SLOTS + s] };
}

function selectTab(name) {
  for (const t of ['sky', 'year']) {
    const on = t === name;
    $(`tab-${t}`).setAttribute('aria-selected', String(on));
    $(`tab-${t}`).tabIndex = on ? 0 : -1;
    $(`pc-${t}`).hidden = !on;
  }
}

function wirePoint() {
  $('pick-point').addEventListener('click', () => setPicking(!picking));
  $('pc-close').addEventListener('click', () => setPoint(null));
  for (const t of ['sky', 'year']) $(`tab-${t}`).addEventListener('click', () => selectTab(t));
  $('point-card').querySelector('.tabs').addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.stopPropagation(); // not the time keys
    const next = $('tab-sky').getAttribute('aria-selected') === 'true' ? 'year' : 'sky';
    selectTab(next);
    $(`tab-${next}`).focus();
  });
  const svg = $('pc-svg');
  svg.addEventListener('pointermove', (e) => {
    const a = pointMask && skyAt(svg, e);
    pointTip(e, a ? `Azimuth ${Math.round(a.azimuth)}° (${compass(a.azimuth)}), altitude ${Math.round(a.altitude)}°<div class="muted">${skyOpen(pointMask, a.azimuth, a.altitude) ? 'Sky seen from the point' : 'Hidden by the building'}</div>` : null);
  });
  svg.addEventListener('pointerleave', (e) => pointTip(e, null));
  const plot = $('pc-plot');
  const STATES = ['Night', 'Sun up, hidden by the building', 'Direct sun on the point'];
  plot.addEventListener('pointermove', (e) => {
    const c = carpetCell(e);
    pointTip(e, c ? `<b>${fmtDate(c.date)}</b>, ${hhmm(c.minute)}–${hhmm(c.minute + YEAR_STEP)}<div class="muted">${STATES[c.state]}</div>` : null);
  });
  plot.addEventListener('pointerleave', (e) => pointTip(e, null));
  plot.addEventListener('click', (e) => {
    const c = carpetCell(e);
    if (!c) return;
    setPlaying(false);
    if (c.date !== state.date) setDate(c.date);
    setMinutes(c.minute);
  });
}

// ---- Playback ------------------------------------------------------------------------------------------------

let lastFrame = 0;
function playRange() {
  if (day.rise == null || day.set == null) return [0, LAST_MINUTE];
  return [Math.max(0, day.rise - 30), Math.min(LAST_MINUTE, day.set + 30)];
}
function setPlaying(on) {
  state.playing = on;
  const b = $('play');
  b.textContent = on ? '❚❚' : '▶';
  b.classList.toggle('playing', on);
  b.setAttribute('aria-label', on ? 'Pause' : 'Play the day');
  if (on) {
    const [a, z] = playRange();
    if (state.minutes < a || state.minutes >= z) state.minutes = a;
    lastFrame = performance.now();
  } else writeHash();
}
function onFrame(now) {
  if (!state.playing) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const [a, z] = playRange();
  let m = state.minutes + dt * Number($('speed').value);
  if (m > z) m = a;
  setMinutes(m, { hash: false });
}

// ---- Wiring --------------------------------------------------------------------------------------------------

function wire() {
  $('date').addEventListener('change', (e) => setDate(e.target.value));
  for (const b of document.querySelectorAll('.presets .chip')) {
    b.addEventListener('click', () => setDate(`${state.date.slice(0, 4)}-${b.dataset.date}`));
  }
  $('time').addEventListener('input', (e) => { setPlaying(false); setMinutes(Number(e.target.value)); });
  $('play').addEventListener('click', () => setPlaying(!state.playing));
  for (const b of $('views').querySelectorAll('[data-view]')) b.addEventListener('click', () => setView(b.dataset.view));
  arrowRadios($('views'), 'view', (v) => setView(v));
  for (const b of $('map-seg').querySelectorAll('[data-map]')) b.addEventListener('click', () => setMap(b.dataset.map));
  for (const b of $('hours-span').querySelectorAll('[data-span]')) b.addEventListener('click', () => setHoursSpan(b.dataset.span));
  arrowRadios($('hours-span'), 'span', setHoursSpan);
  arrowRadios($('map-seg'), 'map', setMap);
  $('chk-furniture').addEventListener('change', (e) => scene.setFurnitureVisible(e.target.checked));
  $('chk-path').addEventListener('change', (e) => scene.setPathVisible(e.target.checked));
  $('chk-shafts').addEventListener('change', (e) => scene.setShaftsVisible(e.target.checked));
  $('room-back').addEventListener('click', () => selectRoom(selectedRoom));
  $('room-eye').addEventListener('click', () => enterEye(selectedRoom));
  $('eye-exit').addEventListener('click', () => setView(state.view));
  $('room-card').addEventListener('click', (e) => { // links into the Methods dialog drawn inside the card
    const b = e.target.closest('[data-methods]');
    if (b) { $('methods').showModal(); $(b.dataset.methods).scrollIntoView({ block: 'start' }); }
  });
  wirePanel();
  $('view').addEventListener('pointermove', onPointerMove);
  $('view').addEventListener('pointerleave', hideTip);
  // Click (not drag) on a room's floor selects the room.
  let down = null;
  // A click that only closes the display menu does not pick anything.
  $('view').addEventListener('pointerdown', (e) => { down = $('display-menu').hidden ? [e.clientX, e.clientY] : null; });
  $('view').addEventListener('pointerup', (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4 || e.target.closest('button, .map-box, .menu')) return;
    if (picking) {
      const hit = scene.pickSurface(e.clientX, e.clientY);
      if (!hit) return;
      setPicking(false);
      const p = hit.point.addScaledVector(hit.normal, 0.01); // 1 cm off the surface
      setPoint([p.x, p.y, p.z], hit.category);
      return;
    }
    const cell = scene.pickHoursCell(e.clientX, e.clientY, true);
    if (cell >= 0 && sunHours.grid.room[cell] !== selectedRoom) selectRoom(sunHours.grid.room[cell]);
  });
  const tbody = $('rooms-table').tBodies[0];
  tbody.addEventListener('click', (e) => { const tr = e.target.closest('tr'); if (tr) selectRoom(Number(tr.dataset.room)); });
  tbody.addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr');
    if (!tr || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    e.stopPropagation(); // Space here selects, it does not play
    selectRoom(Number(tr.dataset.room));
  });
  const setting = (id, apply) => $(id).addEventListener('change', (e) => {
    const v = Number(e.target.value);
    if (!Number.isFinite(v) || !gain) return;
    apply(Math.min(Number(e.target.max), Math.max(Number(e.target.min), v)));
    renderRooms();
    renderCard();
    if (state.daylight && daylight) refreshDaylightMap();
  });
  setting('g-value', (v) => { gain.g = v; });
  setting('glass-share', (v) => { gain.glassShare = v / 100; });
  wirePoint();
  window.addEventListener('keydown', (e) => {
    // Fields that take typing keep all their keys (the time slider is handled below).
    if (e.target.closest('input:not([type=range]), select, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest('dialog')) return; // the Methods dialog: Esc closes it
    if (e.key === 'Escape' && picking) { setPicking(false); return; }
    if (e.key === 'Escape' && state.eye >= 0) { setView(state.view); return; }
    if (e.code === 'Space') {
      if (e.target.closest('button, summary')) return; // Space presses a focused button, as everywhere
      e.preventDefault(); setPlaying(!state.playing); return;
    }
    if (e.target === $('time')) return; // the slider handles its own arrow keys
    const step = e.shiftKey ? 60 : 5;
    if (e.key === 'ArrowLeft') { setPlaying(false); setMinutes(state.minutes - step); }
    if (e.key === 'ArrowRight') { setPlaying(false); setMinutes(state.minutes + step); }
  });
  window.addEventListener('hashchange', () => {
    const before = state.date, hoursBefore = state.hours, yearBefore = state.hoursYear, daylightBefore = state.daylight, pointBefore = String(state.point);
    const envBefore = state.env;
    readHash();
    if (state.date !== before) {
      $('date').value = state.date;
      computeDay();
      if (standards && standards.year !== dateParts().year) refreshStandards();
      if (gainYear && gainYear.year !== dateParts().year) refreshGain();
      yearChanged();
      renderCard();
      pointDayChanged();
    }
    if (state.eye >= 0) enterEye(state.eye); else setView(state.view);
    update();
    if (String(state.point) !== pointBefore) setPoint(state.point);
    if (state.hours !== hoursBefore || (state.hours && (state.date !== before || state.hoursYear !== yearBefore))) {
      syncMap();
      refreshHours();
    }
    if (state.daylight !== daylightBefore) setDaylight(state.daylight, false);
    if (state.env !== envBefore) setSurroundings(state.env, false);
  });
  const north = $('north');
  scene.onCameraChange = () => { north.style.transform = `rotate(${-scene.heading()}rad)`; };
  scene.onFrame = onFrame;
}

async function start() {
  readHash();
  scene = new SolarScene($('view'));
  try {
    const text = await (await fetch(fzkUrl)).text();
    $('loading-text').textContent = 'Building the scene…';
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    const model = parseCityGML(text, 'OGC-v3_FZK-Haus_LOD3_interior.gml');
    const loc = locateModel(model.srsName, model.bbox);
    if (!loc) throw new Error('Could not locate the model from its CRS');
    place = { lat: loc.lat, lon: loc.lon, timeZone: loc.timeZone || browserTimeZone() };
    $('place').textContent = `${loc.lat.toFixed(2)}°N ${loc.lon.toFixed(2)}°E · ${loc.crs}`;
    scene.setModel(model);
    sunHours = new SunHours(model, scene.origin);
    scene.setHoursGrid(sunHours.grid);
    scene.setHoursWallGrid(sunHours.wallGrid);
    initSurroundings(); // before the first view, which frames the neighbours
    initHoursLegend();
    syncMap();
    selectPanel(state.point ? 'point' : 'rooms');
    $('date').value = state.date;
    computeDay();
    update();
    const eyeAtStart = state.eye;
    setView(state.view, false);
    wire();
    windows = findWindows(model, scene.origin, sunHours.grid);
    scene.setShafts(windows, windowOutlines(model, scene.origin, windows));
    if (eyeAtStart >= 0) enterEye(eyeAtStart, false);
    renderRooms();
    houseModel = model;
    initDaylightLegend();
    refreshStandards().then(() => refreshGain()).then(() => computeDaylight()).then(() => { renderRooms(); renderCard(); refreshYearHours(); }, () => {});
    if (state.hours) setHours(true);
    if (state.daylight) setDaylight(true, false);
    if (state.point) setPoint(state.point);
    $('loading').hidden = true;
    if (import.meta.env.DEV) window.__solar = { scene, state, place, model, instantAt, instantOn, sunHours, windows, get standards() { return standards; }, selectRoom, get gain() { return gain; }, get daylight() { return daylight; }, get gainYear() { return gainYear; }, get yearHours() { return yearHours; }, roomYear, roomDaylight, summerPeak, roomMonths, windowVsc }; // console checks only
  } catch (err) {
    console.error(err);
    $('loading-text').textContent = `Could not load the house: ${err.message}`;
    $('loading').querySelector('.spinner').hidden = true;
  }
}

start();
