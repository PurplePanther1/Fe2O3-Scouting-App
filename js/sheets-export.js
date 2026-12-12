// ====== Google Sheets Export ======
// Client-side-only export: each user authorizes with their own Google account via
// Google Identity Services (GIS), then this app talks directly to the Sheets API
// with the resulting OAuth access token. No backend / service account / Cloud
// Functions involved, so this works fine on Firebase's free Spark plan.
//
// Setup required before this works — see the setup notes shared alongside this
// file. In short: a Google Cloud project with the Sheets API enabled and an
// OAuth "Web application" client ID, pasted into GOOGLE_SHEETS_CLIENT_ID below.

const GOOGLE_SHEETS_CLIENT_ID = '488364207504-bic9j0nh76a4kv429oalj0ilej8bmfrc.apps.googleusercontent.com';
const GOOGLE_SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

let gisTokenClient = null;
let googleAccessToken = null;
let googleAccessTokenExpiresAt = 0;

// ====== Separate scope/token client, used ONLY by the "Export Whole Team
// Data" flow (js/sheets-export.js's handleExportWholeTeamSheetsClick, wired
// from the leave/delete-as-last-member flows). It needs Drive API access
// (folder creation + moving created spreadsheets into them) that the rest of
// this file's exports don't — kept entirely separate from gisTokenClient
// above so every other export button's existing consent grant/scope is
// unaffected by this addition. ======
const GOOGLE_DRIVE_EXPORT_SCOPE = 'https://www.googleapis.com/auth/spreadsheets https://www.googleapis.com/auth/drive.file';
const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3/files';

let gisWholeTeamTokenClient = null;
let googleWholeTeamAccessToken = null;
let googleWholeTeamAccessTokenExpiresAt = 0;

// ====== Wait for the GIS script (loaded async in index.html) to be ready ======
function ensureGisLoaded() {
  return new Promise((resolve, reject) => {
    if (window.google && google.accounts && google.accounts.oauth2) {
      resolve();
      return;
    }
    let attempts = 0;
    const interval = setInterval(() => {
      attempts++;
      if (window.google && google.accounts && google.accounts.oauth2) {
        clearInterval(interval);
        resolve();
      } else if (attempts > 100) { // ~10s
        clearInterval(interval);
        reject(new Error('Google sign-in could not load. Check your internet connection and try again.'));
      }
    }, 100);
  });
}

// ====== Get a valid Google OAuth access token, prompting the user if needed ======
function getGoogleAccessToken() {
  return new Promise((resolve, reject) => {
    if (!GOOGLE_SHEETS_CLIENT_ID || GOOGLE_SHEETS_CLIENT_ID.includes('YOUR_CLIENT_ID')) {
      reject(new Error('Google Sheets export is not configured yet. Set GOOGLE_SHEETS_CLIENT_ID in js/sheets-export.js.'));
      return;
    }

    // Reuse the existing token if it's still valid (60s safety buffer)
    if (googleAccessToken && Date.now() < googleAccessTokenExpiresAt - 60000) {
      resolve(googleAccessToken);
      return;
    }

    ensureGisLoaded().then(() => {
      if (!gisTokenClient) {
        gisTokenClient = google.accounts.oauth2.initTokenClient({
          client_id: GOOGLE_SHEETS_CLIENT_ID,
          scope: GOOGLE_SHEETS_SCOPE,
          callback: () => {} // replaced per-request below
        });
      }

      gisTokenClient.callback = (response) => {
        if (response.error) {
          reject(new Error(`Google authorization failed: ${response.error}`));
          return;
        }
        googleAccessToken = response.access_token;
        googleAccessTokenExpiresAt = Date.now() + (Number(response.expires_in) || 3600) * 1000;
        resolve(googleAccessToken);
      };
      gisTokenClient.error_callback = (err) => {
        reject(new Error(err?.message || 'Google authorization was cancelled.'));
      };

      // prompt:'' — GIS shows the consent screen only the first time;
      // afterwards it silently reuses the granted session where possible.
      gisTokenClient.requestAccessToken({ prompt: '' });
    }).catch(reject);
  });
}

// ====== Get a valid Google OAuth access token for the whole-team export
// (spreadsheets + drive.file scope) — same shape as getGoogleAccessToken()
// above, but its own token client/cache so it prompts for its own (broader)
// consent independently of the shared one. ======
function getGoogleWholeTeamAccessToken() {
  return new Promise((resolve, reject) => {
    if (!GOOGLE_SHEETS_CLIENT_ID || GOOGLE_SHEETS_CLIENT_ID.includes('YOUR_CLIENT_ID')) {
      reject(new Error('Google Sheets export is not configured yet. Set GOOGLE_SHEETS_CLIENT_ID in js/sheets-export.js.'));
      return;
    }

    if (googleWholeTeamAccessToken && Date.now() < googleWholeTeamAccessTokenExpiresAt - 60000) {
      resolve(googleWholeTeamAccessToken);
      return;
    }

    ensureGisLoaded().then(() => {
      if (!gisWholeTeamTokenClient) {
        gisWholeTeamTokenClient = google.accounts.oauth2.initTokenClient({
          client_id: GOOGLE_SHEETS_CLIENT_ID,
          scope: GOOGLE_DRIVE_EXPORT_SCOPE,
          callback: () => {} // replaced per-request below
        });
      }

      gisWholeTeamTokenClient.callback = (response) => {
        if (response.error) {
          reject(new Error(`Google authorization failed: ${response.error}`));
          return;
        }
        googleWholeTeamAccessToken = response.access_token;
        googleWholeTeamAccessTokenExpiresAt = Date.now() + (Number(response.expires_in) || 3600) * 1000;
        resolve(googleWholeTeamAccessToken);
      };
      gisWholeTeamTokenClient.error_callback = (err) => {
        reject(new Error(err?.message || 'Google authorization was cancelled.'));
      };

      gisWholeTeamTokenClient.requestAccessToken({ prompt: '' });
    }).catch(reject);
  });
}

