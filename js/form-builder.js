// ====== Pit & Match Scouting Form Builder (Captain only) ======
// Allows team captains to add, remove, reorder, and edit fields
// in the pit scouting or match scouting form configuration.
// Config stored in: teams/{teamId}/formConfig/{season}_pitScouting or {season}_matchScouting
// (dynamic-form.js). The builder always edits whichever season the app's
// global season selector currently shows (same convention as events/teams
// elsewhere) — there's no separate season picker inside the builder itself.

// ====== Current form type being edited ======
let currentFormBuilderType = 'pitScouting'; // 'pitScouting' or 'matchScouting'

// ====== Season the builder is currently editing — resolved once when the
// builder opens (see openFormBuilder()), from resolveFormConfigSeason()
// (dynamic-form.js), which defaults to the app's currently-selected season. ======
let currentBuilderSeason = null;

// ====== Max fields allowed in the entry preview line at once (per form type
// — pit and match each get their own budget), so the Team Detail card's
// preview can't be configured into unreadable clutter. ======
const PREVIEW_FIELD_CAP = 6;

// ====== Size limits that firestore.rules enforces on list sizes (field CONTENTS are not validated).
// A group counts as ONE entry in `fields` (its sub-fields sit inside it); its sub-fields go to
// retiredFields one entry each when it (or one of them) is removed.
//   official form / admin draft: fields <= 100 entries        (isValidOfficialForm / isValidOfficialFormDraft)
//   retiredFields (team form):   <= 200 entries               (isValidFormConfigVersioning)
//   formSnapshots:               fields <= 200, retiredFields <= 200
// The builder refuses, with a plain message, an edit that would break one of them. ======
const OFFICIAL_FORM_ENTRY_CAP = 100;
const TEAM_FORM_ENTRY_CAP = 200;
const RETIRED_FIELDS_CAP = 200;

// An edit the builder refuses because of a size limit above (message is shown as written).
class BuilderLimitError extends Error {}

// The message to show when a builder write failed: a limit error says so, anything else is the caller's.
function builderErrorMessage(err, fallback) {
  return err instanceof BuilderLimitError ? err.message : fallback;
}

function builderEntryCap() {
  return builderMode === 'admin' ? OFFICIAL_FORM_ENTRY_CAP : TEAM_FORM_ENTRY_CAP;
}

// Every id in use on a form (group ids and sub-field ids share ONE id space with the plain fields),
// except the entry at skipIndex (the field / group being edited).
function formIdsExcept(fields, skipIndex) {
  const ids = [];
  (fields || []).forEach((f, i) => {
    if (i === skipIndex) return;
    ids.push(f.id);
    if (isGroupField(f)) groupSubFields(f).forEach((s) => ids.push(s.id));
  });
  return ids;
}

// Fields currently marked "Show in preview" (a group counts by its sub-fields), leaving out the
// entry at skipIndex.
function previewCountExcept(fields, skipIndex) {
  return formLeafFields((fields || []).filter((_, i) => i !== skipIndex)).filter((f) => f.showInPreview !== false).length;
}

// ====== Field type options ======
const FIELD_TYPES = [
  { value: 'dropdown', label: 'Dropdown (select one)' },
  { value: 'text', label: 'Short Text' },
  { value: 'number', label: 'Number' },
  { value: 'counter', label: 'Counter (+/-)' },
  { value: 'textarea', label: 'Long Text / Notes' },
  { value: 'buttonGroup', label: 'Button Group' }
];

// ====== Which form the builder edits ======
// 'team' (the default) edits the team's own form, teams/{teamId}/formConfig, and
// every change is saved at once. 'admin' is the same screen and the same field
// editor pointed at an unpublished DRAFT of an official form
// (official-form-admin.js): nothing is saved until the admin presses Publish,
// and no team is needed.
let builderMode = 'team';

function builderTeamId() {
  return builderMode === 'admin' ? 'admin' : currentTeamData?.id;
}

// ====== Open the form builder ======
async function openFormBuilder(type) {
  builderMode = 'team';
  currentFormBuilderType = type || 'pitScouting';
  currentBuilderSeason = resolveFormConfigSeason();

  const teamId = currentTeamData?.id;
  if (!teamId) {
    if (typeof showNoticeModal === 'function') {
      showNoticeModal({ title: 'Team Not Loaded', message: 'Team data not loaded.' });
    }
    return;
  }

  // Verify template editing permission (captain or canEditTemplates permission)
  const canEdit = typeof canUserEditTemplates === 'function' ? canUserEditTemplates() : (currentTeamRoles && currentTeamRoles[currentUser?.uid] === 'captain');
  if (!canEdit) {
    if (typeof showNoticeModal === 'function') {
      showNoticeModal({ title: 'Permission Denied', message: 'You do not have permission to edit the form configuration.' });
    }
    return;
  }

  populateBuilderSeasonSelect();
  document.getElementById('builder-modal').classList.remove('hidden');
  await applyBuilderSeasonAndType(teamId);
}

// ====== Open the same builder on an official-form draft (the Admin screen,
// official-form-admin.js). ======
async function openBuilderInAdminMode(type, season) {
  builderMode = 'admin';
  currentFormBuilderType = type || 'pitScouting';
  populateBuilderSeasonSelect();
  currentBuilderSeason = String(season || getCurrentFtcSeason());
  document.getElementById('builder-modal').classList.remove('hidden');
  await applyBuilderSeasonAndType(builderTeamId());
}

// ====== Switch builder type tab — preserves whatever season is currently
// selected (see the season <select>'s own change handler below); only the
// type changes here, unlike a fresh openFormBuilder() call which always
// resets to the app's globally-selected season. ======
function switchBuilderType(type) {
  if (type === currentFormBuilderType) return;
  currentFormBuilderType = type;
  const teamId = builderTeamId();
  if (!teamId) return;
  applyBuilderSeasonAndType(teamId);
}

// ====== Shared refresh: title, season label/select, type-tab active state,
// status message, and the field list itself — for whatever
// currentBuilderSeason/currentFormBuilderType currently are. Used by both a
// fresh open (after its own permission check/modal-show) and every
// in-builder season or type switch (which skip those, the modal's already
// open). ======
async function applyBuilderSeasonAndType(teamId) {
  const title = currentFormBuilderType === 'matchScouting' ? 'Match Scouting Form Builder' : 'Pit Scouting Form Builder';
  document.getElementById('builder-modal-title').textContent = builderMode === 'admin' ? `Admin: Official ${title}` : title;
  // Team mode shows the "Official form" bar; admin mode shows the publish panel
  // instead (and its own help text).
  const isAdmin = builderMode === 'admin';
  document.getElementById('builder-help-team').classList.toggle('hidden', isAdmin);
  document.getElementById('builder-help-admin').classList.toggle('hidden', !isAdmin);
  // (team mode: shown only when an official form exists for THIS season + type; refreshBuilderOfficialBar() re-checks)
  document.getElementById('builder-official-bar').classList.toggle('hidden', isAdmin
    || !officialForms.has(officialFormId(currentBuilderSeason, currentFormBuilderType)));
  // Re-decide the box (visibility + text) for THIS season + type right away, so it never shows the previous one's
  // text while the field list loads; its text part runs synchronously, the Restore lookup finishes later.
  if (!isAdmin) refreshBuilderOfficialBar();
  document.getElementById('builder-admin-panel').classList.toggle('hidden', !isAdmin);
  // The admin's version history belongs to one season + type: closed again on any switch / reopen.
  document.getElementById('admin-history-list').classList.add('hidden');

  const seasonSelect = document.getElementById('builder-season-select');
  if (seasonSelect) seasonSelect.value = currentBuilderSeason;

  document.querySelectorAll('.builder-type-tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.builderType === currentFormBuilderType);
  });

  // builder-modal stays open across multiple field edits (unlike pit-modal/
  // match-modal, which close on save) — its error/success messages use the
  // same auto-clearing helper sheets-export.js's export flows already do
  // (setStatusMessage/clearStatusMessage), rather than sitting there
  // indefinitely until the next edit happens to touch them.
  if (typeof clearStatusMessage === 'function') clearStatusMessage('builder');

  await renderBuilderFields(teamId);
  if (isAdmin) {
    if (typeof refreshAdminPanel === 'function') refreshAdminPanel();
  } else {
    refreshBuilderOfficialBar();
  }
}

// ====== The "Official form" bar (team mode): what the latest official form
// for this season + type is, how the team's form relates to it, and the two
// actions that are always available — view the official form (and Accept / Merge
// from there) and restore the previous form. Kept live by official-forms.js's
// listeners. ======
function builderModalIsOpen() {
  return !document.getElementById('builder-modal').classList.contains('hidden');
}

let builderOfficialBarToken = 0;

