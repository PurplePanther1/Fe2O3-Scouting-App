// Group fields inside OFFICIAL forms (official-forms.js, official-form-merge.js, official-form-admin.js), on the real rules:
// a group is ONE entry in the form's fields list with its sub-fields inside it, and it compares as one field that
// differs when its title or any sub-field differs ("Title", "Sub-fields: added X, removed Y, changed Z, moved").
//   publish / viewer   the group is published nested; the viewer lists its title and the sub-fields indented
//   builder bar        "N differences" counts a group once; See differences names what differs in a group
//   Merge              added / only-on-yours / different (choose mine or the official group) / same; choosing the
//                      official group drops the sub-fields it does not have (said on the screen, retired on Merge)
//   Accept / Restore   the form becomes the official one; sub-fields that left the form are retired (one entry each,
//                      with their group's title), a group is never retired itself; Restore previous form puts it back
//   identical-form rule  an equal form (ids, order, definitions, sub-fields) gets no notice and nothing is written;
//                      a changed / reordered / renamed sub-field brings it back
//   admin              draft autosave with a group; See what changed names the group's differences
//   layout             the popups with a long group title and many sub-fields, 320px to 1280px and 320x480
// Throwaway season 2021 (shared with other official tests: versions are read, never assumed).

const assert = require('node:assert/strict');
const {
  signInUI, createTeamUI, formField, publishOfficialForm, readFormConfig, readSnapshots,
  openBuilderFor, closeBuilder, noticeItems, noticeButton, openMyTeamTab, selectAppSeason, confirmGeneric, deleteTeamAsLastMember
} = require('../lib/app');
const G = require('../lib/groups');

const SEASON = '2021';
const TYPE = 'pitScouting';
const g = G.groupField;
const s = G.subField;
const ids = (fields) => (fields || []).map((f) => f.id);
const subIds = (group) => (group.fields || []).map((x) => x.id);
const waitItems = (page, n) => page.waitForFunction((c) => document.querySelectorAll('#official-forms-notice-myteam .official-notice-item').length === c, n);
const officialVersion = (page) => page.evaluate(async ([season, type]) => { const f = await fetchOfficialForm(season, type); return f ? f.version : 0; }, [SEASON, TYPE]);
const barText = (page) => page.textContent('#builder-official-text').then((t) => t.trim());

const TEAM_FORM = () => G.numbered([
  formField('driveType', 'Drive Type', 'text', { showInPreview: false }),
  g('autoG', 'Auto', [
    s('specimens', 'Specimens', 'counter', { min: 0 }),
    s('samples', 'Samples', 'counter', { min: 0 }),
    s('extra', 'Extra', 'text')
  ]),
  g('teamOnlyG', 'Team only', [s('t1', 'T1', 'text'), s('t2', 'T2', 'number')]),
  formField('notes', 'Notes', 'textarea', { showInPreview: false })
]);
const OFFICIAL_FORM = () => G.numbered([
  formField('driveType', 'Drive Type', 'text', { showInPreview: false }),
  g('autoG', 'Auto elements', [
    s('specimens', '# of Specimens', 'counter', { min: 0 }),
    s('samples', 'Samples', 'counter', { min: 0 }),
    s('park', 'Park', 'dropdown', { options: ['Yes', 'No'] })
  ]),
  g('endG', 'Endgame', [s('hang', 'Hang', 'dropdown', { options: ['Low', 'High'] }), s('tags', 'Tags', 'buttonGroup', { options: ['X', 'Y'], multi: true })]),
  formField('notes', 'Notes', 'textarea', { showInPreview: false })
]);

