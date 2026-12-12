// (1) Standing rule: an inline error ALWAYS disappears by itself (js/inline-messages.js, ~6 s) - and goes at once when its
//     cause is fixed or its popup is closed / reopened. A new error restarts the clock; an old timer never wipes a newer one.
//     The bug that started it: the group editor's "A group needs at least 2 sub-fields" never cleared.
//     Covered: group editor (timer, fix = add a sub-field, restart, reopen), the field editor, a scouting-form required error
//     (timer + cleared by editing), the sign-in screen, any error line written with plain textContent (the watcher),
//     the opt-out for persistent state (data-persistent-message), confirm dialogs untouched, setStatusMessage's timer.
// (2) "Show in preview" is OFF by default for a NEW field / sub-field; an existing field keeps its saved value.
// (3) The builder's "Official form" box is hidden when no official form exists for the season + form type on screen,
//     and re-decided when the season or the Pit / Match tab changes.
// Throwaway season 2020 (no official form) + 2021 (shared official-forms season: its state is read, never assumed).

const assert = require('node:assert/strict');
const { signInUI, createTeamUI, formField, publishOfficialForm, openBuilderFor, closeBuilder, selectFixtureEvent, deleteTeamAsLastMember } = require('../lib/app');
const G = require('../lib/groups');
const { FIXTURE_EVENT } = require('../lib/harness');

const MIN_SUBS = 'A group needs at least 2 sub-fields. Add another one.';
const errText = (page, id) => page.textContent(`#${id}`).then((t) => t.trim());
const gone = (page, id, timeout) => page.waitForFunction((i) => document.getElementById(i).textContent.trim() === '', id, { timeout });

