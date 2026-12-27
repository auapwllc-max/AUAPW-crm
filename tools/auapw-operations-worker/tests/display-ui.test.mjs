import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const code = read('src/display-ui.js'), css = read('src/display-ui.css'), html = read('src/ui.html'), build = read('scripts/build.mjs');

function page(saved) {
  const store = new Map(saved ? [['auapw.display', saved]] : []), props = new Map(), listeners = {};
  const root = { dataset: {}, style: { zoom: '', setProperty: (k, v) => props.set(k, v), removeProperty: k => props.delete(k) } };
  const context = { document: { documentElement: root, querySelector: () => null, addEventListener: (t, fn) => { listeners[t] = fn; } }, localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) }, esc: s => String(s), JSON, Object, Array, String, Number };
  vm.createContext(context); vm.runInContext(code, context);
  return { context, root, props, store, listeners };
}

test('display settings: font, colour theme and screen size apply from this browser and reject unknown values', () => {
  const fresh = page();
  assert.equal(fresh.root.dataset.uiFont, undefined); assert.equal(fresh.root.dataset.uiTheme, undefined); assert.equal(fresh.root.style.zoom, '');
  const chosen = page(JSON.stringify({ font: 'verdana', theme: 'red', size: 'l' }));
  assert.equal(chosen.root.dataset.uiFont, 'verdana'); assert.match(chosen.props.get('--ui-font'), /Verdana/); assert.equal(chosen.root.dataset.uiTheme, 'red'); assert.equal(chosen.root.style.zoom, '1.1');
  const hostile = page(JSON.stringify({ font: 'x;}body{display:none', theme: '"><script>', size: '99' }));
  assert.equal(hostile.root.dataset.uiFont, undefined); assert.equal(hostile.root.dataset.uiTheme, undefined); assert.equal(hostile.root.style.zoom, '');
  assert.equal(page('not json').root.dataset.uiFont, undefined);
  const panel = chosen.context.displayPanelHTML();
  for (const label of ['Verdana', 'Racing red', 'High contrast', "Popat's voice"]) assert.ok(panel.includes(label), label);
});

test('display settings embed once, use only fonts already on the device, and style every theme', () => {
  for (const name of ['__DISPLAY_UI_STYLES__', '__DISPLAY_UI_CODE__']) assert.equal(html.split(name).length, 2, name);
  assert.ok(html.indexOf('__THEME_UI_CODE__') < html.indexOf('__DISPLAY_UI_CODE__'));
  assert.match(build, /\['display','DISPLAY'\]/);
  assert.doesNotMatch(code + css, /@import|url\(|https?:\/\/|\/api\//, 'no web fonts or server calls');
  for (const theme of ['red', 'green', 'gold', 'purple', 'carbon', 'contrast']) assert.match(css, new RegExp(`html\\[data-ui-theme=${theme}\\]`), theme);
  assert.doesNotMatch(code + css, /<\/(script|style)/i);
});