module.exports = {
  name: 'official forms with groups: publish, viewer, differences, Merge, Accept / Restore + retiring, identical-form rule, admin draft autosave + See what changed, popup layout',
  async run(ctx) {
    const admin = await ctx.adminUser();
    const captain = await ctx.makeUser('Captain Group Official');
    const adminPage = await ctx.newPage('admin');
    await signInUI(adminPage, admin);
    const cap = await ctx.newPage('captain');
    await signInUI(cap, captain);
    await createTeamUI(cap, 'Group Official Team');
    const teamId = await cap.evaluate(() => currentTeamData.id);
    await selectAppSeason(cap, SEASON);

    // ============ the pure comparison ============
    const pure = await cap.evaluate(() => {
      const sub = (id, label, extra = {}) => ({ id, label, type: 'text', required: false, ...extra });
      const grp = (title, subs, extra = {}) => ({ id: 'gg', type: 'group', title, sortOrder: 0, fields: subs, ...extra });
      const a = grp('A', [sub('s1', 'S1'), sub('s2', 'S2'), sub('s3', 'S3')]);
      const b = grp('B', [sub('s2', 'S2 new', { required: true }), sub('s1', 'S1'), sub('s4', 'S4')]);
      return {
        same: sameFieldLists([a], [grp('A', [sub('s1', 'S1', { sortOrder: 5, showInPreview: true }), sub('s2', 'S2'), sub('s3', 'S3', { required: false })], { sortOrder: 9 })]),
        titleOnly: describeFieldDifferences(grp('A', [sub('s1', 'S1'), sub('s2', 'S2')]), grp('B', [sub('s1', 'S1'), sub('s2', 'S2')])),
        subsOnly: describeFieldDifferences(grp('A', [sub('s1', 'S1'), sub('s2', 'S2')]), grp('A', [sub('s1', 'S1'), sub('s2', 'S2'), sub('s3', 'S3')])),
        movedOnly: describeFieldDifferences(grp('A', [sub('s1', 'S1'), sub('s2', 'S2')]), grp('A', [sub('s2', 'S2'), sub('s1', 'S1')])),
        everything: describeFieldDifferences(a, b),
        order: sameFieldLists([a], [grp('A', [sub('s2', 'S2'), sub('s1', 'S1'), sub('s3', 'S3')])]),
        subChange: sameFieldLists([a], [grp('A', [sub('s1', 'S1'), sub('s2', 'S2 changed'), sub('s3', 'S3')])]),
        plainVsGroup: describeFieldDifferences({ id: 'x', label: 'X', type: 'text' }, grp('X', [sub('a', 'A'), sub('b', 'B')], { id: 'x' })),
        plan: (() => { const p = classifyMerge([a, { id: 'only', label: 'Only', type: 'text' }], [b, { id: 'new', label: 'New', type: 'text' }]); return { added: p.added.map((f) => f.id), kept: p.kept.map((f) => f.id), different: p.different.map((d) => [d.id, d.differences]) }; })(),
        retired: computeRetiredFields([a], [{ id: 'old', label: 'Old', type: 'text' }, { id: 's3', label: 'stale', type: 'text' }], [grp('A', [sub('s1', 'S1'), sub('s9', 'S9')])]).map((r) => [r.id, r.groupTitle || null]),
        // Merge never pushes the preview past 6: an ADDED group's sub-fields are switched off from the last back
        mergedCap: (() => {
          const plain = (id) => ({ id, label: id, type: 'text', showInPreview: true });
          const team = ['p1', 'p2', 'p3', 'p4', 'p5'].map(plain);
          const official = [...team, { id: 'ng', type: 'group', title: 'New', fields: [sub('n1', 'N1', { showInPreview: true }), sub('n2', 'N2', { showInPreview: true }), sub('n3', 'N3', { showInPreview: true })] }];
          const merged = computeMergedFields(team, official, {});
          return { subs: merged.find((f) => f.type === 'group').fields.map((x) => x.showInPreview !== false), total: previewLeafCount(merged), teamUntouched: merged.slice(0, 5).every((f) => f.showInPreview === true) };
        })(),
        movedIn: computeRetiredFields([a, { id: 'solo', label: 'Solo', type: 'text' }], [], [grp('A', [sub('s1', 'S1'), sub('solo', 'Solo')])]).map((r) => r.id)
      };
    });
    assert.equal(pure.same, true, 'sortOrder numbers, default flags and absent defaults do not make a group differ');
    assert.deepEqual(pure.titleOnly, ['Title']);
    assert.deepEqual(pure.subsOnly, ['Sub-fields: added S3']);
    assert.deepEqual(pure.movedOnly, ['Sub-fields: moved']);
    assert.deepEqual(pure.everything, ['Title', 'Sub-fields: added S4, removed S3, changed S2 (Label, Required), moved'], 'title + added / removed / changed / moved, in that order');
    assert.equal(pure.order, false, 'sub-field ORDER makes a group differ');
    assert.equal(pure.subChange, false, 'any sub-field definition makes a group differ');
    assert.ok(pure.plainVsGroup.includes('Type'), 'a plain field vs a group differs in its type');
    assert.deepEqual(pure.plan, { added: ['new'], kept: ['only'], different: [['gg', ['Title', 'Sub-fields: added S4, removed S3, changed S2 (Label, Required), moved']]] }, 'a group is ONE field in the merge plan');
    assert.deepEqual(pure.retired.map((r) => r[0]).sort(), ['old', 's2', 's3'], 'sub-fields that left the form are retired (a re-retired id is replaced), the group is not');
    assert.deepEqual(pure.retired.filter((r) => r[0] !== 'old').map((r) => r[1]), ['A', 'A'], 'with their group\'s title');
    assert.deepEqual(pure.mergedCap, { subs: [true, false, false], total: 6, teamUntouched: true }, 'merge: an added group counts by its sub-fields; the cap switches off its LAST sub-fields, never the team\'s own');
    assert.deepEqual(pure.movedIn.sort(), ['s2', 's3'], 'a plain field that moved INTO a group keeps its id (solo is not retired); only the sub-fields that are gone are');

    // ============ publish with a group; viewer; builder bar; See differences ============
    await cap.evaluate(async ([tid, fields]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').set({ fields, baseVersion: null, handledVersion: 0, retiredFields: [] });
    }, [teamId, TEAM_FORM()]);
    await openMyTeamTab(cap);
    const v1 = await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: OFFICIAL_FORM() });
    const published = await adminPage.evaluate(async ([season, type, v]) => {
      const root = db.collection('officialForms').doc(`${season}_${type}`);
      return { main: (await root.get()).data(), history: (await root.collection('versions').doc(String(v)).get()).data() };
    }, [SEASON, TYPE, v1]);
    assert.deepEqual(ids(published.main.fields), ['driveType', 'autoG', 'endG', 'notes'], 'a group is ONE entry of the published fields list');
    assert.deepEqual(subIds(published.main.fields[1]), ['specimens', 'samples', 'park'], 'its sub-fields are inside it');
    assert.equal(published.main.fields[1].title, 'Auto elements');
    assert.deepEqual(published.history.fields, published.main.fields, 'the history copy has the same nested form');
    await waitItems(cap, 1);
    assert.equal((await noticeItems(cap))[0].formType, TYPE);

    // viewer
    await noticeButton(cap, TYPE, 'view').click();
    await cap.waitForSelector('#official-form-view-modal:not(.hidden)');
    assert.equal(await cap.locator('#official-view-fields > .builder-field-item').count(), 4, 'the viewer lists 4 entries (a group is one)');
    const viewerGroups = await cap.$$eval('#official-view-fields .builder-field-item--group', (els) => els.map((e) => ({
      title: e.querySelector('.builder-field-label').textContent.trim(), meta: e.querySelector('.builder-field-meta').textContent.trim(),
      subs: [...e.querySelectorAll('.group-sub-line')].map((l) => `${l.querySelector('.group-sub-label').textContent.trim()} | ${l.querySelector('.group-sub-meta').textContent.trim()}`)
    })));
    assert.deepEqual(viewerGroups.map((x) => [x.title, x.meta]), [['Auto elements', 'Group · 3 sub-fields'], ['Endgame', 'Group · 2 sub-fields']]);
    assert.deepEqual(viewerGroups[0].subs, ['# of Specimens | Counter · Range 0+, step 1 · In preview'.replace(' · In preview', ' · Not in preview'), 'Samples | Counter · Range 0+, step 1 · Not in preview', 'Park | Dropdown · Options: Yes, No · Not in preview']);
    await cap.click('#btn-official-view-close-inline');
    await cap.waitForSelector('#official-form-view-modal', { state: 'hidden' });

    // builder bar + See differences
    await openBuilderFor(cap, SEASON, TYPE);
    await cap.waitForFunction(() => /differences/.test(document.getElementById('builder-official-text').textContent));
    assert.match(await barText(cap), new RegExp(`Official version ${v1} is available\\. Your form is not based on an official version, with 3 differences: 1 changed, 1 added, 1 removed\\.`), 'a group counts once: autoG changed, endG missing on yours (removed), teamOnlyG added');
    await cap.click('#btn-builder-official-differences');
    await cap.waitForSelector('#form-differences-modal:not(.hidden)');
    const diffRows = await cap.$$eval('#form-diff-list .admin-change-row', (els) => els.map((e) => ({ id: e.dataset.fieldId, status: e.dataset.status, text: e.querySelector('.admin-change-status').textContent.trim(), lines: e.querySelectorAll('.group-sub-line').length })));
    assert.deepEqual(diffRows.map((r) => [r.id, r.status]), [['driveType', 'unchanged'], ['autoG', 'changed'], ['endG', 'removed'], ['notes', 'unchanged'], ['teamOnlyG', 'added']]);
    assert.equal(diffRows[1].text, 'Changed on your form: Title, Sub-fields: added Extra, removed Park, changed # of Specimens (Label)', 'the group row names WHAT differs');
    assert.equal(diffRows[1].lines, 3, 'the group is displayed with its sub-fields under it');
    assert.equal(diffRows[2].lines, 2);
    assert.equal(diffRows[4].lines, 2, 'also a group added by the team');
    assert.equal(await cap.textContent('#form-diff-summary'), '1 changed, 1 removed, 1 added, 2 unchanged');
    // the status line sits right under the group's title, ABOVE its sub-fields (not after a long list)
    const noteAbove = await cap.$eval('#form-diff-list .admin-change-row[data-field-id="autoG"]', (row) => {
      const note = row.querySelector('.admin-change-status');
      const list = row.querySelector('.group-sub-list');
      return !!(note.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING);
    });
    assert.ok(noteAbove, 'the status note comes before the indented sub-fields');
    await cap.click('#btn-form-diff-close-inline');
    await cap.waitForSelector('#form-differences-modal', { state: 'hidden' });
    await closeBuilder(cap);

    // ============ Merge ============
    await noticeButton(cap, TYPE, 'merge').click();
    await cap.waitForSelector('#official-merge-modal:not(.hidden)');
    const mtext = (sel) => cap.textContent(`#official-merge-modal ${sel}`).then((t) => t.trim());
    assert.equal(await mtext('#official-merge-summary'), '1 to add · 1 only on your form (kept) · 1 different · 2 the same');
    const added = cap.locator('#official-merge-modal [data-section="added"] .merge-field[data-field="endG"]');
    assert.equal((await added.locator('.merge-field-label').textContent()).trim(), 'Endgame', 'an added group is listed by its title');
    assert.equal(await added.locator('.group-sub-line').count(), 2, 'with its sub-fields indented under it');
    assert.match(await added.locator('.merge-opt-value').first().textContent(), /Group · 2 sub-fields/);
    const different = cap.locator('#official-merge-modal [data-section="different"] .merge-field[data-field="autoG"]');
    assert.equal((await different.locator('.merge-field-label').textContent()).trim(), 'Auto / Auto elements');
    assert.equal((await different.locator('.merge-field-diff').textContent()).trim(), 'Differs in: Title, Sub-fields: added Park, removed Extra, changed Specimens (Label)');
    assert.equal(await different.locator('.merge-opt').nth(0).locator('.group-sub-line').count(), 3, 'mine: 3 sub-lines');
    assert.equal(await different.locator('.merge-opt').nth(1).locator('.group-sub-line').count(), 3, 'official: 3 sub-lines');
    assert.match(await different.locator('.merge-field-drop').textContent(), /Choosing the official version drops the sub-field Extra\. Old entries keep their values, shown as deleted fields\./);
    assert.ok(await different.locator('input[value="mine"]').isChecked(), 'the default is mine');
    assert.deepEqual(await cap.$$eval('#official-merge-modal [data-section="kept"] .merge-same-line', (els) => els.map((e) => e.textContent)), ['Team only'], 'a team-only group is listed by its title');
    assert.deepEqual(await cap.$$eval('#official-merge-modal [data-section="same"] .merge-same-line', (els) => els.map((e) => e.textContent)), ['Drive Type', 'Notes']);
    // "mine" first: the group stays exactly as it is
    await cap.click('#btn-official-merge-cancel');
    await cap.waitForSelector('#official-merge-modal', { state: 'hidden' });
    await noticeButton(cap, TYPE, 'merge').click();
    await cap.waitForSelector('#official-merge-modal:not(.hidden)');
    await cap.locator('#official-merge-modal .merge-field[data-field="autoG"] input[value="official"]').check();
    await cap.click('#btn-official-merge-confirm');
    await cap.waitForSelector('#official-merge-modal', { state: 'hidden' });
    let cfg = await readFormConfig(cap, teamId, SEASON, TYPE);
    assert.deepEqual(ids(cfg.fields), ['driveType', 'autoG', 'endG', 'teamOnlyG', 'notes'], 'the added group lands after the field that precedes it on the official form; the team-only group is kept');
    assert.equal(cfg.fields[1].title, 'Auto elements', 'the chosen (official) version of the group');
    assert.deepEqual(subIds(cfg.fields[1]), ['specimens', 'samples', 'park']);
    assert.deepEqual(subIds(cfg.fields[3]), ['t1', 't2'], 'the team-only group is untouched');
    assert.deepEqual(ids(cfg.retiredFields), ['extra'], 'the sub-field the official group does not have is retired (a group itself never is)');
    assert.equal(cfg.retiredFields[0].groupTitle, 'Auto', 'with the title of the group it was in');
    assert.equal(cfg.baseVersion, v1);
    assert.equal(cfg.handledVersion, v1);
    let snaps = await readSnapshots(cap, teamId, SEASON, TYPE);
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].action, 'merge');
    assert.deepEqual(subIds(snaps[0].fields[1]), ['specimens', 'samples', 'extra'], 'the snapshot holds the old nested form');
    await waitItems(cap, 0);

    // ============ Restore previous form ============
    await openBuilderFor(cap, SEASON, TYPE);
    await cap.waitForSelector('#btn-builder-restore-previous:not(.hidden)');
    await cap.click('#btn-builder-restore-previous');
    await confirmGeneric(cap);
    await cap.waitForFunction(async ([tid]) => { const d = (await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').get()).data(); return d.fields[1].title === 'Auto'; }, [teamId]);
    cfg = await readFormConfig(cap, teamId, SEASON, TYPE);
    assert.deepEqual(subIds(cfg.fields[1]), ['specimens', 'samples', 'extra'], 'the group is back as it was');
    assert.deepEqual(ids(cfg.fields), ['driveType', 'autoG', 'teamOnlyG', 'notes']);
    assert.deepEqual(cfg.retiredFields, [], 'retiredFields restored too');
    assert.equal(cfg.handledVersion, v1, 'handledVersion is not lowered');
    await closeBuilder(cap);

    // ============ Accept (from the viewer) ============
    await openBuilderFor(cap, SEASON, TYPE);
    await cap.click('#btn-builder-official-view');
    await cap.waitForSelector('#official-form-view-modal:not(.hidden)');
    await cap.click('#btn-official-view-accept');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)');
    assert.match(await cap.textContent('#generic-confirm-message'), /\(1 field added, 1 removed, 1 changed\)/, 'the Accept counts treat a group as one field');
    await cap.click('#btn-generic-confirm-proceed');
    await cap.waitForFunction(async ([tid]) => { const d = (await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').get()).data(); return d.baseVersion != null; }, [teamId]);
    cfg = await readFormConfig(cap, teamId, SEASON, TYPE);
    assert.deepEqual(ids(cfg.fields), ['driveType', 'autoG', 'endG', 'notes']);
    assert.deepEqual(cfg.fields.map((f) => f.sortOrder), [0, 1, 2, 3]);
    assert.deepEqual(subIds(cfg.fields[2]), ['hang', 'tags']);
    assert.deepEqual(cfg.retiredFields.map((r) => r.id).sort(), ['extra', 't1', 't2'], 'every sub-field that left the form is retired; specimens / samples (still on the form) are not');
    assert.deepEqual(Object.fromEntries(cfg.retiredFields.map((r) => [r.id, r.groupTitle])), { extra: 'Auto', t1: 'Team only', t2: 'Team only' });
    assert.equal(cfg.baseVersion, v1);
    await cap.waitForFunction(() => /matches official version/.test(document.getElementById('builder-official-text').textContent));
    assert.equal(await cap.isHidden('#btn-builder-official-differences'), true, 'equal form: no See differences');
    snaps = await readSnapshots(cap, teamId, SEASON, TYPE);
    assert.deepEqual(snaps.map((x) => x.action), ['merge', 'restore', 'accept'], 'every replace saved the form it replaced');
    await closeBuilder(cap);

    // ============ the identical-form rule ============
    const before = await readFormConfig(cap, teamId, SEASON, TYPE);
    const variant = (edit) => {
      const f = OFFICIAL_FORM();
      edit(f);
      return f;
    };
    // same form, different sortOrder numbers, explicit default flags, sub-field sortOrder: still equal -> no notice, nothing written
    const noisy = variant((f) => {
      f.forEach((x, i) => { x.sortOrder = i * 10; });
      f[1].fields.forEach((x, i) => { x.sortOrder = i; x.showInPreview = x.showInPreview !== false ? false : x.showInPreview; x.required = false; });
    });
    const v2 = await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: noisy });
    assert.equal(v2, v1 + 1);
    await cap.waitForTimeout(1200);
    assert.equal(await cap.locator('#official-forms-notice-myteam .official-notice-item').count(), 0, 'an equal form (groups included) gets no notice');
    assert.deepEqual(await readFormConfig(cap, teamId, SEASON, TYPE), before, 'and nothing is written for it');
    // any difference inside a group brings the notice back, undoing it hides it again
    const changes = [
      ['a sub-field label', (f) => { f[1].fields[2].label = 'Parking'; }],
      ['the group title', (f) => { f[2].title = 'End game'; }],
      ['a sub-field required flag', (f) => { f[1].fields[0].required = true; }],
      ['a sub-field option', (f) => { f[1].fields[2].options = ['Yes', 'No', 'Maybe']; }],
      ['the sub-field ORDER', (f) => { f[2].fields.reverse(); }],
      ['a sub-field removed', (f) => { f[1].fields.pop(); }],
      ['a sub-field added', (f) => { f[2].fields.push(s('extra2', 'Extra 2', 'text')); }]
    ];
    for (const [what, edit] of changes) {
      await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: variant(edit) });
      await waitItems(cap, 1);
      await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: OFFICIAL_FORM() });
      await waitItems(cap, 0);
      assert.ok(true, what);
    }
    assert.equal((await readFormConfig(cap, teamId, SEASON, TYPE)).handledVersion, v1, 'the rule only hides the notice, handledVersion is never written');

    // ============ admin: draft autosave with a group + See what changed ============
    await adminPage.click('#btn-open-admin-from-team');
    await adminPage.waitForSelector('#builder-modal:not(.hidden)');
    await adminPage.selectOption('#builder-season-select', SEASON);
    await adminPage.waitForFunction(() => currentBuilderSeason === '2021' && adminDrafts.has('2021_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    assert.equal(await adminPage.locator('#builder-field-list > .builder-field-item').count(), 4, 'the published form is the start of the draft: 4 entries, 2 of them groups');
    await G.openGroupEditorFor(adminPage, 'Endgame');
    await adminPage.fill('#bld-group-title', 'End game');
    await G.addSubField(adminPage, { label: 'Buddy', type: 'dropdown', options: ['Yes', 'No'] });
    await G.subRow(adminPage, 'Tags').locator('[data-builder-action="remove-sub"]').click();
    assert.equal(await G.saveGroup(adminPage), '');
    await adminPage.waitForFunction(() => document.getElementById('admin-save-state').textContent.trim() === 'Draft saved');
    const draftDoc = await adminPage.evaluate(async () => (await db.collection('officialFormDrafts').doc('2021_pitScouting').get()).data());
    assert.equal(draftDoc.fields.length, 4, 'a group is one entry in the autosaved draft');
    assert.equal(draftDoc.fields[2].title, 'End game');
    assert.deepEqual(subIds(draftDoc.fields[2]), ['hang', 'buddy'], 'the group is saved nested');
    // See what changed
    await adminPage.click('#btn-admin-changes');
    await adminPage.waitForSelector('#admin-changes-modal:not(.hidden)');
    const changeRows = await adminPage.$$eval('#admin-changes-list .admin-change-row', (els) => els.map((e) => ({ id: e.dataset.fieldId, status: e.dataset.status, text: e.querySelector('.admin-change-status').textContent.trim(), lines: e.querySelectorAll('.group-sub-line').length })));
    assert.deepEqual(changeRows.map((r) => [r.id, r.status]), [['driveType', 'unchanged'], ['autoG', 'unchanged'], ['endG', 'changed'], ['notes', 'unchanged']]);
    assert.equal(changeRows[2].text, 'Changed: Title, Sub-fields: added Buddy, removed Tags', 'the popup names what changed inside the group');
    assert.equal(changeRows[2].lines, 2, 'shown with the sub-fields of the version it started from');
    assert.equal(await adminPage.textContent('#admin-changes-summary'), '1 changed, 3 unchanged');
    await adminPage.click('#btn-admin-changes-close-inline');
    await adminPage.waitForSelector('#admin-changes-modal', { state: 'hidden' });
    // moving a sub-field inside the group is a "moved" in the group's line
    await G.openGroupEditorFor(adminPage, 'Auto elements');
    await G.subRow(adminPage, 'Park').locator('.btn-move-up').click();
    assert.equal(await G.saveGroup(adminPage), '');
    await adminPage.click('#btn-admin-changes');
    await adminPage.waitForSelector('#admin-changes-modal:not(.hidden)');
    const movedText = await adminPage.$eval('#admin-changes-list .admin-change-row[data-field-id="autoG"] .admin-change-status', (e) => e.textContent.trim());
    assert.equal(movedText, 'Changed: Sub-fields: moved');
    await adminPage.click('#btn-admin-changes-close-inline');
    // close + reopen: the draft with its groups comes back
    await adminPage.click('#btn-builder-close');
    await adminPage.waitForSelector('#builder-modal', { state: 'hidden' });
    await adminPage.click('#btn-open-admin-from-team');
    await adminPage.waitForSelector('#builder-modal:not(.hidden)');
    await adminPage.selectOption('#builder-season-select', SEASON);
    await adminPage.waitForFunction(() => currentBuilderSeason === '2021' && adminDrafts.has('2021_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    assert.deepEqual(await G.groupLines(adminPage, 'End game'), [{ label: 'Hang', meta: 'Dropdown (select one)' }, { label: 'Buddy', meta: 'Dropdown (select one)' }], 'the autosaved draft (group + sub-fields) was restored');
    assert.deepEqual((await G.groupLines(adminPage, 'Auto elements')).map((l) => l.label), ['# of Specimens', 'Park', 'Samples']);
    // publish it: the team form differs from it now (group inside), the notice returns
    await adminPage.click('#btn-admin-publish');
    await confirmGeneric(adminPage);
    await adminPage.waitForFunction(() => /Published version/.test(document.getElementById('builder-success').textContent));
    const v3 = await officialVersion(adminPage);
    const live = await adminPage.evaluate(async () => (await fetchOfficialForm('2021', 'pitScouting')).fields);
    assert.deepEqual(subIds(live[2]), ['hang', 'buddy']);
    assert.deepEqual(subIds(live[1]), ['specimens', 'park', 'samples'], 'the moved sub-field order was published');
    assert.equal(await adminPage.evaluate(async () => (await db.collection('officialFormDrafts').doc('2021_pitScouting').get()).exists), false, 'the draft is gone after publishing');
    await adminPage.click('#btn-builder-close');
    await adminPage.waitForSelector('#builder-modal', { state: 'hidden' });
    await waitItems(cap, 1);
    assert.ok(v3 > v2);

    // ============ Merge refuses a form that would use an id twice ============
    // a field standalone on the team's form but INSIDE a group on the official one: one id space, so the merge is refused
    const dupBefore = G.numbered([formField('driveType', 'Drive Type', 'text', { showInPreview: false }), formField('park', 'Park', 'text', { showInPreview: false }), formField('notes', 'Notes', 'textarea', { showInPreview: false })]);
    await cap.evaluate(async ([tid, fields]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').set({ fields, baseVersion: null, handledVersion: 0, retiredFields: [] });
    }, [teamId, dupBefore]);
    await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: G.numbered([
      formField('driveType', 'Drive Type', 'text', { showInPreview: false }),
      g('parkG', 'Parking', [s('park', 'Park', 'dropdown', { options: ['Yes', 'No'] }), s('other', 'Other', 'text')]),
      formField('notes', 'Notes', 'textarea', { showInPreview: false })
    ]) });
    await waitItems(cap, 1);
    const pureDup = await cap.evaluate(() => findDuplicateFormId([{ id: 'x', type: 'text' }, { id: 'g', type: 'group', fields: [{ id: 'x' }, { id: 'y' }] }]));
    assert.equal(pureDup, 'x', 'findDuplicateFormId looks inside groups');
    const snapsBefore = (await readSnapshots(cap, teamId, SEASON, TYPE)).length;
    await noticeButton(cap, TYPE, 'merge').click();
    await cap.waitForSelector('#official-merge-modal:not(.hidden)');
    await cap.click('#btn-official-merge-confirm');
    await cap.waitForFunction(() => /would use the field ID "park" twice/.test(document.getElementById('official-merge-error').textContent));
    assert.ok(await cap.isVisible('#official-merge-modal'), 'the Merge screen stays open with the message');
    assert.match(await cap.textContent('#official-merge-error'), /Nothing was saved\./);
    assert.deepEqual(ids((await readFormConfig(cap, teamId, SEASON, TYPE)).fields), ['driveType', 'park', 'notes'], 'nothing was written');
    assert.equal((await readSnapshots(cap, teamId, SEASON, TYPE)).length, snapsBefore, 'and no snapshot');
    await cap.click('#btn-official-merge-cancel');
    await cap.waitForSelector('#official-merge-modal', { state: 'hidden' });
    // Accept replaces the whole list, so it has no such clash
    await noticeButton(cap, TYPE, 'accept').click();
    await confirmGeneric(cap);
    await cap.waitForFunction(async ([tid]) => { const d = (await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').get()).data(); return d.fields[1].type === 'group'; }, [teamId]);
    assert.deepEqual(ids((await readFormConfig(cap, teamId, SEASON, TYPE)).retiredFields), [], 'park is on the form again (inside the group): it is not retired');

    // ============ layout: the popups with a long group title and many sub-fields ============
    const longTitle = 'A very long group title: how many of the game elements did the robot score during the autonomous period without a single mistake?';
    const manySubs = Array.from({ length: 8 }, (_, i) => s(`m${i}`, i === 0 ? 'AnUnbrokenSubFieldLabelThatHasNoSpacesAtAllAndIsVeryLongIndeedToTestWrapping' : `Sub-field number ${i} with a fairly long label`, i % 2 ? 'dropdown' : 'counter', i % 2 ? { options: ['A fairly long option name', 'B'] } : { min: 0 }));
    const longOfficial = G.numbered([formField('driveType', 'Drive Type', 'text', { showInPreview: false }), g('longG', longTitle, manySubs), g('autoG', 'Auto elements', [s('specimens', 'Specimens', 'counter', { min: 0 }), s('samples', 'Samples', 'counter', { min: 0 })])]);
    await cap.evaluate(async ([tid, fields]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc('2021_pitScouting').set({ fields: fields.map((f) => (f.id === 'longG' ? { ...f, fields: f.fields.slice(0, 5).reverse() } : f)), baseVersion: 3, handledVersion: 0, retiredFields: [] });
    }, [teamId, longOfficial]);
    await publishOfficialForm(adminPage, { season: SEASON, formType: TYPE, fields: longOfficial });
    await waitItems(cap, 1);
    const fits = async (what, modal, listSel, buttons) => {
      const m = await cap.evaluate(([modalSel, list, btns]) => {
        const card = document.querySelector(`${modalSel} .modal-card`).getBoundingClientRect();
        const iw = window.innerWidth;
        const ih = window.innerHeight;
        const items = [...document.querySelectorAll(`${modalSel} ${list} .builder-field-item, ${modalSel} ${list} .merge-field`)];
        const bad = items.filter((e) => { const r = e.getBoundingClientRect(); return r.right > card.right + 1 || r.left < card.left - 1; }).length;
        const lines = [...document.querySelectorAll(`${modalSel} ${list} .group-sub-line`)].filter((e) => { const r = e.getBoundingClientRect(); const row = e.closest('.builder-field-item, .merge-field').getBoundingClientRect(); return r.right > row.right + 1; }).length;
        const buttonsOk = btns.every((b) => { const r = document.querySelector(`${modalSel} ${b}`).getBoundingClientRect(); return r.top >= card.top - 1 && r.bottom <= card.bottom + 1 && r.bottom <= ih + 1 && r.right <= iw + 1 && r.left >= -1; });
        return { bad, lines, buttonsOk, cardW: card.width, iw, cardBottom: card.bottom, ih, pageW: document.documentElement.scrollWidth };
      }, [modal, listSel, buttons]);
      assert.equal(m.bad, 0, `${what}: no row runs outside the card`);
      assert.equal(m.lines, 0, `${what}: no sub-field line runs outside its row`);
      assert.ok(m.buttonsOk, `${what}: the buttons stay on screen (the list scrolls, not the card)`);
      assert.ok(m.cardBottom <= m.ih + 1 && m.cardW <= m.iw + 1, `${what}: the card fits the screen`);
      assert.ok(m.pageW <= m.iw + 1, `${what}: no sideways scroll`);
    };
    const sizes = [[320, 480], [320, 700], [375, 700], [414, 700], [768, 900], [1280, 900]];
    // viewer
    await noticeButton(cap, TYPE, 'view').click();
    await cap.waitForSelector('#official-form-view-modal:not(.hidden)');
    for (const [w, h] of sizes) { await cap.setViewportSize({ width: w, height: h }); await cap.waitForTimeout(150); await fits(`viewer ${w}x${h}`, '#official-form-view-modal', '#official-view-fields', ['#btn-official-view-close-inline']); }
    await cap.setViewportSize({ width: 1280, height: 900 });
    await cap.click('#btn-official-view-close-inline');
    // merge
    await noticeButton(cap, TYPE, 'merge').click();
    await cap.waitForSelector('#official-merge-modal:not(.hidden)');
    for (const [w, h] of sizes) { await cap.setViewportSize({ width: w, height: h }); await cap.waitForTimeout(150); await fits(`merge ${w}x${h}`, '#official-merge-modal', '#official-merge-list', ['#btn-official-merge-cancel', '#btn-official-merge-confirm']); }
    await cap.setViewportSize({ width: 1280, height: 900 });
    await cap.click('#btn-official-merge-cancel');
    await cap.waitForSelector('#official-merge-modal', { state: 'hidden' });
    // See differences
    await openBuilderFor(cap, SEASON, TYPE);
    await cap.waitForFunction(() => !document.getElementById('btn-builder-official-differences').classList.contains('hidden'));
    await cap.click('#btn-builder-official-differences');
    await cap.waitForSelector('#form-differences-modal:not(.hidden)');
    for (const [w, h] of sizes) { await cap.setViewportSize({ width: w, height: h }); await cap.waitForTimeout(150); await fits(`differences ${w}x${h}`, '#form-differences-modal', '#form-diff-list', ['#btn-form-diff-close-inline']); }
    await cap.setViewportSize({ width: 1280, height: 900 });
    await cap.click('#btn-form-diff-close-inline');
    await closeBuilder(cap);
    // admin See what changed
    await adminPage.click('#btn-open-admin-from-team');
    await adminPage.waitForSelector('#builder-modal:not(.hidden)');
    await adminPage.selectOption('#builder-season-select', SEASON);
    await adminPage.waitForFunction(() => currentBuilderSeason === '2021' && adminDrafts.has('2021_pitScouting') && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    await G.openGroupEditorFor(adminPage, longTitle);
    await adminPage.fill('#bld-group-title', `${longTitle} (edited)`);
    await G.subRow(adminPage, 'Sub-field number 1 with a fairly long label').locator('[data-builder-action="remove-sub"]').click();
    assert.equal(await G.saveGroup(adminPage), '');
    await adminPage.click('#btn-admin-changes');
    await adminPage.waitForSelector('#admin-changes-modal:not(.hidden)');
    const pg = adminPage;
    for (const [w, h] of sizes) {
      await pg.setViewportSize({ width: w, height: h });
      await pg.waitForTimeout(150);
      const m = await pg.evaluate(() => {
        const card = document.querySelector('#admin-changes-modal .modal-card').getBoundingClientRect();
        const rows = [...document.querySelectorAll('#admin-changes-list .builder-field-item')];
        const btn = document.getElementById('btn-admin-changes-close-inline').getBoundingClientRect();
        return { bad: rows.filter((e) => e.getBoundingClientRect().right > card.right + 1).length, btnOk: btn.bottom <= window.innerHeight + 1 && btn.bottom <= card.bottom + 1, pageW: document.documentElement.scrollWidth, iw: window.innerWidth };
      });
      assert.equal(m.bad, 0, `See what changed ${w}x${h}: rows stay in the card`);
      assert.ok(m.btnOk && m.pageW <= m.iw + 1, `See what changed ${w}x${h}: Close reachable, no sideways scroll`);
    }
    await pg.setViewportSize({ width: 1280, height: 900 });
    await pg.click('#btn-admin-changes-close-inline');
    await pg.click('#btn-admin-reset');
    await pg.waitForFunction(() => !/unpublished changes/.test(document.getElementById('admin-draft-state').textContent));
    await pg.click('#btn-builder-close');
    await pg.waitForSelector('#builder-modal', { state: 'hidden' });
    await deleteTeamAsLastMember(cap);
  }
};