module.exports = {
  name: 'inline errors clear by themselves (timer + when fixed / reopened, no stale timer), Show in preview off for new fields, Official form box hidden without an official form',
  async run(ctx) {
    const admin = await ctx.adminUser();
    const captain = await ctx.makeUser('Captain Auto Clear');
    const cap = await ctx.newPage('captain');
    await signInUI(cap, captain);
    await createTeamUI(cap, 'Auto Clear Team');
    await selectFixtureEvent(cap);
    const teamId = await cap.evaluate(() => currentTeamData.id);
    const season = await cap.evaluate(() => resolveFormConfigSeason());

    // ============ the helper itself ============
    const unit = await cap.evaluate(async () => {
      const out = {};
      out.timeout = INLINE_MESSAGE_TIMEOUT_MS;
      const p = document.createElement('p'); p.className = 'error-message'; document.body.appendChild(p);
      setInlineMessage(p, 'one');
      out.set = p.textContent;
      clearInlineMessage(p);
      out.cleared = p.textContent;
      // persistent state is never auto-cleared
      const keep = document.createElement('p'); keep.className = 'error-message'; keep.setAttribute('data-persistent-message', ''); document.body.appendChild(keep);
      keep.textContent = 'You are the captain of a team with other members.';
      out.optOut = isAutoClearMessageEl(keep);
      out.watched = isAutoClearMessageEl(p);
      // a plain success line is not an error line
      const ok = document.createElement('p'); ok.className = 'success-message'; out.success = isAutoClearMessageEl(ok);
      p.remove(); keep.remove(); return out;
    });
    assert.equal(unit.timeout, 6000, 'one shared constant: about 6 seconds');
    assert.deepEqual([unit.set, unit.cleared, unit.optOut, unit.watched, unit.success], ['one', '', false, true, false]);
    // plain `textContent =` writes (all over the app) are caught by the watcher; the persistent element is not
    await cap.evaluate(() => {
      document.getElementById('td-error').textContent = 'plain write';
      const p = document.createElement('p'); p.id = 'smoke-persistent'; p.className = 'error-message'; p.setAttribute('data-persistent-message', ''); p.textContent = 'stays'; document.body.appendChild(p);
    });

    // ============ group editor: the reported bug ============
    await cap.evaluate(async ([tid, s]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_pitScouting`)
        .set({ fields: [{ id: 'a', label: 'Field A', type: 'text', required: false, sortOrder: 0, showInPreview: false }], baseVersion: null, handledVersion: 0, retiredFields: [] });
    }, [teamId, season]);
    await openBuilderFor(cap, season, 'pitScouting');
    await G.openGroupEditorNew(cap);
    await cap.fill('#bld-group-title', 'Auto');
    await G.addSubField(cap, { label: 'Only one', type: 'text' });
    // --- (a) the error shows, stays a few seconds, then disappears BY ITSELF
    assert.equal(await G.saveGroup(cap), MIN_SUBS);
    const t0 = Date.now();
    await cap.waitForTimeout(2500);
    assert.equal(await errText(cap, 'group-editor-error'), MIN_SUBS, 'still up after a couple of seconds (long enough to read)');
    await gone(cap, 'group-editor-error', 8000);
    const lifetime = Date.now() - t0;
    assert.ok(lifetime >= 5000 && lifetime <= 8500, `the error lived about 6 s (${lifetime} ms)`);
    // the plain-textContent error line and the td-error write cleared too; the persistent one did not
    assert.equal(await errText(cap, 'td-error'), '', 'a plain textContent error (no helper call) also disappeared');
    assert.equal(await errText(cap, 'smoke-persistent'), 'stays', 'data-persistent-message is never cleared');
    // --- (b) fixing the cause clears it AT ONCE: adding the second sub-field
    assert.equal(await G.saveGroup(cap), MIN_SUBS);
    await G.addSubField(cap, { label: 'Second', type: 'text' });
    assert.equal(await errText(cap, 'group-editor-error'), '', 'adding the 2nd sub-field cleared the error immediately');
    // removing one brings the problem back on the next Save, and editing a sub-field / reordering also clears
    await G.subRow(cap, 'Second').locator('[data-builder-action="remove-sub"]').click();
    assert.equal(await G.saveGroup(cap), MIN_SUBS);
    await G.addSubField(cap, { label: 'Second again', type: 'text' });
    assert.equal(await errText(cap, 'group-editor-error'), '');
    // typing in the editor clears a showing error too (a title error is fixed by typing a title)
    await cap.fill('#bld-group-title', '');
    assert.equal(await G.saveGroup(cap), 'Group title is required.');
    await cap.fill('#bld-group-title', 'Auto again');
    assert.equal(await errText(cap, 'group-editor-error'), '', 'typing the title cleared its error');
    // --- (c) a NEW error restarts the clock; the old timer must not clear it
    await cap.fill('#bld-group-title', '');
    await G.saveGroup(cap); // error 1 at t0
    await cap.waitForTimeout(4000);
    await cap.check('#bld-group-id-manual');
    await cap.fill('#bld-group-id', 'bad id');
    await cap.fill('#bld-group-title', 'Auto 3'); // typing clears error 1 (cause fixed)...
    assert.equal(await errText(cap, 'group-editor-error'), '');
    const msg2 = await G.saveGroup(cap); // ...and a different error is shown at t = 4 s
    assert.match(msg2, /Group ID must start with a letter/);
    const t2 = Date.now();
    await cap.waitForTimeout(3000); // 7 s after the FIRST error's start: the first timer would have fired by now
    assert.match(await errText(cap, 'group-editor-error'), /Group ID must start with a letter/, 'the newer message was NOT wiped by the older timer');
    await gone(cap, 'group-editor-error', 8000);
    assert.ok(Date.now() - t2 >= 5000, 'the newer message got its own full clock');
    // --- (d) close + reopen the editor: no stale message
    await cap.fill('#bld-group-id', 'autoThree');
    await cap.fill('#bld-group-title', '');
    await G.saveGroup(cap);
    assert.equal(await errText(cap, 'group-editor-error'), 'Group title is required.');
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#generic-confirm-modal:not(.hidden)'); // changed -> asks; the dialog is NOT an inline line
    await cap.click('#btn-generic-confirm-proceed');
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    await G.openGroupEditorNew(cap);
    assert.equal(await errText(cap, 'group-editor-error'), '', 'a reopened editor starts clean');
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });

    // ============ field editor: an error also goes away (timer) ============
    await cap.click('#btn-builder-add-field');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await cap.click('#btn-bld-save');
    await cap.waitForFunction(() => document.getElementById('field-editor-error').textContent.trim() !== '');
    assert.equal(await errText(cap, 'field-editor-error'), 'Field label is required.');
    await gone(cap, 'field-editor-error', 8500);
    // ...and typing the label clears it at once
    await cap.click('#btn-bld-save');
    await cap.waitForFunction(() => document.getElementById('field-editor-error').textContent.trim() !== '');
    await cap.fill('#bld-field-label', 'Something');
    assert.equal(await errText(cap, 'field-editor-error'), '', 'typing in the editor clears its error');

    // ============ (2) Show in preview: OFF for a new field and sub-field, saved value kept for an existing one ============
    assert.equal(await cap.isChecked('#bld-field-show-in-preview'), false, 'a NEW field starts with Show in preview unchecked');
    await cap.click('#btn-bld-cancel-inline');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await G.openGroupEditorNew(cap);
    await cap.click('#btn-grp-add-sub');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    assert.equal(await cap.isChecked('#bld-field-show-in-preview'), false, 'a NEW sub-field starts unchecked too');
    await cap.click('#btn-bld-cancel-inline');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await cap.click('#btn-grp-cancel-inline');
    await cap.waitForSelector('#group-editor-modal', { state: 'hidden' });
    // an added field is saved with showInPreview false
    await cap.click('#btn-builder-add-field');
    await cap.waitForSelector('#field-editor-modal:not(.hidden)');
    await cap.fill('#bld-field-label', 'Added plain');
    await cap.click('#btn-bld-save');
    await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    await cap.waitForFunction(async ([tid, s]) => (await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_pitScouting`).get()).data().fields.some((f) => f.id === 'addedPlain'), [teamId, season]);
    const added = await cap.evaluate(async ([tid, s]) => (await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_pitScouting`).get()).data().fields.find((f) => f.id === 'addedPlain'), [teamId, season]);
    assert.equal(added.showInPreview, false, 'saved with Show in preview off');
    // existing fields: a saved true stays checked, a saved false stays unchecked, a missing value means shown (old forms)
    await cap.evaluate(async ([tid, s]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_pitScouting`).set({ fields: [
        { id: 'yes', label: 'Yes', type: 'text', required: false, sortOrder: 0, showInPreview: true },
        { id: 'no', label: 'No', type: 'text', required: false, sortOrder: 1, showInPreview: false },
        { id: 'old', label: 'Old', type: 'text', required: false, sortOrder: 2 }
      ] }, { merge: true });
    }, [teamId, season]);
    await openBuilderFor(cap, season, 'matchScouting');
    await openBuilderFor(cap, season, 'pitScouting');
    await cap.waitForFunction(() => document.querySelectorAll('#builder-field-list .builder-field-item').length === 3);
    for (const [label, want] of [['Yes', true], ['No', false], ['Old', true]]) {
      await G.builderRow(cap, label).getByRole('button', { name: 'Edit' }).click();
      await cap.waitForSelector('#field-editor-modal:not(.hidden)');
      assert.equal(await cap.isChecked('#bld-field-show-in-preview'), want, `editing "${label}" keeps its saved value`);
      await cap.click('#btn-bld-cancel-inline');
      await cap.waitForSelector('#field-editor-modal', { state: 'hidden' });
    }
    await closeBuilder(cap);

    // ============ (3) the Official form box: hidden without an official form, re-decided on season / tab changes ============
    const adminPage = await ctx.newPage('admin');
    await signInUI(adminPage, admin);
    await publishOfficialForm(adminPage, { season: '2021', formType: 'pitScouting', fields: [formField('x', 'X', 'text', { sortOrder: 0 })] });
    await openBuilderFor(cap, '2020', 'pitScouting'); // no official form for 2020, ever
    assert.ok(await cap.isHidden('#builder-official-bar'), 'no official form: the whole box is hidden');
    assert.ok(await cap.isHidden('#btn-builder-official-view') && await cap.isHidden('#builder-official-text'), 'its text and its button are hidden with it');
    await cap.selectOption('#builder-season-select', '2021');
    await cap.waitForFunction(() => currentBuilderSeason === '2021' && !document.getElementById('builder-official-bar').classList.contains('hidden'));
    assert.ok(await cap.isVisible('#btn-builder-official-view'), 'season 2021 has an official pit form: the box and its button show');
    assert.match(await cap.textContent('#builder-official-text'), /official version \d+/i);
    // the Match tab: the box follows whether 2021 has an official MATCH form
    await cap.click('.builder-type-tab[data-builder-type="matchScouting"]');
    await cap.waitForFunction(() => currentFormBuilderType === 'matchScouting' && !document.getElementById('builder-field-list').textContent.includes('Loading'));
    const hasMatch = await cap.evaluate(() => officialForms.has('2021_matchScouting'));
    await cap.waitForFunction((want) => !document.getElementById('builder-official-bar').classList.contains('hidden') === want, hasMatch);
    // back to a season with none, then to the Pit tab of 2021 again
    await cap.selectOption('#builder-season-select', '2020');
    await cap.waitForFunction(() => currentBuilderSeason === '2020' && document.getElementById('builder-official-bar').classList.contains('hidden'));
    await cap.selectOption('#builder-season-select', '2021');
    await cap.click('.builder-type-tab[data-builder-type="pitScouting"]');
    await cap.waitForFunction(() => currentFormBuilderType === 'pitScouting' && currentBuilderSeason === '2021' && !document.getElementById('builder-official-bar').classList.contains('hidden'));
    // admin mode never shows the team's box
    await closeBuilder(cap);

    // ============ scouting form: a required-field error clears (timer + edit) ============
    await cap.evaluate(async ([tid, s]) => {
      await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_pitScouting`).set({ fields: [
        { id: 'must', label: 'Must', type: 'text', required: true, sortOrder: 0, showInPreview: false },
        { id: 'opt', label: 'Opt', type: 'text', required: false, sortOrder: 1, showInPreview: false }
      ], baseVersion: null, handledVersion: 0, retiredFields: [] }, { merge: true });
      invalidateFormConfigCache(tid, s);
    }, [teamId, season]);
    const openPit = async (n) => {
      await cap.evaluate(([num, code]) => openPitScoutForm(num, code), [n, FIXTURE_EVENT.code]);
      await cap.waitForSelector('#pit-modal:not(.hidden) #pit-dynamic-fields .pit-field');
      await cap.waitForFunction(() => currentPitLiveSession && currentPitLiveSession.isJoined());
    };
    await openPit(101);
    await cap.fill('#pit-modal #dyn-opt', 'x');
    await cap.click('#btn-pit-save');
    await cap.waitForFunction(() => document.getElementById('pit-modal-error').textContent.trim() !== '');
    assert.equal(await errText(cap, 'pit-modal-error'), '"Must" is required.');
    await gone(cap, 'pit-modal-error', 8500); // the timer
    await cap.click('#btn-pit-save');
    await cap.waitForFunction(() => document.getElementById('pit-modal-error').textContent.trim() !== '');
    await cap.fill('#pit-modal #dyn-must', 'now'); // the cause is fixed: gone at once
    assert.equal(await errText(cap, 'pit-modal-error'), '');
    await cap.click('#btn-pit-cancel-inline');
    await cap.waitForSelector('#pit-modal', { state: 'hidden' });

    // ============ a confirm dialog is NOT an inline line: it stays until the person answers ============
    await cap.evaluate(() => showConfirmModal({ title: 'Stay', message: 'Still here?', confirmLabel: 'OK', onConfirm: () => {} }));
    await cap.waitForTimeout(7000);
    assert.ok(await cap.isVisible('#generic-confirm-modal'), 'dialogs are dismissed by the person, never by a timer');
    await cap.click('#btn-generic-confirm-cancel');
    await cap.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
    await cap.evaluate(() => document.getElementById('smoke-persistent') && document.getElementById('smoke-persistent').remove());

    // ============ setStatusMessage (builder / export / team status lines) uses the same clock ============
    await cap.evaluate(() => setStatusMessage('builder', 'error', 'Builder error'));
    assert.equal(await errText(cap, 'builder-error'), 'Builder error');
    await gone(cap, 'builder-error', 8500);
    await cap.evaluate(() => { setStatusMessage('builder', 'error', 'First'); });
    await cap.waitForTimeout(4000);
    await cap.evaluate(() => { setStatusMessage('builder', 'error', 'Second'); });
    await cap.waitForTimeout(3000);
    assert.equal(await errText(cap, 'builder-error'), 'Second', 'a newer status message is not wiped by the older one\'s timer');
    await gone(cap, 'builder-error', 8000);
    await deleteTeamAsLastMember(cap);

    // ============ the sign-in screen: an error shows, then goes by itself, or when the email is typed ============
    const out = await ctx.newPage('signedout');
    await out.goto('/scouting/');
    await out.waitForSelector('#screen-login.active');
    await out.click('#btn-signin');
    assert.equal(await errText(out, 'signin-error'), 'Please enter your email address.');
    await gone(out, 'signin-error', 8500);
    await out.click('#btn-signin');
    assert.equal(await errText(out, 'signin-error'), 'Please enter your email address.');
    await out.fill('#input-signin-email', 'someone@smoke.test');
    assert.equal(await errText(out, 'signin-error'), '', 'typing the email clears the error at once');
  }
};