// The "Official form" box is team-mode only; hidden when there is nothing official to show for the form on screen.
function setBuilderOfficialBarVisible(visible) {
  const bar = document.getElementById('builder-official-bar');
  if (bar) bar.classList.toggle('hidden', builderMode !== 'team' || !visible);
}
async function refreshBuilderOfficialBar() {
  if (builderMode !== 'team' || !builderModalIsOpen()) return;
  const token = ++builderOfficialBarToken;
  const formId = officialFormId(currentBuilderSeason, currentFormBuilderType);
  const official = officialForms.get(formId);
  const config = teamConfigDocs.get(formId);
  // No official form for this season + type: nothing to say and nothing the "Official form" button could open,
  // so the whole box stays hidden (also re-decided on every season / Pit-Match switch, see
  // applyBuilderSeasonAndType()). Restore previous form is the only other thing in it: it needs a snapshot, which
  // only an Accept / Merge of an official form creates, so it comes back below if there is one.
  setBuilderOfficialBarVisible(!!official);
  const textEl = document.getElementById('builder-official-text');
  const viewBtn = document.getElementById('btn-builder-official-view');
  const diffBtn = document.getElementById('btn-builder-official-differences');
  const sameAsOfficial = !!(official && config && sameFieldLists(config.fields, official.fields));
  let text;
  if (!official) {
    text = 'No official form has been published for this season and form type.';
  } else if (sameAsOfficial) {
    // Display only (nothing is written): the team's fields already ARE the official form.
    text = `Your form matches official version ${official.version}.`;
  } else {
    // Differs: say how, with the same comparison the admin "See what changed" uses (never "based on the latest" when it differs).
    const diff = config ? summarizeFormDifferences(config.fields, official.fields) : null;
    const withDiff = diff && diff.total > 0 ? `, with ${diff.sentence}` : '';
    if (!config || config.baseVersion == null) {
      text = `Official version ${official.version} is available. Your form is not based on an official version${withDiff}.`;
    } else if (config.baseVersion >= official.version) {
      text = `Your form is based on official version ${config.baseVersion}${withDiff}.`;
    } else {
      text = `Official version ${official.version} is available. Your form is based on version ${config.baseVersion}${withDiff}.`;
    }
  }
  if (official && config && !sameAsOfficial && (config.handledVersion || 0) >= official.version && config.baseVersion !== official.version) {
    text += ' You chose to keep your own form for this version.';
  }
  textEl.textContent = text;
  viewBtn.disabled = !official;
  // (only matters in the rare case the box is up for Restore previous form alone)
  textEl.classList.toggle('hidden', !official);
  viewBtn.classList.toggle('hidden', !official);
  // "See differences" only when there is something to see.
  if (diffBtn) diffBtn.classList.toggle('hidden', !(official && config && !sameAsOfficial));

  // Restore previous form: only offered when there is something to restore.
  const restoreBtn = document.getElementById('btn-builder-restore-previous');
  restoreBtn.classList.add('hidden');
  try {
    const snaps = await listFormSnapshots(currentTeamData.id, currentBuilderSeason, currentFormBuilderType);
    if (token === builderOfficialBarToken && builderMode === 'team') {
      restoreBtn.classList.toggle('hidden', snaps.length === 0);
      setBuilderOfficialBarVisible(!!official || snaps.length > 0);
    }
  } catch (err) {
    console.warn('Could not look for previous forms:', err);
  }
}

// After Accept / Merge / Restore replaced the team's form: re-read it into the
// open builder.
function onTeamFormReplacedForBuilder() {
  if (builderMode === 'team' && builderModalIsOpen() && currentTeamData?.id) {
    renderBuilderFields(currentTeamData.id).then(refreshBuilderOfficialBar);
  }
}

// ====== Populate the in-builder season <select> — same fixed year range
// (current season down to current-8, floor 2020) and label/game-name
// convention as the app's main #select-season (populateSeasonDropdown(),
// first-api.js), independently built rather than sharing that function's own
// loop — same convention ftcscout.js's populateAwardsSeasonSelect() already
// follows for ITS own independent season <select>. Rebuilt every open (not
// just once) so a season that only just gained game-name data, or a newly
// rolled-over current season, is always reflected. ======
function populateBuilderSeasonSelect() {
  const select = document.getElementById('builder-season-select');
  if (!select) return;
  select.innerHTML = '';

  const current = getCurrentFtcSeason();
  const startYear = Math.max(current - 8, 2020);

  for (let y = current; y >= startYear; y--) {
    const option = document.createElement('option');
    option.value = y;
    option.textContent = current === y ? `${formatFtcSeasonLabel(y)} (current)` : formatFtcSeasonLabel(y);
    select.appendChild(option);
    if (typeof ensureSeasonGameNameLoaded === 'function') ensureSeasonGameNameLoaded(y);
  }
}

// ====== Get the current season-scoped config doc ID ======
function getBuilderConfigDocId() {
  return `${currentBuilderSeason}_${currentFormBuilderType}`;
}

// ====== Get the current cached config (fields array only) ======
//
// The list is the one the builder last RENDERED (builderShown), falling back to
// the shared form-config cache. The cache can't be relied on alone: the live
// formConfig listener (auth.js) empties it on every change to the team's
// config docs — including the builder's own writes — and an edit made against
// an emptied cache would save a one-field list over the whole form.
let builderShown = null; // { key, fields }
// The retired ids the builder last saw for the form it shows (read with the config / returned by its own
// writes), so the "not a retired id" check never waits on the live listener.
let builderKnownRetired = null; // { key, ids }
function builderShownKey() {
  return `${builderMode}|${currentTeamData?.id}|${currentBuilderSeason}|${currentFormBuilderType}`;
}

function getBuilderCachedConfig() {
  if (builderMode === 'admin') return getAdminDraftFields(currentBuilderSeason, currentFormBuilderType);
  const teamId = currentTeamData?.id;
  if (!teamId || !currentBuilderSeason) return null;
  if (builderShown && builderShown.key === builderShownKey()) return builderShown.fields;
  const cache = currentFormBuilderType === 'matchScouting' ? matchFormConfigCache : formConfigCache;
  const cached = cache.get(`${teamId}_${currentBuilderSeason}`);
  return cached ? cached.fields : null;
}

// ====== Set the current cached config, after a builder write ======
function setBuilderCachedConfig(fields, teamId, retiredFields) {
  if (builderMode === 'admin') {
    setAdminDraftFields(currentBuilderSeason, currentFormBuilderType, fields);
    return;
  }
  builderShown = { key: builderShownKey(), fields };
  if (Array.isArray(retiredFields)) builderKnownRetired = { key: builderShownKey(), ids: retiredFields.map((r) => r && r.id).filter(Boolean) };
  const cache = currentFormBuilderType === 'matchScouting' ? matchFormConfigCache : formConfigCache;
  // Only the fields changed: keep the entry's version bookkeeping and retired
  // fields (unless the write just changed those: retiredFields given). An entry
  // the listener already emptied stays empty — a fields-only entry would hide
  // the retired fields from the next form that reads it; the next load fetches.
  const existing = cache.get(`${teamId}_${currentBuilderSeason}`);
  if (!existing) return;
  cache.set(`${teamId}_${currentBuilderSeason}`, {
    ...existing,
    fields,
    season: currentBuilderSeason,
    ...(Array.isArray(retiredFields) ? { retiredFields } : {})
  });
}

// ====== Invalidate the current config cache ======
function invalidateBuilderConfigCache() {
  if (builderMode === 'admin') return;
  const teamId = currentTeamData?.id;
  if (currentFormBuilderType === 'matchScouting') {
    invalidateMatchFormConfigCache(teamId, currentBuilderSeason);
  } else {
    invalidateFormConfigCache(teamId, currentBuilderSeason);
  }
}

// ====== Load the current config (fields array) ======
async function loadBuilderConfig(teamId) {
  if (builderMode === 'admin') return loadAdminDraftFields(currentBuilderSeason, currentFormBuilderType);
  const defaults = currentFormBuilderType === 'matchScouting' ? getDefaultMatchFields : getDefaultPitFields;
  const cache = currentFormBuilderType === 'matchScouting' ? matchFormConfigCache : formConfigCache;
  const result = await loadSeasonScopedFormConfig(teamId, currentBuilderSeason, currentFormBuilderType, defaults, cache);
  builderKnownRetired = { key: builderShownKey(), ids: (result.retiredFields || []).map((r) => r && r.id).filter(Boolean) };
  return result.fields;
}

// ====== Save the field list. Team mode writes the team's formConfig doc —
// merged, so the version bookkeeping and retired fields next to `fields` are
// never wiped by a field edit. Admin mode keeps the change in the unpublished
// draft only (setBuilderCachedConfig() does that), so there is nothing to write. ======
//
// Retiring (team mode, opts.syncRetired): the same write also keeps
// retiredFields right, read fresh inside a transaction so an Accept/Merge made
// elsewhere meanwhile isn't overwritten from a stale cache — a field in
// opts.retire (the one just removed) is added with its full definition
// (replacing an older retired entry with that id), and any retired id that is
// on the new field list again is dropped. retiredFields is only written when
// it actually changes. Returns the retiredFields now stored, or null when this
// write did not look at them.
async function writeBuilderFields(teamId, fields, opts = {}) {
  if (builderMode === 'admin') return null;
  const ref = db.collection('teams').doc(teamId)
    .collection('formConfig').doc(getBuilderConfigDocId());
  if (!opts.syncRetired) {
    await ref.set({ fields }, { merge: true });
    return null;
  }
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const current = snap.exists && Array.isArray(snap.data().retiredFields) ? snap.data().retiredFields : [];
    // A group's sub-fields are ordinary fields as far as ids go (activeIds); opts.retire is one definition
    // (a removed field) or a list (a removed group's sub-fields, or the sub-fields removed from a group).
    const activeIds = new Set(formLeafFields(fields).map((f) => f.id));
    const retireList = opts.retire ? [].concat(opts.retire) : [];
    const removedIds = new Set(retireList.map((r) => r.id));
    const next = current.filter((r) => r && !activeIds.has(r.id) && !removedIds.has(r.id));
    retireList.forEach((r) => { if (!activeIds.has(r.id)) next.push({ ...r }); });
    if (next.length > RETIRED_FIELDS_CAP) {
      throw new BuilderLimitError(`Too many deleted fields are being kept (at most ${RETIRED_FIELDS_CAP}). Nothing was saved.`);
    }
    const changed = JSON.stringify(next) !== JSON.stringify(current);
    tx.set(ref, changed ? { fields, retiredFields: next } : { fields }, { merge: true });
    return next;
  });
}

// ====== Render the field list in the builder ======
// Only the LATEST render may fill the list: a slow load for an earlier season /
// form type (e.g. the first open's, still creating its config when the user has
// already switched) must not land on top of the one now selected.
let builderRenderToken = 0;

async function renderBuilderFields(teamId) {
  const list = document.getElementById('builder-field-list');
  list.innerHTML = '<p class="help-text" style="text-align:center">Loading...</p>';
  const token = ++builderRenderToken;

  try {
    const fields = await loadBuilderConfig(teamId);
    if (token !== builderRenderToken) return;
    list.innerHTML = '';
    if (builderMode !== 'admin') builderShown = { key: builderShownKey(), fields: fields || [] };

    if (!fields || fields.length === 0) {
      list.innerHTML = '<p class="help-text" style="text-align:center">No fields yet. Add one below.</p>';
      return;
    }

    fields.forEach((field, index) => {
      const item = createBuilderFieldItem(field, index);
      list.appendChild(item);
    });
  } catch (err) {
    if (token !== builderRenderToken) return;
    console.error('Failed to load config for builder:', err);
    list.innerHTML = '<p class="help-text" style="color:var(--error)">Failed to load fields.</p>';
  }
}

