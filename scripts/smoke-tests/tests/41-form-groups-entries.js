// Group fields (multi-part questions) on the ENTRY side: what a scout sees and what is stored / shown / exported.
// A group has a title and 2+ sub-fields; a sub-field's value is stored FLAT on the entry under the sub-field's OWN id
// (the group stores nothing); every reader sees the sub-fields as ordinary fields labelled "<group title>: <label>".
//   form       the title is a heading, the sub-fields sit under it in one bordered block (pit form, Match View live,
//              Team View batch, editing an entry); a required sub-field has the asterisk and is validated
//   empty rule "All fields are empty" looks at the sub-fields (a counter at "-" is blank, a typed 0 is a value)
//   counters   a counter sub-field keeps the "-" not-answered state and its Assumed value
//   stored     flat keys; live saves write a field only once touched, batch saves write null
//   shown      entry previews (scouted-matches list, Team Detail), Pit vs Match: "<group title>: <label>"
//   exports    Excel + the Sheets row builder: one column per sub-field, "N/A" when unanswered; "Include deleted fields"
//   retired    removing the group retires its sub-fields: an old entry shows them as deleted fields (flat, with the
//              note, never required), clearing + saving removes the key
// Uses the real forms on the real rules.

const fs = require('node:fs');
const assert = require('node:assert/strict');
const { signInUI, createTeamUI, selectFixtureEvent, openScoutingSubtab, teamRow, openBuilderFor, closeBuilder } = require('../lib/app');
const { FIXTURE_EVENT } = require('../lib/harness');
const G = require('../lib/groups');

const CODE = FIXTURE_EVENT.code;
const EMPTY_MSG = 'All fields are empty. Fill in at least one field before saving.';
const NA = 'N/A';
const AUTO = 'How many game elements do you score in auto?';
const AUTO_RE = 'How many game elements do you score in auto\\?'; // the title in a regular expression

const pitFields = (samplesRequired = false) => G.numbered([
  { id: 'notes', label: 'Notes', type: 'textarea', required: false, showInPreview: false },
  G.groupField('autoG', AUTO, [
    G.subField('specimens', '# of Specimens', 'counter', { min: 0, max: 20, step: 1, showInPreview: true }),
    G.subField('samples', '# of Samples', 'number', { required: samplesRequired, showInPreview: true }),
    G.subField('park', 'Park', 'dropdown', { options: ['Yes', 'No'], showInPreview: true })
  ]),
  G.groupField('endG', 'Endgame', [
    G.subField('hang', 'Hang', 'buttonGroup', { options: ['Low', 'High'], multi: false }),
    G.subField('tags', 'Tags', 'buttonGroup', { options: ['X', 'Y'], multi: true })
  ])
]);
const matchFields = (samplesRequired = false) => G.numbered([
  { id: 'matchNumber', label: 'Match Number', type: 'number', required: true, showInPreview: false },
  G.groupField('autoG', AUTO, [
    G.subField('specimens', '# of Specimens', 'counter', { min: 0, max: 20, step: 1, assumedValue: 5, showInPreview: true }),
    G.subField('samples', '# of Samples', 'number', { required: samplesRequired, showInPreview: true })
  ]),
  { id: 'notes', label: 'Notes', type: 'textarea', required: false, showInPreview: false }
]);

async function downloadExcel(page) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-export-choice-excel')]);
  const b64 = fs.readFileSync(await download.path()).toString('base64');
  return page.evaluate(async ({ data, name }) => {
    const read = (wb) => Object.fromEntries(wb.SheetNames.map(n => [n, XLSX.utils.sheet_to_json(wb.Sheets[n])]));
    if (/\.zip$/i.test(name)) {
      const zip = await JSZip.loadAsync(data, { base64: true });
      const out = {};
      for (const f of Object.keys(zip.files)) out[f] = read(XLSX.read(await zip.file(f).async('array'), { type: 'array' }));
      return out;
    }
    return { workbook: read(XLSX.read(data, { type: 'base64' })) };
  }, { data: b64, name: download.suggestedFilename() });
}
const choiceOpen = (page) => page.waitForSelector('#export-choice-modal:not(.hidden)');

