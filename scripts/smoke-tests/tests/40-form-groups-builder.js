// "Group" fields (multi-part questions) in the form builder (js/form-builder.js), team builder AND admin builder.
// A group = ONE entry in the form's fields list { id, type: 'group', title, fields: [2+ sub-fields] }; a sub-field is a
// normal field of any type but group (no nesting) with its own id / label / required / options / counter settings.
//   add          "+ Add Group": title (the id follows it until "Edit ID manually"), sub-fields added through the field
//                editor; saving needs a title and at least 2 sub-fields; nothing is written until Save Group
//   edit         title, add / edit / copy / remove / reorder (arrows AND drag) the sub-fields in the group editor
//   copy         a whole group: new group id + new id for EVERY sub-field (not an active id, not a retired one)
//   remove       the group's sub-fields are retired (one retiredFields entry each, with the group's title) exactly like
//                removing a field; removing one sub-field (Save Group) retires just that one
//   reorder      arrows and drag move WHOLE groups; sub-fields only move inside their group
//   one id space group ids + sub-field ids + plain field ids are unique, and never a retired id
//   counter      the min = max / assumed-value warnings apply to a counter sub-field
//   preview      "Show in preview" is per sub-field and counts toward the cap of 6
//   caps         a friendly error before a write that would break a firestore.rules list cap (100 official, 200 retired)
// Throwaway season 2020 (no official form).

const assert = require('node:assert/strict');
const { signInUI, createTeamUI, formField, readFormConfig, openBuilderFor, closeBuilder, builderLabels, deleteTeamAsLastMember } = require('../lib/app');
const G = require('../lib/groups');

const SEASON = '2020';
const ids = (fields) => (fields || []).map((f) => f.id);
const subIds = (group) => (group.fields || []).map((s) => s.id);
const waitLabels = (page, expected) => page.waitForFunction((want) => {
  const got = [...document.querySelectorAll('#builder-field-list .builder-field-label')].map((e) => e.textContent.trim());
  return got.length === want.length && got.every((l, i) => l === want[i]);
}, expected);
const waitSubLabels = (page, expected) => page.waitForFunction((want) => {
  const got = [...document.querySelectorAll('#group-editor-subfields .builder-sub-item .builder-field-label')].map((e) => e.textContent.trim());
  return got.length === want.length && got.every((l, i) => l === want[i]);
}, expected);
const confirmProceed = async (page) => {
  await page.waitForSelector('#generic-confirm-modal:not(.hidden)');
  await page.click('#btn-generic-confirm-proceed');
  await page.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
};
const handleOf = (page, label) => G.builderRow(page, label).locator('.builder-drag-handle');
async function mouseDrag(page, fromLabel, toY, { release = true } = {}) {
  const box = await handleOf(page, fromLabel).boundingBox();
  const x = box.x + box.width / 2;
  await page.mouse.move(x, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, toY, { steps: 8 });
  if (release) await page.mouse.up();
}
const belowMiddleOf = async (page, label) => { const b = await G.builderRow(page, label).boundingBox(); return b.y + b.height * 0.75; };
const aboveMiddleOf = async (page, label) => { const b = await G.builderRow(page, label).boundingBox(); return b.y + b.height * 0.25; };