// "Dropdown (select one) • Required • In Preview" — the grey line under a field's label.
function builderFieldMeta(field) {
  const typeLabel = FIELD_TYPES.find(t => t.value === field.type)?.label || field.type;
  const inPreview = field.showInPreview !== false;
  return `${typeLabel}${field.required ? ' • Required' : ''}${inPreview ? ' • In Preview' : ''}`;
}

function builderGroupMeta(group) {
  const n = groupSubFields(group).length;
  return `Group • ${n} sub-field${n === 1 ? '' : 's'}`;
}

// ====== Create a single field editor row ======
function createBuilderFieldItem(field, index) {
  const item = document.createElement('div');
  item.className = 'builder-field-item';
  item.dataset.index = index;
  item.dataset.fieldId = field.id;
  // A reorder moves the rows in place (reorderRowsInPlace) instead of rebuilding the list, so a row never trusts the
  // index it was created with: it reads where it is NOW.
  const at = () => Number(item.dataset.index);

  // Drag handle
  const dragHandle = document.createElement('span');
  dragHandle.className = 'builder-drag-handle';
  dragHandle.textContent = '⠿';
  dragHandle.title = 'Drag to reorder';
  dragHandle.setAttribute('aria-label', 'Drag to reorder');
  // Pointer events: one code path for mouse, touch and pen (the handle alone has
  // touch-action: none in the CSS, so the rest of the page still scrolls).
  dragHandle.addEventListener('pointerdown', (event) => startFieldDrag(event, item));

  // Move up/down buttons
  const moveGroup = document.createElement('div');
  moveGroup.className = 'builder-move-group';

  const moveUpBtn = document.createElement('button');
  moveUpBtn.className = 'btn-move btn-move-up';
  moveUpBtn.textContent = '▲';
  moveUpBtn.title = 'Move up';
  moveUpBtn.disabled = index === 0;
  moveUpBtn.addEventListener('click', () => moveField(at(), -1, 'up'));

  const moveDownBtn = document.createElement('button');
  moveDownBtn.className = 'btn-move btn-move-down';
  moveDownBtn.textContent = '▼';
  moveDownBtn.title = 'Move down';
  const config = getBuilderCachedConfig();
  moveDownBtn.disabled = index === (config?.length || 0) - 1;
  moveDownBtn.addEventListener('click', () => moveField(at(), 1, 'down'));

  moveGroup.appendChild(moveUpBtn);
  moveGroup.appendChild(moveDownBtn);

  // Field summary
  const summary = document.createElement('div');
  summary.className = 'builder-field-summary';

  const isGroup = isGroupField(field);
  const labelEl = document.createElement('span');
  labelEl.className = 'builder-field-label';
  labelEl.textContent = isGroup ? field.title : field.label;

  const metaEl = document.createElement('span');
  metaEl.className = 'builder-field-meta';
  metaEl.textContent = isGroup ? builderGroupMeta(field) : builderFieldMeta(field);

  summary.appendChild(labelEl);
  summary.appendChild(metaEl);
  // A group's sub-fields are listed under its title, indented (edited in the group editor).
  if (isGroup) {
    item.classList.add('builder-field-item--group');
    item.dataset.groupId = field.id;
    const subs = document.createElement('div');
    subs.className = 'group-sub-list';
    groupSubFields(field).forEach((sub) => {
      const line = document.createElement('div');
      line.className = 'group-sub-line';
      line.dataset.subFieldId = sub.id;
      const subLabel = document.createElement('span');
      subLabel.className = 'group-sub-label';
      subLabel.textContent = sub.label;
      const subMeta = document.createElement('span');
      subMeta.className = 'group-sub-meta';
      subMeta.textContent = builderFieldMeta(sub);
      line.appendChild(subLabel);
      line.appendChild(subMeta);
      subs.appendChild(line);
    });
    summary.appendChild(subs);
  }

  // Action buttons
  const actions = document.createElement('div');
  actions.className = 'builder-field-actions';

  const editBtn = document.createElement('button');
  editBtn.className = 'btn btn-small btn-outline';
  editBtn.textContent = 'Edit';
  editBtn.addEventListener('click', () => (isGroup ? openGroupEditor(at()) : openFieldEditor(at())));

  const copyBtn = document.createElement('button');
  copyBtn.className = 'btn btn-small btn-outline builder-copy-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.title = isGroup ? 'Add a copy of this group (with new IDs for its sub-fields) right below it' : 'Add a copy of this field right below it';
  copyBtn.dataset.builderAction = 'copy';
  copyBtn.addEventListener('click', () => copyField(at()));

  const removeBtn = document.createElement('button');
  removeBtn.className = 'btn btn-small btn-outline';
  removeBtn.textContent = '✕';
  removeBtn.style.cssText = 'color:var(--error); border-color:var(--error)';
  removeBtn.addEventListener('click', () => removeField(at()));

  actions.appendChild(editBtn);
  actions.appendChild(copyBtn);
  actions.appendChild(removeBtn);

  item.appendChild(dragHandle);
  item.appendChild(moveGroup);
  item.appendChild(summary);
  item.appendChild(actions);

  return item;
}

