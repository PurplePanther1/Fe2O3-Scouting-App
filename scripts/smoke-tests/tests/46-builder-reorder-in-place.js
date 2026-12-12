// Reordering fields (the ▲ ▼ arrows and the drag handle) in the form builder updates the list IN PLACE.
//   before   every reorder showed the full-screen "Reordering..." overlay, then blanked the list to "Loading..." and rebuilt
//            every row: a flash, the scroll position jumped back to the top, focus was lost (a second press of the same
//            arrow needed a new click). (The formConfig snapshot that follows a save only drops caches - it never
//            re-rendered the list, so there was no second refresh; the flash was the overlay + blank + rebuild.)
//   now      the rows that are on screen are MOVED: no overlay, no blank list, the same DOM rows, the scroll position stays,
//            the pressed arrow keeps focus (when it reaches the end of the list the row's other arrow takes it), and the
//            order is saved exactly as before (the same write); only a refused save rebuilds the list from what is saved.
//   covers   the team builder (arrows, keyboard repeat, two presses in one tick, drag), a refused save, row buttons that
//            still act on the right row after a move, the admin builder, and the group editor's sub-field list (arrows + drag,
//            Save Group stores the new order).
// Throwaway season 2020 (no official form).

const assert = require('node:assert/strict');
const { signInUI, createTeamUI, formField, readFormConfig, openBuilderFor, builderLabels, deleteTeamAsLastMember } = require('../lib/app');
const G = require('../lib/groups');
const P = require('../lib/reorder-probe');

const SEASON = '2020';
const many = (n) => Array.from({ length: n }, (_, i) => formField(`f${i + 1}`, `Field ${i + 1}`, 'text', { showInPreview: false })).map((f, i) => ({ ...f, sortOrder: i }));
const names = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => `Field ${from + i}`);
const row = (page, label) => G.builderRow(page, label);
const waitLabels = (page, expected) => page.waitForFunction((want) => {
  const got = [...document.querySelectorAll('#builder-field-list .builder-field-label')].map((e) => e.textContent.trim());
  return got.length === want.length && got.every((l, i) => l === want[i]);
}, expected);
const savedLabels = async (page, teamId) => (await readFormConfig(page, teamId, SEASON, 'pitScouting')).fields.map((f) => f.label || f.title);
const waitSaved = (page, teamId, expected) => page.waitForFunction(async ([tid, want]) => {
  const snap = await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get();
  const got = (snap.data().fields || []).map((f) => f.label || f.title);
  return got.length === want.length && got.every((l, i) => l === want[i]);
}, [teamId, expected]);
const scrollAreaTop = (page, listSelector) => page.evaluate((sel) => nearestScrollableAncestor(document.querySelector(sel)).scrollTop, listSelector);
const setScroll = (page, listSelector, y) => page.evaluate(([sel, yy]) => { const s = nearestScrollableAncestor(document.querySelector(sel)); s.scrollTop = yy; return s.scrollTop; }, [listSelector, y]);
const activeInfo = (page) => page.evaluate(() => {
  const a = document.activeElement;
  const r = a && a.closest ? a.closest('.builder-field-item') : null;
  return { title: a && a.title, row: r ? r.querySelector('.builder-field-label').textContent.trim() : null, disabled: !!(a && a.disabled) };
});
const seedConfig = (page, teamId, fields) => page.evaluate(async ([tid, f]) => {
  await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').set({ fields: f, baseVersion: 3, handledVersion: 3, retiredFields: [] });
}, [teamId, fields]);

// What a reorder must look like on screen (probe numbers from lib/reorder-probe.js).
function assertInPlace(p, what, { scrollStart } = {}) {
  assert.equal(p.emptied, false, `${what}: the list is never blank / "Loading..."`);
  assert.equal(p.overlay, 0, `${what}: no full-screen "Reordering..." overlay`);
  assert.equal(p.renders, 0, `${what}: the list is not rebuilt`);
  assert.equal(p.rowsKept, p.rowsBefore, `${what}: every row is the same DOM element as before (moved, not replaced)`);
  if (scrollStart != null) assert.ok(p.scrollMin === scrollStart && p.scrollMax === scrollStart && p.scrollEnd === scrollStart, `${what}: the scroll position stays (${scrollStart}; saw ${p.scrollMin}..${p.scrollMax}, ended ${p.scrollEnd})`);
}

async function mouseDrag(page, handle, toY) {
  const box = await handle.boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, toY, { steps: 8 });
  await page.mouse.up();
}

