import { readFileSync } from 'node:fs';

/**
 * Read the portal page as the build ships it: src/ui.html with the master requirements
 * inserted at __MASTER_REQUIREMENTS_DATA__, parsed exactly as scripts/build.mjs does.
 * The raw template leaves that placeholder in the main script, so evaluating it directly
 * throws a ReferenceError before any portal function can be exercised.
 * @returns {string} The page HTML with the requirements data in place.
 */
export function readUiTemplate() {
  const html = readFileSync(new URL('../../src/ui.html', import.meta.url), 'utf8');
  const index = readFileSync(new URL('../../../../docs/AUAPW_MASTER_REQUIREMENTS_INDEX.md', import.meta.url), 'utf8');
  const requirements = index.split(/\r?\n/)
    .filter(line => /^\| [A-Z]+-\d+ \|/.test(line))
    .map(line => line.split('|').slice(1, 3).map(value => value.trim()));
  if (!requirements.length || html.split('__MASTER_REQUIREMENTS_DATA__').length !== 2) {
    throw new Error('Master requirements data or its insertion point is missing.');
  }
  return html.replace('__MASTER_REQUIREMENTS_DATA__', () => JSON.stringify(requirements).replace(/</g, '\\u003c'));
}