// ====== Derive a Field ID candidate from a Field Label — camelCase: split
// into words on any run of non-alphanumerics, lowercase the first word,
// capitalize the rest, join with no separator (e.g. "Auto Points" ->
// "autoPoints"), then strip any leading non-letters so the result always
// starts with a letter (matching the Field ID validation rule in
// saveFieldEdit() below). ======
function slugifyFieldLabel(label) {
  const words = (label || '').trim().split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (words.length === 0) return '';

  const camel = words
    .map((word, i) => {
      const lower = word.toLowerCase();
      return i === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  return camel.replace(/^[^a-zA-Z]+/, '');
}

// ====== Open field editor sub-modal to edit an existing field or add a new one ======
let editingFieldIndex = -1;
// A field's ID follows its label as the user types it (see the bld-field-label input listener below) until the
// field's FIRST SAVE, then it is LOCKED for good: old entries store their answers under the ID, so a saved field's
// ID must never change (a later "follow always + migrate old entries" is a separate piece of work). "Saved" =
// builderIdIsSaved(): in the team's saved form (team mode) / in the form the admin draft started from (admin mode).
// A field that is not saved yet (new, or only added in this group-editor session / admin draft) has its ID input
// read-only and auto-following; ticking bld-field-id-manual (see its change listener below) unlocks it for typing
// and stops the follow — unchecking snaps back to whatever auto-generation currently produces, confirming first if
// that would discard a manually-typed value.
let fieldIdAutoFollow = false;

const SAVED_FIELD_ID_NOTE = 'ID is locked because this field is already saved, so past entries keep their answers.';
const SAVED_GROUP_ID_NOTE = 'ID is locked because this group is already saved.';

// The ids that already exist in the SAVED form: the team's form (builderShown / config cache = what is written), or
// in admin mode the form the draft started from. null = unknown (the draft's starting form could not be read), which
// counts as "everything is saved" (locked is the safe side).
function builderSavedIdSet() {
  if (builderMode === 'admin') {
    const basis = getAdminDraftBasisFields(currentBuilderSeason, currentFormBuilderType);
    return basis ? new Set(formIdsExcept(basis, -1)) : null;
  }
  return new Set(formIdsExcept(getBuilderCachedConfig() || [], -1));
}

function builderIdIsSaved(id) {
  if (!id) return false;
  const saved = builderSavedIdSet();
  return saved === null ? true : saved.has(id);
}

// The ID a (sub-)field being edited gets from its label: camelCase, never an ID already on the form, and - for a
// sub-field - never a deleted field's ID (its old values would show up in it). A plain field may still take a
// retired ID (the old rule), so that is not avoided there. '' when the label has nothing to build an ID from.
function suggestFieldId(label) {
  const base = slugifyFieldLabel(label);
  if (!base) return '';
  const isSub = fieldEditorTarget === 'sub';
  const taken = new Set(isSub ? groupEditorTakenIds(editingFieldIndex) : formIdsExcept(getBuilderCachedConfig() || [], editingFieldIndex));
  if (isSub) builderRetiredFieldIds().forEach((id) => taken.add(id));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base}${n}`)) return `${base}${n}`;
}

// Which list the field editor is editing: 'top' = a field of the form itself (saved at once), 'sub' = a sub-field
// of the group editor that is open (kept in groupDraft.subs until the group is saved).
let fieldEditorTarget = 'top';

function openFieldEditor(index, target) {
  editingFieldIndex = index;
  fieldEditorTarget = target === 'sub' ? 'sub' : 'top';
  const isSub = fieldEditorTarget === 'sub';

  const teamId = builderTeamId();
  if (!teamId) return;

  // Populate the editor form
  const fields = isSub ? (groupDraft ? groupDraft.subs : []) : (getBuilderCachedConfig() || []);
  const field = index >= 0 && index < fields.length ? fields[index] : null;

  document.getElementById('field-editor-title').textContent = isSub ? (field ? 'Edit Sub-field' : 'Add Sub-field') : (field ? 'Edit Field' : 'Add Field');
  document.getElementById('btn-bld-save').textContent = isSub ? 'Save Sub-field' : 'Save Field';
  const idInput = document.getElementById('bld-field-id');
  const manualRow = document.getElementById('bld-field-id-manual-row');
  const manualCheckbox = document.getElementById('bld-field-id-manual');
  const idNote = document.getElementById('bld-field-id-warning');
  if (field && builderIdIsSaved(field.id)) {
    // Already saved: the ID never changes (past entries keep their answers) and there is no way to unlock it.
    fieldIdAutoFollow = false;
    if (manualRow) manualRow.classList.add('hidden');
    if (manualCheckbox) manualCheckbox.checked = false;
    idInput.readOnly = true;
    idNote.textContent = SAVED_FIELD_ID_NOTE;
  } else {
    // New, or only in a draft so far: the ID follows the label. An unsaved field whose ID was typed by hand keeps it
    // (manual box ticked) instead of being overwritten.
    const wasTypedByHand = !!field && field.id !== suggestFieldId(field.label);
    fieldIdAutoFollow = !wasTypedByHand;
    if (manualRow) manualRow.classList.remove('hidden');
    if (manualCheckbox) manualCheckbox.checked = wasTypedByHand;
    idInput.readOnly = !wasTypedByHand;
    idNote.textContent = '';
  }

  document.getElementById('bld-field-label').value = field?.label || '';
  idInput.value = field?.id || '';
  document.getElementById('bld-field-type').value = field?.type || 'text';
  document.getElementById('bld-field-required').checked = field?.required || false;
  // An existing field shows its saved setting (a missing showInPreview, from before the setting existed, means
  // shown). A NEW field (or sub-field) starts UNchecked: the preview holds at most PREVIEW_FIELD_CAP fields, so a
  // field is added to it on purpose, never by default.
  document.getElementById('bld-field-show-in-preview').checked = field ? field.showInPreview !== false : false;
  document.getElementById('bld-field-options').value = field?.options ? field.options.join('\n') : '';
  const multiCheckbox = document.getElementById('bld-field-multi');
  if (multiCheckbox) multiCheckbox.checked = field?.multi || false;
  const modalErrorEl = document.getElementById('field-editor-error');
  if (modalErrorEl) modalErrorEl.textContent = '';

  document.getElementById('bld-field-min').value = field?.min ?? 0;
  document.getElementById('bld-field-max').value = field?.max ?? '';
  document.getElementById('bld-field-step').value = field?.step ?? 1;
  // Assumed value: an older field that only has defaultValue shows it here (the stored form is not rewritten until saved).
  document.getElementById('bld-field-assumed').value = field && field.type === 'counter' ? counterAssumedValue(field) : 0;

  // Show/hide options/counter config based on type
  toggleOptionsField();

  document.getElementById('field-editor-modal').classList.remove('hidden');
}

function closeFieldEditor() {
  document.getElementById('field-editor-modal').classList.add('hidden');
  editingFieldIndex = -1;
  fieldEditorTarget = 'top';
}

function toggleOptionsField() {
  const type = document.getElementById('bld-field-type').value;
  const optionsGroup = document.getElementById('bld-field-options-group');
  const counterGroup = document.getElementById('bld-field-counter-group');
  const multiGroup = document.getElementById('bld-field-multi-group');
  // Dropdown and Button Group share the same newline-delimited options list.
  optionsGroup.style.display = (type === 'dropdown' || type === 'buttonGroup') ? 'block' : 'none';
  counterGroup.style.display = type === 'counter' ? 'block' : 'none';
  if (multiGroup) multiGroup.style.display = type === 'buttonGroup' ? 'block' : 'none';
}

// ====== Counter settings worth a second look before saving (counter type only) ======
// Both are allowed (the counter still works), they just usually mean a slip:
//  - minimum = maximum: the counter can only ever be that one number.
//  - an Assumed value that was set (not the default 0) and is MORE than one step outside minimum-maximum
//    (assumed < min - step, or assumed > max + step): it is treated as the nearest limit when + / - is pressed.
//    An Assumed value left at 0 (or never set) never warns by itself, and one exactly one step below the
//    minimum / above the maximum is the normal way to make the first + give the minimum / maximum.
// Returns the sentences to confirm, [] in the normal case.
const COUNTER_SAME_MIN_MAX_WARNING = 'Minimum and maximum are the same, so this counter can only ever be that one number. A dropdown or button group is usually better.';
const COUNTER_ASSUMED_OUTSIDE_WARNING = 'The assumed value is outside the minimum-maximum range, so it will be treated as the nearest limit.';
function counterSaveWarnings(minRaw, maxRaw, assumedRaw, stepRaw) {
  const min = minRaw !== '' ? Number(minRaw) : 0;
  const max = maxRaw !== '' ? Number(maxRaw) : null;
  const assumed = assumedRaw !== '' ? Number(assumedRaw) : 0;
  const step = stepRaw !== undefined && stepRaw !== '' && Number(stepRaw) > 0 ? Number(stepRaw) : 1;
  const warnings = [];
  if (max !== null && min === max) warnings.push(COUNTER_SAME_MIN_MAX_WARNING);
  if (assumed !== 0 && (assumed < min - step || (max !== null && assumed > max + step))) warnings.push(COUNTER_ASSUMED_OUTSIDE_WARNING);
  return warnings;
}

// ====== Save the field being edited ======
// (opts.skipCounterWarning: set when the person has just answered "Save anyway" to the counter confirm below;
// a click handler passes an Event here, which has no such property.)
async function saveFieldEdit(opts) {
  // Validation/failure messages use the field-editor sub-modal's OWN error
  // element, not the parent Form Builder screen's — that modal stays open
  // (or, on a save failure, is still open) through every case below, and the
  // parent's builder-error sits behind it, invisible to whoever's looking at
  // this topmost modal. builder-success is still correct for the one case
  // that actually uses it (below): by then closeFieldEditor() has already
  // run, so the parent screen is what's showing again.
  const modalErrorEl = document.getElementById('field-editor-error');
  if (modalErrorEl) modalErrorEl.textContent = '';
  if (typeof clearStatusMessage === 'function') clearStatusMessage('builder');

  const label = document.getElementById('bld-field-label').value.trim();
  const fieldId = document.getElementById('bld-field-id').value.trim();
  const type = document.getElementById('bld-field-type').value;
  const required = document.getElementById('bld-field-required').checked;
  const showInPreview = document.getElementById('bld-field-show-in-preview').checked;
  const optionsRaw = document.getElementById('bld-field-options').value;
  const multi = document.getElementById('bld-field-multi')?.checked || false;
  const minRaw = document.getElementById('bld-field-min').value.trim();
  const maxRaw = document.getElementById('bld-field-max').value.trim();
  const stepRaw = document.getElementById('bld-field-step').value.trim();
  const assumedRaw = document.getElementById('bld-field-assumed').value.trim();

  if (!label) {
    if (modalErrorEl) modalErrorEl.textContent = 'Field label is required.';
    return;
  }
  if (!fieldId) {
    if (modalErrorEl) modalErrorEl.textContent = 'Field ID (database key) is required.';
    return;
  }
  // Validate field ID format: lowercase, no spaces, alphanumeric + underscore
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(fieldId)) {
    if (modalErrorEl) modalErrorEl.textContent = 'Field ID must start with a letter and contain only letters, numbers, and underscores.';
    return;
  }
  if ((type === 'dropdown' || type === 'buttonGroup') && !optionsRaw.trim()) {
    if (modalErrorEl) modalErrorEl.textContent = 'Options are required. Enter one per line.';
    return;
  }
  if (type === 'counter' && maxRaw !== '' && minRaw !== '' && Number(maxRaw) < Number(minRaw)) {
    if (modalErrorEl) modalErrorEl.textContent = 'Counter maximum can\'t be lower than the minimum.';
    return;
  }
  // One id space: a field, a group and every sub-field of every group never share an id.
  const isSub = fieldEditorTarget === 'sub';
  const formFields = getBuilderCachedConfig() || [];
  const editedSub = isSub && editingFieldIndex >= 0 && groupDraft ? groupDraft.subs[editingFieldIndex] : null;
  const idsElsewhere = isSub ? groupEditorTakenIds(editingFieldIndex) : formIdsExcept(formFields, editingFieldIndex);
  if (idsElsewhere.includes(fieldId)) {
    if (modalErrorEl) modalErrorEl.textContent = `Another field already uses the ID "${fieldId}". Field IDs must be unique.`;
    return;
  }
  // A sub-field never takes the id of a deleted field (its old values would show up in the new sub-field).
  if (isSub && fieldId !== (editedSub && editedSub.id) && builderRetiredFieldIds().includes(fieldId)) {
    if (modalErrorEl) modalErrorEl.textContent = `The ID "${fieldId}" belonged to a field that was deleted from this form, so its old values would show up here. Pick another ID.`;
    return;
  }
  if (showInPreview) {
    // Count every OTHER field currently marked for preview — excludes the
    // field being edited (if any), since its own new value is what we're
    // about to set, not what's already saved. A group counts by its sub-fields.
    const otherPreviewCount = isSub
      ? previewCountExcept(formFields, groupDraft ? groupDraft.index : -1)
        + (groupDraft ? groupDraft.subs.filter((s, i) => i !== editingFieldIndex && s.showInPreview !== false).length : 0)
      : previewCountExcept(formFields, editingFieldIndex);
    if (otherPreviewCount >= PREVIEW_FIELD_CAP) {
      if (modalErrorEl) modalErrorEl.textContent = `Up to ${PREVIEW_FIELD_CAP} fields can be shown in the preview at once. Uncheck another field first.`;
      return;
    }
  }

  // Counter warnings: one confirm (the two messages combined when both apply). "Go back" just closes it — the
  // editor stays open with everything as typed; "Save anyway" runs this save again without asking.
  if (type === 'counter' && !(opts && opts.skipCounterWarning)) {
    const warnings = counterSaveWarnings(minRaw, maxRaw, assumedRaw, stepRaw);
    if (warnings.length > 0 && typeof showConfirmModal === 'function') {
      showConfirmModal({
        title: 'Check this counter',
        message: `${warnings.join(' ')} Save anyway?`,
        confirmLabel: 'Save anyway',
        cancelLabel: 'Go back',
        onConfirm: () => saveFieldEdit({ skipCounterWarning: true })
      });
      return;
    }
  }

  const options = (type === 'dropdown' || type === 'buttonGroup')
    ? optionsRaw.split('\n').map(s => s.trim()).filter(Boolean)
    : [];

  const teamId = builderTeamId();
  if (!teamId) return;

  const fieldData = { id: fieldId, label, type, required, sortOrder: 0, showInPreview };

  if (type === 'dropdown' || type === 'buttonGroup') {
    fieldData.options = options;
  }

  if (type === 'buttonGroup') {
    fieldData.multi = multi;
  }

  if (type === 'counter') {
    fieldData.min = minRaw !== '' ? Number(minRaw) : 0;
    if (maxRaw !== '') fieldData.max = Number(maxRaw);
    fieldData.step = stepRaw !== '' ? Number(stepRaw) : 1;
    // The assumed value replaces the old starting value (defaultValue is never written again); 0 is the default, so it is left out.
    if (assumedRaw !== '' && Number(assumedRaw) !== 0) fieldData.assumedValue = Number(assumedRaw);
  }

  // A sub-field only changes the group editor's draft (saved with the group); it has no sortOrder.
  if (isSub) {
    const { sortOrder, ...subData } = fieldData;
    if (editingFieldIndex >= 0 && editingFieldIndex < groupDraft.subs.length) groupDraft.subs[editingFieldIndex] = subData;
    else groupDraft.subs.push(subData);
    closeFieldEditor();
    renderGroupEditorSubs();
    return;
  }

  // The entry cap (a new field): see builderEntryCap().
  if (!(editingFieldIndex >= 0 && editingFieldIndex < formFields.length) && formFields.length + 1 > builderEntryCap()) {
    if (modalErrorEl) modalErrorEl.textContent = `A form can have at most ${builderEntryCap()} fields (a group counts as one).`;
    return;
  }

  showLoading('Saving field...');
  try {
    // Get current fields (or empty array if none)
    const fields = getBuilderCachedConfig() ? [...getBuilderCachedConfig()] : [];

    if (editingFieldIndex >= 0 && editingFieldIndex < fields.length) {
      // Update existing field — preserve sortOrder
      fieldData.sortOrder = fields[editingFieldIndex].sortOrder;
      fields[editingFieldIndex] = fieldData;
    } else {
      // New field — add at end
      fieldData.sortOrder = fields.length;
      fields.push(fieldData);
    }

    // Recalculate sortOrders
    fields.forEach((f, i) => { f.sortOrder = i; });

    // Save to Firestore (team mode) / keep in the draft (admin mode)
    // (a field added back under a retired id leaves retiredFields)
    const retiredNow = await writeBuilderFields(teamId, fields, { syncRetired: true });

    hideLoading();

    // Update the cached copy and re-render builder
    setBuilderCachedConfig(fields, teamId, retiredNow);

    closeFieldEditor();
    await renderBuilderFields(teamId);
    if (builderMode === 'admin' && typeof refreshAdminPanel === 'function') refreshAdminPanel();
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'success', builderMode === 'admin' ? 'Field updated in the draft (not published yet).' : 'Field saved!');
  } catch (err) {
    hideLoading();
    console.error('Failed to save field:', err);
    if (modalErrorEl) modalErrorEl.textContent = 'Failed to save. Please check your connection.';
  }
}

// ====== Remove a field ======
function removeField(index) {
  const teamId = builderTeamId();
  if (!teamId) return;

  const fields = getBuilderCachedConfig() || [];
  const field = fields[index];
  if (!field || typeof showConfirmModal !== 'function') return;
  const isGroup = isGroupField(field);
  const subCount = groupSubFields(field).length;

  showConfirmModal({
    title: isGroup ? 'Remove Group?' : 'Remove Field?',
    message: isGroup
      ? (builderMode === 'admin'
        ? `Remove the group "${field.title}" and its ${subCount} sub-fields from this draft? They only leave the official form once you publish.`
        : `Remove the group "${field.title}" and its ${subCount} sub-fields? Scouted entries keep their data. Old entries that have a value in one of these sub-fields will still show it, marked as a deleted field. New entries won't show them.`)
      : builderMode === 'admin'
        ? `Remove field "${field.label}" from this draft? It only leaves the official form once you publish.`
        : `Remove field "${field.label}"? Scouted entries keep their data. Old entries that have a value in this field will still show it, marked as a deleted field. New entries won't show it.`,
    confirmLabel: 'Remove',
    danger: true,
    onConfirm: async () => {
      showLoading(isGroup ? 'Removing group...' : 'Removing field...');
      try {
        const updated = fields.filter((_, i) => i !== index);
        // Recalculate sortOrders
        updated.forEach((f, i) => { f.sortOrder = i; });

        // Same write retires it, exactly like an Accept does (admin mode: draft only). A group is not
        // retired itself (it stores no value): each of its sub-fields is, with the group's title.
        const retire = isGroup ? retiredLeafDefinitions([field]) : { ...field };
        const retiredNow = await writeBuilderFields(teamId, updated, { syncRetired: true, retire });

        hideLoading();

        setBuilderCachedConfig(updated, teamId, retiredNow);

        await renderBuilderFields(teamId);
        if (builderMode === 'admin' && typeof refreshAdminPanel === 'function') refreshAdminPanel();
        if (typeof setStatusMessage === 'function') {
          const what = isGroup ? 'Group' : 'Field';
          setStatusMessage('builder', 'success', builderMode === 'admin' ? `${what} removed from the draft (not published yet).` : `${what} removed. Old data is preserved.`);
        }
      } catch (err) {
        hideLoading();
        console.error('Failed to remove field:', err);
        if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'error', builderErrorMessage(err, isGroup ? 'Failed to remove group.' : 'Failed to remove field.'));
      }
    }
  });
}

