// A measuring probe for "reordering must not flash": installed in the page (page.evaluate) around one reorder, it records
// what a person would SEE happen to a field list -
//   emptied       the list was ever blank / showed "Loading..." (a flash), after it had rows
//   listBatches   DOM change batches inside the list (an in-place move is one or two; a rebuild is also few, so see below)
//   rowsReplaced  how many of the rows that were there before are NOT the same DOM node afterwards (a rebuild replaces
//                 every row; an in-place move keeps them all)
//   overlay       how many times the full-screen "Reordering..." loading overlay was shown
//   renders       calls of renderBuilderFields (the whole-list rebuild) while the probe ran
//   snapshots     formConfig listener snapshots that came back (invalidateFormConfigCache calls)
//   scrollMin/Max/End  the scroll position of the list's scrolling area at every animation frame
//   minHeight     the shortest the list ever was (it collapses when it is blanked)
//   focus         what had focus at the end (a button's title + the row's label)

async function installProbe(page, { listSelector, scrollerSelector }) {
  await page.evaluate(([listSel, scrollSel]) => {
    const list = document.querySelector(listSel);
    const scroller = scrollSel ? document.querySelector(scrollSel) : nearestScrollableAncestor(list);
    const rows = () => [...list.querySelectorAll('.builder-field-item')];
    const probe = window.__reorderProbe = {
      before: rows(), emptied: false, listBatches: 0, overlay: 0, renders: 0, snapshots: 0,
      scrollMin: scroller.scrollTop, scrollMax: scroller.scrollTop, minHeight: list.offsetHeight, frames: 0, stop: false
    };
    probe.scroller = scroller;
    probe.list = list;
    probe.mo = new MutationObserver(() => {
      probe.listBatches++;
      if (!list.querySelector('.builder-field-item') || /Loading/.test(list.textContent)) probe.emptied = true;
    });
    probe.mo.observe(list, { childList: true, subtree: true });
    const overlay = document.getElementById('loading-overlay');
    probe.overlayMo = new MutationObserver(() => { if (!overlay.classList.contains('hidden')) probe.overlay++; });
    probe.overlayMo.observe(overlay, { attributes: true, attributeFilter: ['class'] });
    const tick = () => {
      probe.frames++;
      probe.scrollMin = Math.min(probe.scrollMin, scroller.scrollTop);
      probe.scrollMax = Math.max(probe.scrollMax, scroller.scrollTop);
      probe.minHeight = Math.min(probe.minHeight, list.offsetHeight);
      if (!probe.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    if (typeof renderBuilderFields === 'function' && !window.__probeWrapped) {
      window.__probeWrapped = true;
      const realRender = renderBuilderFields;
      window.renderBuilderFields = (...a) => { if (window.__reorderProbe) window.__reorderProbe.renders++; return realRender(...a); };
      const realInvalidate = invalidateFormConfigCache;
      window.invalidateFormConfigCache = (...a) => { if (window.__reorderProbe) window.__reorderProbe.snapshots++; return realInvalidate(...a); };
    }
  }, [listSelector, scrollerSelector || null]);
}

// Stops the probe and returns its numbers (call after the reorder has settled).
async function readProbe(page) {
  return page.evaluate(() => {
    const p = window.__reorderProbe;
    p.stop = true;
    p.mo.disconnect();
    p.overlayMo.disconnect();
    const now = [...p.list.querySelectorAll('.builder-field-item')];
    const kept = p.before.filter((row) => now.includes(row)).length;
    const active = document.activeElement;
    const activeRow = active && active.closest ? active.closest('.builder-field-item') : null;
    return {
      emptied: p.emptied, listBatches: p.listBatches, overlay: p.overlay, renders: p.renders, snapshots: p.snapshots,
      rowsBefore: p.before.length, rowsKept: kept,
      scrollMin: p.scrollMin, scrollMax: p.scrollMax, scrollEnd: p.scroller.scrollTop, minHeight: p.minHeight,
      focus: active && active.title ? `${active.title} @ ${activeRow ? activeRow.querySelector('.builder-field-label, .builder-sub-label')?.textContent : '?'}` : (active ? active.tagName : null)
    };
  });
}

module.exports = { installProbe, readProbe };
