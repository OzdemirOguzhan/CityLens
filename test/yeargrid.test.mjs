// Year samples of the sun-hours map: three days a month for its ten-day periods, weighted by their days.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yearGridSamples, monthGroups, WINTER_GROUPS, YEAR_GRID_STEP } from '../src/solar/sunhours.js';
import { yearSamples, YEAR_STEP } from '../src/solar/point.js';
import { zonedTimeToDate } from '../src/geo.js';

const LAT = 49.1, LON = 8.42, TZ = 'Europe/Berlin';
const instantOn = (date, minutes) => {
  const [year, month, day] = date.split('-').map(Number), whole = Math.floor(minutes);
  const d = zonedTimeToDate({ year, month, day, hour: Math.floor(whole / 60), minute: whole % 60 }, TZ);
  return new Date(d.getTime() + (minutes - whole) * 60000);
};

test('the periods cover every day of the year once', () => {
  for (const year of [2026, 2028]) {
    const { samples, groups } = yearGridSamples(year, instantOn, LAT, LON);
    assert.equal(groups, 36);
    // A sample's weight / step is its period's length in days.
    const days = new Map();
    for (const s of samples) days.set(s.group, s.weight / YEAR_GRID_STEP);
    assert.equal(days.size, 36);
    assert.equal([...days.values()].reduce((a, b) => a + b, 0), year === 2028 ? 366 : 365);
    assert.equal(days.get(monthGroups(1)[2]), year === 2028 ? 9 : 8); // 21–28/29 February
    assert.equal(days.get(monthGroups(0)[2]), 11); // 21–31 January
  }
});

test('the hours the sun is up match every 5 minutes of every day within 1 %', () => {
  const { sunUp } = yearGridSamples(2026, instantOn, LAT, LON);
  const full = yearSamples(2026, LAT, LON, TZ).samples.length * YEAR_STEP;
  assert.ok(Math.abs(sunUp - full) / full < 0.01, `${sunUp / 60} h vs ${full / 60} h`);
  assert.ok(sunUp / 60 > 4400 && sunUp / 60 < 4500); // about half the 8,760 h of the year
});

test('the winter half runs from 21 September to 20 March', () => {
  const days = new Map();
  for (const s of yearGridSamples(2026, instantOn, LAT, LON).samples) days.set(s.group, s.weight / YEAR_GRID_STEP);
  const winter = WINTER_GROUPS.reduce((a, g) => a + days.get(g), 0);
  // 21 Sep – 31 Dec (102 days) and 1 Jan – 20 Mar (79 days)
  assert.equal(winter, 102 + 79);
  assert.equal(new Set(WINTER_GROUPS).size, WINTER_GROUPS.length);
});
