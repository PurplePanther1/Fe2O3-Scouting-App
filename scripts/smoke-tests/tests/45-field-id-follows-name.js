// A field's ID follows its name until the field's FIRST SAVE, then it locks (old entries store answers under the ID):
//   field editor   a new field: the ID follows the label live (camelCase, never an ID already on the form: "a" -> "a2");
//                  after Save the ID input is read-only with the one-line explanation, the manual box is gone, and renaming
//                  the field leaves the stored ID alone
//   group editor   a new group's ID follows its title; a sub-field that is only in the draft keeps following when it is
//                  re-opened (and one typed by hand keeps its ID); after Save Group the group's and the saved sub-fields'
//                  IDs lock; a sub-field never takes a deleted field's ID (leftArm -> leftArm2)
//   admin builder  a field / group added in the draft follows (also when re-opened before publishing); one that came with
//                  the form the draft started from is locked
// Throwaway season 2020 (no official form).

const assert = require('node:assert/strict');
const { signInUI, createTeamUI, formField, readFormConfig, openBuilderFor, closeBuilder, deleteTeamAsLastMember } = require('../lib/app');
const G = require('../lib/groups');

const SEASON = '2020';
const LOCK_FIELD = 'ID is locked because this field is already saved, so past entries keep their answers.';
const ids = (fields) => (fields || []).map((f) => f.id);
const idState = (page) => page.evaluate(() => ({
  value: document.getElementById('bld-field-id').value,
  readOnly: document.getElementById('bld-field-id').readOnly,
  manualVisible: !document.getElementById('bld-field-id-manual-row').classList.contains('hidden'),
  manualChecked: document.getElementById('bld-field-id-manual').checked,
  note: document.getElementById('bld-field-id-warning').textContent.trim()
}));
const groupIdState = (page) => page.evaluate(() => ({
  value: document.getElementById('bld-group-id').value,
  readOnly: document.getElementById('bld-group-id').readOnly,
  manualVisible: !document.getElementById('bld-group-id-manual-row').classList.contains('hidden'),
  note: document.getElementById('bld-group-id-note').textContent.trim(),
  noteVisible: !document.getElementById('bld-group-id-note').classList.contains('hidden')
}));
const subEdit = async (page, label) => {
  await G.subRow(page, label).getByRole('button', { name: 'Edit' }).click();
  await page.waitForSelector('#field-editor-modal:not(.hidden)');
};
const closeFieldEditor = async (page) => {
  await page.click('#btn-bld-cancel-inline');
  await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
};