// ====== Copy a field ======
// A copy of the row appears directly below it: label "<label> (copy)", a field ID
// nothing else uses (not an active one, and not a retired one either: re-using a
// retired ID would make the old entries' deleted-field values show up in the copy),
// everything else the same. When the preview already holds PREVIEW_FIELD_CAP fields
// the copy is added with "Show in preview" off. Saved through the same write as
// adding a field, so in team mode the version fields are kept and retiredFields
// stays in step (writeBuilderFields); in admin mode it only changes the draft.
function uniqueCopyFieldId(baseId, takenIds) {
  const root = `${baseId}Copy`;
  if (!takenIds.has(root)) return root;
  for (let n = 2; ; n++) {
    if (!takenIds.has(`${root}${n}`)) return `${root}${n}`;
  }
}

function builderRetiredFieldIds() {
  if (builderMode === 'admin') return [];
  const config = teamConfigDocs.get(getBuilderConfigDocId());
  const fromListener = (config && Array.isArray(config.retiredFields) ? config.retiredFields : []).map((r) => r && r.id).filter(Boolean);
  // plus what the builder itself last loaded / wrote for this form (the listener may not have caught up yet)
  const known = builderKnownRetired && builderKnownRetired.key === builderShownKey() ? builderKnownRetired.ids : [];
  return Array.from(new Set([...fromListener, ...known]));
}

// A copy of a group: title "<title> (copy)", a new id for the group AND a new id for every sub-field (the
// ids are one id space: none may equal an active id or a retired one). Sub-field labels stay as they are
// (the copied title tells the two groups apart). Each sub-field that is in the preview stays in it only
// while the preview cap (PREVIEW_FIELD_CAP) has room, counting the sub-fields of the whole form.
function buildGroupCopy(original, takenIds, previewUsed) {
  const copy = JSON.parse(JSON.stringify(original));
  copy.id = uniqueCopyFieldId(original.id, takenIds);
  takenIds.add(copy.id);
  copy.title = `${original.title} (copy)`;
  let used = previewUsed;
  copy.fields = groupSubFields(copy).map((sub) => {
    const next = { ...sub, id: uniqueCopyFieldId(sub.id, takenIds) };
    takenIds.add(next.id);
    if (next.showInPreview !== false) {
      if (used >= PREVIEW_FIELD_CAP) next.showInPreview = false;
      else used += 1;
    }
    return next;
  });
  return copy;
}

async function copyField(index) {
  const teamId = builderTeamId();
  if (!teamId) return;

  const fields = getBuilderCachedConfig() ? [...getBuilderCachedConfig()] : [];
  const original = fields[index];
  if (!original) return;
  if (fields.length + 1 > builderEntryCap()) {
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'error', `A form can have at most ${builderEntryCap()} fields (a group counts as one).`);
    return;
  }

  const taken = new Set([...formIdsExcept(fields, -1), ...builderRetiredFieldIds()]);
  const inPreview = previewCountExcept(fields, -1);
  let copy;
  if (isGroupField(original)) {
    copy = buildGroupCopy(original, taken, inPreview);
  } else {
    copy = JSON.parse(JSON.stringify(original));
    copy.id = uniqueCopyFieldId(original.id, taken);
    copy.label = `${original.label} (copy)`;
    if (copy.showInPreview !== false && inPreview >= PREVIEW_FIELD_CAP) copy.showInPreview = false;
  }
  fields.splice(index + 1, 0, copy);
  fields.forEach((f, i) => { f.sortOrder = i; });

  showLoading(isGroupField(original) ? 'Copying group...' : 'Copying field...');
  try {
    const retiredNow = await writeBuilderFields(teamId, fields, { syncRetired: true });
    hideLoading();
    setBuilderCachedConfig(fields, teamId, retiredNow);
    await renderBuilderFields(teamId);
    if (builderMode === 'admin' && typeof refreshAdminPanel === 'function') refreshAdminPanel();
    const what = isGroupField(original) ? 'Group' : 'Field';
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'success', builderMode === 'admin' ? `${what} copied in the draft (not published yet).` : `${what} copied!`);
  } catch (err) {
    hideLoading();
    console.error('Failed to copy field:', err);
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'error', builderErrorMessage(err, isGroupField(original) ? 'Failed to copy group.' : 'Failed to copy field.'));
  }
}

// ====== Move a field up/down (reorder) ======
async function moveField(fromIndex, direction) {
  const fields = getBuilderCachedConfig() ? [...getBuilderCachedConfig()] : [];
  const toIndex = fromIndex + direction;
  if (toIndex < 0 || toIndex >= fields.length) return;

  // Swap
  [fields[fromIndex], fields[toIndex]] = [fields[toIndex], fields[fromIndex]];
  await saveFieldOrder(fields);
}