module.exports = {
  name: 'form builder: groups (multi-part questions) - add / edit / copy / remove / reorder, sub-fields, retiring, id space, counter warnings, preview cap, caps, layout; team + admin builder',
  async run(ctx) {
    const admin = await ctx.adminUser();
    const captain = await ctx.makeUser('Captain Groups');
    const cap = await ctx.newPage('captain');
    await signInUI(cap, captain);
    await createTeamUI(cap, 'Groups Builder Team');
    const teamId = await cap.evaluate(() => currentTeamData.id);

    const seed = G.numbered([
      formField('a', 'Field A', 'text', { showInPreview: false }),
      formField('b', 'Field B', 'text', { showInPreview: false })
    ]);
    const retiredSeed = [formField('oldGone', 'Old gone field', 'text')];
    await cap.evaluate(async ([tid, fields, retiredFields]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting')
        .set({ fields, baseVersion: 3, handledVersion: 3, retiredFields });
    }, [teamId, seed, retiredSeed]);
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B']);

    // ============ add a group ============
    assert.equal(await cap.locator('#btn-builder-add-group').count(), 1, '+ Add Group is next to + Add Field');
    await G.openGroupEditorNew(cap);
    assert.equal((await cap.textContent('#group-editor-heading')).trim(), 'Add Group');
    assert.equal(await cap.evaluate(() => document.getElementById('bld-group-id').readOnly), true, 'a new group\'s id is locked and follows the title');
    await cap.fill('#bld-group-title', 'How many game elements do you score in auto?');
    assert.equal(await cap.inputValue('#bld-group-id'), 'howManyGameElementsDoYouScoreInAuto', 'the id follows the title');
    await cap.fill('#bld-group-title', 'Auto elements');
    assert.equal(await cap.inputValue('#bld-group-id'), 'autoElements');
    // needs sub-fields: 0 and 1 are refused with a plain message, nothing written
    assert.equal(await G.saveGroup(cap), 'A group needs at least 2 sub-fields. Add another one.');
    await G.addSubField(cap, { label: 'Specimens', type: 'counter', min: 0, max: 20, step: 1 });
    await waitSubLabels(cap, ['Specimens']);
    assert.equal(await G.saveGroup(cap), 'A group needs at least 2 sub-fields. Add another one.');
    assert.equal((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields.length, 2, 'nothing was written');
    // a title is required
    await cap.fill('#bld-group-title', '   ');
    await G.addSubField(cap, { label: 'Samples', type: 'counter', min: 0, step: 1, required: true });
    await waitSubLabels(cap, ['Specimens', 'Samples']);
    assert.equal(await G.saveGroup(cap), 'Group title is required.');
    await cap.fill('#bld-group-title', 'Auto elements');
    // the sub-field editor has no "group" type (no nesting)
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal((await cap.textContent('#field-editor-title')).trim(), 'Add Sub-field');
    assert.equal((await cap.textContent('#btn-bld-save')).trim(), 'Save Sub-field');
    assert.deepEqual(await cap.$$eval('#bld-field-type option', (os) => os.map((o) => o.value)), ['dropdown', 'text', 'number', 'counter', 'textarea', 'buttonGroup'], 'no group type in the sub-field editor');
    await cap.click('#btn-bld-cancel-inline');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    assert.equal(await G.saveGroup(cap), '');
    await waitLabels(cap, ['Field A', 'Field B', 'Auto elements']);
    let cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElements']);
    let grp = cfg.fields[2];
    assert.equal(grp.type, 'group');
    assert.equal(grp.title, 'Auto elements');
    assert.equal(grp.sortOrder, 2);
    assert.deepEqual(subIds(grp), ['specimens', 'samples']);
    assert.deepEqual(grp.fields.map((s) => s.type), ['counter', 'counter']);
    assert.deepEqual(grp.fields.map((s) => s.required), [false, true], 'required is per sub-field');
    assert.ok(grp.fields.every((s) => !('sortOrder' in s)), 'sub-fields carry no sortOrder (their order is the list order)');
    assert.deepEqual([grp.fields[0].min, grp.fields[0].max, grp.fields[0].step], [0, 20, 1], 'counter settings are per sub-field');
    assert.equal(cfg.baseVersion, 3, 'baseVersion survives (merge write)');
    assert.equal(cfg.handledVersion, 3);
    assert.deepEqual(ids(cfg.retiredFields), ['oldGone'], 'retiredFields untouched');
    // the row: title, "Group • 2 sub-fields", the sub-fields indented underneath
    assert.equal((await G.builderRow(cap, 'Auto elements').locator('.builder-field-meta').first().textContent()).trim(), 'Group • 2 sub-fields');
    assert.deepEqual(await G.groupLines(cap, 'Auto elements'), [
      { label: 'Specimens', meta: 'Counter (+/-)' },
      { label: 'Samples', meta: 'Counter (+/-) • Required' }
    ]);
    assert.equal(await cap.locator('#builder-field-list .builder-field-item').count(), 3, 'a group is ONE row (sub-fields are lines inside it)');

    // ============ edit: title, add / edit / copy / reorder / remove sub-fields ============
    await G.openGroupEditorFor(cap, 'Auto elements');
    assert.equal((await cap.textContent('#group-editor-heading')).trim(), 'Edit Group');
    assert.equal(await cap.inputValue('#bld-group-title'), 'Auto elements');
    assert.equal(await cap.evaluate(() => document.getElementById('bld-group-id').readOnly), true, 'a SAVED group id is locked (see test 45)');
    await waitSubLabels(cap, ['Specimens', 'Samples']);
    await cap.fill('#bld-group-title', 'Elements scored in auto');
    // Edit a sub-field: label + required, kept in place
    await G.subRow(cap, 'Samples').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal((await cap.textContent('#field-editor-title')).trim(), 'Edit Sub-field');
    assert.equal(await cap.inputValue('#bld-field-id'), 'samples');
    await cap.fill('#bld-field-label', 'Samples (auto)');
    await G.saveFieldEditor(cap);
    await waitSubLabels(cap, ['Specimens', 'Samples (auto)']);
    // add a dropdown sub-field with a preview flag, then a text sub-field
    await G.addSubField(cap, { label: 'Park', type: 'dropdown', options: ['Yes', 'No'], preview: true });
    await G.addSubField(cap, { label: 'Remarks', type: 'text' });
    await waitSubLabels(cap, ['Specimens', 'Samples (auto)', 'Park', 'Remarks']);
    // arrows: Remarks up twice
    await G.subRow(cap, 'Remarks').locator('.btn-move-up').click();
    await G.subRow(cap, 'Remarks').locator('.btn-move-up').click();
    await waitSubLabels(cap, ['Specimens', 'Remarks', 'Samples (auto)', 'Park']);
    assert.ok(await G.subRow(cap, 'Specimens').locator('.btn-move-up').isDisabled(), 'first row: up is disabled');
    assert.ok(await G.subRow(cap, 'Park').locator('.btn-move-down').isDisabled(), 'last row: down is disabled');
    // drag: Park above Remarks (mouse)
    await G.dragSubRow(cap, 'Park', await G.aboveMiddleOfSub(cap, 'Remarks'));
    await waitSubLabels(cap, ['Specimens', 'Park', 'Remarks', 'Samples (auto)']);
    // drag Specimens to the very end
    await G.dragSubRow(cap, 'Specimens', (await G.belowMiddleOfSub(cap, 'Samples (auto)')) + 25);
    await waitSubLabels(cap, ['Park', 'Remarks', 'Samples (auto)', 'Specimens']);
    // nothing was written while editing (all of it is a draft)
    assert.deepEqual(subIds((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields[2]), ['specimens', 'samples'], 'the group editor writes nothing until Save Group');
    // a closed-with-changes editor asks first; Cancel in the question keeps the editor
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    assert.equal((await cap.textContent('#generic-confirm-title')).trim(), 'Discard changes?');
    await cap.click('#btn-generic-confirm-cancel');
    await cap.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
    assert.ok(await cap.isVisible('#group-editor-modal'), 'the editor stayed open');
    // copy a sub-field: right below it, "<label> (copy)", a fresh id, same type/options
    await G.subRow(cap, 'Park').locator('[data-builder-action="copy-sub"]').click();
    await waitSubLabels(cap, ['Park', 'Park (copy)', 'Remarks', 'Samples (auto)', 'Specimens']);
    // remove it again (a sub-field only added in this draft is just gone, nothing retired for it)
    await G.subRow(cap, 'Park (copy)').locator('[data-builder-action="remove-sub"]').click();
    await waitSubLabels(cap, ['Park', 'Remarks', 'Samples (auto)', 'Specimens']);
    // remove an ORIGINAL sub-field (Specimens) - retired on Save
    await G.subRow(cap, 'Specimens').locator('[data-builder-action="remove-sub"]').click();
    await waitSubLabels(cap, ['Park', 'Remarks', 'Samples (auto)']);
    assert.equal(await G.saveGroup(cap), '');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    grp = cfg.fields[2];
    assert.equal(grp.id, 'autoElements', 'the id is unchanged');
    assert.equal(grp.title, 'Elements scored in auto');
    assert.deepEqual(subIds(grp), ['park', 'remarks', 'samples']);
    assert.equal(grp.fields[2].label, 'Samples (auto)');
    assert.equal(grp.fields[0].showInPreview, true);
    assert.deepEqual(grp.fields[0].options, ['Yes', 'No']);
    assert.deepEqual(ids(cfg.retiredFields), ['oldGone', 'specimens'], 'the removed sub-field was retired (appended after the older one)');
    const retiredSpecimens = cfg.retiredFields[1];
    assert.equal(retiredSpecimens.label, 'Specimens');
    assert.equal(retiredSpecimens.type, 'counter');
    assert.equal(retiredSpecimens.groupTitle, 'Auto elements', 'the retired definition keeps the title of the group it was in');
    assert.equal(retiredSpecimens.max, 20, 'the full definition is kept');
    assert.equal(cfg.baseVersion, 3);
    assert.equal(cfg.handledVersion, 3);

    // ============ id space ============
    await G.openGroupEditorFor(cap, 'Elements scored in auto');
    // a sub-field with the id of a plain field / of the group / of a retired field / of another sub-field is refused
    for (const [badId, why] of [['a', 'a plain field'], ['autoElements', 'the group itself'], ['park', 'another sub-field'], ['specimens', 'a RETIRED field']]) {
      await cap.click('#btn-grp-add-sub');
      await cap.waitForSelector('#field-editor-modal:not(.hidden)');
      await G.fillFieldEditor(cap, { label: `X ${why}`, id: badId });
      const message = await G.saveFieldEditor(cap, { expectError: true });
      assert.match(message, new RegExp(`"${badId}"`), `${why}: the message names the id`);
      assert.match(message, why === 'a RETIRED field' ? /deleted/ : /unique/, `${why}: ${message}`);
      await cap.click('#btn-bld-cancel-inline');
      await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    }
    assert.deepEqual(await G.subLabels(cap), ['Park', 'Remarks', 'Samples (auto)'], 'none of those were added');
    // the group's own id: a plain field's id, a sub-field's id and a retired id are refused on Save Group
    // (a saved group's id is locked, so a NEW group with a hand-typed id is used for this)
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    await G.openGroupEditorNew(cap);
    await cap.fill('#bld-group-title', 'Temp group');
    await G.addSubField(cap, { label: 'T one', type: 'text' });
    await G.addSubField(cap, { label: 'T two', type: 'text' });
    await cap.check('#bld-group-id-manual');
    for (const badId of ['a', 'park', 'specimens']) {
      await cap.fill('#bld-group-id', badId);
      const message = await G.saveGroup(cap);
      assert.match(message, new RegExp(`"${badId}"`), `group id ${badId} refused: ${message}`);
    }
    await cap.fill('#bld-group-id', 'bad id');
    assert.match(await G.saveGroup(cap), /Group ID must start with a letter/);
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    await cap.click('#btn-generic-confirm-proceed'); // Discard the temp group
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    // a plain (top-level) field cannot take a sub-field's id either
    await cap.click('#btn-builder-add-field');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal((await cap.textContent('#field-editor-title')).trim(), 'Add Field');
    assert.equal((await cap.textContent('#btn-bld-save')).trim(), 'Save Field', 'the field editor is back to a plain field');
    await G.fillFieldEditor(cap, { label: 'Dup', id: 'remarks' });
    assert.match(await G.saveFieldEditor(cap, { expectError: true }), /"remarks".*unique/, 'a sub-field\'s id is taken for plain fields too');
    await G.fillFieldEditor(cap, { label: 'Dup', id: 'autoElements' });
    assert.match(await G.saveFieldEditor(cap, { expectError: true }), /"autoElements".*unique/, 'a group id is taken too');
    await cap.click('#btn-bld-cancel-inline');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    assert.deepEqual(ids((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields), ['a', 'b', 'autoElements'], 'nothing was added');

    // ============ counter warnings on a counter sub-field ============
    await G.openGroupEditorFor(cap, 'Elements scored in auto');
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await G.fillFieldEditor(cap, { label: 'Same', type: 'counter', min: 5, max: 5 });
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    assert.match(await cap.textContent('#generic-confirm-message'), /Minimum and maximum are the same.*Save anyway\?/, 'min = max warns on a sub-field too');
    await cap.click('#btn-generic-confirm-cancel'); // Go back
    await cap.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
    assert.ok(await cap.isVisible('#field-editor-modal'), 'Go back keeps the sub-field editor open');
    await cap.fill('#bld-field-min', '0');
    await cap.fill('#bld-field-max', '10');
    await cap.fill('#bld-field-assumed', '15'); // more than one step above the max
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    assert.match(await cap.textContent('#generic-confirm-message'), /assumed value is outside the minimum-maximum range/);
    await confirmProceed(cap); // Save anyway
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await waitSubLabels(cap, ['Park', 'Remarks', 'Samples (auto)', 'Same']);
    await G.subRow(cap, 'Same').locator('[data-builder-action="remove-sub"]').click();
    await cap.click('#btn-grp-cancel-inline'); // draft differs? no: add + remove = same as opened
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });

    // ============ preview cap: sub-fields count one by one ============
    // the form has 1 preview sub-field (Park). Fill up to 6 with sub-fields, the 7th is refused.
    await G.openGroupEditorFor(cap, 'Elements scored in auto');
    for (let i = 1; i <= 5; i++) await G.addSubField(cap, { label: `P${i}`, type: 'text', preview: true });
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await G.fillFieldEditor(cap, { label: 'P6', type: 'text', preview: true });
    assert.match(await G.saveFieldEditor(cap, { expectError: true }), /Up to 6 fields can be shown in the preview/, 'the 7th preview field (across the whole form) is refused');
    await cap.setChecked('#bld-field-show-in-preview', false);
    await G.saveFieldEditor(cap);
    // copying a preview sub-field with the cap full: the copy is out of the preview
    await G.subRow(cap, 'P5').locator('[data-builder-action="copy-sub"]').click();
    await waitSubLabels(cap, ['Park', 'Remarks', 'Samples (auto)', 'P1', 'P2', 'P3', 'P4', 'P5', 'P5 (copy)', 'P6']);
    assert.equal(await G.saveGroup(cap), '');
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    grp = cfg.fields[2];
    assert.equal(grp.fields.filter((s) => s.showInPreview !== false).length, 6, 'exactly 6 preview sub-fields');
    assert.equal(grp.fields.find((s) => s.id === 'p5Copy').showInPreview, false, 'the copy was added with Show in preview off (cap full)');
    // a plain field cannot be added to the preview now (the sub-fields use the whole cap)
    await cap.click('#btn-builder-add-field');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await G.fillFieldEditor(cap, { label: 'Plain', type: 'text', preview: true });
    assert.match(await G.saveFieldEditor(cap, { expectError: true }), /Up to 6 fields can be shown in the preview/);
    await cap.click('#btn-bld-cancel-inline');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    // trim the group back to 3 sub-fields so the next steps are small
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      const fields = snap.data().fields.map((f) => (f.type === 'group' ? { ...f, fields: f.fields.filter((s) => ['park', 'remarks', 'samples'].includes(s.id)) } : f));
      await ref.set({ fields }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto']);

    // ============ copy a whole group ============
    await G.builderRow(cap, 'Elements scored in auto').locator('[data-builder-action="copy"]').click();
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto', 'Elements scored in auto (copy)']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElements', 'autoElementsCopy'], 'directly below the original');
    const copy = cfg.fields[3];
    assert.equal(copy.type, 'group');
    assert.equal(copy.title, 'Elements scored in auto (copy)');
    assert.deepEqual(subIds(copy), ['parkCopy', 'remarksCopy', 'samplesCopy'], 'every sub-field got a NEW id');
    assert.deepEqual(copy.fields.map((s) => s.label), ['Park', 'Remarks', 'Samples (auto)'], 'sub-field labels are unchanged');
    assert.deepEqual(copy.fields[0].options, ['Yes', 'No']);
    assert.equal(copy.fields[0].showInPreview, true, 'the preview cap (6) is not full any more: the copy keeps the setting');
    assert.deepEqual(cfg.fields.map((f) => f.sortOrder), [0, 1, 2, 3]);
    assert.equal(cfg.baseVersion, 3);
    assert.deepEqual(ids(cfg.retiredFields), ['oldGone', 'specimens'], 'retiredFields untouched by a copy');
    // a second copy of the original: next free ids; a copy of the copy
    await G.builderRow(cap, 'Elements scored in auto').locator('[data-builder-action="copy"]').click();
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto', 'Elements scored in auto (copy)', 'Elements scored in auto (copy)']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElements', 'autoElementsCopy2', 'autoElementsCopy']);
    assert.deepEqual(subIds(cfg.fields[3]), ['parkCopy2', 'remarksCopy2', 'samplesCopy2']);
    const allIds = cfg.fields.flatMap((f) => [f.id, ...subIds(f)]);
    assert.equal(new Set(allIds).size, allIds.length, 'every id on the form is unique');
    // preview cap full -> a copy's sub-fields are off
    assert.equal(cfg.fields.flatMap((f) => (f.type === 'group' ? f.fields : [f])).filter((f) => f.showInPreview !== false).length <= 6, true, 'never more than 6 in the preview');
    // a COPY made while a retired id is the next free one skips it
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      await ref.set({ retiredFields: [...snap.data().retiredFields, { id: 'a_x', label: 'x', type: 'text' }, { id: 'aCopy', label: 'Old A copy', type: 'text' }] }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await G.builderRow(cap, 'Field A').locator('[data-builder-action="copy"]').click();
    await waitLabels(cap, ['Field A', 'Field A (copy)', 'Field B', 'Elements scored in auto', 'Elements scored in auto (copy)', 'Elements scored in auto (copy)']);
    assert.equal((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields[1].id, 'aCopy2', 'a plain copy still skips a retired id');
    // tidy: remove the extra rows
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      await ref.set({ fields: snap.data().fields.filter((f) => ['a', 'b', 'autoElements', 'autoElementsCopy'].includes(f.id)).map((f, i) => ({ ...f, sortOrder: i })) }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto', 'Elements scored in auto (copy)']);

    // ============ reorder WHOLE groups: arrows + drag ============
    await G.builderRow(cap, 'Elements scored in auto (copy)').locator('.btn-move-up').click();
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto (copy)', 'Elements scored in auto']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElementsCopy', 'autoElements'], 'the arrow moved the whole group');
    assert.deepEqual(subIds(cfg.fields[2]), ['parkCopy', 'remarksCopy', 'samplesCopy'], 'its sub-fields travelled with it');
    assert.equal(cfg.baseVersion, 3);
    assert.deepEqual(ids(cfg.retiredFields).slice(0, 2), ['oldGone', 'specimens'], 'retiredFields survive a reorder');
    // drag the (copy) group above Field A
    await mouseDrag(cap, 'Elements scored in auto (copy)', await aboveMiddleOf(cap, 'Field A'));
    await waitLabels(cap, ['Elements scored in auto (copy)', 'Field A', 'Field B', 'Elements scored in auto']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['autoElementsCopy', 'a', 'b', 'autoElements'], 'a drag moves the whole group');
    assert.deepEqual(subIds(cfg.fields[0]), ['parkCopy', 'remarksCopy', 'samplesCopy']);
    assert.deepEqual(cfg.fields.map((f) => f.sortOrder), [0, 1, 2, 3]);
    // while dragging a group, the drop line is shown and sub-field lines do not act as rows
    await mouseDrag(cap, 'Field B', await belowMiddleOf(cap, 'Elements scored in auto'), { release: false });
    assert.equal(await cap.locator('#builder-field-list .builder-drop-indicator').count(), 1);
    await cap.keyboard.press('Escape');
    await cap.mouse.up();
    assert.equal(await cap.locator('#builder-field-list .builder-drop-indicator').count(), 0);
    assert.deepEqual(await builderLabels(cap), ['Elements scored in auto (copy)', 'Field A', 'Field B', 'Elements scored in auto']);

    // ============ remove a group: every sub-field retired, group gone ============
    await G.builderRow(cap, 'Elements scored in auto (copy)').getByRole('button', { name: '✕' }).click();
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    assert.equal((await cap.textContent('#generic-confirm-title')).trim(), 'Remove Group?');
    assert.match(await cap.textContent('#generic-confirm-message'), /"Elements scored in auto \(copy\)" and its 3 sub-fields.*deleted field/);
    await cap.click('#btn-generic-confirm-cancel');
    await cap.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
    assert.equal((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).fields.length, 4, 'Cancel removes nothing');
    await G.builderRow(cap, 'Elements scored in auto (copy)').getByRole('button', { name: '✕' }).click();
    await confirmProceed(cap);
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElements']);
    assert.ok(!ids(cfg.retiredFields).includes('autoElementsCopy'), 'the group itself is not retired (it stores no value)');
    const retiredById = Object.fromEntries(cfg.retiredFields.map((r) => [r.id, r]));
    for (const [id, label] of [['parkCopy', 'Park'], ['remarksCopy', 'Remarks'], ['samplesCopy', 'Samples (auto)']]) {
      assert.ok(retiredById[id], `${id} was retired`);
      assert.equal(retiredById[id].label, label);
      assert.equal(retiredById[id].groupTitle, 'Elements scored in auto (copy)', 'with the title of its group');
    }
    assert.equal(retiredById.parkCopy.type, 'dropdown');
    assert.deepEqual(retiredById.parkCopy.options, ['Yes', 'No']);
    assert.equal(cfg.baseVersion, 3);
    assert.equal(cfg.handledVersion, 3);

    // ============ retiredFields stays in step with the LEAF ids ============
    // a retired id that is on the form again (inside a group) leaves the list on the next builder write
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      await ref.set({ retiredFields: [...snap.data().retiredFields, { id: 'remarks', label: 'Stale retired copy', type: 'text' }] }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await G.builderRow(cap, 'Field B').locator('[data-builder-action="copy"]').click();
    await waitLabels(cap, ['Field A', 'Field B', 'Field B (copy)', 'Elements scored in auto']);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.ok(!ids(cfg.retiredFields).includes('remarks'), 'a retired id that is a sub-field of a group on the form again is dropped from retiredFields');
    assert.ok(ids(cfg.retiredFields).includes('oldGone'), 'the others stay');
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      await ref.set({ fields: snap.data().fields.filter((f) => f.id !== 'bCopy').map((f, i) => ({ ...f, sortOrder: i })) }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto']);

    // ============ the retiredFields cap (200 in firestore.rules): a friendly message, nothing saved ============
    // removing a group of 3 sub-fields adds 3 retired entries; with 199 already kept that would be 202
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      await ref.set({ retiredFields: Array.from({ length: 199 }, (_, i) => ({ id: `gone${i}`, label: `Gone ${i}`, type: 'text' })) }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await G.builderRow(cap, 'Elements scored in auto').getByRole('button', { name: '✕' }).click();
    await confirmProceed(cap);
    await cap.waitForFunction(() => /Too many deleted fields/.test(document.getElementById('builder-error').textContent));
    assert.match(await cap.textContent('#builder-error'), /\(at most 200\)\. Nothing was saved\./);
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(ids(cfg.fields), ['a', 'b', 'autoElements'], 'the group was NOT removed');
    assert.equal(cfg.retiredFields.length, 199, 'and nothing was retired');
    // removing ONE sub-field (1 entry -> exactly 200) still works
    await G.openGroupEditorFor(cap, 'Elements scored in auto');
    await G.subRow(cap, 'Remarks').locator('[data-builder-action="remove-sub"]').click();
    assert.equal(await G.saveGroup(cap), '');
    assert.equal((await readFormConfig(cap, teamId, SEASON, 'pitScouting')).retiredFields.length, 200, 'exactly 200 is allowed');
    // the next removal (201) is refused with the same message and the group editor stays open
    await G.openGroupEditorFor(cap, 'Elements scored in auto');
    await G.addSubField(cap, { label: 'Filler', type: 'text' });
    await G.subRow(cap, 'Park').locator('[data-builder-action="remove-sub"]').click();
    assert.match(await G.saveGroup(cap), /Too many deleted fields.*\(at most 200\)\. Nothing was saved\./, 'Save Group shows the friendly message');
    assert.ok(await cap.isVisible('#group-editor-modal'), 'and the group editor stays open with the draft');
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    await cap.click('#btn-generic-confirm-proceed'); // Discard
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    // back to a small state for the layout part: the group with 3 sub-fields again, no filler
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      const fields = snap.data().fields.map((f) => (f.type === 'group' ? { ...f, fields: [...f.fields, { id: 'remarks2', label: 'Remarks 2', type: 'text', required: false, showInPreview: false }] } : f));
      await ref.set({ fields, retiredFields: [] }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto']);

    // ============ layout, 320px to 1280px: builder rows (group + sub lines), group editor, sub-field editor ============
    // a group with a long title and long sub-field labels
    await cap.evaluate(async ([tid]) => {
      const ref = db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting');
      const snap = await ref.get();
      const long = { id: 'longGroup', type: 'group', title: 'A very long group title that goes on and on: how many game elements do you score in auto without a single mistake?', sortOrder: 3,
        fields: [
          { id: 'ls1', label: 'AVeryLongUnbrokenSubFieldLabelThatHasNoSpacesAtAllAndWouldPushTheRowWide', type: 'counter', required: true, showInPreview: false, min: 0, step: 1 },
          { id: 'ls2', label: 'Second sub-field with a fairly long label too', type: 'dropdown', options: ['One', 'Two'], required: false, showInPreview: false },
          { id: 'ls3', label: 'Third', type: 'buttonGroup', options: ['P', 'Q'], multi: true, required: false, showInPreview: false }
        ] };
      await ref.set({ fields: [...snap.data().fields, long] }, { merge: true });
    }, [teamId]);
    await openBuilderFor(cap, SEASON, 'matchScouting');
    await openBuilderFor(cap, SEASON, 'pitScouting');
    await waitLabels(cap, ['Field A', 'Field B', 'Elements scored in auto', 'A very long group title that goes on and on: how many game elements do you score in auto without a single mistake?']);
    const noOverflow = async (what, selectors) => {
      const m = await cap.evaluate((sels) => {
        const iw = window.innerWidth;
        const bad = [];
        sels.forEach((sel) => document.querySelectorAll(sel).forEach((el) => {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && (r.left < -1 || r.right > iw + 1)) bad.push(`${sel} ${Math.round(r.left)}..${Math.round(r.right)}`);
        }));
        return { bad, pageW: document.documentElement.scrollWidth, iw };
      }, selectors);
      assert.deepEqual(m.bad, [], `${what}: nothing runs off the screen`);
      assert.ok(m.pageW <= m.iw + 1, `${what}: no sideways page scroll (${m.pageW} > ${m.iw})`);
    };
    for (const width of [320, 375, 414, 768, 1280]) {
      await cap.setViewportSize({ width, height: 700 });
      await cap.waitForTimeout(450);
      await noOverflow(`${width}px builder list`, ['#builder-field-list .builder-field-item', '#builder-field-list .group-sub-line', '#builder-field-list .builder-field-actions .btn', '#btn-builder-add-field', '#btn-builder-add-group']);
      const rowBox = await cap.evaluate(() => {
        const row = [...document.querySelectorAll('#builder-field-list .builder-field-item--group')].pop();
        const rb = row.getBoundingClientRect();
        const lines = [...row.querySelectorAll('.group-sub-line')].map((l) => l.getBoundingClientRect());
        return { left: rb.left, right: rb.right, linesInside: lines.every((l) => l.left >= rb.left - 1 && l.right <= rb.right + 1), n: lines.length,
          indent: lines[0].left - row.querySelector('.builder-field-label').getBoundingClientRect().left };
      });
      assert.equal(rowBox.n, 3);
      assert.ok(rowBox.linesInside, `${width}px: the sub-field lines stay inside the group row`);
      assert.ok(rowBox.indent > 4, `${width}px: the sub-field lines are indented under the title (${rowBox.indent}px)`);
      // add buttons side by side and both fully visible
      const adds = await cap.evaluate(() => ['btn-builder-add-field', 'btn-builder-add-group'].map((id) => { const b = document.getElementById(id).getBoundingClientRect(); return { l: b.left, r: b.right, w: b.width }; }));
      assert.ok(adds[0].r <= adds[1].l + 1 && adds.every((a) => a.w > 60), `${width}px: + Add Field and + Add Group sit side by side`);
    }
    // group editor + sub-field editor at every width
    for (const width of [320, 375, 414, 768, 1280]) {
      await cap.setViewportSize({ width, height: 700 });
      await cap.waitForTimeout(450);
      await G.openGroupEditorFor(cap, 'A very long group title that goes on and on: how many game elements do you score in auto without a single mistake?');
      await noOverflow(`${width}px group editor`, ['#group-editor-modal .modal-card', '#group-editor-subfields .builder-sub-item', '#group-editor-subfields .builder-field-actions .btn', '#btn-grp-save', '#btn-grp-cancel-inline']);
      const reach = await cap.evaluate(() => {
        const card = document.querySelector('#group-editor-modal .modal-card');
        const save = document.getElementById('btn-grp-save');
        save.scrollIntoView({ block: 'nearest' });
        const sb = save.getBoundingClientRect();
        const cb = card.getBoundingClientRect();
        return { saveInside: sb.top >= cb.top - 1 && sb.bottom <= cb.bottom + 1 && sb.bottom <= window.innerHeight + 1, cardBottom: cb.bottom, ih: window.innerHeight };
      });
      assert.ok(reach.saveInside, `${width}px: Save Group can be reached by scrolling the card`);
      await G.subRow(cap, 'Third').getByRole('button', { name: 'Edit' }).click();
      await cap.waitForSelector('#field-editor-modal:not(.hidden)');
      await noOverflow(`${width}px sub-field editor`, ['#field-editor-modal .modal-card', '#btn-bld-save']);
      // the field editor is ABOVE the group editor
      const onTop = await cap.evaluate(() => { const b = document.getElementById('btn-bld-save').getBoundingClientRect(); b; const el = document.elementFromPoint(b.left + b.width / 2, Math.min(b.top + b.height / 2, window.innerHeight - 2)); return !!el.closest('#field-editor-modal'); });
      assert.ok(onTop, `${width}px: the sub-field editor layers above the group editor`);
      await cap.click('#btn-bld-cancel-inline');
      await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
      await cap.click('#btn-grp-cancel-inline');
      await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    }
    // short screen (320x480): only the card scrolls, the buttons stay reachable; a sub-field drag works there too
    await cap.setViewportSize({ width: 320, height: 480 });
    await cap.waitForTimeout(450);
    await G.openGroupEditorFor(cap, 'A very long group title that goes on and on: how many game elements do you score in auto without a single mistake?');
    await cap.locator('#group-editor-subfields .builder-sub-item').last().scrollIntoViewIfNeeded();
    await G.dragSubRow(cap, 'Third', await G.aboveMiddleOfSub(cap, 'Second sub-field with a fairly long label too'));
    await waitSubLabels(cap, ['AVeryLongUnbrokenSubFieldLabelThatHasNoSpacesAtAllAndWouldPushTheRowWide', 'Third', 'Second sub-field with a fairly long label too']);
    assert.equal(await cap.locator('.builder-drop-indicator').count(), 0, 'no drop line is left behind');
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)'); // changed -> asks
    await cap.click('#btn-generic-confirm-proceed'); // Discard
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    await cap.setViewportSize({ width: 1280, height: 900 });
    await closeBuilder(cap);
    await deleteTeamAsLastMember(cap);

    // ============ admin builder: the same editor edits the DRAFT (nothing is written to any team) ============
    const page = await ctx.newPage('admin');
    await signInUI(page, admin);
    await page.click('#btn-open-admin-from-team');
    await page.waitForSelector('#builder-modal:not(.hidden)');
    await page.selectOption('#builder-season-select', SEASON);
    await page.waitForFunction(() => currentBuilderSeason === '2020' && adminDrafts.has('2020_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    await page.setViewportSize({ width: 1280, height: 1700 }); // tall: every row on screen for the drags below
    const startLabels = await builderLabels(page);
    // trim the default form's preview flags so the cap never interferes
    await page.evaluate(() => { adminDrafts.get('2020_pitScouting').fields.forEach((f) => { f.showInPreview = false; }); renderBuilderFields(builderTeamId()); });
    await page.waitForFunction((n) => document.querySelectorAll('#builder-field-list .builder-field-item').length === n, startLabels.length);
    await G.openGroupEditorNew(page);
    await page.fill('#bld-group-title', 'Admin group');
    await G.addSubField(page, { label: 'Left', type: 'number' });
    await G.addSubField(page, { label: 'Right', type: 'number', required: true });
    assert.equal(await G.saveGroup(page), '');
    await waitLabels(page, [...startLabels, 'Admin group']);
    let draft = await page.evaluate(() => adminDrafts.get('2020_pitScouting').fields);
    const dg = draft[draft.length - 1];
    assert.equal(dg.type, 'group');
    assert.equal(dg.id, 'adminGroup');
    assert.deepEqual(subIds(dg), ['left', 'right']);
    assert.equal(dg.sortOrder, draft.length - 1);
    assert.equal(await page.evaluate(async () => (await db.collection('officialForms').doc('2020_pitScouting').get()).exists), false, 'nothing is published');
    await page.waitForFunction(() => document.getElementById('admin-save-state').textContent.trim() === 'Draft saved');
    let saved = await page.evaluate(async () => (await db.collection('officialFormDrafts').doc('2020_pitScouting').get()).data());
    assert.equal(saved.fields.length, draft.length, 'the draft with its group is autosaved: a group is ONE entry in the list');
    assert.deepEqual(subIds(saved.fields[saved.fields.length - 1]), ['left', 'right'], 'its sub-fields are inside it');
    // edit: drag a sub-field, remove one -> a draft only change; copy; remove the copy
    await G.openGroupEditorFor(page, 'Admin group');
    await G.addSubField(page, { label: 'Centre', type: 'text' });
    await G.subRow(page, 'Centre').locator('.btn-move-up').click();
    await waitSubLabels(page, ['Left', 'Centre', 'Right']);
    await G.dragSubRow(page, 'Right', await G.aboveMiddleOfSub(page, 'Left'));
    await waitSubLabels(page, ['Right', 'Left', 'Centre']);
    assert.equal(await G.saveGroup(page), '');
    draft = await page.evaluate(() => adminDrafts.get('2020_pitScouting').fields);
    assert.deepEqual(subIds(draft[draft.length - 1]), ['right', 'left', 'centre']);
    await G.builderRow(page, 'Admin group').locator('[data-builder-action="copy"]').click();
    await waitLabels(page, [...startLabels, 'Admin group', 'Admin group (copy)']);
    draft = await page.evaluate(() => adminDrafts.get('2020_pitScouting').fields);
    assert.deepEqual(subIds(draft[draft.length - 1]), ['rightCopy', 'leftCopy', 'centreCopy']);
    // drag whole groups in the admin builder
    await mouseDrag(page, 'Admin group (copy)', await aboveMiddleOf(page, 'Admin group'));
    await waitLabels(page, [...startLabels, 'Admin group (copy)', 'Admin group']);
    // remove the group: admin mode only edits the draft (no retiredFields anywhere)
    await G.builderRow(page, 'Admin group (copy)').getByRole('button', { name: '✕' }).click();
    assert.match(await page.textContent('#generic-confirm-message'), /from this draft.*only leave the official form once you publish/);
    await confirmProceed(page);
    await waitLabels(page, [...startLabels, 'Admin group']);
    assert.equal(await page.evaluate(async () => (await db.collection('officialForms').doc('2020_pitScouting').get()).exists), false);
    // publish validation: a group with fewer than 2 sub-fields / a duplicate id across levels is refused
    const problems = await page.evaluate(() => {
      const base = adminDrafts.get('2020_pitScouting').fields;
      const g = (fields) => ({ id: 'gx', type: 'group', title: 'T', sortOrder: 0, fields });
      const s = (id) => ({ id, label: id, type: 'text' });
      return [
        adminValidateDraft([...base, g([s('only')])]),
        adminValidateDraft([...base, { ...g([s('p'), s('q')]), title: ' ' }]),
        adminValidateDraft([...base, g([s('p'), s('p')])]),
        adminValidateDraft([...base, g([s(base[0].id), s('q')])]),
        adminValidateDraft([...base, g([s('p'), { id: 'inner', type: 'group', title: 'in', fields: [s('z'), s('y')] }])]),
        adminValidateDraft([...base, g([s('p'), s('q')])])
      ];
    });
    assert.match(problems[0], /needs at least 2 sub-fields/);
    assert.match(problems[1], /needs a title/);
    assert.match(problems[2], /Two fields share the ID "p"/);
    assert.match(problems[3], /Two fields share the ID/);
    assert.match(problems[4], /Groups cannot be nested/);
    assert.equal(problems[5], null, 'a good group passes');
    // 100 entries: a group counts as ONE (a form with 99 fields + a group is fine); a 101st entry is refused in the builder
    const caps = await page.evaluate(() => {
      const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: `f${i}`, label: `F${i}`, type: 'text', sortOrder: i }));
      const grp = { id: 'gcap', type: 'group', title: 'G', sortOrder: 99, fields: Array.from({ length: 150 }, (_, i) => ({ id: `s${i}`, label: `S${i}`, type: 'text' })) };
      return { ok: adminValidateDraft([...mk(99), grp]), over: adminValidateDraft([...mk(100), grp]) };
    });
    assert.equal(caps.ok, null, '99 fields + a group of 150 sub-fields is 100 entries: allowed');
    assert.match(caps.over, /at most 100 fields/);
    await page.evaluate(() => { const d = adminDrafts.get('2020_pitScouting'); d.fields = Array.from({ length: 100 }, (_, i) => ({ id: `f${i}`, label: `F${i}`, type: 'text', sortOrder: i, showInPreview: false })); renderBuilderFields(builderTeamId()); });
    await page.waitForFunction(() => document.querySelectorAll('#builder-field-list .builder-field-item').length === 100);
    await G.openGroupEditorNew(page);
    await page.fill('#bld-group-title', 'One too many');
    await G.addSubField(page, { label: 'S1', type: 'text' });
    await G.addSubField(page, { label: 'S2', type: 'text' });
    assert.match(await G.saveGroup(page), /at most 100 fields \(a group counts as one\)/, 'a friendly error before the draft could pass the 100-entry cap');
    await page.click('#btn-grp-cancel-inline');
    await page.waitForSelector('#generic-confirm-modal:not(.hidden)');
    await page.click('#btn-generic-confirm-proceed');
    await page.waitForSelector('#group-editor-modal', { state: 'hidden' });
    await page.click('#btn-builder-add-field');
    await page.waitForSelector('#field-editor-modal:not(.hidden)');
    await G.fillFieldEditor(page, { label: 'Plain extra', type: 'text' });
    assert.match(await G.saveFieldEditor(page, { expectError: true }), /at most 100 fields/);
    await page.click('#btn-bld-cancel-inline');
    await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
    // Discard so the shared admin account leaves nothing behind.
    await page.click('#btn-admin-reset');
    await page.waitForFunction(() => /built-in default/.test(document.getElementById('admin-draft-state').textContent));
    await page.click('#btn-builder-close');
    await page.waitForSelector('#builder-modal', { state: 'hidden' });
  }
};
