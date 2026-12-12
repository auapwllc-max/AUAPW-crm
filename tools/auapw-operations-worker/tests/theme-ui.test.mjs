import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../src/theme-ui.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../src/theme-ui.css', import.meta.url), 'utf8');
const html = readFileSync(new URL('../src/ui.html', import.meta.url), 'utf8');

function load() {
  const context = { console, Math, Number, String, Promise };
  vm.createContext(context);
  vm.runInContext(code, context);
  return context;
}

test('theme assets contain no HTML terminators', () => {
  assert.doesNotMatch(code, /<\/script/i);
  assert.doesNotMatch(css, /<\/style/i);
});

test('theme script is inert without a document and never touches data or routes', () => {
  const context = load();
  assert.equal(typeof context.installMotorTheme, 'function');
  assert.doesNotThrow(() => context.installMotorTheme());
  assert.doesNotMatch(code, /\/api\/|localStorage|location\.(hash|href)\s*=(?!=)|navigate\(/);
});

test('gear trains mesh: centre distance, opposite rotation and tooth-ratio speed', () => {
  const { motorGearTrain } = load();
  const markup = motorGearTrain({ module: 10, period: 30, gears: [{ x: 100, y: 100, teeth: 20 }, { from: 0, angle: 0, teeth: 10 }, { from: 1, angle: 90, teeth: 16 }] });
  const groups = [...markup.matchAll(/rotate\(([-\d.]+) ([-\d.]+) ([-\d.]+)\)"><g class="motor-gear( ccw)?" style="--gear-period:([\d.]+)s"/g)]
    .map(m => ({ x: Number(m[2]), y: Number(m[3]), ccw: !!m[4], period: Number(m[5]) }));
  assert.equal(groups.length, 3);
  assert.deepEqual([groups[1].x, groups[1].y], [250, 100]);
  assert.deepEqual([groups[2].x, groups[2].y], [250, 230]);
  assert.deepEqual(groups.map(g => g.ccw), [false, true, false]);
  assert.deepEqual(groups.map(g => g.period), [30, 15, 24]);
});

test('every theme animation stops for paused motion and reduced-motion users', () => {
  assert.match(css, /\[data-motion="paused"\][^{]*\.motor-gear/);
  assert.match(css, /\[data-motion="paused"\][^{]*\.motor-engine \*/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{[^@]*\.motor-gear[^@]*animation:none!important/);
  assert.match(css, /@supports not/, 'solid fallback where blur is unavailable');
});

test('theme assets embed safely in the portal page', () => {
  assert.doesNotMatch(code, /<\/script/i);
  assert.doesNotMatch(css, /<\/style/i);
  assert.ok(html.includes('__THEME_UI_CODE__') && html.includes('__THEME_UI_STYLES__'), 'theme insertion points exist');
  assert.ok(html.indexOf('__THEME_UI_STYLES__') > html.indexOf('__OVERSIGHT_UI_STYLES__'), 'theme styles load last so they win the cascade');
});