// ====== Reordering moves the rows IN PLACE ======
// A reorder changes nothing but the order, so the rows that are on screen are moved (never rebuilt): no "Loading..."
// blank, no loading overlay, the scroll position stays, and the button that was pressed keeps the focus so pressing it
// again just works. reorderListInPlace() is shared by the form's own list (arrows + drag) and the group editor's
// sub-field list.
//
// Moves the rows of `list` (children .builder-field-item, each carrying its id in data-<attr>) into the order of
// `ids`. Returns false - and touches nothing - when the list is not showing exactly those rows (e.g. it still says
// "Loading..."), so the caller can fall back to a full render. A reorder is one row moved somewhere else (an arrow
// press is a swap of two neighbours = one of them moved).
function reorderRowsInPlace(list, ids, attr) {
  const rows = Array.from(list.children).filter((el) => el.classList.contains('builder-field-item'));
  const current = rows.map((row) => row.dataset[attr]);
  if (current.length !== ids.length || new Set(current).size !== current.length || !ids.every((id) => current.includes(id))) return false;
  let i = 0;
  while (i < ids.length && current[i] === ids[i]) i++;
  if (i === ids.length) return true; // already in that order
  const without = (arr, id) => arr.filter((x) => x !== id).join('\u0000');
  let movedId = null;
  if (without(current, current[i]) === without(ids, current[i])) movedId = current[i];
  else if (without(current, ids[i]) === without(ids, ids[i])) movedId = ids[i];
  if (movedId === null) return false;
  const byId = new Map(rows.map((row) => [row.dataset[attr], row]));
  const place = ids.indexOf(movedId);
  const before = place + 1 < ids.length ? byId.get(ids[place + 1]) : null;
  if (before) list.insertBefore(byId.get(movedId), before);
  else rows[rows.length - 1].after(byId.get(movedId));
  return true;
}

// After a move: each row's position (data-index, what its buttons act on) and which arrows are disabled.
function syncRowPositions(list) {
  const rows = Array.from(list.children).filter((el) => el.classList.contains('builder-field-item'));
  rows.forEach((row, i) => {
    row.dataset.index = String(i);
    const up = row.querySelector('.btn-move-up');
    const down = row.querySelector('.btn-move-down');
    if (up) up.disabled = i === 0;
    if (down) down.disabled = i === rows.length - 1;
  });
}

function reorderListInPlace(list, ids, attr) {
  const focused = list.contains(document.activeElement) ? document.activeElement : null;
  if (!reorderRowsInPlace(list, ids, attr)) return false;
  syncRowPositions(list);
  if (focused && focused.isConnected) {
    // A moved row can lose its focus, and an arrow that has reached the end of the list is now disabled (it cannot keep
    // the focus): the other arrow of the same row takes it, so the person can keep going with the keyboard or screen reader.
    let target = focused;
    if (target.disabled && target.classList.contains('btn-move')) {
      target = target.closest('.builder-move-group').querySelector(target.classList.contains('btn-move-up') ? '.btn-move-down' : '.btn-move-up');
    }
    if (target && !target.disabled && document.activeElement !== target) target.focus({ preventScroll: true });
    // Only if the moved row left the visible part of its scrolling area does the area follow it.
    const row = target && target.closest('.builder-field-item');
    if (row) {
      const area = nearestScrollableAncestor(list);
      const box = row.getBoundingClientRect();
      const bounds = area === document.scrollingElement || area === document.documentElement ? { top: 0, bottom: window.innerHeight } : area.getBoundingClientRect();
      if (box.top < bounds.top || box.bottom > bounds.bottom) row.scrollIntoView({ block: 'nearest' });
    }
  }
  return true;
}

// The one way a new order is saved — the ▲ ▼ buttons and the drag handle both end here. The new order is shown at
// once (in place) and the write follows; no overlay and no rebuild of the list. Only when the save is refused is the list
// rebuilt from what is really saved, with a message saying so.
async function saveFieldOrder(fields) {
  const teamId = builderTeamId();
  if (!teamId) return;

  fields.forEach((f, i) => { f.sortOrder = i; });
  const key = builderShownKey();

  setBuilderCachedConfig(fields, teamId);
  if (!reorderListInPlace(document.getElementById('builder-field-list'), fields.map((f) => f.id), 'fieldId')) {
    renderBuilderFields(teamId); // the list was not showing these rows (still loading): draw it fresh
  }
  if (builderMode === 'admin' && typeof refreshAdminPanel === 'function') refreshAdminPanel();

  try {
    await writeBuilderFields(teamId, fields);
  } catch (err) {
    console.error('Failed to reorder:', err);
    if (builderShownKey() !== key) return; // the person has moved on to another season / form meanwhile
    builderShown = null;
    invalidateBuilderConfigCache();
    await renderBuilderFields(teamId);
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'error', builderErrorMessage(err, 'Could not save the new order.'));
  }
}

// ====== Drag a field to reorder it ======
// Press the six-dot handle on the left of a row, drag, release: the row moves to where
// the blue drop line is and the new order is saved by saveFieldOrder(), exactly like
// the ▲ ▼ buttons. Pointer events, so one code path covers mouse, touch and pen; only
// the handle has touch-action: none, the rest of the page keeps scrolling. Escape or a
// cancelled pointer drops nothing. After the drop the row is moved in place (see reorderListInPlace).
let builderDrag = null; // { pointerId, item, fromIndex, targetIndex, list, indicator, scroller, lastY, scrollTimer, onDrop }

// opts.list / opts.onDrop: the list the row is in and what to do with the drop. The defaults are the form's own
// field list (a whole field / group moves, saved by saveFieldOrder()); the group editor passes its sub-field list
// and a handler that only reorders the group's draft.
function startFieldDrag(event, item, opts = {}) {
  if (builderDrag) return;
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const list = opts.list || document.getElementById('builder-field-list');
  const fromIndex = Array.from(list.querySelectorAll('.builder-field-item')).indexOf(item);
  if (fromIndex < 0) return;
  event.preventDefault();

  const indicator = document.createElement('div');
  indicator.className = 'builder-drop-indicator';
  list.appendChild(indicator);
  builderDrag = {
    pointerId: event.pointerId, item, fromIndex, targetIndex: fromIndex, list, indicator,
    scroller: nearestScrollableAncestor(list), lastY: event.clientY, scrollTimer: null, onDrop: opts.onDrop || null
  };
  item.classList.add('builder-field-item--dragging');
  document.body.classList.add('builder-dragging');
  try { event.target.setPointerCapture(event.pointerId); } catch (_) { /* a synthetic pointer can't be captured; the document listeners below still get the moves */ }
  document.addEventListener('pointermove', onFieldDragMove);
  document.addEventListener('pointerup', onFieldDragEnd);
  document.addEventListener('pointercancel', onFieldDragCancel);
  document.addEventListener('keydown', onFieldDragKey);
  builderDrag.scrollTimer = setInterval(autoScrollFieldDrag, 30);
  updateFieldDrag(event.clientY);
}

function nearestScrollableAncestor(el) {
  for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
    const overflowY = getComputedStyle(node).overflowY;
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement || document.documentElement;
}

// Where the dragged row would land: the number of OTHER rows above the pointer.
function updateFieldDrag(clientY) {
  const drag = builderDrag;
  if (!drag) return;
  drag.lastY = clientY;
  const rows = Array.from(drag.list.querySelectorAll('.builder-field-item')).filter((row) => row !== drag.item);
  let index = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const box = rows[i].getBoundingClientRect();
    if (clientY < box.top + box.height / 2) { index = i; break; }
  }
  drag.targetIndex = index;
  const listTop = drag.list.getBoundingClientRect().top;
  let lineY;
  if (index < rows.length) lineY = rows[index].getBoundingClientRect().top - 3;
  else if (rows.length > 0) lineY = rows[rows.length - 1].getBoundingClientRect().bottom + 3;
  else lineY = drag.item.getBoundingClientRect().top;
  drag.indicator.style.top = `${lineY - listTop - 1}px`;
  drag.indicator.dataset.index = String(index);
}

function onFieldDragMove(event) {
  if (!builderDrag || event.pointerId !== builderDrag.pointerId) return;
  updateFieldDrag(event.clientY);
}

// Near the top / bottom edge of the scrolling area the area scrolls, so a field can be
// dragged past what is on screen.
function autoScrollFieldDrag() {
  const drag = builderDrag;
  if (!drag) return;
  const isPage = drag.scroller === document.scrollingElement || drag.scroller === document.documentElement;
  const top = isPage ? 0 : drag.scroller.getBoundingClientRect().top;
  const bottom = isPage ? window.innerHeight : drag.scroller.getBoundingClientRect().bottom;
  const edge = 48;
  let delta = 0;
  if (drag.lastY < top + edge) delta = -Math.ceil(14 * Math.min(1, (top + edge - drag.lastY) / edge));
  else if (drag.lastY > bottom - edge) delta = Math.ceil(14 * Math.min(1, (drag.lastY - (bottom - edge)) / edge));
  if (delta === 0) return;
  const before = drag.scroller.scrollTop;
  drag.scroller.scrollTop += delta;
  if (drag.scroller.scrollTop !== before) updateFieldDrag(drag.lastY);
}

function endFieldDrag() {
  const drag = builderDrag;
  if (!drag) return null;
  builderDrag = null;
  clearInterval(drag.scrollTimer);
  document.removeEventListener('pointermove', onFieldDragMove);
  document.removeEventListener('pointerup', onFieldDragEnd);
  document.removeEventListener('pointercancel', onFieldDragCancel);
  document.removeEventListener('keydown', onFieldDragKey);
  document.body.classList.remove('builder-dragging');
  drag.item.classList.remove('builder-field-item--dragging');
  drag.indicator.remove();
  return drag;
}

function onFieldDragEnd(event) {
  if (!builderDrag || event.pointerId !== builderDrag.pointerId) return;
  updateFieldDrag(event.clientY);
  const drag = endFieldDrag();
  if (!drag || !drag.item.isConnected || drag.targetIndex === drag.fromIndex) return;
  if (drag.onDrop) { drag.onDrop(drag.fromIndex, drag.targetIndex); return; }
  const fields = getBuilderCachedConfig() ? [...getBuilderCachedConfig()] : [];
  if (drag.fromIndex >= fields.length) return;
  const [moved] = fields.splice(drag.fromIndex, 1);
  fields.splice(drag.targetIndex, 0, moved);
  saveFieldOrder(fields);
}

function onFieldDragCancel(event) {
  if (!builderDrag || event.pointerId !== builderDrag.pointerId) return;
  endFieldDrag();
}

function onFieldDragKey(event) {
  if (event.key === 'Escape') endFieldDrag();
}

