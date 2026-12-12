// ====== Auto-clearing inline messages (standing rule: an error line ALWAYS disappears after a while) ======
// ONE place decides how long an inline error / validation line stays and when it goes early:
//   - INLINE_MESSAGE_TIMEOUT_MS after it was SHOWN it is cleared (a new message restarts the clock, and a timer
//     only ever clears the exact text it was started for, so an old timer can never wipe a newer message);
//   - it is cleared AT ONCE when the cause is fixed: the person edits something in the same popup / screen
//     (typing, choosing, a button that changes the form), or the code empties it (a popup closed / reopened,
//     a new attempt starting, e.g. the group editor getting its second sub-field);
//   - setInlineMessage() / clearInlineMessage() are the explicit calls; showError() (auth.js), setStatusMessage()
//     (sheets-export.js) and the group / field editors use them.
// Every OTHER error line - however its text is written (`el.textContent = ...` is used all over the app) - is
// covered by a watcher: any element with class "error-message" or an id ending in "-error" gets the same timer the
// moment it shows text. Opt out with data-persistent-message (state that stays true, e.g. "you are the captain of
// a team with other members"). showConfirmModal() / showNoticeModal() dialogs are not inline lines and are never
// touched: the person dismisses those.

const INLINE_MESSAGE_TIMEOUT_MS = 6000;

const inlineMessageState = new WeakMap(); // element -> { timer, text }

function inlineMessageEl(target) {
  return typeof target === 'string' ? document.getElementById(target) : target;
}

function isAutoClearMessageEl(el) {
  return !!el && el.nodeType === 1
    && !el.hasAttribute('data-persistent-message')
    && (el.classList.contains('error-message') || /-error$/.test(el.id || ''));
}

function stopInlineMessageTimer(el) {
  const state = inlineMessageState.get(el);
  if (state && state.timer) clearTimeout(state.timer);
  inlineMessageState.delete(el);
}

// (Re)starts the clock for whatever text the element shows NOW. Empty text just stops it.
function armInlineMessage(el, timeoutMs) {
  if (!el) return;
  const text = el.textContent;
  const state = inlineMessageState.get(el);
  if (!text) { stopInlineMessageTimer(el); return; }
  if (state && state.text === text && state.timer) return; // already counting for this very text
  stopInlineMessageTimer(el);
  const timer = setTimeout(() => {
    const current = inlineMessageState.get(el);
    if (!current || current.timer !== timer) return;
    inlineMessageState.delete(el);
    // Only the text this timer was started for is removed; anything newer has its own timer.
    if (el.textContent === text) el.textContent = '';
  }, timeoutMs || INLINE_MESSAGE_TIMEOUT_MS);
  inlineMessageState.set(el, { timer, text });
}

// Shows (or, with an empty message, clears) a message on an element / element id.
function setInlineMessage(target, message, opts) {
  const el = inlineMessageEl(target);
  if (!el) return;
  stopInlineMessageTimer(el);
  el.textContent = message || '';
  armInlineMessage(el, opts && opts.timeoutMs);
}

// Clears at once and stops the clock.
function clearInlineMessage(target) {
  const el = inlineMessageEl(target);
  if (!el) return;
  stopInlineMessageTimer(el);
  el.textContent = '';
}

// Clears every auto-clearing line inside a container (a popup that was closed or reopened, a form that was edited).
function clearInlineMessagesWithin(container) {
  if (!container) return;
  const lines = [];
  if (isAutoClearMessageEl(container)) lines.push(container);
  container.querySelectorAll('.error-message, [id$="-error"]').forEach((el) => { if (isAutoClearMessageEl(el)) lines.push(el); });
  lines.forEach((el) => { if (el.textContent) clearInlineMessage(el); });
}

// ====== The watcher: any error line that gets text starts its clock ======
function startInlineMessageWatcher() {
  if (typeof MutationObserver === 'undefined' || !document.body) return;
  const arm = (el) => { if (isAutoClearMessageEl(el)) armInlineMessage(el); };
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((m) => {
      if (m.type === 'childList') {
        arm(m.target);
        m.addedNodes.forEach((node) => {
          if (node.nodeType !== 1) return;
          arm(node);
          node.querySelectorAll('.error-message, [id$="-error"]').forEach(arm);
        });
      } else if (m.type === 'characterData') {
        arm(m.target.parentElement);
      } else if (m.type === 'attributes') {
        arm(m.target);
      }
    });
  });
  observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  // Lines that already have text when the page starts.
  document.querySelectorAll('.error-message, [id$="-error"]').forEach(arm);
}

// ====== Editing fixes the cause: a change inside a popup (or the narrow sign-in / team screens) clears its error lines ======
// Capture phase: the counter / button-group widgets dispatch non-bubbling events.
function clearInlineMessagesOnEdit(event) {
  const target = event.target;
  if (!target || !target.closest) return;
  const scope = target.closest('.modal-card, section.screen--narrow');
  if (scope) clearInlineMessagesWithin(scope);
}

document.addEventListener('DOMContentLoaded', () => {
  startInlineMessageWatcher();
  document.addEventListener('input', clearInlineMessagesOnEdit, true);
  document.addEventListener('change', clearInlineMessagesOnEdit, true);
});