module.exports = {
  name: 'field ID follows the name until the first save, then locks: field editor, group editor, admin draft',
  async run(ctx) {
    const admin = await ctx.adminUser();
    const captain = await ctx.makeUser('Captain Id Follow');
    const cap = await ctx.newPage('captain');
    await signInUI(cap, captain);
    await createTeamUI(cap, 'Id Follow Team');
    const teamId = await cap.evaluate(() => currentTeamData.id);
    await cap.evaluate(async ([tid, fields]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting')
        .set({ fields, baseVersion: null, handledVersion: 0, retiredFields: [{ id: 'gone', label: 'Gone', type: 'text' }] });
    }, [teamId, G.numbered([formField('a', 'Field A', 'text', { showInPreview: false })])]);
    await openBuilderFor(cap, SEASON, 'pitScouting');

    // ============ field editor: a NEW field follows its label live ============
    await cap.click('#btn-builder-add-field');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    let st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.manualVisible, st.note], ['', true, true, ''], 'new field: locked-looking input that follows, manual box offered, no lock note');
    await cap.fill('#bld-field-label', 'Drive Speed');
    assert.equal((await idState(cap)).value, 'driveSpeed');
    await cap.fill('#bld-field-label', 'Drive Speed (mph)');
    assert.equal((await idState(cap)).value, 'driveSpeedMph', 'it keeps following every change of the name');
    await cap.fill('#bld-field-label', 'a');
    assert.equal((await idState(cap)).value, 'a2', 'uniqueness: an ID already on the form gets a number instead of a clash');
    await cap.fill('#bld-field-label', 'gone');
    assert.equal((await idState(cap)).value, 'gone', 'a plain field may still take a deleted field\'s ID (the old rule)');
    await cap.fill('#bld-field-label', 'Drive Speed');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await cap.waitForFunction(async ([tid]) => (await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get()).data().fields.some((f) => f.id === 'driveSpeed'), [teamId]);

    // ============ field editor: after the first save the ID is locked ============
    await G.builderRow(cap, 'Drive Speed').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.manualVisible, st.manualChecked, st.note], ['driveSpeed', true, false, false, LOCK_FIELD], 'saved field: read-only, no way to unlock, one line saying why');
    await cap.fill('#bld-field-label', 'Top Speed');
    assert.equal((await idState(cap)).value, 'driveSpeed', 'renaming does not touch a saved field\'s ID');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await cap.waitForFunction(async ([tid]) => (await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get()).data().fields.some((f) => f.label === 'Top Speed'), [teamId]);
    let cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.deepEqual(cfg.fields.map((f) => [f.id, f.label]), [['a', 'Field A'], ['driveSpeed', 'Top Speed']], 'stored: new label, SAME id');
    // the existing field "Field A" (saved long ago) is locked too
    await G.builderRow(cap, 'Field A').getByRole('button', { name: 'Edit' }).click();
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.note], ['a', true, LOCK_FIELD]);
    await closeFieldEditor(cap);

    // ============ group editor: a new group follows its title; unsaved sub-fields follow ============
    await G.openGroupEditorNew(cap);
    let gs = await groupIdState(cap);
    assert.deepEqual([gs.value, gs.readOnly, gs.manualVisible, gs.noteVisible], ['', true, true, false]);
    await cap.fill('#bld-group-title', 'Auto elements');
    assert.equal((await groupIdState(cap)).value, 'autoElements');
    await cap.fill('#bld-group-title', 'Auto scoring');
    assert.equal((await groupIdState(cap)).value, 'autoScoring', 'the group id follows its title live');
    // sub-field: new -> follows; re-opened while still only in the draft -> keeps following
    await G.addSubField(cap, { label: 'Left side', type: 'text' });
    await subEdit(cap, 'Left side');
    st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.manualVisible, st.note], ['leftSide', true, true, ''], 'a sub-field that is only in the group draft is not saved yet: not locked');
    await cap.fill('#bld-field-label', 'Left arm');
    assert.equal((await idState(cap)).value, 'leftArm', 'and it FOLLOWS the new name');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    assert.deepEqual(await G.subLabels(cap), ['Left arm']);
    // a sub-field whose id was typed by hand keeps it when re-opened (the manual box is ticked)
    await G.addSubField(cap, { label: 'Right side', type: 'text', id: 'rightHand' });
    await subEdit(cap, 'Right side');
    st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.manualChecked], ['rightHand', false, true], 'hand-typed ID is kept, still editable (unsaved)');
    await cap.fill('#bld-field-label', 'Right arm');
    assert.equal((await idState(cap)).value, 'rightHand', 'and does not follow');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    assert.equal(await G.saveGroup(cap), '');
    await cap.waitForFunction(async ([tid]) => (await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get()).data().fields.some((f) => f.id === 'autoScoring'), [teamId]);

    // ============ group editor: after Save Group the group's and its sub-fields' IDs are locked ============
    await G.openGroupEditorFor(cap, 'Auto scoring');
    gs = await groupIdState(cap);
    assert.deepEqual([gs.value, gs.readOnly, gs.manualVisible, gs.noteVisible, gs.note], ['autoScoring', true, false, true, 'ID is locked because this group is already saved.']);
    await cap.fill('#bld-group-title', 'Scoring in auto');
    assert.equal((await groupIdState(cap)).value, 'autoScoring', 'renaming the saved group keeps its id');
    await subEdit(cap, 'Left arm');
    st = await idState(cap);
    assert.deepEqual([st.value, st.readOnly, st.manualVisible, st.note], ['leftArm', true, false, LOCK_FIELD], 'a saved sub-field is locked');
    await cap.fill('#bld-field-label', 'Left wing');
    assert.equal((await idState(cap)).value, 'leftArm');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    // a NEW sub-field added to the saved group follows; a deleted sub-field's id is never reused
    await G.subRow(cap, 'Left wing').locator('[data-builder-action="remove-sub"]').click();
    await G.addSubField(cap, { label: 'Park', type: 'text' }); // keeps the group at 2 sub-fields
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await cap.fill('#bld-field-label', 'Left arm');
    assert.equal((await idState(cap)).value, 'leftArm', 'not retired yet (the removal is still a draft): the id is free');
    await closeFieldEditor(cap);
    assert.equal(await G.saveGroup(cap), '');
    await cap.waitForFunction(async ([tid]) => (await db.collection('teams').doc(tid).collection('formConfig').doc('2020_pitScouting').get()).data().retiredFields.some((r) => r.id === 'leftArm'), [teamId]);
    await G.openGroupEditorFor(cap, 'Scoring in auto');
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await cap.fill('#bld-field-label', 'Left arm');
    assert.equal((await idState(cap)).value, 'leftArm2', 'a sub-field never takes a DELETED field\'s id');
    await closeFieldEditor(cap);
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    cfg = await readFormConfig(cap, teamId, SEASON, 'pitScouting');
    assert.equal(cfg.fields[2].id, 'autoScoring');
    assert.equal(cfg.fields[2].title, 'Scoring in auto', 'the title changed, the id did not');
    assert.deepEqual(ids(cfg.fields[2].fields), ['rightHand', 'park']);
    await closeBuilder(cap);
    await deleteTeamAsLastMember(cap);

    // ============ admin builder: a field / group added in the DRAFT follows; the published / starting ones are locked ============
    const page = await ctx.newPage('admin');
    await signInUI(page, admin);
    await page.click('#btn-open-admin-from-team');
    await page.waitForSelector('#builder-modal:not(.hidden)');
    await page.selectOption('#builder-season-select', SEASON);
    await page.waitForFunction(() => currentBuilderSeason === '2020' && adminDrafts.has('2020_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    await page.setViewportSize({ width: 1280, height: 1700 });
    const startLabels = await page.$$eval('#builder-field-list .builder-field-label', (els) => els.map((e) => e.textContent.trim()));
    // a field that came with the starting form: locked
    await G.builderRow(page, startLabels[0]).getByRole('button', { name: 'Edit' }).click();
    await page.waitForSelector('#field-editor-modal:not(.hidden)');
    st = await idState(page);
    assert.deepEqual([st.readOnly, st.manualVisible, st.note], [true, false, LOCK_FIELD], 'a field of the form the draft started from is locked');
    await closeFieldEditor(page);
    // a field added in the draft: follows, and still follows when re-opened before publishing
    await page.click('#btn-builder-add-field');
    await page.waitForSelector('#field-editor-modal:not(.hidden)');
    await page.fill('#bld-field-label', 'Draft Only');
    assert.equal((await idState(page)).value, 'draftOnly');
    await page.click('#btn-bld-save');
    await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await G.builderRow(page, 'Draft Only').getByRole('button', { name: 'Edit' }).click();
    await page.waitForSelector('#field-editor-modal:not(.hidden)');
    st = await idState(page);
    assert.deepEqual([st.value, st.readOnly, st.manualVisible, st.note], ['draftOnly', true, true, ''], 'only in the draft: not locked');
    await page.fill('#bld-field-label', 'Draft Renamed');
    assert.equal((await idState(page)).value, 'draftRenamed', 'the draft field\'s id follows its renamed label');
    await page.click('#btn-bld-save');
    await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
    let draft = await page.evaluate(() => adminDrafts.get('2020_pitScouting').fields.map((f) => [f.id, f.label || f.title]));
    assert.deepEqual(draft.at(-1), ['draftRenamed', 'Draft Renamed']);
    // a group added in the draft: follows its title when re-opened; its sub-fields too
    await G.openGroupEditorNew(page);
    await page.fill('#bld-group-title', 'Admin group');
    await G.addSubField(page, { label: 'Left', type: 'text' });
    await G.addSubField(page, { label: 'Right', type: 'text' });
    assert.equal(await G.saveGroup(page), '');
    await G.openGroupEditorFor(page, 'Admin group');
    gs = await groupIdState(page);
    assert.deepEqual([gs.value, gs.readOnly, gs.manualVisible, gs.noteVisible], ['adminGroup', true, true, false], 'a group only in the draft is not locked');
    await page.fill('#bld-group-title', 'Admin set');
    assert.equal((await groupIdState(page)).value, 'adminSet', 'and follows its title');
    await subEdit(page, 'Left');
    await page.fill('#bld-field-label', 'Left hand');
    assert.equal((await idState(page)).value, 'leftHand', 'draft sub-fields follow too');
    await page.click('#btn-bld-save');
    await page.waitForSelector('#field-editor-modal', { state: 'hidden' });
    assert.equal(await G.saveGroup(page), '');
    draft = await page.evaluate(() => adminDrafts.get('2020_pitScouting').fields.at(-1));
    assert.deepEqual([draft.id, draft.fields.map((f) => f.id)], ['adminSet', ['leftHand', 'right']]);
    // the safe side: when the form the draft started from could not be read, every id counts as saved (locked)
    const unknownBasis = await page.evaluate(() => {
      const d = adminDrafts.get('2020_pitScouting');
      const keep = d.basisFields;
      d.basisFields = null;
      const locked = builderIdIsSaved('draftRenamed');
      d.basisFields = keep;
      return locked;
    });
    assert.equal(unknownBasis, true, 'unknown starting form: locked, never silently renameable');
    // Discard so the shared admin account leaves nothing behind.
    await page.click('#btn-admin-reset');
    await page.waitForFunction(() => /built-in default/.test(document.getElementById('admin-draft-state').textContent));
    await page.click('#btn-builder-close');
    await page.waitForSelector('#builder-modal', { state: 'hidden' });
  }
};