// ====== Group editor (a multi-part question) ======
// A group is ONE field of the form: { id, type: 'group', title, fields: [2+ sub-fields] } (see the group helpers in
// dynamic-form.js). The editor works on a DRAFT of the group (groupDraft): the title, the id and the sub-fields can be
// added / edited / copied / removed / reordered (arrows and drag) freely, and nothing is written until Save group.
// A sub-field is edited in the ordinary field editor (fieldEditorTarget 'sub'), which has no "group" type: a group
// cannot hold a group. Saving writes the whole form through writeBuilderFields() like any other edit; the sub-fields
// that are no longer in the group are retired in that same write (retire = their definitions + the group's title),
// exactly like removing a field.
let groupDraft = null; // { index (-1 = new), originalId, originalTitle, originalSubs, subs, opened (JSON snapshot) }
let groupIdAutoFollow = false;

function groupEditorSnapshot() {
  return JSON.stringify([
    document.getElementById('bld-group-title').value.trim(),
    document.getElementById('bld-group-id').value.trim(),
    groupDraft ? groupDraft.subs : []
  ]);
}

// Ids the group (or one of its sub-fields) must not use: the rest of the form, the draft group's id, and the draft's
// other sub-fields (all but the one at skipSubIndex).
function groupEditorTakenIds(skipSubIndex) {
  const ids = formIdsExcept(getBuilderCachedConfig() || [], groupDraft ? groupDraft.index : -1);
  if (groupDraft) {
    const groupId = document.getElementById('bld-group-id').value.trim();
    if (groupId) ids.push(groupId);
    groupDraft.subs.forEach((s, i) => { if (i !== skipSubIndex) ids.push(s.id); });
  }
  return ids;
}