module.exports = {
  name: 'form builder: reordering (arrows, keyboard, drag) moves rows in place - no overlay / blank list / scroll jump / lost focus; refused save; row buttons; admin builder; group editor sub-fields',
  async run(ctx) {
    const admin = await ctx.adminUser();
    const captain = await ctx.makeUser('Captain Reorder');
    const cap = await ctx.newPage('captain');
    await cap.setViewportSize({ width: 900, height: 620 });
    await signInUI(cap, captain);
    await createTeamUI(cap, 'Reorder Team');
    const teamId = await cap.evaluate(() => currentTeamData.id);
    await seedConfig(cap, teamId, many(14));
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, names(1, 14));
    const LIST = '#builder-field-list';
    // Chromium's scroll anchoring can keep a moved row in view by itself; Safari has none. Switch it off so what the
    // checks below see is this code's own doing.
    await cap.addStyleTag({ content: '* { overflow-anchor: none !important; }' });

    // ============ arrow: one press ============
    const start = await setScroll(cap, LIST, 260);
    assert.ok(start > 100, `the list scrolls (${start})`);
    await cap.waitForTimeout(300);
    const heightBefore = await cap.evaluate(() => document.getElementById('builder-field-list').offsetHeight);
    await P.installProbe(cap, { listSelector: LIST });
    await row(cap, 'Field 8').locator('.btn-move-up').click();
    const order1 = ['Field 1', 'Field 2', 'Field 3', 'Field 4', 'Field 5', 'Field 6', 'Field 8', 'Field 7', ...names(9, 14)];
    await waitLabels(cap, order1);
    await waitSaved(cap, teamId, order1);
    await cap.waitForTimeout(400); // the snapshot that follows the save has arrived
    let p = await P.readProbe(cap);
    assertInPlace(p, '▲ press', { scrollStart: start });
    assert.ok(p.minHeight >= heightBefore - 1, `the list never got shorter (${p.minHeight} vs ${heightBefore})`);
    assert.ok(p.snapshots >= 1, 'the save\'s own snapshot did arrive (and re-rendered nothing)');
    assert.deepEqual(await activeInfo(cap), { title: 'Move up', row: 'Field 8', disabled: false }, 'focus stays on the arrow that was pressed');
    const cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(cfg.fields.map((f) => f.sortOrder), cfg.fields.map((_, i) => i), 'sortOrder renumbered, as before');
    assert.equal(cfg.baseVersion, 3, 'the version bookkeeping next to the fields is untouched');
    assert.equal(cfg.handledVersion, 3);

    // ============ keyboard: the focused arrow can be pressed again and again ============
    for (let i = 0; i < 6; i++) await cap.keyboard.press('Enter');
    const atTop = ['Field 8', 'Field 1', 'Field 2', 'Field 3', 'Field 4', 'Field 5', 'Field 6', 'Field 7', ...names(9, 14)];
    await waitLabels(cap, atTop);
    await waitSaved(cap, teamId, atTop);
    assert.equal(await row(cap, 'Field 8').evaluate((r) => {
      const box = r.getBoundingClientRect();
      const area = nearestScrollableAncestor(r.parentElement).getBoundingClientRect();
      return box.top >= area.top - 1 && box.bottom <= area.bottom + 1;
    }), true, 'a row that moved out of the visible part is followed by the scrolling area (it is on screen at the top)');
    assert.equal(await cap.evaluate(() => document.querySelector('#builder-field-list .builder-field-item .btn-move-up').disabled), true, 'the first row\'s ▲ is disabled');
    assert.deepEqual(await activeInfo(cap), { title: 'Move down', row: 'Field 8', disabled: false }, 'at the top the row\'s other arrow takes the focus (a disabled button cannot hold it)');
    await cap.keyboard.press('Enter');
    const down1 = ['Field 1', 'Field 8', 'Field 2', 'Field 3', 'Field 4', 'Field 5', 'Field 6', 'Field 7', ...names(9, 14)];
    await waitLabels(cap, down1);
    assert.deepEqual(await activeInfo(cap), { title: 'Move down', row: 'Field 8', disabled: false }, '▼ keeps the focus too');
    const upStates = await cap.evaluate(() => [...document.querySelectorAll('#builder-field-list .builder-field-item')].slice(0, 3).map((r) => r.querySelector('.btn-move-up').disabled));
    assert.deepEqual(upStates, [true, false, false], 'the arrows follow the new positions (only the first row\'s ▲ is disabled)');
    await waitSaved(cap, teamId, down1);

    // the row's own buttons act on the row's NEW position (Edit / Copy), not the one it was drawn at
    await row(cap, 'Field 8').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal(await cap.inputValue('#bld-field-label'), 'Field 8', 'Edit opens the moved field');
    await cap.click('#btn-bld-cancel');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await row(cap, 'Field 8').locator('[data-builder-action="copy"]').click();
    await waitLabels(cap, ['Field 1', 'Field 8', 'Field 8 (copy)', 'Field 2', 'Field 3', 'Field 4', 'Field 5', 'Field 6', 'Field 7', ...names(9, 14)]);
    // back to the plain 14
    await seedConfig(cap, teamId, many(14));
    await cap.reload();
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await cap.setViewportSize({ width: 900, height: 620 });
    await waitLabels(cap, names(1, 14));

    // ============ two presses before anything has finished ============
    await row(cap, 'Field 3').scrollIntoViewIfNeeded();
    await cap.evaluate(() => { const b = [...document.querySelectorAll('#builder-field-list .builder-field-item')][2].querySelector('.btn-move-down'); b.click(); b.click(); });
    const twice = ['Field 1', 'Field 2', 'Field 4', 'Field 5', 'Field 3', ...names(6, 14)];
    await waitLabels(cap, twice);
    await waitSaved(cap, teamId, twice);

    // ============ drag ============
    await row(cap, 'Field 9').scrollIntoViewIfNeeded();
    await cap.waitForTimeout(300);
    const dragStart = await scrollAreaTop(cap, LIST);
    await P.installProbe(cap, { listSelector: LIST });
    const targetY = (await row(cap, 'Field 8').boundingBox()).y + 4; // just inside the top of Field 8: drop above it
    await mouseDrag(cap, row(cap, 'Field 10').locator('.builder-drag-handle'), targetY);
    const afterDrag = ['Field 1', 'Field 2', 'Field 4', 'Field 5', 'Field 3', 'Field 6', 'Field 7', 'Field 10', 'Field 8', 'Field 9', ...names(11, 14)];
    await waitLabels(cap, afterDrag);
    await waitSaved(cap, teamId, afterDrag);
    p = await P.readProbe(cap);
    assertInPlace(p, 'drag', { scrollStart: dragStart });
    assert.equal(await cap.locator('.builder-drop-indicator').count(), 0, 'the drop line is gone');
    // the dragged row's buttons still act on it
    await row(cap, 'Field 10').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal(await cap.inputValue('#bld-field-label'), 'Field 10', 'Edit on a dragged row opens that field');
    await cap.click('#btn-bld-cancel');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    // the arrows follow the new positions: the dragged row can go back up one
    await row(cap, 'Field 10').locator('.btn-move-up').click();
    const afterUp = ['Field 1', 'Field 2', 'Field 4', 'Field 5', 'Field 3', 'Field 6', 'Field 10', 'Field 7', 'Field 8', 'Field 9', ...names(11, 14)];
    await waitSaved(cap, teamId, afterUp);

    // ============ a refused save: the list is put back to what is saved, with a message that clears itself ============
    await cap.evaluate(() => {
      window.__realWrite = writeBuilderFields;
      window.writeBuilderFields = () => { window.writeBuilderFields = window.__realWrite; return Promise.reject(new Error('permission-denied (simulated)')); };
    });
    await row(cap, 'Field 5').locator('.btn-move-down').click();
    await cap.waitForFunction(() => document.getElementById('builder-error').textContent.trim() !== '');
    assert.match(await cap.textContent('#builder-error'), /could not save the new order/i);
    await waitLabels(cap, afterUp); // the list shows what is really saved again
    assert.deepEqual(await savedLabels(cap, teamId), afterUp, 'nothing was written');
    await cap.waitForFunction(() => document.getElementById('builder-error').textContent.trim() === '', null, { timeout: 9000 }); // auto-clears (js/inline-messages.js)
    // and reordering works again afterwards
    await row(cap, 'Field 5').locator('.btn-move-down').click();
    await waitSaved(cap, teamId, ['Field 1', 'Field 2', 'Field 4', 'Field 3', 'Field 5', 'Field 6', 'Field 10', 'Field 7', 'Field 8', 'Field 9', ...names(11, 14)]);

    // ============ group editor: sub-field arrows + drag move rows in place ============
    const subs = Array.from({ length: 10 }, (_, i) => G.subField(`s${i + 1}`, `Sub ${i + 1}`, 'text'));
    await seedConfig(cap, teamId, G.numbered([G.groupField('grp', 'My group', subs), formField('xa', 'X A', 'text', { showInPreview: false })]));
    await cap.reload();
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await cap.setViewportSize({ width: 900, height: 620 });
    await G.openGroupEditorFor(cap, 'My group');
    const SUBS = '#group-editor-subfields';
    const waitSub = (order) => cap.waitForFunction((w) => {
      const got = [...document.querySelectorAll('#group-editor-subfields .builder-sub-item .builder-field-label')].map((e) => e.textContent.trim());
      return got.length === w.length && got.every((l, i) => l === w[i]);
    }, order.map((n) => `Sub ${n}`));
    await G.subRow(cap, 'Sub 5').scrollIntoViewIfNeeded();
    await cap.waitForTimeout(300);
    const gStart = await scrollAreaTop(cap, SUBS);
    await P.installProbe(cap, { listSelector: SUBS });
    await G.subRow(cap, 'Sub 5').locator('.btn-move-up').click();
    await waitSub([1, 2, 3, 5, 4, 6, 7, 8, 9, 10]);
    p = await P.readProbe(cap);
    assert.equal(p.emptied, false, 'group editor ▲: the sub-field list is never blank');
    assert.equal(p.rowsKept, p.rowsBefore, 'group editor ▲: the same rows, moved');
    assert.equal(p.scrollEnd, gStart, 'group editor ▲: the scroll position stays');
    assert.deepEqual(await activeInfo(cap), { title: 'Move up', row: 'Sub 5', disabled: false }, 'group editor ▲: focus stays on the pressed arrow');
    await cap.keyboard.press('Enter');
    await cap.keyboard.press('Enter');
    await waitSub([1, 5, 2, 3, 4, 6, 7, 8, 9, 10]);
    assert.deepEqual(await activeInfo(cap), { title: 'Move up', row: 'Sub 5', disabled: false }, 'group editor: the same arrow can be pressed again from the keyboard');
    // the moved row's buttons act on it: Edit opens that sub-field
    await G.subRow(cap, 'Sub 5').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal(await cap.inputValue('#bld-field-label'), 'Sub 5', 'Edit on a moved sub-field opens that sub-field');
    await cap.click('#btn-bld-cancel');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    // drag
    await G.subRow(cap, 'Sub 8').scrollIntoViewIfNeeded();
    await cap.waitForTimeout(300);
    const gDragStart = await scrollAreaTop(cap, SUBS);
    await P.installProbe(cap, { listSelector: SUBS });
    await G.dragSubRow(cap, 'Sub 8', (await G.subRow(cap, 'Sub 6').boundingBox()).y + 4);
    await waitSub([1, 5, 2, 3, 4, 8, 6, 7, 9, 10]);
    p = await P.readProbe(cap);
    assert.equal(p.emptied, false, 'group editor drag: the list is never blank');
    assert.equal(p.rowsKept, p.rowsBefore, 'group editor drag: the same rows, moved');
    assert.equal(p.scrollEnd, gDragStart, 'group editor drag: the scroll position stays');
    assert.equal(await cap.locator('.builder-drop-indicator').count(), 0);
    // the draft is only the draft: nothing saved until Save Group; then the new order is stored
    const stored = (await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields[0].fields.map((s) => s.id);
    assert.deepEqual(stored, subs.map((s) => s.id), 'nothing is written by reordering in the editor');
    assert.equal(await G.saveGroup(cap), '', 'Save Group');
    await cap.waitForFunction(async (tid) => {
      const snap = await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get();
      return snap.data().fields[0].fields.map((s) => s.id).join(',') === 's1,s5,s2,s3,s4,s8,s6,s7,s9,s10';
    }, teamId);
    assert.deepEqual((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).retiredFields, [], 'a pure reorder retires nothing');

    // ============ admin builder (the draft): same in-place behaviour ============
    const adm = await ctx.newPage('admin');
    await adm.setViewportSize({ width: 900, height: 620 });
    await signInUI(adm, admin);
    await adm.click('#btn-open-admin-from-team');
    await adm.waitForSelector('#builder-modal:not(.hidden)');
    await adm.selectOption('#builder-season-select', SEASON);
    await adm.waitForFunction(() => currentBuilderSeason === '2020' && adminDrafts.has('2020_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    const draftLabels = await builderLabels(adm);
    assert.ok(draftLabels.length >= 4);
    await P.installProbe(adm, { listSelector: LIST });
    await row(adm, draftLabels[2]).locator('.btn-move-up').click();
    const expected = [draftLabels[0], draftLabels[2], draftLabels[1], ...draftLabels.slice(3)];
    await waitLabels(adm, expected);
    p = await P.readProbe(adm);
    assertInPlace(p, 'admin ▲');
    assert.deepEqual(await adm.evaluate(() => adminDrafts.get('2020_pitScouting').fields.map((f) => f.label || f.title)), expected, 'the draft has the new order');
    assert.deepEqual(await activeInfo(adm), { title: 'Move up', row: draftLabels[2], disabled: false }, 'admin: focus stays on the arrow');
    await adm.waitForFunction(() => document.getElementById('admin-save-state').textContent.trim() === 'Draft saved');
    assert.equal(await adm.evaluate(async () => (await db.collection('officialForms').doc('2020_pitScouting').get()).exists), false, 'reordering publishes nothing');
    await adm.click('#btn-admin-reset');
    await adm.waitForFunction(() => /built-in default/.test(document.getElementById('admin-draft-state').textContent));
    await adm.click('#btn-builder-close');
    await adm.waitForSelector('#builder-modal', { state: 'hidden' });

    await deleteTeamAsLastMember(cap);
  }
};
