// Helpers for the "group" (multi-part question) field tests (40-42): building group definitions and driving the
// group editor / sub-field editor (js/form-builder.js) through the real UI.

const assert = require('node:assert/strict');

// A group as the builder saves it: { id, type: 'group', title, sortOrder, fields: [sub-fields] } (sub-fields have no sortOrder).
function groupField(id, title, subs, extra = {}) {
  return { id, type: 'group', title, sortOrder: 0, fields: subs, ...extra };
}
// A sub-field definition.
function subField(id, label, type, extra = {}) {
  return { id, label, type, required: false, showInPreview: false, ...extra };
}
// Gives the top-level entries their sortOrder (position).
const numbered = (fields) => fields.map((f, i) => ({ ...f, sortOrder: i }));

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The row of the form's own field list whose label is exactly `label` (a group row is labelled with its title).
const builderRow = (page, label) => page.locator('#builder-field-list .builder-field-item').filter({ has: page.locator('.builder-field-label', { hasText: new RegExp(`^${escapeRe(label)}$`) }) });
// A sub-field row inside the open group editor.
const subRow = (page, label) => page.locator('#group-editor-subfields .builder-sub-item').filter({ has: page.locator('.builder-field-label', { hasText: new RegExp(`^${escapeRe(label)}$`) }) });
const subLabels = (page) => page.$$eval('#group-editor-subfields .builder-sub-item .builder-field-label', (els) => els.map((e) => e.textContent.trim()));
// The sub-field lines shown under a group's title in the form's list: [{ label, meta }].
const groupLines = (page, title) => builderRow(page, title).locator('.group-sub-line').evaluateAll((els) => els.map((e) => ({
  label: e.querySelector('.group-sub-label').textContent.trim(),
  meta: e.querySelector('.group-sub-meta').textContent.trim()
})));

async function openGroupEditorNew(page) {
  await page.click('#btn-builder-add-group');
  await page.waitForSelector('#group-editor-modal:not(.hidden)');
}
async function openGroupEditorFor(page, title) {
  await builderRow(page, title).getByRole('button', { name: 'Edit' }).click();
  await page.waitForSelector('#group-editor-modal:not(.hidden)');
}

// Adds a sub-field to the open group editor through the sub-field editor. opts: label, type, id (typed manually when
// given), required, preview (default off), options (array), min / max / step / assumed (counter).
// Returns after the editor closed - or, with opts.expectError, with the editor still open and its error text.
async function addSubField(page, opts) {
  await page.click('#btn-grp-add-sub');
  await page.waitForSelector('#field-editor-modal:not(.hidden)');
  await fillFieldEditor(page, opts);
  return saveFieldEditor(page, opts);
}

async function fillFieldEditor(page, { label, type = 'text', id, required = false, preview = false, options, min, max, step, assumed }) {
  await page.fill('#bld-field-label', label);
  if (id != null) {
    const locked = await page.evaluate(() => document.getElementById('bld-field-id').readOnly);
    if (locked) await page.check('#bld-field-id-manual');
    await page.fill('#bld-field-id', id);
  }
  await page.selectOption('#bld-field-type', type);
  await page.setChecked('#bld-field-required', required);
  await page.setChecked('#bld-field-show-in-preview', preview);
  if (options) await page.fill('#bld-field-options', options.join('\n'));
  if (min != null) await page.fill('#bld-field-min', String(min));
  if (max != null) await page.fill('#bld-field-max', String(max));
  if (step != null) await page.fill('#bld-field-step', String(step));
  if (assumed != null) await page.fill('#bld-field-assumed', String(assumed));
}

async function saveFieldEditor(page, { expectError } = {}) {
  await page.click('#btn-bld-save');
  if (expectError) {
    await page.waitForFunction(() => document.getElementById('field-editor-error').textContent.trim() !== '');
    assert.ok(await page.isVisible('#field-editor-modal'), 'the sub-field editor stays open on an error');
    return (await page.textContent('#field-editor-error')).trim();
  }
  await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
  return '';
}

// Clicks Save Group; returns the error text the group editor shows (the modal stays open) or '' when it closed.
async function saveGroup(page) {
  await page.click('#btn-grp-save');
  await page.waitForFunction(() => document.getElementById('group-editor-modal').classList.contains('hidden')
    || document.getElementById('group-editor-error').textContent.trim() !== '');
  if (await page.isHidden('#group-editor-modal:not(.hidden)')) return '';
  return (await page.textContent('#group-editor-error')).trim();
}

// A mouse drag of a sub-field row (by its six-dot handle) to Y (viewport pixels).
async function dragSubRow(page, label, toY, { steps = 8 } = {}) {
  const box = await subRow(page, label).locator('.builder-drag-handle').boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, toY, { steps });
  await page.mouse.up();
}
async function belowMiddleOfSub(page, label) {
  const box = await subRow(page, label).boundingBox();
  return box.y + box.height * 0.75;
}
async function aboveMiddleOfSub(page, label) {
  const box = await subRow(page, label).boundingBox();
  return box.y + box.height * 0.25;
}

module.exports = {
  groupField, subField, numbered, builderRow, subRow, subLabels, groupLines,
  openGroupEditorNew, openGroupEditorFor, addSubField, fillFieldEditor, saveFieldEditor, saveGroup,
  dragSubRow, belowMiddleOfSub, aboveMiddleOfSub
};