// A free id for a new group, from its title: not an active id, not a retired one.
function suggestGroupId(title) {
  const base = slugifyFieldLabel(title) || 'group';
  const taken = new Set([
    ...formIdsExcept(getBuilderCachedConfig() || [], groupDraft ? groupDraft.index : -1),
    ...(groupDraft ? groupDraft.subs.map((s) => s.id) : []),
    ...builderRetiredFieldIds()
  ]);
  if (!taken.has(base)) return base;
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? `${base}Group` : `${base}Group${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function openGroupEditor(index) {
  const teamId = builderTeamId();
  if (!teamId) return;
  const fields = getBuilderCachedConfig() || [];
  const group = index >= 0 && index < fields.length && isGroupField(fields[index]) ? fields[index] : null;
  const subs = group ? JSON.parse(JSON.stringify(groupSubFields(group))) : [];
  groupDraft = {
    index: group ? index : -1,
    originalId: group ? group.id : null,
    originalTitle: group ? group.title : '',
    originalSubs: JSON.parse(JSON.stringify(subs)),
    subs,
    opened: ''
  };
  document.getElementById('group-editor-heading').textContent = group ? 'Edit Group' : 'Add Group';
  document.getElementById('bld-group-title').value = group ? group.title : '';
  const idInput = document.getElementById('bld-group-id');
  idInput.value = group ? group.id : '';
  const manualRow = document.getElementById('bld-group-id-manual-row');
  const manualCheckbox = document.getElementById('bld-group-id-manual');
  // A group's id follows its title until the group is first SAVED, then it is locked (same rule as a field's id).
  // "Edit ID manually" unlocks an unsaved group's id; a group whose id was typed by hand keeps it.
  const idNote = document.getElementById('bld-group-id-note');
  if (group && builderIdIsSaved(group.id)) {
    groupIdAutoFollow = false;
    idInput.readOnly = true;
    manualCheckbox.checked = false;
    manualRow.classList.add('hidden');
    idNote.textContent = SAVED_GROUP_ID_NOTE;
    idNote.classList.remove('hidden');
  } else {
    const wasTypedByHand = !!group && group.id !== suggestGroupId(group.title);
    groupIdAutoFollow = !wasTypedByHand;
    idInput.readOnly = !wasTypedByHand;
    manualCheckbox.checked = wasTypedByHand;
    manualRow.classList.remove('hidden');
    idNote.textContent = '';
    idNote.classList.add('hidden');
  }
  document.getElementById('group-editor-error').textContent = '';
  groupDraft.opened = groupEditorSnapshot();
  renderGroupEditorSubs();
  document.getElementById('group-editor-modal').classList.remove('hidden');
  document.getElementById('bld-group-title').focus();
}

function closeGroupEditor() {
  document.getElementById('group-editor-modal').classList.add('hidden');
  groupDraft = null;
}

// Cancel / X / click-out: asks first only when the draft differs from what was opened.
function requestCloseGroupEditor() {
  if (!groupDraft) return;
  if (groupEditorSnapshot() === groupDraft.opened || typeof showConfirmModal !== 'function') {
    closeGroupEditor();
    return;
  }
  const draft = groupDraft;
  showConfirmModal({
    title: 'Discard changes?',
    message: 'The changes to this group have not been saved. Discard them?',
    confirmLabel: 'Discard',
    danger: true,
    onConfirm: () => { if (groupDraft === draft) closeGroupEditor(); }
  });
}

function moveGroupSubField(index, direction) {
  if (!groupDraft) return;
  const to = index + direction;
  if (to < 0 || to >= groupDraft.subs.length) return;
  const subs = groupDraft.subs;
  [subs[index], subs[to]] = [subs[to], subs[index]];
  reorderGroupSubsInPlace();
}

// The draft's sub-field order changed: move the rows that are showing (see reorderListInPlace) instead of rebuilding.
function reorderGroupSubsInPlace() {
  if (!groupDraft) return;
  clearInlineMessage('group-editor-error'); // a reorder is a list change like any other (see renderGroupEditorSubs)
  const list = document.getElementById('group-editor-subfields');
  if (!reorderListInPlace(list, groupDraft.subs.map((s) => s.id), 'subFieldId')) renderGroupEditorSubs();
}

function copyGroupSubField(index) {
  if (!groupDraft) return;
  const original = groupDraft.subs[index];
  if (!original) return;
  const taken = new Set([...groupEditorTakenIds(-1), ...builderRetiredFieldIds()]);
  const copy = JSON.parse(JSON.stringify(original));
  copy.id = uniqueCopyFieldId(original.id, taken);
  copy.label = `${original.label} (copy)`;
  const used = previewCountExcept(getBuilderCachedConfig() || [], groupDraft.index) + groupDraft.subs.filter((s) => s.showInPreview !== false).length;
  if (copy.showInPreview !== false && used >= PREVIEW_FIELD_CAP) copy.showInPreview = false;
  groupDraft.subs.splice(index + 1, 0, copy);
  renderGroupEditorSubs();
}

function removeGroupSubField(index) {
  if (!groupDraft) return;
  groupDraft.subs.splice(index, 1);
  renderGroupEditorSubs();
}

// The sub-field rows of the open group editor: same row look as the form's own list (drag handle, arrows, label +
// meta, Edit / Copy / remove), but they only change the draft.
function renderGroupEditorSubs() {
  const list = document.getElementById('group-editor-subfields');
  list.innerHTML = '';
  // Any change to the sub-field list (add / remove / copy / move / edit) may be the fix for the error showing
  // ("a group needs at least 2 sub-fields"): clear it at once rather than leaving it up until the timer.
  clearInlineMessage('group-editor-error');
  if (!groupDraft) return;
  if (groupDraft.subs.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'help-text group-editor-empty';
    empty.textContent = 'No sub-fields yet. A group needs at least 2.';
    list.appendChild(empty);
    return;
  }
  const subs = groupDraft.subs;
  subs.forEach((sub, index) => {
    const item = document.createElement('div');
    item.className = 'builder-field-item builder-sub-item';
    item.dataset.subFieldId = sub.id;
    item.dataset.index = String(index);
    const at = () => Number(item.dataset.index); // where the row is NOW (a reorder moves rows in place)

    const dragHandle = document.createElement('span');
    dragHandle.className = 'builder-drag-handle';
    dragHandle.textContent = '⠿';
    dragHandle.title = 'Drag to reorder';
    dragHandle.setAttribute('aria-label', 'Drag to reorder');
    dragHandle.addEventListener('pointerdown', (event) => startFieldDrag(event, item, {
      list,
      onDrop: (from, to) => {
        if (!groupDraft || from >= groupDraft.subs.length) return;
        const [moved] = groupDraft.subs.splice(from, 1);
        groupDraft.subs.splice(to, 0, moved);
        reorderGroupSubsInPlace();
      }
    }));

    const moveGroup = document.createElement('div');
    moveGroup.className = 'builder-move-group';
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'btn-move btn-move-up';
    up.textContent = '▲';
    up.title = 'Move up';
    up.disabled = index === 0;
    up.addEventListener('click', () => moveGroupSubField(at(), -1));
    const down = document.createElement('button');
    down.type = 'button';
    down.className = 'btn-move btn-move-down';
    down.textContent = '▼';
    down.title = 'Move down';
    down.disabled = index === subs.length - 1;
    down.addEventListener('click', () => moveGroupSubField(at(), 1));
    moveGroup.appendChild(up);
    moveGroup.appendChild(down);

    const summary = document.createElement('div');
    summary.className = 'builder-field-summary';
    const label = document.createElement('span');
    label.className = 'builder-field-label builder-sub-label';
    label.textContent = sub.label;
    const meta = document.createElement('span');
    meta.className = 'builder-field-meta';
    meta.textContent = builderFieldMeta(sub);
    summary.appendChild(label);
    summary.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'builder-field-actions';
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn btn-small btn-outline';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => openFieldEditor(at(), 'sub'));
    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'btn btn-small btn-outline builder-copy-btn';
    copy.textContent = 'Copy';
    copy.title = 'Add a copy of this sub-field right below it';
    copy.dataset.builderAction = 'copy-sub';
    copy.addEventListener('click', () => copyGroupSubField(at()));
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'btn btn-small btn-outline';
    remove.textContent = '✕';
    remove.title = 'Remove this sub-field';
    remove.dataset.builderAction = 'remove-sub';
    remove.style.cssText = 'color:var(--error); border-color:var(--error)';
    remove.addEventListener('click', () => removeGroupSubField(at()));
    actions.appendChild(edit);
    actions.appendChild(copy);
    actions.appendChild(remove);

    item.appendChild(dragHandle);
    item.appendChild(moveGroup);
    item.appendChild(summary);
    item.appendChild(actions);
    list.appendChild(item);
  });
}

async function saveGroupEdit() {
  clearInlineMessage('group-editor-error');
  const draft = groupDraft;
  if (!draft) return;
  const fail = (message) => { setInlineMessage('group-editor-error', message); };

  const title = document.getElementById('bld-group-title').value.trim();
  const id = document.getElementById('bld-group-id').value.trim();
  if (!title) return fail('Group title is required.');
  if (!id) return fail('Group ID (database key) is required.');
  if (!/^[a-zA-Z][a-zA-Z0-9_]*$/.test(id)) return fail('Group ID must start with a letter and contain only letters, numbers, and underscores.');
  if (draft.subs.length < 2) return fail('A group needs at least 2 sub-fields. Add another one.');

  const fieldsNow = getBuilderCachedConfig() || [];
  // One id space: the group's id and its sub-fields' ids are all different from each other and from everything else.
  const own = [id, ...draft.subs.map((s) => s.id)];
  const twice = own.find((x, i) => own.indexOf(x) !== i);
  if (twice) return fail(`The ID "${twice}" is used twice in this group. Field IDs must be unique.`);
  const elsewhere = new Set(formIdsExcept(fieldsNow, draft.index));
  const clash = own.find((x) => elsewhere.has(x));
  if (clash) return fail(`Another field already uses the ID "${clash}". Field IDs must be unique.`);
  // A new id (the group's, or a sub-field that was not in the group before) is never a deleted field's id.
  const retiredIds = new Set(builderRetiredFieldIds());
  const originalSubIds = new Set(draft.originalSubs.map((s) => s.id));
  const newIds = [...(id !== draft.originalId ? [id] : []), ...draft.subs.filter((s) => !originalSubIds.has(s.id)).map((s) => s.id)];
  const retiredClash = newIds.find((x) => retiredIds.has(x));
  if (retiredClash) return fail(`The ID "${retiredClash}" belonged to a field that was deleted from this form, so its old values would show up here. Pick another ID.`);
  // The preview cap counts sub-fields one by one.
  if (previewCountExcept(fieldsNow, draft.index) + draft.subs.filter((s) => s.showInPreview !== false).length > PREVIEW_FIELD_CAP) {
    return fail(`Up to ${PREVIEW_FIELD_CAP} fields can be shown in the preview at once. Uncheck "Show in preview" on a sub-field (or another field) first.`);
  }
  if (draft.index < 0 && fieldsNow.length + 1 > builderEntryCap()) {
    return fail(`A form can have at most ${builderEntryCap()} fields (a group counts as one).`);
  }

  const teamId = builderTeamId();
  if (!teamId) return;
  showLoading('Saving group...');
  try {
    const fields = [...fieldsNow];
    const group = { id, type: GROUP_FIELD_TYPE, title, sortOrder: 0, fields: JSON.parse(JSON.stringify(draft.subs)) };
    if (draft.index >= 0 && draft.index < fields.length) {
      group.sortOrder = fields[draft.index].sortOrder;
      fields[draft.index] = group;
    } else {
      fields.push(group);
    }
    fields.forEach((f, i) => { f.sortOrder = i; });

    // The sub-fields no longer in the group are retired in the same write (with the group's title).
    const keptIds = new Set(draft.subs.map((s) => s.id));
    const removed = draft.originalSubs.filter((s) => !keptIds.has(s.id)).map((s) => ({ ...s, groupTitle: draft.originalTitle }));
    const retiredNow = await writeBuilderFields(teamId, fields, { syncRetired: true, retire: removed });

    hideLoading();
    setBuilderCachedConfig(fields, teamId, retiredNow);
    closeGroupEditor();
    await renderBuilderFields(teamId);
    if (builderMode === 'admin' && typeof refreshAdminPanel === 'function') refreshAdminPanel();
    if (typeof setStatusMessage === 'function') setStatusMessage('builder', 'success', builderMode === 'admin' ? 'Group updated in the draft (not published yet).' : 'Group saved!');
  } catch (err) {
    hideLoading();
    console.error('Failed to save group:', err);
    fail(builderErrorMessage(err, 'Failed to save. Please check your connection.'));
  }
}

// ====== Close the form builder ======
function closeFormBuilder() {
  // The admin draft isn't saved anywhere: ask before throwing unpublished edits away.
  if (builderMode === 'admin' && typeof adminBuilderCloseNeedsConfirm === 'function' && adminBuilderCloseNeedsConfirm()) return;
  document.getElementById('builder-modal').classList.add('hidden');
  if (typeof clearStatusMessage === 'function') clearStatusMessage('builder');
}

// ====== Wire up event handlers ======
document.addEventListener('DOMContentLoaded', () => {
  // Open form builder from My Team tab — single entry point, defaults to the
  // Pit Scouting tab; the Match Scouting tab is one click away inside the
  // modal's own builder-type-tab switcher.
  document.getElementById('btn-open-form-builder').addEventListener('click', () => openFormBuilder('pitScouting'));

  // Builder type tabs
  document.querySelectorAll('.builder-type-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      switchBuilderType(tab.dataset.builderType);
    });
  });

  // In-builder season switcher — lets a captain build/maintain a past
  // season's form, or hop between seasons, without leaving the builder to
  // change the app's main season selector first. Preserves the current
  // builder-type tab (pit/match), only the season changes.
  const seasonSelect = document.getElementById('builder-season-select');
  if (seasonSelect) {
    seasonSelect.addEventListener('change', (e) => {
      currentBuilderSeason = e.target.value;
      const teamId = builderTeamId();
      if (!teamId) return;
      applyBuilderSeasonAndType(teamId);
    });
  }

  // "Official form" bar (team mode, see refreshBuilderOfficialBar()).
  document.getElementById('btn-builder-official-view').addEventListener('click', () => openOfficialFormViewer(currentBuilderSeason, currentFormBuilderType));
  document.getElementById('btn-builder-restore-previous').addEventListener('click', () => restorePreviousForm(currentBuilderSeason, currentFormBuilderType));

  // Builder buttons
  document.getElementById('btn-builder-close').addEventListener('click', closeFormBuilder);
  document.getElementById('btn-builder-add-field').addEventListener('click', () => openFieldEditor(-1));
  document.getElementById('btn-builder-add-group').addEventListener('click', () => openGroupEditor(-1));

  // Group editor
  document.getElementById('btn-grp-save').addEventListener('click', saveGroupEdit);
  document.getElementById('btn-grp-cancel').addEventListener('click', requestCloseGroupEditor);
  document.getElementById('btn-grp-cancel-inline').addEventListener('click', requestCloseGroupEditor);
  document.getElementById('group-editor-overlay').addEventListener('click', requestCloseGroupEditor);
  document.getElementById('btn-grp-add-sub').addEventListener('click', () => openFieldEditor(-1, 'sub'));
  document.getElementById('bld-group-title').addEventListener('input', (e) => {
    if (groupIdAutoFollow) document.getElementById('bld-group-id').value = suggestGroupId(e.target.value);
  });
  document.getElementById('bld-group-id-manual').addEventListener('change', (e) => {
    const idInput = document.getElementById('bld-group-id');
    groupIdAutoFollow = !e.target.checked;
    idInput.readOnly = !e.target.checked;
    if (groupIdAutoFollow) idInput.value = suggestGroupId(document.getElementById('bld-group-title').value);
    else idInput.focus();
  });

  // Field editor buttons
  document.getElementById('btn-bld-save').addEventListener('click', saveFieldEdit);
  document.getElementById('btn-bld-cancel').addEventListener('click', closeFieldEditor);
  document.getElementById('btn-bld-cancel-inline').addEventListener('click', closeFieldEditor);

  // Toggle options on type change
  document.getElementById('bld-field-type').addEventListener('change', toggleOptionsField);

  // Auto-generate the Field ID from the Field Label as the user types it
  // (new fields only — see fieldIdAutoFollow's comment above), shown live in
  // the (locked, read-only) ID field.
  document.getElementById('bld-field-label').addEventListener('input', (e) => {
    if (!fieldIdAutoFollow) return;
    document.getElementById('bld-field-id').value = suggestFieldId(e.target.value);
  });

  // "Edit ID manually" checkbox — gates manual editing of a NEW field's ID.
  document.getElementById('bld-field-id-manual').addEventListener('change', (e) => {
    const idInput = document.getElementById('bld-field-id');
    const checkbox = e.target;

    if (checkbox.checked) {
      // Unlock for manual editing; stop auto-following the label.
      fieldIdAutoFollow = false;
      idInput.readOnly = false;
      idInput.focus();
      return;
    }

    // Re-locking snaps the ID back to whatever auto-generation currently
    // produces from the label. If that differs from what's there now (a
    // manually-typed value), confirm first since unchecking would silently
    // discard it — revert the checkbox back to checked until/unless
    // confirmed, since showConfirmModal() has no cancel callback to undo it.
    const autoGenerated = suggestFieldId(document.getElementById('bld-field-label').value);
    const currentId = idInput.value.trim();

    const applyAutoFollow = () => {
      fieldIdAutoFollow = true;
      idInput.value = autoGenerated;
      idInput.readOnly = true;
    };

    if (currentId === autoGenerated) {
      applyAutoFollow();
      return;
    }

    checkbox.checked = true;
    if (typeof showConfirmModal === 'function') {
      showConfirmModal({
        title: 'Discard Manual Field ID?',
        message: `Switching back to auto-generated will discard "${currentId}" and use "${autoGenerated}" instead (from the current label). Continue?`,
        confirmLabel: 'Use Auto-Generated ID',
        danger: true,
        onConfirm: () => {
          checkbox.checked = false;
          applyAutoFollow();
        }
      });
    }
  });

  // Close builder on overlay click
  document.getElementById('builder-modal-overlay').addEventListener('click', closeFormBuilder);
  document.getElementById('field-editor-overlay').addEventListener('click', closeFieldEditor);
});