// ====== Sheets API helpers ======
// tokenGetter defaults to the shared spreadsheets-only token (getGoogleAccessToken)
// used by every existing export button. The whole-team export (below) passes
// getGoogleWholeTeamAccessToken instead, so its spreadsheets are created under
// a token that also carries drive.file — required for the Drive move step to
// see them — without touching any other caller's scope/consent.
async function sheetsApiFetch(url, options = {}, tokenGetter = getGoogleAccessToken) {
  const token = await tokenGetter();
  const resp = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Google Sheets API error (${resp.status})`);
  }
  return resp.json();
}

function createSpreadsheet(title, sheetTitles, tokenGetter) {
  const body = {
    properties: { title },
    sheets: sheetTitles.map((sheetTitle, i) => ({ properties: { sheetId: i, title: sheetTitle } }))
  };
  return sheetsApiFetch(SHEETS_API_BASE, { method: 'POST', body: JSON.stringify(body) }, tokenGetter);
}

function writeSheetValues(spreadsheetId, sheetTitle, rows, tokenGetter) {
  const range = `'${sheetTitle}'!A1`;
  const url = `${SHEETS_API_BASE}/${spreadsheetId}/values/${encodeURIComponent(range)}?valueInputOption=USER_ENTERED`;
  return sheetsApiFetch(url, {
    method: 'PUT',
    body: JSON.stringify({ range, majorDimension: 'ROWS', values: rows })
  }, tokenGetter);
}

// ====== Drive API helpers — folder creation + moving a spreadsheet into a
// folder. Only used by the whole-team export (always with
// getGoogleWholeTeamAccessToken); nothing else in this file touches Drive. ======
async function driveApiFetch(url, options = {}) {
  const token = await getGoogleWholeTeamAccessToken();
  const resp = await fetch(url, {
    ...options,
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(errBody?.error?.message || `Google Drive API error (${resp.status})`);
  }
  return resp.json();
}

function createDriveFolder(name, parentId) {
  const body = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
    ...(parentId ? { parents: [parentId] } : {})
  };
  return driveApiFetch(`${DRIVE_API_BASE}?fields=id,webViewLink`, { method: 'POST', body: JSON.stringify(body) });
}

// Sheets API's spreadsheets.create always lands the new file in Drive root —
// there's no parent-folder param on that endpoint — so every created
// spreadsheet needs this extra move step to land in its event folder.
function moveFileToFolder(fileId, folderId) {
  return driveApiFetch(`${DRIVE_API_BASE}/${fileId}?addParents=${folderId}&removeParents=root&fields=id,parents`, { method: 'PATCH', body: JSON.stringify({}) });
}

// ====== Formatting helpers ======
// Both timestamp-formatting paths below use the user's saved timezone
// preference (js/activity-log.js's formatInUserTimezone(), backed by
// users/{uid}.timezone) rather than the browser's local zone — deliberately
// scoped to just these two call sites, not the live match-scores clock
// elsewhere in the app.
function formatCellValue(val) {
  if (val === null || val === undefined) return '';
  // Multi-select button-group values (dynamic-form.js) are an array — join
  // into one cell rather than letting a raw array object reach the Sheets
  // API / SheetJS, which would otherwise serialize it as "[object Object]".
  if (Array.isArray(val)) return val.join(' + ');
  if (typeof val === 'object' && typeof val.toDate === 'function') {
    return typeof formatInUserTimezone === 'function' ? formatInUserTimezone(val.toDate()) : val.toDate().toLocaleString();
  }
  return val;
}

// ====== A FORM FIELD's cell in every export (Excel, Sheets, whole-team, per-event, per-team, pit-only,
// match-only, and the Pit vs Match sheets — they all go through buildSheetRows() below) ======
// A field nobody filled in is "N/A" however it happens to be stored: a missing key (a live-session entry
// only writes a field once it is touched), null (a batch save from Team View writes nulls), undefined, an
// empty / whitespace-only string, or an empty multi-select list. A real 0 stays 0; any real text, number or
// choice stays as it is. Display only: nothing stored is changed.
const EXPORT_NO_ANSWER = 'N/A';
function formatFieldCellValue(val) {
  if (val === null || val === undefined) return EXPORT_NO_ANSWER;
  if (typeof val === 'string' && val.trim() === '') return EXPORT_NO_ANSWER;
  if (Array.isArray(val) && val.length === 0) return EXPORT_NO_ANSWER;
  return formatCellValue(val);
}

// ====== The FIXED columns (the ones that are not form fields) that can really be blank, and so also show
// "N/A" when unknown (same rule as a form field, same display-only guarantee):
//  - Team Name: attachTeamNames() sets '' when the event roster has no name for that team (an event that is not
//    cached, a scrimmage team added without a name and not linked to FTCScout).
//  - Scouted By: neither scoutedByEmail nor scoutedByName on an old entry.
//  - Scouted At: absent on an old entry, or still null while the server timestamp is pending.
// Team Number and Match Number are not listed: they are the entry's identity (an entry cannot be saved without
// them), so they are never blank in a real entry and keep their old formatting. ======
const EXPORT_FIXED_NA_KEYS = new Set(['teamName']);

// The first of these that is not blank (null / undefined / empty / whitespace-only text), else ''.
function firstNonBlank(...values) {
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' && v.trim() === '') continue;
    return v;
  }
  return '';
}

function formatTimestamp(ts) {
  if (!ts) return '';
  if (typeof ts.toDate === 'function') {
    return typeof formatInUserTimezone === 'function' ? formatInUserTimezone(ts.toDate()) : ts.toDate().toLocaleString();
  }
  if (ts instanceof Date) {
    return typeof formatInUserTimezone === 'function' ? formatInUserTimezone(ts) : ts.toLocaleString();
  }
  return String(ts);
}

// ====== Structural/metadata keys every pitScouting/matchScouting doc can
// carry that are NEVER form fields (Firestore doc id, denormalized team
// name, attribution/timestamp bookkeeping, ...) — excluded when scanning a
// doc for "deleted field" columns below, regardless of whether a given
// export's fixedColumns already happens to cover some of them too. ======
const RESERVED_DOC_KEYS = new Set([
  'id', 'eventCode', 'teamNumber', 'teamId', 'matchNumber', 'teamName', 'season',
  'scoutedBy', 'scoutedByEmail', 'scoutedByName', 'scoutedAt', 'updatedAt',
  'lastEditedBy', 'lastEditedByEmail', 'lastEditedByName', 'lastEditedByTimestamp',
  'scrimmageId', // marks a scrimmage's entries (scrimmages.js) — metadata, not a form field
  // Live-collaboration bookkeeping (live-entry-sync.js) every committed entry carries.
  'checkpoint', 'activeEditors', 'deletionNotice'
]);

// ====== Which doc keys are "deleted fields" for this export: keys that hold a
// VALUE on at least one doc but are no longer a field on the form (and aren't
// fixed columns or bookkeeping) — a field removed from the form, either by an
// Accept of an official form (its definition is kept in `fields.retiredFields`,
// so it keeps its label) or by the builder's remove button (no definition: the
// key itself is the label). Sorted for a stable column order. ======
function findDeletedFieldKeys(fields, docs, fixedKeys) {
  const currentFieldKeys = new Set(fields.map(f => f.id));
  const deletedFieldKeys = new Set();
  docs.forEach(doc => {
    // An empty shell left by a cancelled form is not an entry (isEntryCommitted()).
    if (!isEntryCommitted(doc)) return;
    Object.keys(doc).forEach(key => {
      if (fixedKeys.includes(key)) return;
      if (currentFieldKeys.has(key)) return;
      if (RESERVED_DOC_KEYS.has(key)) return;
      if (isBlankFieldValue(doc[key])) return;
      deletedFieldKeys.add(key);
    });
  });
  return Array.from(deletedFieldKeys).sort();
}

function deletedFieldLabel(fields, key) {
  const retired = (fields.retiredFields || []).find(f => f && f.id === key);
  return (retired && retiredFieldFullLabel(retired)) || key;
}

// ====== Turn formConfig fields + Firestore docs into a 2D array of sheet rows ======
// fixedColumns: [{ header, key }] columns that always exist regardless of formConfig
// (e.g. Team Number, Match Number) — any formConfig field sharing one of their keys
// is skipped so the column isn't duplicated.
//
// "Deleted field" columns — a field that's no longer on the form but still has
// data on at least one doc in THIS export's scope — are added only when
// opts.includeDeleted is set (the export modal's "Include deleted fields"
// box, default off, offered only when some included entry actually has such
// a value — see exportDeletedFieldsOffered()). They are labelled
// "<field label> (deleted)".
function buildSheetRows(fields, docs, fixedColumns, { includeDeleted = false } = {}) {
  const fixedKeys = fixedColumns.map(c => c.key);
  const currentFieldColumns = fields
    .filter(f => !fixedKeys.includes(f.id))
    .map(f => ({ header: f.label, key: f.id }));

  const deletedFieldColumns = includeDeleted
    ? findDeletedFieldKeys(fields, docs, fixedKeys).map(key => ({ header: `${deletedFieldLabel(fields, key)} (deleted)`, key }))
    : [];

  const dynamicColumns = [...currentFieldColumns, ...deletedFieldColumns];
  const dynamicKeys = new Set(dynamicColumns.map(c => c.key));

  const columns = [
    ...fixedColumns,
    ...dynamicColumns,
    { header: 'Scouted By', key: '__scoutedBy' },
    { header: 'Scouted At', key: '__scoutedAt' }
  ];

  const rows = [columns.map(c => c.header)];
  docs.forEach(doc => {
    rows.push(columns.map(c => {
      // The fixed columns that can really be blank (see EXPORT_FIXED_NA_KEYS) use the same "N/A" rule as a form field.
      if (c.key === '__scoutedBy') return formatFieldCellValue(firstNonBlank(doc.scoutedByEmail, doc.scoutedByName));
      if (c.key === '__scoutedAt') return formatFieldCellValue(formatTimestamp(doc.scoutedAt));
      if (EXPORT_FIXED_NA_KEYS.has(c.key)) return formatFieldCellValue(doc[c.key]);
      if (dynamicKeys.has(c.key)) {
        // A field without an answer is "N/A" whatever the reason (never filled in / left blank / a
        // field added to the form after this entry was scouted): see formatFieldCellValue().
        return formatFieldCellValue(doc[c.key]);
      }
      return formatCellValue(doc[c.key]);
    }));
  });
  return rows;
}

const PIT_FIXED_COLUMNS = [
  { header: 'Team Name', key: 'teamName' },
  { header: 'Team Number', key: 'teamNumber' }
];
const MATCH_FIXED_COLUMNS = [
  { header: 'Team Name', key: 'teamName' },
  { header: 'Team Number', key: 'teamNumber' },
  { header: 'Match Number', key: 'matchNumber' }
];

function buildPitSheetRows(fields, docs, opts) {
  return buildSheetRows(fields, docs, PIT_FIXED_COLUMNS, opts);
}

function buildMatchSheetRows(fields, docs, opts) {
  return buildSheetRows(fields, docs, MATCH_FIXED_COLUMNS, opts);
}

// Does any entry in this export have a value in a deleted field? That is the ONLY
// time the "Include deleted fields" option is offered. `r` is a gather result:
// pit/match fields + docs for a single event / team, or `byEvent` buckets for the
// whole-team export (`onlyEventCodes` limits those to the buckets being exported).
function exportHasDeletedFieldValues(r, onlyEventCodes) {
  const pitFixed = PIT_FIXED_COLUMNS.map(c => c.key);
  const matchFixed = MATCH_FIXED_COLUMNS.map(c => c.key);
  if (r.byEvent) {
    return (onlyEventCodes || r.eventCodes).some(code => {
      const bucket = r.byEvent[code];
      return !!bucket && (
        findDeletedFieldKeys(r.pitFields, bucket.pitDocs, pitFixed).length > 0
        || findDeletedFieldKeys(r.matchFields, bucket.matchDocs, matchFixed).length > 0);
    });
  }
  return (!!r.pitDocs && findDeletedFieldKeys(r.pitFields || [], r.pitDocs, pitFixed).length > 0)
    || (!!r.matchDocs && findDeletedFieldKeys(r.matchFields || [], r.matchDocs, matchFixed).length > 0);
}

// ====== Split match docs into normal vs "mismatched" (the match number
// doesn't correspond to this team's actual schedule for its event) — for the
// Mismatched Match Numbers export tab (wishlist item 21). Reuses
// getEventSchedule() (first-api.js), the same schedule lookup the
// match-based view (match-schedule-view.js) and the save-time warning
// (match-scout.js's isMatchNumberMismatched()) already fetch through, rather
// than a second lookup here. Grouped by eventCode so a doc set spanning many
// events (e.g. gatherFullTeamExportData's whole-team-history scope) only
// fetches each event's schedule once.
//
// Whenever a given event's schedule can't be loaded, or hasn't been
// published yet, none of that event's docs are treated as mismatched —
// nothing to validate against isn't evidence of a mismatch, same reasoning
// as the save-time check. ======
async function splitMismatchedMatchEntries(matchDocs) {
  const eventCodes = Array.from(new Set(matchDocs.map(d => d.eventCode).filter(Boolean)));
  const schedules = {};
  await Promise.all(eventCodes.map(async (code) => {
    // A scrimmage has no schedule — none of its entries can be "mismatched".
    if (isScrimmageCode(code)) { schedules[code] = null; return; }
    try {
      schedules[code] = await getEventSchedule(code);
    } catch (err) {
      console.warn(`Failed to load schedule for ${code}, skipping match-number validation for its entries:`, err);
      schedules[code] = null;
    }
  }));

  const normal = [];
  const mismatched = [];
  matchDocs.forEach(doc => {
    const schedule = schedules[doc.eventCode];
    if (!schedule || schedule.length === 0) {
      normal.push(doc);
      return;
    }
    const match = schedule.find(m => Number(m.matchNumber) === Number(doc.matchNumber));
    const scheduled = !!match && (match.teams || []).some(t => Number(t.teamNumber) === Number(doc.teamNumber));
    (scheduled ? normal : mismatched).push(doc);
  });

  return { normal, mismatched };
}

// ====== Build a {teamNumber: name} map for one event, from the same
// Firestore-cached roster (events/{eventCode}) getCachedEvent() (first-api.js)
// already reads for event selection — not scoped to the currently selected
// event, so it works for any event, including ones from a team's export
// history that aren't the active one. Returns {} (not an error) if the event
// isn't cached, so a missing/old event just leaves the Team Name column blank
// for its rows rather than failing the export. ======
async function getEventTeamNameMap(eventCode) {
  const map = {};
  // A scrimmage's roster is its own team-private doc, never the global
  // events/ cache — getScrimmageTeamNameMap() (scrimmages.js) reads it.
  if (isScrimmageCode(eventCode)) {
    try {
      if (typeof getScrimmageTeamNameMap === 'function') return await getScrimmageTeamNameMap(scrimmageIdFromCode(eventCode));
    } catch (err) {
      console.warn(`Failed to load scrimmage roster names for ${eventCode}:`, err);
    }
    return map;
  }
  try {
    if (typeof getCachedEvent !== 'function') return map;
    const cached = await getCachedEvent(eventCode);
    const ftcTeams = cached?.ftcTeams || [];
    ftcTeams.forEach(t => {
      const num = t?.teamNumber;
      if (num === undefined || num === null) return;
      map[Number(num)] = t.name || t.nameShort || t.nameFull || t.schoolName || '';
    });
  } catch (err) {
    console.warn(`Failed to load team names for event ${eventCode}:`, err);
  }
  return map;
}

// ====== Attach .teamName to each doc (in place) using a {teamNumber: name}
// map built by getEventTeamNameMap() — neither pit nor match scouting docs
// store a team name themselves (only teamNumber), so every export path needs
// this before building sheet rows. Returns docs for convenient chaining. ======
function attachTeamNames(docs, nameMap) {
  docs.forEach(doc => {
    doc.teamName = nameMap[Number(doc.teamNumber)] || '';
  });
  return docs;
}

// ====== Read-only form config loaders ======
// loadFormConfig()/loadMatchFormConfig() (dynamic-form.js) seed a default config
// back into Firestore via .set() when a team has none yet — a create/update that
// firestore.rules restricts to captains / canEditTemplates. Export must work for
// any team member, and never needs to write anything, so it reads the season-
// scoped doc itself and falls back to the same DEFAULT_*_FIELDS locally instead
// of seeding. season defaults to the app's currently-selected season, same as
// dynamic-form.js's loaders — pass the SEASON THE EXPORTED DATA ACTUALLY
// BELONGS TO (see resolveExportSeason() below), not necessarily "now", so an
// old season's export reflects the field configuration active for that season.
//
// Mirrors loadSeasonScopedFormConfig()'s legacy-inheritance rule (dynamic-
// form.js) for the CURRENT season, minus the write-back: if this is the
// current season and its own {season}_{configType} doc doesn't exist yet
// (e.g. nobody has opened the Form Builder since this shipped), fall back to
// the pre-season-scoping shared doc so export doesn't show hardcoded defaults
// for a team that's actually customized its form.
// The fields array every export reads, carrying the team's retired-field
// definitions (official-forms.js: fields an Accept removed) as a `retiredFields`
// property — only used to label "Include deleted fields" columns.
function withRetiredFieldDefinitions(fields, retiredFields) {
  fields.retiredFields = Array.isArray(retiredFields) ? retiredFields : [];
  return fields;
}

async function loadFormConfigReadOnly(teamId, season, configType, defaultsFn) {
  const resolvedSeason = typeof resolveFormConfigSeason === 'function' ? resolveFormConfigSeason(season) : String(season);
  try {
    const doc = await db.collection('teams').doc(teamId)
      .collection('formConfig').doc(`${resolvedSeason}_${configType}`).get();
    if (doc.exists) {
      const data = doc.data();
      // The FLAT list: a group's sub-fields are ordinary columns ("<group title>: <label>"), see flattenFormFields() (dynamic-form.js).
      return withRetiredFieldDefinitions(flattenFormFields((data.fields || []).sort((x, y) => (x.sortOrder || 0) - (y.sortOrder || 0))), data.retiredFields);
    }

    if (resolvedSeason === String(getCurrentFtcSeason())) {
      const legacyDoc = await db.collection('teams').doc(teamId)
        .collection('formConfig').doc(configType).get();
      if (legacyDoc.exists) {
        const data = legacyDoc.data();
        return flattenFormFields((data.fields || []).sort((x, y) => (x.sortOrder || 0) - (y.sortOrder || 0)));
      }
    }
  } catch (err) {
    console.warn(`Failed to read ${configType} form config for season ${resolvedSeason} for export, using defaults:`, err);
  }
  return defaultsFn(resolvedSeason).map(f => ({ ...f }));
}

// ====== Which season a set of same-event scouting docs' form config should
// resolve to for export — an event can never actually span two seasons, so
// any doc here that's been tagged (see pit-scout.js/match-scout.js's
// `season` field) authoritatively pins it; falls back to the app's
// currently-selected season only if every doc predates season-tagging. ======
function resolveExportSeason(docs) {
  // entriesSeason(): a scrimmage's entries read under the scrimmage's CURRENT
  // season (first-api.js), not the season stamped on them when scouted.
  return entriesSeason(docs);
}

// ====== Load the UNION of form-config fields across every season
// represented in `docs` (deduped by field id, first-seen wins) — used only by
// gatherFullTeamExportData(), which spans a team's entire history across
// every event/season at once. buildSheetRows() already renders any field
// present in the data but absent from the passed-in `fields` list as a
// "(deleted field)" column; passing the full cross-season union here instead
// keeps every season's real fields as normal columns, since none of them were
// actually deleted — they just belong to a different season's form. ======
async function loadUnionFormConfig(teamId, docs, configType, defaultsFn) {
  const seasons = docs.length > 0
    ? Array.from(new Set(docs.map(d => entrySeason(d) || resolveFormConfigSeason())))
    : [resolveFormConfigSeason()];

  const perSeasonFields = await Promise.all(
    seasons.map(season => loadFormConfigReadOnly(teamId, season, configType, defaultsFn))
  );

  const seen = new Set();
  const union = [];
  const retiredSeen = new Set();
  union.retiredFields = [];
  perSeasonFields.forEach(fields => {
    fields.forEach(field => {
      if (seen.has(field.id)) return;
      seen.add(field.id);
      union.push(field);
    });
    (fields.retiredFields || []).forEach(field => {
      if (!field || retiredSeen.has(field.id)) return;
      retiredSeen.add(field.id);
      union.retiredFields.push(field);
    });
  });
  return union;
}

// ====== Label errors with which step produced them, so failures are diagnosable ======
async function withStep(stepLabel, fn) {
  try {
    return await fn();
  } catch (err) {
    const labeled = new Error(`${stepLabel}: ${err.message}`);
    labeled.code = err.code;
    throw labeled;
  }
}

// ====== Fetch all matchScouting docs for an event (same query shape as watchMatchScoutStatus) ======
// Reads teams/{teamId}/matchScouting — scoped by path now, not a teamId
// where() clause.
async function fetchMatchDocsForEvent(eventCode, teamId) {
  const snap = await db.collection('teams').doc(teamId).collection('matchScouting')
    .where('eventCode', '==', eventCode)
    .get();
  const docs = [];
  snap.forEach(doc => docs.push({ id: doc.id, ...doc.data() }));
  return docs;
}

// ====== Create a spreadsheet with Pit Scouting + Match Scouting tabs and fill it ======
// Returns { spreadsheetId, spreadsheetUrl } — callers that only need the URL
// (the original single-event/whole-event export buttons) destructure just
// that; the whole-team export also needs spreadsheetId to move the file into
// its event folder afterward. tokenGetter defaults to the shared token (see
// sheetsApiFetch above); the whole-team export passes its own broader one.
async function exportToNewSpreadsheet(title, pitFields, pitDocs, matchFields, matchDocs, tokenGetter, opts) {
  const { normal, mismatched } = await splitMismatchedMatchEntries(matchDocs);
  const sheetTitles = ['Pit Scouting', 'Match Scouting'];
  if (mismatched.length > 0) sheetTitles.push('Mismatched Match Numbers');

  const createResp = await createSpreadsheet(title, sheetTitles, tokenGetter);
  const spreadsheetId = createResp.spreadsheetId;

  const pitRows = buildPitSheetRows(pitFields, pitDocs, opts);
  const matchRows = buildMatchSheetRows(matchFields, normal, opts);

  await writeSheetValues(spreadsheetId, 'Pit Scouting', pitRows, tokenGetter);
  await writeSheetValues(spreadsheetId, 'Match Scouting', matchRows, tokenGetter);
  if (mismatched.length > 0) {
    const mismatchedRows = buildMatchSheetRows(matchFields, mismatched, opts);
    await writeSheetValues(spreadsheetId, 'Mismatched Match Numbers', mismatchedRows, tokenGetter);
  }

  return { spreadsheetId, spreadsheetUrl: createResp.spreadsheetUrl };
}

// ====== Build & download an .xlsx workbook from the same row data used for the
// Google Sheets export (buildPitSheetRows/buildMatchSheetRows) — same two-tab shape,
// just rendered client-side via SheetJS instead of written through the Sheets API. ======
async function downloadScoutingWorkbook(filename, pitFields, pitDocs, matchFields, matchDocs, opts) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Excel export library failed to load. Check your connection and try again.');
  }

  const { normal, mismatched } = await splitMismatchedMatchEntries(matchDocs);
  const pitRows = buildPitSheetRows(pitFields, pitDocs, opts);
  const matchRows = buildMatchSheetRows(matchFields, normal, opts);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(pitRows), 'Pit Scouting');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(matchRows), 'Match Scouting');
  if (mismatched.length > 0) {
    const mismatchedRows = buildMatchSheetRows(matchFields, mismatched, opts);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mismatchedRows), 'Mismatched Match Numbers');
  }
  XLSX.writeFile(wb, filename);
}

// ====== Build a 2-tab workbook as raw bytes (not a file download) — used by
// the whole-team export to bundle one small workbook per event into a single
// ZIP, rather than triggering a separate browser download for each. ======
async function buildWorkbookBytes(pitFields, pitDocs, matchFields, matchDocs, opts) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Excel export library failed to load. Check your connection and try again.');
  }

  const { normal, mismatched } = await splitMismatchedMatchEntries(matchDocs);
  const pitRows = buildPitSheetRows(pitFields, pitDocs, opts);
  const matchRows = buildMatchSheetRows(matchFields, normal, opts);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(pitRows), 'Pit Scouting');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(matchRows), 'Match Scouting');
  if (mismatched.length > 0) {
    const mismatchedRows = buildMatchSheetRows(matchFields, mismatched, opts);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mismatchedRows), 'Mismatched Match Numbers');
  }
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

// ====== Create a spreadsheet with just a Match Scouting tab — the "View
// Matches Scouted" modal's export button, which has no pit-scouting section
// to include. ======
async function exportMatchOnlyToNewSpreadsheet(title, matchFields, matchDocs, opts) {
  const { normal, mismatched } = await splitMismatchedMatchEntries(matchDocs);
  const sheetTitles = ['Match Scouting'];
  if (mismatched.length > 0) sheetTitles.push('Mismatched Match Numbers');

  const createResp = await createSpreadsheet(title, sheetTitles);
  const spreadsheetId = createResp.spreadsheetId;

  const matchRows = buildMatchSheetRows(matchFields, normal, opts);
  await writeSheetValues(spreadsheetId, 'Match Scouting', matchRows);
  if (mismatched.length > 0) {
    const mismatchedRows = buildMatchSheetRows(matchFields, mismatched, opts);
    await writeSheetValues(spreadsheetId, 'Mismatched Match Numbers', mismatchedRows);
  }

  return createResp.spreadsheetUrl;
}

// ====== Build & download a single-tab .xlsx workbook — match-only counterpart
// to downloadScoutingWorkbook() above. ======
async function downloadMatchOnlyWorkbook(filename, matchFields, matchDocs, opts) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Excel export library failed to load. Check your connection and try again.');
  }

  const { normal, mismatched } = await splitMismatchedMatchEntries(matchDocs);
  const matchRows = buildMatchSheetRows(matchFields, normal, opts);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(matchRows), 'Match Scouting');
  if (mismatched.length > 0) {
    const mismatchedRows = buildMatchSheetRows(matchFields, mismatched, opts);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mismatchedRows), 'Mismatched Match Numbers');
  }
  XLSX.writeFile(wb, filename);
}

// ====== Create a spreadsheet with just a Pit Scouting tab — pit-only
// counterpart to exportMatchOnlyToNewSpreadsheet() above, used by the Pit
// Scouting tab's "Export All Pit Data" button and per-row export button. ======
async function exportPitOnlyToNewSpreadsheet(title, pitFields, pitDocs, opts) {
  const createResp = await createSpreadsheet(title, ['Pit Scouting']);
  const spreadsheetId = createResp.spreadsheetId;

  const pitRows = buildPitSheetRows(pitFields, pitDocs, opts);
  await writeSheetValues(spreadsheetId, 'Pit Scouting', pitRows);

  return createResp.spreadsheetUrl;
}

// ====== Build & download a single-tab .xlsx workbook — pit-only counterpart
// to downloadMatchOnlyWorkbook() above. ======
function downloadPitOnlyWorkbook(filename, pitFields, pitDocs, opts) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Excel export library failed to load. Check your connection and try again.');
  }

  const pitRows = buildPitSheetRows(pitFields, pitDocs, opts);

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(pitRows), 'Pit Scouting');
  XLSX.writeFile(wb, filename);
}

// ====== Filesystem-safe filename (team/event names can contain characters like / or :) ======
function sanitizeFilename(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '-');
}

// ====== "Team {number} - {name}" (or just "Team {number}" if no name
// resolved, e.g. an uncached event) — shared by every single-team export's
// filename AND its matching Sheets title, so both consistently show the name
// alongside the bare number rather than just the number. ======
function teamLabel(teamNumber, teamName) {
  return teamName ? `Team ${teamNumber} - ${teamName}` : `Team ${teamNumber}`;
}

// ====== Gather a single team's pit + match scouting data for the selected event ======
// Shared by both the Google Sheets and Excel export paths for a team.
async function gatherTeamExportData(teamNumber, eventCode, teamId) {
  // findExistingPitDoc() (pit-scout.js) queries by data fields rather than
  // guessing a document ID, so it finds this team's entry regardless of
  // which document-ID era it was saved under.
  const pitEntry = await withStep('Reading pit scouting data', () =>
    findExistingPitDoc(teamId, eventCode, teamNumber));
  const pitDocs = pitEntry ? [pitEntry] : [];

  const allMatchDocs = await withStep('Reading match scouting data', () => fetchMatchDocsForEvent(eventCode, teamId));
  const matchDocs = allMatchDocs
    .filter(d => Number(d.teamNumber) === Number(teamNumber))
    .sort((a, b) => (a.matchNumber || 0) - (b.matchNumber || 0));

  // One event can never span two seasons, so any tag found on either side
  // (pit or match) resolves the season for both — falls back to the app's
  // currently-selected season only if this team has no tagged docs at all
  // for this event yet.
  const season = resolveExportSeason([...pitDocs, ...matchDocs]);
  const [pitFields, matchFields] = await Promise.all([
    loadFormConfigReadOnly(teamId, season, 'pitScouting', getDefaultPitFields),
    loadFormConfigReadOnly(teamId, season, 'matchScouting', getDefaultMatchFields)
  ]);

  const nameMap = await getEventTeamNameMap(eventCode);
  attachTeamNames(pitDocs, nameMap);
  attachTeamNames(matchDocs, nameMap);

  return { pitFields, matchFields, pitDocs, matchDocs };
}

// ====== Gather a single team's MATCH-ONLY scouting data (no pit) for the
// selected event — used by the "View Matches Scouted" modal's export button. ======
async function gatherTeamMatchExportData(teamNumber, eventCode, teamId) {
  const allMatchDocs = await withStep('Reading match scouting data', () => fetchMatchDocsForEvent(eventCode, teamId));
  const matchDocs = allMatchDocs
    .filter(d => Number(d.teamNumber) === Number(teamNumber))
    .sort((a, b) => (a.matchNumber || 0) - (b.matchNumber || 0));

  const matchFields = await loadFormConfigReadOnly(teamId, resolveExportSeason(matchDocs), 'matchScouting', getDefaultMatchFields);

  attachTeamNames(matchDocs, await getEventTeamNameMap(eventCode));

  return { matchFields, matchDocs };
}

// ====== Gather a single team's PIT-ONLY scouting data (no match) for the
// selected event — used by the Pit Scouting tab's per-row export button. ======
async function gatherTeamPitOnlyExportData(teamNumber, eventCode, teamId) {
  const pitEntry = await withStep('Reading pit scouting data', () =>
    findExistingPitDoc(teamId, eventCode, teamNumber));
  const pitDocs = pitEntry ? [pitEntry] : [];

  const pitFields = await loadFormConfigReadOnly(teamId, resolveExportSeason(pitDocs), 'pitScouting', getDefaultPitFields);

  attachTeamNames(pitDocs, await getEventTeamNameMap(eventCode));

  return { pitFields, pitDocs };
}

// ====== Gather every team's pit + match scouting data for the selected event ======
// Shared by both the Google Sheets and Excel export paths for a whole event.
async function gatherEventExportData(eventCode, teamId) {
  const pitSnap = await withStep('Reading pit scouting data',
    () => db.collection('teams').doc(teamId).collection('pitScouting').where('eventCode', '==', eventCode).get());
  const pitDocs = [];
  pitSnap.forEach(doc => pitDocs.push({ id: doc.id, ...doc.data() }));
  pitDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0));

  const matchDocs = await withStep('Reading match scouting data', () => fetchMatchDocsForEvent(eventCode, teamId));
  matchDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0) || (a.matchNumber || 0) - (b.matchNumber || 0));

  // Every doc here shares one eventCode, so — same as gatherTeamExportData()
  // above — one tag anywhere in the set resolves the season for the whole
  // event's export.
  const season = resolveExportSeason([...pitDocs, ...matchDocs]);
  const [pitFields, matchFields] = await Promise.all([
    loadFormConfigReadOnly(teamId, season, 'pitScouting', getDefaultPitFields),
    loadFormConfigReadOnly(teamId, season, 'matchScouting', getDefaultMatchFields)
  ]);

  const nameMap = await getEventTeamNameMap(eventCode);
  attachTeamNames(pitDocs, nameMap);
  attachTeamNames(matchDocs, nameMap);

  return { pitFields, matchFields, pitDocs, matchDocs };
}

// ====== Gather every team's PIT-ONLY scouting data for the selected event —
// used by the Pit Scouting tab's "Export All Pit Data" button. ======
async function gatherEventPitOnlyExportData(eventCode, teamId) {
  const pitSnap = await withStep('Reading pit scouting data',
    () => db.collection('teams').doc(teamId).collection('pitScouting').where('eventCode', '==', eventCode).get());
  const pitDocs = [];
  pitSnap.forEach(doc => pitDocs.push({ id: doc.id, ...doc.data() }));
  pitDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0));

  const pitFields = await loadFormConfigReadOnly(teamId, resolveExportSeason(pitDocs), 'pitScouting', getDefaultPitFields);

  attachTeamNames(pitDocs, await getEventTeamNameMap(eventCode));

  return { pitFields, pitDocs };
}

// ====== Gather every team's MATCH-ONLY scouting data for the selected event —
// used by the Match Scouting tab's "Export All Match Data" button. ======
async function gatherEventMatchOnlyExportData(eventCode, teamId) {
  const matchDocs = await withStep('Reading match scouting data', () => fetchMatchDocsForEvent(eventCode, teamId));
  matchDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0) || (a.matchNumber || 0) - (b.matchNumber || 0));

  const matchFields = await loadFormConfigReadOnly(teamId, resolveExportSeason(matchDocs), 'matchScouting', getDefaultMatchFields);

  attachTeamNames(matchDocs, await getEventTeamNameMap(eventCode));

  return { matchFields, matchDocs };
}

// ====== Gather EVERY pit/match scouting doc this team has ever recorded, for
// ANY event — not just the currently selected one. Same unfiltered-by-event
// query deleteAllScoutingEntriesForTeam() (delete-account.js) already uses
// when a team is deleted — an unfiltered read of the teams/{teamId}/pitScouting
// and teams/{teamId}/matchScouting subcollections. Grouped client-side by
// eventCode. Used by the My Team "Export Team Data" button and by the "Export
// Whole Team Data" flow right before a team's data is permanently deleted
// (leaving/deleting as its last member).
//
// Unofficial-scrimmage entries (scrimmageId / 'SCRIM-' event code) are left OUT
// unless `includeScrimmages` (the export-choice modal's checkbox, default off) —
// so scrimmage data never silently blends into a real export, and the caller can
// tell the user how many were left out (`scrimmageEntryCount`, counted either
// way). When included they are bucketed under their scrimmage code like any
// event, labelled by scrimmage NAME (`eventLabels`), named from the scrimmage's
// own roster (not the global events/ cache), and read under the scrimmage's
// season. Per-event exports of a selected scrimmage don't go through here. ======
async function gatherFullTeamExportData(teamId, { includeScrimmages = false } = {}) {
  const pitSnap = await withStep('Reading all pit scouting data',
    () => db.collection('teams').doc(teamId).collection('pitScouting').get());
  const matchSnap = await withStep('Reading all match scouting data',
    () => db.collection('teams').doc(teamId).collection('matchScouting').get());

  const byEvent = {}; // eventCode -> { pitDocs: [], matchDocs: [] }
  const getBucket = (eventCode) => {
    if (!byEvent[eventCode]) byEvent[eventCode] = { pitDocs: [], matchDocs: [] };
    return byEvent[eventCode];
  };

  const allPitDocs = [];
  const allMatchDocs = [];
  const isScrimmageDoc = (d) => !!d.scrimmageId || isScrimmageCode(d.eventCode);

  // The team's scrimmage docs (name, season, roster) — only needed when they are
  // included. Read by team id, not through scrimmages.js's live state, because
  // this also runs for a team that isn't the open one (Delete Account).
  const scrimmageDocs = {};
  if (includeScrimmages) {
    const scrimSnap = await withStep('Reading scrimmages',
      () => db.collection('teams').doc(teamId).collection('scrimmages').get());
    scrimSnap.forEach(doc => { scrimmageDocs[doc.id] = doc.data(); });
  }

  let scrimmageEntryCount = 0;
  const collect = (snap, allDocs, key) => snap.forEach(doc => {
    const data = { id: doc.id, ...doc.data() };
    if (isScrimmageDoc(data)) {
      // An empty never-committed shell (left by a cancelled pit/match form) is not
      // an entry: not counted, and not exported even when scrimmages are included.
      if (!isEntryCommitted(data)) return;
      scrimmageEntryCount += 1;
      if (!includeScrimmages) return;
      // entrySeason() (first-api.js) resolves a scrimmage's season from live
      // state that only covers the OPEN team; pin this copy to the scrimmage
      // doc's own season so any entrySeason()/entriesSeason() read below is
      // right for every team.
      const scrim = scrimmageDocs[data.scrimmageId || scrimmageIdFromCode(data.eventCode)];
      if (scrim && scrim.season) data.season = String(scrim.season);
    }
    allDocs.push(data);
    if (!data.eventCode) return;
    getBucket(data.eventCode)[key].push(data);
  });
  collect(pitSnap, allPitDocs, 'pitDocs');
  collect(matchSnap, allMatchDocs, 'matchDocs');

  // This export spans the team's ENTIRE history — potentially many seasons
  // at once, each with its own field configuration — so, unlike every other
  // gather function above, there's no single "the" season to resolve here.
  // Each column instead comes from whichever season(s) actually used it (see
  // loadUnionFormConfig()'s doc comment).
  const [pitFields, matchFields] = await Promise.all([
    loadUnionFormConfig(teamId, allPitDocs, 'pitScouting', getDefaultPitFields),
    loadUnionFormConfig(teamId, allMatchDocs, 'matchScouting', getDefaultMatchFields)
  ]);

  const eventCodes = Object.keys(byEvent).sort();
  // A for..of (not forEach) since each event's team-name lookup is async, and
  // different events can have different rosters — one map per event, not one
  // shared map, unlike the single-event gather functions above.
  for (const eventCode of eventCodes) {
    const bucket = byEvent[eventCode];
    bucket.pitDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0));
    bucket.matchDocs.sort((a, b) => (a.teamNumber || 0) - (b.teamNumber || 0) || (a.matchNumber || 0) - (b.matchNumber || 0));

    let nameMap;
    if (isScrimmageCode(eventCode)) {
      const scrim = scrimmageDocs[scrimmageIdFromCode(eventCode)];
      nameMap = {};
      Object.entries((scrim && scrim.teams) || {}).forEach(([key, t]) => {
        const number = Number(t && t.number != null ? t.number : key);
        if (Number.isFinite(number)) nameMap[number] = (t && t.name) || '';
      });
    } else {
      nameMap = await getEventTeamNameMap(eventCode);
    }
    attachTeamNames(bucket.pitDocs, nameMap);
    attachTeamNames(bucket.matchDocs, nameMap);
  }

  // What each bucket is called in file/folder/sheet names: the event code, or
  // "Scrimmage - <name>" for a scrimmage. Unique per bucket, so two scrimmages
  // with the same name can't overwrite each other's zip entry.
  const eventLabels = {};
  const usedLabels = new Set();
  eventCodes.forEach(eventCode => {
    let label = eventCode;
    if (isScrimmageCode(eventCode)) {
      const scrim = scrimmageDocs[scrimmageIdFromCode(eventCode)];
      label = `Scrimmage - ${(scrim && scrim.name) || scrimmageIdFromCode(eventCode)}`;
    }
    let unique = label;
    for (let i = 2; usedLabels.has(unique.toLowerCase()); i++) unique = `${label} (${i})`;
    usedLabels.add(unique.toLowerCase());
    eventLabels[eventCode] = unique;
  });

  return { pitFields, matchFields, eventCodes, byEvent, eventLabels, scrimmageEntryCount };
}

// ====== How many scrimmage entries (pit + match) this team has —
// a direct range query on the 'SCRIM-' event-code prefix, so the "N scrimmage
// entries not included" line can show before any export is opened. COMMITTED
// entries only (empty drafts left by a cancelled form aren't entries). Resolves to 0
// when it can't be read (the line just doesn't show). ======
async function countScrimmageEntries(teamId) {
  if (!teamId) return 0;
  try {
    const base = db.collection('teams').doc(teamId);
    const prefix = SCRIMMAGE_CODE_PREFIX;
    const [pitSnap, matchSnap] = await Promise.all(['pitScouting', 'matchScouting'].map(col =>
      base.collection(col).where('eventCode', '>=', prefix).where('eventCode', '<', prefix + '\uf8ff').get()));
    return [...pitSnap.docs, ...matchSnap.docs].filter(d => isEntryCommitted(d.data())).length;
  } catch (err) {
    console.warn('Failed to count scrimmage entries:', err);
    return 0;
  }
}

function scrimmageEntriesNotIncludedText(n) {
  return `${n} scrimmage ${n === 1 ? 'entry' : 'entries'} not included`;
}

// Fills a "N scrimmage entries not included" line (empty — and so hidden — when
// N is 0). Always overwrites, so a stale count from another team is replaced; a
// slow count that lands after the element was re-targeted is dropped.
const scrimmageNoteTargets = {};
async function refreshScrimmageExcludedNote(elementId, teamId) {
  const el = document.getElementById(elementId);
  if (!el) return;
  el.textContent = '';
  scrimmageNoteTargets[elementId] = teamId || null;
  if (!teamId) return;
  const n = await countScrimmageEntries(teamId);
  if (scrimmageNoteTargets[elementId] !== teamId) return;
  el.textContent = n > 0 ? scrimmageEntriesNotIncludedText(n) : '';
}

// ====== Status message helper (mirrors the app's error/success paragraph convention) ======
// General-purpose, not export-specific — lives here because export was its
// first user, but also used for e.g. the My Team tab's Join Another Team
// status (see members.js). Auto-clears after a few seconds — without this, a
// message like a cancelled Google auth popup would sit in the DOM
// indefinitely, including reappearing stale the next time the Team Detail
// modal (which hosts td-export-match-*) is reopened. Expects elements named
// `${prefix}-error` and `${prefix}-success`.
const statusMessageTimers = {};

function setStatusMessage(prefix, type, message) {
  const errEl = document.getElementById(prefix + '-error');
  const okEl = document.getElementById(prefix + '-success');
  if (errEl) errEl.textContent = type === 'error' ? message : '';
  if (okEl) okEl.textContent = type === 'success' ? message : '';

  const timerKey = `${prefix}-${type}`;
  if (statusMessageTimers[timerKey]) {
    clearTimeout(statusMessageTimers[timerKey]);
    delete statusMessageTimers[timerKey];
  }
  if (message) {
    statusMessageTimers[timerKey] = setTimeout(() => {
      const el = document.getElementById(`${prefix}-${type}`);
      // only the text this timer was started for (a newer message has its own timer)
      if (el && el.textContent === message) el.textContent = '';
      delete statusMessageTimers[timerKey];
    }, INLINE_MESSAGE_TIMEOUT_MS);
  }
}

// ====== Clear a status message immediately (no delay) — used when the
// context it applied to changes (switching tabs/teams), not just on a timer. ======
function clearStatusMessage(prefix) {
  if (statusMessageTimers[`${prefix}-error`]) {
    clearTimeout(statusMessageTimers[`${prefix}-error`]);
    delete statusMessageTimers[`${prefix}-error`];
  }
  if (statusMessageTimers[`${prefix}-success`]) {
    clearTimeout(statusMessageTimers[`${prefix}-success`]);
    delete statusMessageTimers[`${prefix}-success`];
  }
  const errEl = document.getElementById(prefix + '-error');
  const okEl = document.getElementById(prefix + '-success');
  if (errEl) errEl.textContent = '';
  if (okEl) okEl.textContent = '';
}

// ====== Gather data and check for emptiness BEFORE showing the Excel/Sheets
// choice modal at all. Without this, clicking an export button with no data
// still opened the format-choice modal, and picking Sheets went all the way
// through the Google OAuth prompt before finally reporting "no data found" —
// both now short-circuit into an inline message here instead. Every export
// entry point's own handleXClick()/handleXExcelClick() still gathers its own
// data again once actually invoked (kept deliberately unchanged/self-
// contained) — this only decides whether the modal opens at all, at the cost
// of one extra (small, already-permitted) read when there IS data. Returns
// the gathered result (truthy) if the modal should proceed to open — callers
// use it to decide whether to offer "Include deleted fields" — or false if it
// already showed the empty-state message (or an error) and the caller should
// stop. ======
async function precheckExportData(statusPrefix, gatherFn, isEmptyFn, emptyMessage) {
  showLoading('Checking for scouting data...');
  try {
    const result = await gatherFn();
    hideLoading();
    if (isEmptyFn(result)) {
      setStatusMessage(statusPrefix, 'success', emptyMessage);
      return false;
    }
    return result;
  } catch (err) {
    hideLoading();
    console.error('Export precheck failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Failed to check for scouting data. Please try again.');
    return false;
  }
}

// ====== Export a single team's pit + match scouting data for the selected event ======
async function handleExportTeamClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentSelectedTeamNumber;
  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { pitFields, matchFields, pitDocs, matchDocs } = await gatherTeamExportData(teamNumber, eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const teamName = pitDocs[0]?.teamName || matchDocs[0]?.teamName || '';
    const title = `${teamLabel(teamNumber, teamName)} Scouting — ${selectedEvent?.name || eventCode}`;
    const { spreadsheetUrl } = await withStep('Creating/writing Google Sheet', () =>
      exportToNewSpreadsheet(title, pitFields, pitDocs, matchFields, matchDocs, undefined, opts));

    hideLoading();
    if (pitDocs.length === 0 && matchDocs.length === 0) {
      setStatusMessage(statusPrefix, 'success', 'No scouting data found for this team yet — created an empty sheet.');
    } else {
      setStatusMessage(statusPrefix, 'success', 'Export complete! Opening sheet...');
    }
    window.open(spreadsheetUrl, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download a single team's pit + match scouting data as an .xlsx file ======
async function handleExportTeamExcelClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentSelectedTeamNumber;
  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { pitFields, matchFields, pitDocs, matchDocs } = await gatherTeamExportData(teamNumber, eventCode, teamId);

    const teamName = pitDocs[0]?.teamName || matchDocs[0]?.teamName || '';
    const filename = sanitizeFilename(`${teamLabel(teamNumber, teamName)} Scouting - ${selectedEvent?.name || eventCode}.xlsx`);
    await downloadScoutingWorkbook(filename, pitFields, pitDocs, matchFields, matchDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0 && matchDocs.length === 0
      ? 'No scouting data found for this team yet — downloaded an empty workbook.'
      : 'Excel file downloaded!');
  } catch (err) {
    hideLoading();
    console.error('Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export a single team's MATCH-ONLY scouting data (Google Sheets) —
// same shape as handleExportTeamClick() above, but for the "View Matches
// Scouted" modal (currentMatchScoutedTeamNumber/EventCode, match-scouted-
// modal.js) and with no pit-scouting sheet. ======
async function handleExportTeamMatchOnlyClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentMatchScoutedTeamNumber;
  const eventCode = currentMatchScoutedEventCode;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { matchFields, matchDocs } = await gatherTeamMatchExportData(teamNumber, eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const title = `${teamLabel(teamNumber, matchDocs[0]?.teamName || '')} Match Scouting — ${selectedEvent?.name || eventCode}`;
    const url = await withStep('Creating/writing Google Sheet', () =>
      exportMatchOnlyToNewSpreadsheet(title, matchFields, matchDocs, opts));

    hideLoading();
    setStatusMessage(statusPrefix, 'success', matchDocs.length === 0
      ? 'No match scouting data found for this team yet — created an empty sheet.'
      : 'Export complete! Opening sheet...');
    window.open(url, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Match-only sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download a single team's MATCH-ONLY scouting data as an .xlsx file —
// Excel counterpart to handleExportTeamMatchOnlyClick() above. ======
async function handleExportTeamMatchOnlyExcelClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentMatchScoutedTeamNumber;
  const eventCode = currentMatchScoutedEventCode;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { matchFields, matchDocs } = await gatherTeamMatchExportData(teamNumber, eventCode, teamId);

    const filename = sanitizeFilename(`${teamLabel(teamNumber, matchDocs[0]?.teamName || '')} Match Scouting - ${selectedEvent?.name || eventCode}.xlsx`);
    await downloadMatchOnlyWorkbook(filename, matchFields, matchDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', matchDocs.length === 0
      ? 'No match scouting data found for this team yet — downloaded an empty workbook.'
      : 'Excel file downloaded!');
  } catch (err) {
    hideLoading();
    console.error('Match-only Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export one team's PIT-ONLY entry — used by the Pit Scouting tab's
// per-row export button. Unlike handleExportTeamMatchOnlyClick() above (which
// reads currentMatchScoutedTeamNumber/EventCode, set when the "View Matches
// Scouted" modal opens), there's no modal here to hold "currently showing"
// state — many rows can exist at once — so teamNumber/eventCode/teamId are
// passed explicitly instead. ======
async function handleExportTeamPitOnlyClick(teamNumber, eventCode, teamId, statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (!teamNumber || !eventCode || !teamId) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { pitFields, pitDocs } = await gatherTeamPitOnlyExportData(teamNumber, eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const title = `${teamLabel(teamNumber, pitDocs[0]?.teamName || '')} Pit Data — ${selectedEvent?.name || eventCode}`;
    const url = await withStep('Creating/writing Google Sheet', () =>
      exportPitOnlyToNewSpreadsheet(title, pitFields, pitDocs, opts));

    hideLoading();
    // Includes the team number in the message since this status line is
    // shared with the tab's "Export All Pit Data" button (event-export-pit),
    // away from whichever row was actually clicked.
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0
      ? `No pit scouting data found for Team #${teamNumber} yet — created an empty sheet.`
      : `Export complete for Team #${teamNumber}! Opening sheet...`);
    window.open(url, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Team pit-only sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download one team's PIT-ONLY entry as an .xlsx file — Excel
// counterpart to handleExportTeamPitOnlyClick() above. ======
async function handleExportTeamPitOnlyExcelClick(teamNumber, eventCode, teamId, statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (!teamNumber || !eventCode || !teamId) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { pitFields, pitDocs } = await gatherTeamPitOnlyExportData(teamNumber, eventCode, teamId);

    const filename = sanitizeFilename(`${teamLabel(teamNumber, pitDocs[0]?.teamName || '')} Pit Data - ${selectedEvent?.name || eventCode}.xlsx`);
    downloadPitOnlyWorkbook(filename, pitFields, pitDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0
      ? `No pit scouting data found for Team #${teamNumber} yet — downloaded an empty workbook.`
      : `Excel file downloaded for Team #${teamNumber}!`);
  } catch (err) {
    hideLoading();
    console.error('Team pit-only Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Open the shared export-choice modal for a single team's pit-only
// export, binding teamNumber/eventCode/teamId in via closures — called from
// the Pit Scouting tab row's export button (first-api.js), same closure
// pattern as openWholeTeamExportChoice() below. Prechecks for data first
// (precheckExportData()) so an unscouted team shows the inline "nothing
// found" message immediately, with no format-choice popup at all. ======
async function openTeamPitExportChoice(teamNumber, eventCode, teamId, statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (!teamNumber || !eventCode || !teamId) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherTeamPitOnlyExportData(teamNumber, eventCode, teamId),
    (r) => r.pitDocs.length === 0,
    `No pit scouting data found for Team #${teamNumber} yet.`
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: `Export Pit Data — Team #${teamNumber}`,
    statusPrefix,
    excelHandler: (prefix, opts) => handleExportTeamPitOnlyExcelClick(teamNumber, eventCode, teamId, prefix, opts),
    sheetsHandler: (prefix, opts) => handleExportTeamPitOnlyClick(teamNumber, eventCode, teamId, prefix, opts),
    deletedFieldsOption: exportHasDeletedFieldValues(hasData)
  });
}

// ====== Export every team's pit + match scouting data for the selected event ======
async function handleExportEventClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { pitFields, matchFields, pitDocs, matchDocs } = await gatherEventExportData(eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const title = `${selectedEvent?.name || eventCode} — All Teams Scouting Export`;
    const { spreadsheetUrl } = await withStep('Creating/writing Google Sheet', () =>
      exportToNewSpreadsheet(title, pitFields, pitDocs, matchFields, matchDocs, undefined, opts));

    hideLoading();
    if (pitDocs.length === 0 && matchDocs.length === 0) {
      setStatusMessage(statusPrefix, 'success', 'No scouting data found for this event yet — created an empty sheet.');
    } else {
      setStatusMessage(statusPrefix, 'success', 'Export complete! Opening sheet...');
    }
    window.open(spreadsheetUrl, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Event sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download every team's pit + match scouting data for the event as one .xlsx file ======
async function handleExportEventExcelClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { pitFields, matchFields, pitDocs, matchDocs } = await gatherEventExportData(eventCode, teamId);

    const filename = sanitizeFilename(`${selectedEvent?.name || eventCode} - All Teams Scouting.xlsx`);
    await downloadScoutingWorkbook(filename, pitFields, pitDocs, matchFields, matchDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0 && matchDocs.length === 0
      ? 'No scouting data found for this event yet — downloaded an empty workbook.'
      : 'Excel file downloaded!');
  } catch (err) {
    hideLoading();
    console.error('Event Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export every team's PIT-ONLY scouting data for the selected event —
// used by the Pit Scouting tab's "Export All Pit Data" button. ======
async function handleExportEventPitOnlyClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { pitFields, pitDocs } = await gatherEventPitOnlyExportData(eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const title = `${selectedEvent?.name || eventCode} — All Teams Pit Data`;
    const url = await withStep('Creating/writing Google Sheet', () =>
      exportPitOnlyToNewSpreadsheet(title, pitFields, pitDocs, opts));

    hideLoading();
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0
      ? 'No pit scouting data found for this event yet — created an empty sheet.'
      : 'Export complete! Opening sheet...');
    window.open(url, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Event pit-only sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download every team's PIT-ONLY scouting data for the event as one
// .xlsx file — Excel counterpart to handleExportEventPitOnlyClick() above. ======
async function handleExportEventPitOnlyExcelClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { pitFields, pitDocs } = await gatherEventPitOnlyExportData(eventCode, teamId);

    const filename = sanitizeFilename(`${selectedEvent?.name || eventCode} - All Teams Pit Data.xlsx`);
    downloadPitOnlyWorkbook(filename, pitFields, pitDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', pitDocs.length === 0
      ? 'No pit scouting data found for this event yet — downloaded an empty workbook.'
      : 'Excel file downloaded!');
  } catch (err) {
    hideLoading();
    console.error('Event pit-only Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export every team's MATCH-ONLY scouting data for the selected event —
// used by the Match Scouting tab's "Export All Match Data" button. ======
async function handleExportEventMatchOnlyClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleAccessToken();

    showLoading('Gathering scouting data...');
    const { matchFields, matchDocs } = await gatherEventMatchOnlyExportData(eventCode, teamId);

    showLoading('Creating Google Sheet...');
    const title = `${selectedEvent?.name || eventCode} — All Teams Match Data`;
    const url = await withStep('Creating/writing Google Sheet', () =>
      exportMatchOnlyToNewSpreadsheet(title, matchFields, matchDocs, opts));

    hideLoading();
    setStatusMessage(statusPrefix, 'success', matchDocs.length === 0
      ? 'No match scouting data found for this event yet — created an empty sheet.'
      : 'Export complete! Opening sheet...');
    window.open(url, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Event match-only sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Download every team's MATCH-ONLY scouting data for the event as one
// .xlsx file — Excel counterpart to handleExportEventMatchOnlyClick() above. ======
async function handleExportEventMatchOnlyExcelClick(statusPrefix, opts = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  showLoading('Gathering scouting data...');
  try {
    const { matchFields, matchDocs } = await gatherEventMatchOnlyExportData(eventCode, teamId);

    const filename = sanitizeFilename(`${selectedEvent?.name || eventCode} - All Teams Match Data.xlsx`);
    await downloadMatchOnlyWorkbook(filename, matchFields, matchDocs, opts);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', matchDocs.length === 0
      ? 'No match scouting data found for this event yet — downloaded an empty workbook.'
      : 'Excel file downloaded!');
  } catch (err) {
    hideLoading();
    console.error('Event match-only Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export a team's ENTIRE scouting history (every event, not just the
// selected one) as a single ZIP of small per-event .xlsx workbooks. Used only
// when leaving/deleting a team as its LAST remaining member, right before
// that data is permanently deleted — see openWholeTeamExportChoice() below
// for how teamId/teamName get bound in from the leave/delete-account flows. ======
async function handleExportWholeTeamExcelClick(teamId, teamName, statusPrefix, { includeScrimmages = false, includeDeleted = false } = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (typeof JSZip === 'undefined') {
    setStatusMessage(statusPrefix, 'error', 'Zip export library failed to load. Check your connection and try again.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please try again.');
    return;
  }

  showLoading('Gathering all scouting data...');
  try {
    const { pitFields, matchFields, eventCodes, byEvent, eventLabels } = await gatherFullTeamExportData(teamId, { includeScrimmages });

    if (eventCodes.length === 0) {
      hideLoading();
      setStatusMessage(statusPrefix, 'success', wholeTeamEmptyMessage(includeScrimmages));
      return;
    }

    showLoading('Building workbook files...');
    const zip = new JSZip();
    for (const eventCode of eventCodes) {
      const { pitDocs, matchDocs } = byEvent[eventCode];
      const bytes = await buildWorkbookBytes(pitFields, pitDocs, matchFields, matchDocs, { includeDeleted });
      zip.file(`${sanitizeFilename(eventLabels[eventCode])}.xlsx`, bytes);
    }

    showLoading('Creating ZIP file...');
    const blob = await zip.generateAsync({ type: 'blob' });

    const filename = sanitizeFilename(`${teamName || 'Team'} - Full Scouting History.zip`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    hideLoading();
    setStatusMessage(statusPrefix, 'success', `Downloaded! ${eventCodes.length} event(s) exported.`);
  } catch (err) {
    hideLoading();
    console.error('Whole-team Excel export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Export a team's ENTIRE scouting history to Google Drive, organized
// as: team folder -> one subfolder per event-with-data -> one 2-tab
// spreadsheet per subfolder. Uses getGoogleWholeTeamAccessToken (spreadsheets
// + drive.file) since folder creation/moving needs Drive API access none of
// this file's other exports request. Used only by the leave/delete-as-last-
// member flow, right before the team's data is gone for good. ======
async function handleExportWholeTeamSheetsClick(teamId, teamName, statusPrefix, { includeScrimmages = false, includeDeleted = false } = {}) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please try again.');
    return;
  }

  showLoading('Waiting for Google authorization...');
  try {
    await getGoogleWholeTeamAccessToken();

    showLoading('Gathering all scouting data...');
    const { pitFields, matchFields, eventCodes, byEvent, eventLabels } = await gatherFullTeamExportData(teamId, { includeScrimmages });

    if (eventCodes.length === 0) {
      hideLoading();
      setStatusMessage(statusPrefix, 'success', wholeTeamEmptyMessage(includeScrimmages));
      return;
    }

    const folderLabel = teamName || 'Team';

    showLoading('Creating team folder in Google Drive...');
    const rootFolder = await withStep('Creating Drive folder', () =>
      createDriveFolder(`${folderLabel} — Full Scouting Export`));

    for (const eventCode of eventCodes) {
      const label = eventLabels[eventCode];
      showLoading(`Exporting ${label}...`);
      const { pitDocs, matchDocs } = byEvent[eventCode];

      const eventFolder = await withStep(`Creating folder for ${label}`, () =>
        createDriveFolder(label, rootFolder.id));

      const created = await withStep(`Creating spreadsheet for ${label}`, () =>
        exportToNewSpreadsheet(`${folderLabel} — ${label}`, pitFields, pitDocs, matchFields, matchDocs, getGoogleWholeTeamAccessToken, { includeDeleted }));

      await withStep(`Moving spreadsheet for ${label} into its folder`, () =>
        moveFileToFolder(created.spreadsheetId, eventFolder.id));
    }

    hideLoading();
    setStatusMessage(statusPrefix, 'success', `Export complete! ${eventCodes.length} event(s) exported. Opening folder...`);
    window.open(rootFolder.webViewLink, '_blank');
  } catch (err) {
    hideLoading();
    console.error('Whole-team Sheets export failed:', err);
    setStatusMessage(statusPrefix, 'error', err.message || 'Export failed. Please try again.');
  }
}

// ====== Open the shared export-choice modal (Excel vs Sheets) for the
// whole-team export, binding teamId/teamName in via closures — called from
// the leave-team confirmation modal (members.js) and the delete-account
// modal's sole-owner-team buttons (delete-account.js). statusPrefix must be
// unique per caller (elements `${statusPrefix}-error`/`-success` must exist
// in the DOM) since delete-account can show buttons for multiple teams at once. ======
async function openWholeTeamExportChoice(teamId, teamName, statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please try again.');
    return;
  }

  // The precheck is the FILTERED result (scrimmages off, the modal's default),
  // so scrimmage-only data doesn't count as "data" by itself. If the only data is
  // scrimmage entries the modal still opens — its "Include scrimmages" box is the
  // way to export them — and an export with the box off says so.
  let scrimmageEntryCount = 0;
  let counted = false;
  const hasData = await precheckExportData(
    statusPrefix,
    async () => {
      const r = await gatherFullTeamExportData(teamId, { includeScrimmages: false });
      scrimmageEntryCount = r.scrimmageEntryCount;
      counted = true;
      return r;
    },
    (r) => r.eventCodes.length === 0 && r.scrimmageEntryCount === 0,
    'No scouting data found for this team — nothing to export.'
  );
  // The offer's own "N scrimmage entries not included" line (`${statusPrefix}-scrimmage-note`, next to the
  // button that opened this) always matches what the export just read.
  const offerNote = document.getElementById(`${statusPrefix}-scrimmage-note`);
  if (offerNote && counted) offerNote.textContent = scrimmageEntryCount > 0 ? scrimmageEntriesNotIncludedText(scrimmageEntryCount) : '';
  if (!hasData) return;

  // "Include deleted fields" is offered only when an INCLUDED entry has such a
  // value — and what is included depends on the scrimmage box — so work out the
  // answer for both settings now (the scrimmage entries are only read when
  // there are any).
  const deletedWithoutScrimmages = exportHasDeletedFieldValues(hasData);
  let deletedWithScrimmages = deletedWithoutScrimmages;
  if (scrimmageEntryCount > 0) {
    showLoading('Checking for scouting data...');
    try {
      deletedWithScrimmages = exportHasDeletedFieldValues(await gatherFullTeamExportData(teamId, { includeScrimmages: true }));
    } catch (err) {
      console.warn('Could not check scrimmage entries for deleted fields:', err);
    } finally {
      hideLoading();
    }
  }

  openExportChoiceModal({
    title: 'Export Whole Team Data',
    statusPrefix,
    deletedFieldsOption: { base: deletedWithoutScrimmages, withScrimmages: deletedWithScrimmages },
    includeScrimmagesOption: { count: scrimmageEntryCount },
    excelHandler: (prefix, opts) => handleExportWholeTeamExcelClick(teamId, teamName, prefix, opts),
    sheetsHandler: (prefix, opts) => handleExportWholeTeamSheetsClick(teamId, teamName, prefix, opts)
  });
}

// Whole-team export with nothing to write: with scrimmages off, scrimmage-only data
// is "nothing" too — and the message says where it went.
function wholeTeamEmptyMessage(includeScrimmages) {
  return includeScrimmages
    ? 'No scouting data found for this team — nothing to export.'
    : 'No scouting data found outside scrimmages — tick "Include scrimmages" to export those.';
}

// ====== Open the shared export-choice modal for a single team's pit + match
// export (Team Detail's "Export Pit + Match Data" button) — prechecks for
// data first via precheckExportData(). ======
async function openTeamExportChoice(statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentSelectedTeamNumber;
  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherTeamExportData(teamNumber, eventCode, teamId),
    (r) => r.pitDocs.length === 0 && r.matchDocs.length === 0,
    'No scouting data found for this team yet.'
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: 'Export Pit + Match Data',
    statusPrefix,
    deletedFieldsOption: exportHasDeletedFieldValues(hasData),
    sheetsHandler: handleExportTeamClick,
    excelHandler: handleExportTeamExcelClick
  });
}

// ====== Open the shared export-choice modal for "View Matches Scouted"'s
// match-only export — prechecks for data first via precheckExportData(). ======
async function openTeamMatchOnlyExportChoice(statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const teamNumber = currentMatchScoutedTeamNumber;
  const eventCode = currentMatchScoutedEventCode;
  const teamId = currentTeamData?.id;

  if (!teamNumber || !eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select a team and event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherTeamMatchExportData(teamNumber, eventCode, teamId),
    (r) => r.matchDocs.length === 0,
    'No match scouting data found for this team yet.'
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: 'Export Match Data',
    statusPrefix,
    deletedFieldsOption: exportHasDeletedFieldValues(hasData),
    sheetsHandler: handleExportTeamMatchOnlyClick,
    excelHandler: handleExportTeamMatchOnlyExcelClick
  });
}

// ====== Open the shared export-choice modal for the event-wide pit + match
// export (Scouting tab's "Export Pit + Match Data (All Teams)" button) —
// prechecks for data first via precheckExportData(). ======
async function openEventExportChoice(statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherEventExportData(eventCode, teamId),
    (r) => r.pitDocs.length === 0 && r.matchDocs.length === 0,
    'No scouting data found for this event yet.'
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: 'Export Pit + Match Data',
    statusPrefix,
    deletedFieldsOption: exportHasDeletedFieldValues(hasData),
    sheetsHandler: handleExportEventClick,
    excelHandler: handleExportEventExcelClick
  });
}

// ====== Open the shared export-choice modal for the Pit Scouting tab's
// "Export All Pit Data" button (event-wide, pit-only) — prechecks for data
// first via precheckExportData(). ======
async function openEventPitExportChoice(statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherEventPitOnlyExportData(eventCode, teamId),
    (r) => r.pitDocs.length === 0,
    'No pit scouting data found for this event yet.'
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: 'Export Pit Data',
    statusPrefix,
    deletedFieldsOption: exportHasDeletedFieldValues(hasData),
    sheetsHandler: handleExportEventPitOnlyClick,
    excelHandler: handleExportEventPitOnlyExcelClick
  });
}

// ====== Open the shared export-choice modal for the Match Scouting tab's
// "Export All Match Data" button (event-wide, match-only) — prechecks for
// data first via precheckExportData(). ======
async function openEventMatchOnlyExportChoice(statusPrefix) {
  setStatusMessage(statusPrefix, 'error', '');
  setStatusMessage(statusPrefix, 'success', '');

  const eventCode = selectedEvent?.code;
  const teamId = currentTeamData?.id;

  if (!eventCode) {
    setStatusMessage(statusPrefix, 'error', 'Select an event first.');
    return;
  }
  if (!teamId) {
    setStatusMessage(statusPrefix, 'error', 'Team data not loaded. Please rejoin your team.');
    return;
  }

  const hasData = await precheckExportData(
    statusPrefix,
    () => gatherEventMatchOnlyExportData(eventCode, teamId),
    (r) => r.matchDocs.length === 0,
    'No match scouting data found for this event yet.'
  );
  if (!hasData) return;

  openExportChoiceModal({
    title: 'Export Match Data',
    statusPrefix,
    deletedFieldsOption: exportHasDeletedFieldValues(hasData),
    sheetsHandler: handleExportEventMatchOnlyClick,
    excelHandler: handleExportEventMatchOnlyExcelClick
  });
}

// ====== Export Choice Modal (Excel download vs Google Sheets) ======
let exportChoiceContext = null;

function openExportChoiceModal(context) {
  exportChoiceContext = context;
  const modal = document.getElementById('export-choice-modal');
  if (modal) modal.classList.remove('hidden');

  // Defaults to the original (only) export this modal used to support —
  // callers that need a different label (e.g. the match-only export) pass
  // their own context.title.
  const titleEl = document.getElementById('export-choice-title');
  if (titleEl) titleEl.textContent = context?.title || 'Export Pit + Match Data';

  // Print/PDF is opt-in per caller (currently only the Pit vs Match
  // comparison export, js/pit-vs-match.js) — every other export entry point
  // doesn't pass a printHandler, so this stays hidden for them, unchanged.
  const printBtn = document.getElementById('btn-export-choice-print');
  if (printBtn) printBtn.classList.toggle('hidden', typeof context?.printHandler !== 'function');

  // "Include scrimmages" is whole-team only (context.includeScrimmagesOption) and
  // starts UNCHECKED every time; the line under it says how many entries are
  // out while it is off.
  const optionEl = document.getElementById('export-choice-scrimmage-option');
  const checkbox = document.getElementById('chk-export-include-scrimmages');
  if (checkbox) checkbox.checked = false;
  if (optionEl) optionEl.classList.toggle('hidden', !context?.includeScrimmagesOption);
  updateExportChoiceScrimmageNote();

  // "Include deleted fields" starts UNCHECKED every time and is offered only when
  // an entry in this export has a value in a deleted field.
  const deletedBox = document.getElementById('chk-export-include-deleted');
  if (deletedBox) deletedBox.checked = false;
  updateExportChoiceDeletedOption();
}

// Whether "Include deleted fields" is on offer right now. A whole-team export
// has one answer with the scrimmage box off and one with it on.
function exportChoiceDeletedOptionOffered() {
  const opt = exportChoiceContext && exportChoiceContext.deletedFieldsOption;
  if (opt && typeof opt === 'object') {
    const scrimBox = document.getElementById('chk-export-include-scrimmages');
    return !!(scrimBox && scrimBox.checked ? opt.withScrimmages : opt.base);
  }
  return !!opt;
}

function updateExportChoiceDeletedOption() {
  const wrap = document.getElementById('export-choice-deleted-option');
  const box = document.getElementById('chk-export-include-deleted');
  const offered = exportChoiceDeletedOptionOffered();
  if (wrap) wrap.classList.toggle('hidden', !offered);
  if (box && !offered) box.checked = false;
}

function updateExportChoiceScrimmageNote() {
  const note = document.getElementById('export-choice-scrimmage-note');
  const checkbox = document.getElementById('chk-export-include-scrimmages');
  if (!note) return;
  const opt = exportChoiceContext && exportChoiceContext.includeScrimmagesOption;
  if (!opt) { note.textContent = ''; return; }
  const n = opt.count || 0;
  if (n === 0) note.textContent = 'This team has no scrimmage entries.';
  else if (checkbox && checkbox.checked) note.textContent = `Including ${n} scrimmage ${n === 1 ? 'entry' : 'entries'}, one file per scrimmage.`;
  else note.textContent = scrimmageEntriesNotIncludedText(n);
}

// What the whole-team handlers receive as their second argument.
function readExportChoiceOptions() {
  const checkbox = document.getElementById('chk-export-include-scrimmages');
  const deletedBox = document.getElementById('chk-export-include-deleted');
  return {
    includeScrimmages: !!(exportChoiceContext && exportChoiceContext.includeScrimmagesOption && checkbox && checkbox.checked),
    includeDeleted: !!(exportChoiceDeletedOptionOffered() && deletedBox && deletedBox.checked)
  };
}

// `opts.chose` is set by the Excel/Sheets/Print buttons (the user picked an
// export). Closing any other way — the X or a click on the overlay — is a
// dismissal, and runs the caller's optional context.onDismiss (the scrimmage
// season-change "Export First" uses it to return to its confirm).
function closeExportChoiceModal(opts) {
  const ctx = exportChoiceContext;
  exportChoiceContext = null;
  const modal = document.getElementById('export-choice-modal');
  if (modal) modal.classList.add('hidden');
  if (ctx && !(opts && opts.chose) && typeof ctx.onDismiss === 'function') ctx.onDismiss();
}

// ====== Wire up buttons ======
document.addEventListener('DOMContentLoaded', () => {
  const btnMatch = document.getElementById('td-export-team-match');
  if (btnMatch) {
    btnMatch.addEventListener('click', () => openTeamExportChoice('td-export-match'));
  }

  // "View Matches Scouted" modal's export button — match entries only, no
  // pit-scouting sheet/tab, for whichever team that modal currently shows.
  const btnMsmMatch = document.getElementById('msm-export-team-match');
  if (btnMsmMatch) {
    btnMsmMatch.addEventListener('click', () => openTeamMatchOnlyExportChoice('msm-export-match'));
  }

  const btnEvent = document.getElementById('btn-export-event-sheets');
  if (btnEvent) {
    btnEvent.addEventListener('click', () => openEventExportChoice('event-export'));
  }

  // Pit Scouting tab's "Export All Pit Data" button — event-wide, pit-only.
  const btnEventPit = document.getElementById('btn-export-event-pit');
  if (btnEventPit) {
    btnEventPit.addEventListener('click', () => openEventPitExportChoice('event-export-pit'));
  }

  // Match Scouting tab's "Export All Match Data" button — event-wide, match-only.
  const btnEventMatch = document.getElementById('btn-export-event-match');
  if (btnEventMatch) {
    btnEventMatch.addEventListener('click', () => openEventMatchOnlyExportChoice('event-export-match'));
  }

  // My Team tab's standalone "Export Team Data" button — reuses the exact
  // same whole-team-history gather/export flow as the Leave Team/Delete
  // Account "Export Whole Team Data" buttons (openWholeTeamExportChoice(),
  // which already prechecks for data), just without any leave/delete
  // confirmation wrapped around it — visible any time, not gated on being
  // the team's last member.
  const btnMyTeamExport = document.getElementById('btn-myteam-export');
  if (btnMyTeamExport) {
    btnMyTeamExport.addEventListener('click', () => {
      if (typeof openWholeTeamExportChoice === 'function') {
        openWholeTeamExportChoice(currentTeamId, currentTeamData?.name, 'myteam-export');
      }
    });
  }

  const closeBtn = document.getElementById('btn-export-choice-close');
  if (closeBtn) closeBtn.addEventListener('click', closeExportChoiceModal);

  const overlay = document.getElementById('export-choice-modal-overlay');
  if (overlay) overlay.addEventListener('click', closeExportChoiceModal);

  const includeScrimmagesBox = document.getElementById('chk-export-include-scrimmages');
  if (includeScrimmagesBox) {
    includeScrimmagesBox.addEventListener('change', updateExportChoiceScrimmageNote);
    includeScrimmagesBox.addEventListener('change', updateExportChoiceDeletedOption);
  }

  const excelBtn = document.getElementById('btn-export-choice-excel');
  if (excelBtn) {
    excelBtn.addEventListener('click', () => {
      const ctx = exportChoiceContext;
      const opts = readExportChoiceOptions();
      closeExportChoiceModal({ chose: true });
      if (ctx) ctx.excelHandler(ctx.statusPrefix, opts);
    });
  }

  const sheetsBtn = document.getElementById('btn-export-choice-sheets');
  if (sheetsBtn) {
    sheetsBtn.addEventListener('click', () => {
      const ctx = exportChoiceContext;
      const opts = readExportChoiceOptions();
      closeExportChoiceModal({ chose: true });
      if (ctx) ctx.sheetsHandler(ctx.statusPrefix, opts);
    });
  }

  const printBtn = document.getElementById('btn-export-choice-print');
  if (printBtn) {
    printBtn.addEventListener('click', () => {
      const ctx = exportChoiceContext;
      closeExportChoiceModal({ chose: true });
      if (ctx && typeof ctx.printHandler === 'function') ctx.printHandler();
    });
  }
});