module.exports = {
  name: 'form groups on entries: render, required, empty rule, counters, flat storage, previews, Excel + Sheets exports with N/A, retired group shown as deleted fields',
  async run(ctx) {
    const captain = await ctx.makeUser('Captain Group Entries');
    const page = await ctx.newPage('captain');
    await signInUI(page, captain);
    await createTeamUI(page, 'Group Entries Team');
    await selectFixtureEvent(page);
    const teamId = await page.evaluate(() => currentTeamData.id);
    const season = await page.evaluate(() => resolveFormConfigSeason());

    const putConfig = async (type, fields, extra = {}) => {
      await page.evaluate(async ([tid, s, t, f, ex]) => {
        await db.collection('teams').doc(tid).collection('formConfig').doc(`${s}_${t}`).set({ fields: f, baseVersion: null, handledVersion: 0, retiredFields: [], ...ex }, { merge: true });
        invalidateFormConfigCache(tid, s); invalidateMatchFormConfigCache(tid, s);
      }, [teamId, season, type, fields, extra]);
    };
    await putConfig('pitScouting', pitFields());
    await putConfig('matchScouting', matchFields());

    const docs = (col, n, m) => page.evaluate(async ([tid, code, num, mm, c]) => {
      let q = db.collection('teams').doc(tid).collection(c).where('eventCode', '==', code).where('teamNumber', '==', num);
      if (mm != null) q = q.where('matchNumber', '==', mm);
      return (await q.get()).docs.map(d => ({ id: d.id, ...d.data() }));
    }, [teamId, CODE, n, m == null ? null : m, col]);
    const pitDoc = async (n) => (await docs('pitScouting', n))[0];
    const matchDoc = async (n, m) => (await docs('matchScouting', n, m))[0];
    const err = (modal) => page.textContent(`#${modal}-modal-error`).then(t => t.trim());
    const done = async (modal) => { await page.click(modal === 'pit' ? '#btn-pit-save' : '#btn-match-save'); await page.waitForTimeout(250); };
    const closedOk = async (modal) => { await page.waitForSelector(`#${modal}-modal`, { state: 'hidden' }); assert.equal(await err(modal), ''); };
    const cancel = async (modal) => { await page.click(modal === 'pit' ? '#btn-pit-cancel-inline' : '#btn-match-cancel-inline'); await page.waitForSelector(`#${modal}-modal`, { state: 'hidden' }); };
    const openPit = async (n) => {
      await page.evaluate(([num, code]) => openPitScoutForm(num, code), [n, CODE]);
      await page.waitForSelector('#pit-modal:not(.hidden) #pit-dynamic-fields .pit-field');
      await page.waitForFunction(() => currentPitLiveSession && currentPitLiveSession.isJoined());
    };
    const openMatch = async (opener, args, live = true) => {
      await page.evaluate(opener, args);
      await page.waitForSelector('#match-modal:not(.hidden) #match-dynamic-fields .pit-field');
      if (live) await page.waitForFunction(() => currentMatchLiveSession && currentMatchLiveSession.isJoined());
    };
    const counterText = (modal, id) => page.textContent(`#${modal}-modal #dyn-${id} .counter-display`);
    const typeCounter = async (modal, id, text) => {
      await page.click(`#${modal}-modal #dyn-${id} .counter-display`);
      await page.keyboard.press('Control+A');
      if (text === '') await page.keyboard.press('Backspace'); else await page.keyboard.type(text);
      await page.keyboard.press('Enter');
    };
    const structure = (modal) => page.evaluate((m) => {
      const container = document.getElementById(`${m}-dynamic-fields`);
      return {
        groups: [...container.querySelectorAll(':scope > .form-group')].map((g) => ({
          id: g.dataset.groupId, role: g.getAttribute('role'), labelled: g.getAttribute('aria-labelledby') === g.querySelector('.form-group-title').id,
          title: g.querySelector('.form-group-title').textContent.trim(), tag: g.querySelector('.form-group-title').tagName,
          fields: [...g.querySelectorAll(':scope > .pit-field')].map((f) => ({ id: f.dataset.fieldId, label: f.querySelector('label').textContent.trim() }))
        })),
        plain: [...container.querySelectorAll(':scope > .pit-field')].map((f) => ({ id: f.dataset.fieldId, label: f.querySelector('label').textContent.trim() }))
      };
    }, modal);

    // ================= PIT: render =================
    await openPit(101);
    let s = await structure('pit');
    assert.deepEqual(s.plain.map((f) => f.id), ['notes'], 'a plain field stays outside any group block');
    assert.deepEqual(s.groups.map((g) => [g.id, g.title, g.role, g.labelled, g.tag]), [['autoG', AUTO, 'group', true, 'H4'], ['endG', 'Endgame', 'group', true, 'H4']], 'the title is a heading, the block is a labelled group');
    assert.deepEqual(s.groups[0].fields, [{ id: 'specimens', label: '# of Specimens' }, { id: 'samples', label: '# of Samples' }, { id: 'park', label: 'Park' }], 'sub-fields show just their own label under the heading');
    assert.deepEqual(s.groups[1].fields.map((f) => f.id), ['hang', 'tags']);
    // a sub-field's input uses the usual id and placeholder (its own label)
    assert.equal(await page.getAttribute('#pit-modal #dyn-samples', 'placeholder'), '# of Samples');
    assert.equal(await counterText('pit', 'specimens'), '-', 'a counter sub-field starts at "-" (not answered)');
    // ---- the empty rule looks at the sub-fields ----
    await done('pit');
    assert.equal(await err('pit'), EMPTY_MSG, 'nothing filled in any sub-field: refused');
    await page.click('#pit-modal #dyn-specimens .counter-btn-plus'); // 1
    await typeCounter('pit', 'specimens', '-'); // back to "-"
    assert.equal(await counterText('pit', 'specimens'), '-');
    await page.fill('#pit-modal #dyn-notes', '   ');
    await done('pit');
    assert.equal(await err('pit'), EMPTY_MSG, 'a counter at "-" and whitespace text are still blank');
    await page.fill('#pit-modal #dyn-samples', '0'); // a typed 0 IS a value
    await done('pit');
    await closedOk('pit');
    let d = await pitDoc(101);
    assert.strictEqual(d.samples, 0, 'the typed 0 is stored under the sub-field\'s own id');
    assert.ok(!('autoG' in d) && !('endG' in d), 'the group itself stores no value');
    assert.ok(d.specimens === null || !('specimens' in d), 'a counter pressed and typed back to "-" is null (touched) - never a number');
    assert.ok(!('hang' in d), 'nor an untouched button group');
    // a sub-field alone is enough (live)
    await openPit(303);
    await page.click('#pit-modal #dyn-hang .button-group-option >> text=High');
    await done('pit');
    await closedOk('pit');
    assert.strictEqual((await pitDoc(303)).hang, 'High');

    // ---- required sub-field ----
    await putConfig('pitScouting', pitFields(true));
    await openPit(202);
    s = await structure('pit');
    assert.equal(s.groups[0].fields[1].label, '# of Samples *', 'a required sub-field carries the asterisk');
    assert.equal(s.groups[0].fields[0].label, '# of Specimens', 'and only that one');
    await page.selectOption('#pit-modal #dyn-park', 'No');
    await done('pit');
    assert.equal(await err('pit'), `"${AUTO}: # of Samples" is required.`, 'validated like any required field, named with its group');
    assert.ok(await page.isVisible('#pit-modal'));
    await page.fill('#pit-modal #dyn-samples', '3');
    await page.click('#pit-modal #dyn-specimens .counter-btn-plus');
    await page.click('#pit-modal #dyn-hang .button-group-option >> text=Low');
    await page.click('#pit-modal #dyn-tags .button-group-option >> text=X');
    await page.click('#pit-modal #dyn-tags .button-group-option >> text=Y');
    await page.waitForTimeout(700);
    await done('pit');
    await closedOk('pit');
    d = await pitDoc(202);
    assert.deepEqual([d.specimens, d.samples, d.park, d.hang, d.tags], [1, 3, 'No', 'Low', ['X', 'Y']], 'every sub-field is stored flat under its own id');
    assert.ok(!('autoG' in d) && !('endG' in d));
    // ---- edit an existing entry: values show up in the right inputs ----
    await page.evaluate(([id, data]) => openPitScoutForm(data.teamNumber, data.eventCode), [d.id, d]);
    await page.waitForSelector('#pit-modal:not(.hidden) #pit-dynamic-fields .pit-field');
    await page.waitForFunction(() => currentPitLiveSession && currentPitLiveSession.isJoined());
    assert.equal(await counterText('pit', 'specimens'), '1');
    assert.equal(await page.inputValue('#pit-modal #dyn-samples'), '3');
    assert.equal(await page.inputValue('#pit-modal #dyn-park'), 'No');
    assert.equal(await page.locator('#pit-modal #dyn-hang .button-group-option.active').textContent(), 'Low');
    assert.deepEqual(await page.locator('#pit-modal #dyn-tags .button-group-option.active').allTextContents(), ['X', 'Y']);
    await page.fill('#pit-modal #dyn-samples', '');
    await done('pit');
    assert.equal(await err('pit'), `"${AUTO}: # of Samples" is required.`, 'editing: clearing a required sub-field is refused');
    await page.fill('#pit-modal #dyn-samples', '4');
    await done('pit');
    await closedOk('pit');
    assert.strictEqual((await pitDoc(202)).samples, 4);

    // ================= MATCH: Match View (live) =================
    await putConfig('matchScouting', matchFields(true));
    await openMatch(([n, code]) => openMatchScoutForm(n, code, 1, 'Alpha Bots'), [101, CODE]);
    s = await structure('match');
    assert.deepEqual(s.groups.map((g) => [g.id, g.title]), [['autoG', AUTO]]);
    assert.deepEqual(s.groups[0].fields.map((f) => f.label), ['# of Specimens', '# of Samples *']);
    assert.deepEqual(s.plain.map((f) => f.id), ['notes'], 'live: the match number is fixed (not a field), a plain field stays outside the group');
    assert.equal(await counterText('match', 'specimens'), '-');
    await page.click('#match-modal #dyn-specimens .counter-btn-plus');
    assert.equal(await counterText('match', 'specimens'), '6', 'a counter sub-field: + from "-" gives assumed value 5 + step 1');
    await page.waitForFunction(async ([tid, code]) => {
      const q = await db.collection('teams').doc(tid).collection('matchScouting').where('eventCode', '==', code).where('matchNumber', '==', 1).get();
      return q.size === 1 && q.docs[0].data().specimens === 6;
    }, [teamId, CODE]);
    await done('match');
    assert.equal(await err('match'), `"${AUTO}: # of Samples" is required.`);
    await page.fill('#match-modal #dyn-samples', '9');
    await done('match');
    await closedOk('match');
    let m = await matchDoc(101, 1);
    assert.deepEqual([m.specimens, m.samples], [6, 9]);
    assert.ok(!('autoG' in m) && !('notes' in m), 'flat keys only; an untouched live field has no key');

    // ================= MATCH: Team View (batch) =================
    await openMatch(([n, code]) => openMatchScoutForm(n, code), [101, CODE], false);
    s = await structure('match');
    assert.equal(await page.locator('#match-modal #dyn-matchNumber').count(), 1, 'batch: the match number is a field');
    assert.deepEqual(s.groups[0].fields.map((f) => f.id), ['specimens', 'samples']);
    await page.fill('#match-modal #dyn-matchNumber', '2');
    await done('match');
    assert.equal(await err('match'), `"${AUTO}: # of Samples" is required.`);
    await page.fill('#match-modal #dyn-samples', '7');
    await done('match');
    await closedOk('match');
    m = await matchDoc(101, 2);
    assert.deepEqual([m.specimens, m.samples, m.notes], [null, 7, null], 'batch: an untouched counter sub-field is saved as null (like any untouched field)');
    assert.ok(!('autoG' in m));
    // batch edit + empty check (a batch entry whose only sub-field values get cleared is refused)
    await putConfig('matchScouting', matchFields(false));
    await openMatch(([id, data]) => openMatchScoutEdit(id, data), [m.id, m], false);
    assert.equal(await counterText('match', 'specimens'), '-', 'a saved null shows "-"');
    assert.equal(await page.inputValue('#match-modal #dyn-samples'), '7');
    await page.fill('#match-modal #dyn-samples', '');
    await done('match');
    assert.equal(await err('match'), EMPTY_MSG, 'batch edit: every sub-field blank is refused');
    await typeCounter('match', 'specimens', '0');
    await done('match');
    await closedOk('match');
    m = await matchDoc(101, 2);
    assert.deepEqual([m.specimens, m.samples], [0, null], 'a typed 0 counter sub-field is a value and is stored');
    // live edit of an existing entry
    const m1 = await matchDoc(101, 1);
    await openMatch(([id, data]) => openMatchScoutEdit(id, data, true, 'Alpha Bots'), [m1.id, m1]);
    assert.equal(await counterText('match', 'specimens'), '6');
    assert.equal(await page.inputValue('#match-modal #dyn-samples'), '9');
    await page.fill('#match-modal #dyn-samples', '10');
    await page.waitForTimeout(700);
    await done('match');
    await closedOk('match');
    assert.equal((await matchDoc(101, 1)).samples, 10);
    // a third match with nothing in the counter: absent key (live)
    await openMatch(([n, code]) => openMatchScoutForm(n, code, 3, 'Alpha Bots'), [101, CODE]);
    await page.fill('#match-modal #dyn-samples', '2');
    await page.waitForTimeout(700);
    await done('match');
    await closedOk('match');

    // ================= previews, labels =================
    const labels = await page.evaluate(async ([tid, s2]) => (await loadFormConfig(tid, s2)).map((f) => [f.id, f.label, f.groupId || null]), [teamId, season]);
    assert.deepEqual(labels.filter((l) => l[2]).map((l) => l[1]), [`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`, `${AUTO}: Park`, 'Endgame: Hang', 'Endgame: Tags'], 'every reader of the form sees each sub-field as "<group title>: <label>"');
    await page.evaluate(([n, code]) => openMatchScoutedModal(n, code, {}), [101, CODE]);
    await page.waitForFunction(() => document.querySelectorAll('#msm-match-entries > *').length >= 3);
    const items = await page.$$eval('#msm-match-entries > *', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ')));
    const itemFor = (n) => items.find((t) => new RegExp(`^Match #${n}(?!\\d)`).test(t)) || '';
    assert.match(itemFor(1), new RegExp(`${AUTO_RE}: # of Specimens: 6`), 'scouted matches: the preview line names the sub-field with its group');
    assert.match(itemFor(1), new RegExp(`${AUTO_RE}: # of Samples: 10`));
    assert.match(itemFor(2), new RegExp(`${AUTO_RE}: # of Specimens: 0`), 'a typed 0 shows 0');
    assert.match(itemFor(2), new RegExp(`${AUTO_RE}: # of Samples: —`), 'unanswered shows the blank placeholder');
    assert.match(itemFor(3), new RegExp(`${AUTO_RE}: # of Specimens: —`));
    await page.evaluate(() => closeMatchScoutedModal());
    // Team Detail pit preview: one line per sub-field in the preview
    await page.evaluate(([n, code]) => openTeamDetailModal(n, code, {}), [202, CODE]);
    await page.waitForFunction(() => /Scouted by/.test(document.getElementById('td-pit-data-status').textContent));
    const pitLines = await page.$$eval('#td-pit-data-list > div', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    assert.deepEqual(pitLines, [`${AUTO}: # of Specimens1`, `${AUTO}: # of Samples4`, `${AUTO}: ParkNo`], 'Team Detail: the sub-fields marked "Show in preview", labelled with their group');
    await page.evaluate(() => closeTeamDetailModal());

    // ================= exports: Excel and the Sheets row builder =================
    await openScoutingSubtab(page, 'pit');
    await page.click('#btn-export-event-pit'); await choiceOpen(page);
    const xp = (await downloadExcel(page)).workbook['Pit Scouting'];
    const hdr = Object.keys(xp[0]);
    assert.deepEqual(hdr.slice(0, 2), ['Team Name', 'Team Number']);
    for (const col of ['Notes', `${AUTO}: # of Specimens`, `${AUTO}: # of Samples`, `${AUTO}: Park`, 'Endgame: Hang', 'Endgame: Tags']) assert.ok(hdr.includes(col), `Excel pit export has the column "${col}" (${hdr.join(' | ')})`);
    assert.ok(!hdr.includes(AUTO) && !hdr.includes('Endgame'), 'there is NO column for the group itself');
    const prow = (n) => xp.find((r) => r['Team Number'] === n);
    assert.deepEqual([`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`, `${AUTO}: Park`, 'Endgame: Hang', 'Endgame: Tags'].map((c) => prow(202)[c]), [1, 4, 'No', 'Low', 'X + Y']);
    assert.deepEqual([`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`, `${AUTO}: Park`, 'Endgame: Hang', 'Endgame: Tags', 'Notes'].map((c) => prow(101)[c]), [NA, 0, NA, NA, NA, NA], 'unanswered sub-fields are N/A, a real 0 stays 0');
    assert.equal(prow(303)['Endgame: Hang'], 'High');
    assert.equal(prow(303)[`${AUTO}: # of Samples`], NA);
    await openScoutingSubtab(page, 'match');
    await page.click('#btn-export-event-match'); await choiceOpen(page);
    const xm = (await downloadExcel(page)).workbook['Match Scouting'];
    const mrow = (n) => xm.find((r) => r['Match Number'] === n);
    assert.deepEqual([`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`, 'Notes'].map((c) => mrow(1)[c]), [6, 10, NA]);
    assert.deepEqual([`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`].map((c) => mrow(2)[c]), [0, NA], 'a batch-saved null is N/A');
    assert.deepEqual([`${AUTO}: # of Specimens`, `${AUTO}: # of Samples`].map((c) => mrow(3)[c]), [NA, 2], 'a live-saved untouched counter (no key) is N/A');
    // whole-team export (zip)
    await page.click('#dashboard-tabs .tab[data-dtab="myteam"]');
    await page.click('#btn-myteam-export'); await choiceOpen(page);
    const whole = await downloadExcel(page);
    const wb = whole[Object.keys(whole).find((n) => /SMOKE1/.test(n))];
    assert.ok(Object.keys(wb['Match Scouting'][0]).includes(`${AUTO}: # of Samples`), 'whole-team export: the sub-field columns');
    assert.equal(wb['Pit Scouting'].find((r) => r['Team Number'] === 101)['Endgame: Tags'], NA);
    // per-team match export (View Matches Scouted)
    await page.click('#dashboard-tabs .tab[data-dtab="scouting"]');
    await page.evaluate(([n, c]) => openMatchScoutedModal(n, c, {}), [101, CODE]);
    await page.waitForFunction(() => document.querySelectorAll('#msm-match-entries > *').length >= 3);
    await page.click('#msm-export-team-match'); await choiceOpen(page);
    const tm = Object.values(await downloadExcel(page))[0];
    const tmRows = tm['Match Scouting'] || Object.values(tm).find((r) => r.length && 'Match Number' in r[0]);
    assert.ok(tmRows.every((r) => `${AUTO}: # of Specimens` in r), 'per-team match export has the sub-field column on every row');
    await page.evaluate(() => closeMatchScoutedModal());
    // the Sheets path builds its cells with the same row builder: same headers + N/A
    const sheets = await page.evaluate(async ([tid, s2]) => {
      const pitF = await loadFormConfigReadOnly(tid, s2, 'pitScouting', getDefaultPitFields);
      const matchF = await loadFormConfigReadOnly(tid, s2, 'matchScouting', getDefaultMatchFields);
      const pitD = (await db.collection('teams').doc(tid).collection('pitScouting').get()).docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.teamNumber === 101 || d.teamNumber === 202);
      const matchD = (await db.collection('teams').doc(tid).collection('matchScouting').get()).docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.teamNumber === 101);
      return { pit: buildPitSheetRows(pitF, pitD), match: buildMatchSheetRows(matchF, matchD), flat: pitF.map((f) => f.id) };
    }, [teamId, season]);
    assert.ok(!sheets.flat.includes('autoG'), 'the field list the exports read has no group entries, only sub-fields');
    assert.deepEqual(sheets.pit[0].slice(0, 3), ['Team Name', 'Team Number', 'Notes']);
    assert.ok(sheets.pit[0].includes(`${AUTO}: # of Specimens`) && sheets.pit[0].includes('Endgame: Tags'));
    const colOf = (rows, name) => rows[0].indexOf(name);
    const r101 = sheets.pit.find((r) => r[1] === 101);
    assert.equal(r101[colOf(sheets.pit, `${AUTO}: # of Specimens`)], NA);
    assert.equal(r101[colOf(sheets.pit, `${AUTO}: # of Samples`)], 0);
    assert.equal(sheets.match.find((r) => r[2] === 2)[colOf(sheets.match, `${AUTO}: # of Samples`)], NA, 'Sheets rows: N/A for a null sub-field');

    // ================= Pit vs Match =================
    await openScoutingSubtab(page, 'compare');
    await (await teamRow(page, '#team-list-compare', 101)).getByRole('button', { name: 'Compare' }).click();
    await page.waitForSelector('#comparison-modal:not(.hidden)');
    await page.waitForFunction(() => /Avg|No data/.test(document.getElementById('cmp-match-stats').textContent));
    const cmp = (await page.textContent('#cmp-match-stats')).replace(/\s+/g, ' ');
    assert.match(cmp, new RegExp(`${AUTO_RE}: # of Specimens\\s*Avg 3\\.0 \\(min 0, max 6\\) — n=2`), `averages skip the null / absent counters, sub-field named with its group (${cmp})`);
    assert.match(cmp, new RegExp(`${AUTO_RE}: # of Samples\\s*Avg 6\\.0 \\(min 2, max 10\\) — n=2`), 'match 2 has no samples answer (cleared): n=2, not 3');
    assert.match((await page.textContent('#cmp-pit-data')).replace(/\s+/g, ' '), new RegExp(`${AUTO_RE}: # of Samples0`));
    // the read-only entry viewer draws the groups too (it is the same form, with every input disabled)
    await page.click('#btn-cmp-view-pit-entry');
    await page.waitForSelector('#view-entry-modal:not(.hidden)');
    assert.deepEqual(await page.$$eval('#view-entry-fields .form-group .form-group-title', (els) => els.map((e) => e.textContent.trim())), [AUTO, 'Endgame'], 'the entry viewer shows the group headings');
    assert.equal(await page.inputValue('#view-entry-fields #dyn-samples'), '0');
    await page.evaluate(() => closeViewEntryModal());
    await page.click('#btn-cmp-export'); await choiceOpen(page);
    const cx = (await downloadExcel(page)).workbook;
    assert.ok(cx['Match Stats Summary'].some((r) => r.Field === `${AUTO}: # of Specimens` && r.Detail === 'Average' && r.Value === 3), 'the Pit vs Match export names the sub-field with its group');
    assert.ok(Object.keys(cx['Pit Data'][0]).includes(`${AUTO}: # of Samples`));
    await page.evaluate(() => { document.getElementById('comparison-modal').classList.add('hidden'); });
    const statsRows = await page.evaluate(() => computeMatchFieldStats([{ a: null }, {}, { a: 4 }], [{ id: 'a', label: 'G: A', type: 'counter', groupId: 'g', groupTitle: 'G', subLabel: 'A' }]).map((x) => [x.field.label, x.count, x.avg]));
    assert.deepEqual(statsRows, [['G: A', 1, 4]], 'Pit vs Match skips null counters as before');

    // ================= retire the group: old entries show deleted fields =================
    await page.click('#dashboard-tabs .tab[data-dtab="myteam"]');
    await openBuilderFor(page, season, 'pitScouting');
    await G.builderRow(page, AUTO).getByRole('button', { name: '✕' }).click();
    await page.waitForSelector('#generic-confirm-modal:not(.hidden)');
    await page.click('#btn-generic-confirm-proceed');
    await page.waitForSelector('#generic-confirm-modal', { state: 'hidden' });
    await page.waitForFunction(() => ![...document.querySelectorAll('#builder-field-list .builder-field-label')].some((e) => /game elements/.test(e.textContent)));
    await closeBuilder(page);
    const cfg = await page.evaluate(async ([tid, id]) => (await db.collection('teams').doc(tid).collection('formConfig').doc(id).get()).data(), [teamId, `${season}_pitScouting`]);
    assert.deepEqual(cfg.retiredFields.map((r) => r.id).sort(), ['park', 'samples', 'specimens'], 'one retired entry per sub-field, the group itself is not retired');
    assert.ok(cfg.retiredFields.every((r) => r.groupTitle === AUTO));
    // the old entry (team 202): value + note for each retired sub-field that HAS a value, never required, not inside any group block
    await page.evaluate(() => { invalidateFormConfigCache(); });
    await page.evaluate(async ([id]) => { /* reload the entry from Firestore like the app does */ }, [d.id]);
    await openPit(202);
    const old = await page.evaluate(() => {
      const c = document.getElementById('pit-dynamic-fields');
      return [...c.querySelectorAll('.pit-field.field-retired')].map((f) => ({
        id: f.dataset.fieldId, label: f.querySelector('label').textContent.trim(), note: f.querySelector('.retired-field-note').textContent.trim(),
        inGroup: !!f.closest('.form-group'), required: !!f.querySelector('[required]'), value: (f.querySelector('input,select') || {}).value || (f.querySelector('.counter-display') || {}).textContent
      }));
    });
    assert.deepEqual(old.map((o) => o.id).sort(), ['park', 'samples', 'specimens']);
    assert.deepEqual(old.map((o) => o.label).sort(), [`${AUTO}: # of Samples`, `${AUTO}: # of Specimens`, `${AUTO}: Park`].sort(), 'a deleted sub-field is labelled "<group title>: <label>"');
    assert.ok(old.every((o) => /^Deleted field/.test(o.note) && !o.inGroup && !o.required), 'the note, shown flat (no group block), never required');
    assert.equal(old.find((o) => o.id === 'samples').value, '4');
    assert.deepEqual(await structure('pit').then((x) => x.groups.map((g) => g.id)), ['endG'], 'the still-existing group is still a group block');
    // clear one + save: no required error, the key is removed
    await page.fill('#pit-modal #dyn-samples', '');
    await done('pit');
    await closedOk('pit');
    const after = await pitDoc(202);
    assert.ok(!('samples' in after) && after.park === 'No', 'clearing a deleted sub-field removes its key, the others keep their values');
    // team 303 never had those values: no deleted fields shown; and a new entry shows none
    await openPit(303);
    assert.equal(await page.locator('#pit-modal .field-retired').count(), 0, 'an entry with no value in them shows no deleted fields');
    await cancel('pit');
    // exports: "Include deleted fields" columns carry the group title
    const withDeleted = await page.evaluate(async ([tid, s2]) => {
      const f = await loadFormConfigReadOnly(tid, s2, 'pitScouting', getDefaultPitFields);
      const docs = (await db.collection('teams').doc(tid).collection('pitScouting').get()).docs.map((x) => ({ id: x.id, ...x.data() }));
      const rows = buildPitSheetRows(f, docs, { includeDeleted: true });
      return { header: rows[0], flat: f.map((x) => x.id), offered: exportHasDeletedFieldValues({ pitFields: f, pitDocs: docs }) };
    }, [teamId, season]);
    assert.ok(withDeleted.header.includes(`${AUTO}: # of Specimens (deleted)`), `deleted sub-field columns keep the group title (${withDeleted.header.join(' | ')})`);
    assert.ok(withDeleted.header.includes(`${AUTO}: Park (deleted)`));
    assert.equal(withDeleted.offered, true, 'the option is offered because an included entry has a value in a deleted sub-field');
    const noDeleted = await page.evaluate(async ([tid, s2]) => {
      const f = await loadFormConfigReadOnly(tid, s2, 'pitScouting', getDefaultPitFields);
      const docs = (await db.collection('teams').doc(tid).collection('pitScouting').get()).docs.map((x) => ({ id: x.id, ...x.data() }));
      return buildPitSheetRows(f, docs)[0];
    }, [teamId, season]);
    assert.ok(!noDeleted.some((h) => /\(deleted\)/.test(h)), 'off by default: no deleted columns');

    // ================= layout: the form with groups, 320px to 1280px =================
    await putConfig('pitScouting', G.numbered([
      { id: 'notes', label: 'Notes', type: 'textarea', required: false, showInPreview: false },
      G.groupField('longG', 'A very long group title: how many of the game elements did the robot score during the autonomous period without a mistake?', [
        G.subField('l1', 'AnUnbrokenSubFieldLabelThatHasNoSpacesAtAllAndIsVeryLongIndeedToTestWrapping', 'counter', { min: 0, step: 1 }),
        G.subField('l2', 'A long dropdown sub-field label that wraps over several lines on a narrow screen', 'dropdown', { options: ['An option with a rather long name', 'Short'], required: true }),
        G.subField('l3', 'Buttons', 'buttonGroup', { options: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'], multi: true })
      ])
    ]));
    await openPit(404);
    for (const width of [320, 375, 414, 768, 1280]) {
      await page.setViewportSize({ width, height: 700 });
      await page.waitForTimeout(150);
      const m2 = await page.evaluate(() => {
        const card = document.querySelector('#pit-modal .modal-card').getBoundingClientRect();
        const g = document.querySelector('#pit-modal .form-group').getBoundingClientRect();
        const kids = [...document.querySelectorAll('#pit-modal .form-group .pit-field')].map((f) => f.getBoundingClientRect());
        const title = document.querySelector('#pit-modal .form-group-title');
        return { gl: g.left, gr: g.right, cl: card.left, cr: card.right, inside: kids.every((k) => k.left >= g.left - 1 && k.right <= g.right + 1), clip: title.scrollWidth - title.clientWidth,
          pageW: document.documentElement.scrollWidth, iw: window.innerWidth, n: kids.length };
      });
      assert.equal(m2.n, 3);
      assert.ok(m2.gl >= m2.cl - 1 && m2.gr <= m2.cr + 1, `${width}px: the group block sits inside the form card`);
      assert.ok(m2.inside, `${width}px: the sub-fields sit inside the block`);
      assert.ok(m2.clip <= 1, `${width}px: the long title is not clipped`);
      assert.ok(m2.pageW <= m2.iw + 1, `${width}px: no sideways page scroll`);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await cancel('pit');
  }
};
