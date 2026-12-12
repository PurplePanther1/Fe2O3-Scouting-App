// The +/- counter tap sound (js/dynamic-form.js): the first press must play at once, so the audio engine is created and
// unlocked on the FIRST real gesture anywhere in the app (not inside the +/- press), and it never makes a sound on its own.
//   before     the tone's audio context used to be created + resumed inside the first press (100+ ms of work in the
//              press, and on iOS Safari a context that starts suspended only plays once resume() finishes -> the first
//              tone was silent or late)
//   now        no gesture = no audio context at all; the first pointerdown / key / click / touch anywhere creates it and
//              resumes it, playing ONE SILENT sample (the iOS unlock); the listeners go away once it runs; the +/- press
//              then only starts the tone (state 'running', same context)
//   iOS rules  simulated: a new context starts suspended and only a click / touchend may resume it (a keydown / pointerdown /
//              touchstart cannot) -> the unlock keeps listening until a gesture that counts; a context that stops later
//              (tab hidden, phone locked, "interrupted") is unlocked again by the next gesture; when the first gesture IS
//              the +/- press the tone follows as soon as the context runs; a context that never runs stays silent
//   silence    nothing audible happens without a press: no oscillator is created by the unlock, and the unlock's buffer is
//              all zeros
// What a headless browser cannot tell: whether sound really comes out of a speaker, the latency of real audio hardware
// (a Bluetooth speaker wakes slowly), and Safari's real autoplay behaviour or the phone's silent switch - the iOS rules
// above are a simulation of the documented policy. Check by ear on a phone: open a form, press + straight away.

const assert = require('node:assert/strict');
const { gotoApp } = require('../lib/app');

// Installed before the app's scripts: wraps AudioContext to log what the app does with it. mode 'ios' simulates the iOS
// policy (starts suspended; only click / touchend may resume; resume can also be blocked for good with __audio.blockAll).
const INSTRUMENT = (mode) => {
  const Real = window.AudioContext;
  const audio = window.__audio = { events: [], ctxs: [], oscillators: 0, bufferSources: [], allowResume: false, blockAll: false };
  const log = (e, extra) => audio.events.push({ t: performance.now(), e, ...extra });
  ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'click', 'keydown'].forEach((name) => {
    window.addEventListener(name, () => { log('gesture', { name }); audio.allowResume = name === 'click' || name === 'touchend'; }, true);
    window.addEventListener(name, () => { audio.allowResume = false; }, false);
  });
  function Instrumented(...args) {
    const ctx = new Real(...args);
    audio.ctxs.push(ctx);
    if (mode === 'ios') ctx.suspend();
    log('ctor', { state: ctx.state });
    const realOsc = ctx.createOscillator.bind(ctx);
    ctx.createOscillator = () => {
      const osc = realOsc();
      audio.oscillators++;
      const realStart = osc.start.bind(osc);
      osc.start = (...a) => { log('tone', { state: ctx.state }); return realStart(...a); };
      return osc;
    };
    const realBuffer = ctx.createBufferSource.bind(ctx);
    ctx.createBufferSource = () => {
      const src = realBuffer();
      const realStart = src.start.bind(src);
      src.start = (...a) => {
        const data = src.buffer ? Array.from(src.buffer.getChannelData(0)) : [];
        audio.bufferSources.push({ silent: data.every((v) => v === 0), samples: data.length });
        log('silent-buffer', { state: ctx.state });
        return realStart(...a);
      };
      return src;
    };
    const realResume = ctx.resume.bind(ctx);
    ctx.resume = () => {
      const allowed = mode !== 'ios' || (audio.allowResume && !audio.blockAll);
      log('resume', { state: ctx.state, allowed });
      return allowed ? realResume() : Promise.resolve();
    };
    return ctx;
  }
  Instrumented.prototype = Real.prototype;
  window.AudioContext = Instrumented;
};

const addCounter = (page) => page.evaluate(() => {
  const box = document.createElement('div');
  box.id = 'probe-box';
  box.style.cssText = 'position:fixed;top:60px;left:60px;z-index:99999;background:white;padding:20px';
  box.appendChild(renderCounter({ id: 'c', label: 'C', type: 'counter', min: 0, max: 20, step: 1, assumedValue: 0 }, null));
  document.body.appendChild(box);
});
const audio = (page) => page.evaluate(() => ({
  ctxs: window.__audio.ctxs.length,
  states: window.__audio.ctxs.map((c) => c.state),
  oscillators: window.__audio.oscillators,
  buffers: window.__audio.bufferSources,
  events: window.__audio.events.map((e) => ({ ...e }))
}));
const count = (state, name) => state.events.filter((e) => e.e === name).length;
const settle = (page) => page.waitForTimeout(500);

module.exports = {
  name: 'counter +/- sound: the audio engine is unlocked on the first gesture anywhere (not inside the first press), silent unlock, iOS-style rules, no sound on its own',
  async run(ctx) {
    // ---------- desktop-style browser (a context created in a gesture runs at once) ----------
    const page = await ctx.newPage('sound-desktop');
    await page.addInitScript(INSTRUMENT, 'desktop');
    await gotoApp(page);
    await addCounter(page);
    await page.waitForTimeout(1200);
    let s = await audio(page);
    assert.equal(s.ctxs, 0, 'no gesture yet: no audio context exists, nothing can sound');
    assert.equal(s.oscillators, 0);

    // the first gesture is a tap on the page, NOT on a counter button
    await page.mouse.click(600, 300);
    await settle(page);
    s = await audio(page);
    assert.equal(s.ctxs, 1, 'the first gesture anywhere creates the audio context');
    assert.equal(s.states[0], 'running', 'and it is running');
    assert.equal(s.oscillators, 0, 'unlocking makes no tone');
    assert.deepEqual(s.buffers, [{ silent: true, samples: 1 }], 'the unlock plays one SILENT sample (all zeros)');
    const ctorAt = s.events.find((e) => e.e === 'ctor').t;
    const buffersBefore = s.buffers.length;

    // further gestures do nothing more: the unlock has finished and its listeners are gone
    await page.mouse.click(620, 320);
    await page.keyboard.press('a');
    await settle(page);
    s = await audio(page);
    assert.equal(s.buffers.length, buffersBefore, 'once running, later gestures do not unlock again');
    assert.equal(s.ctxs, 1, 'still the one context');
    assert.equal(s.oscillators, 0, 'still no tone: nothing but a +/- press makes one');

    // the first + press: only the tone, on the context that already runs
    await page.click('#probe-box .counter-btn-plus');
    await settle(page);
    s = await audio(page);
    assert.equal(s.oscillators, 1, 'one press = one tone');
    assert.equal(s.ctxs, 1, 'the press did not create a context (it was ready before)');
    const tone = s.events.find((e) => e.e === 'tone');
    assert.equal(tone.state, 'running', 'the tone starts on a running context');
    const pressAt = s.events.filter((e) => e.e === 'gesture' && e.name === 'pointerdown').at(-1).t;
    assert.ok(ctorAt < pressAt, 'the context was created before the press');
    await page.click('#probe-box .counter-btn-minus');
    await settle(page);
    s = await audio(page);
    assert.equal(s.oscillators, 2, 'a - press makes a tone too');
    assert.equal(await page.textContent('#probe-box .counter-display'), '0', '+ then - counted');

    // a counter at its limit stays silent (nothing changed = no sound)
    await page.evaluate(() => document.querySelector('#probe-box .counter-btn-minus').click()); // disabled at the minimum: nothing happens
    await settle(page);
    s = await audio(page);
    assert.equal(s.oscillators, 2, 'a press that changes nothing (already at the minimum) makes no tone');

    // ---------- the very first gesture IS a key press (not a click) ----------
    const keyPage = await ctx.newPage('sound-key');
    await keyPage.addInitScript(INSTRUMENT, 'desktop');
    await gotoApp(keyPage);
    await keyPage.keyboard.press('Tab');
    await settle(keyPage);
    s = await audio(keyPage);
    assert.equal(s.ctxs, 1, 'a key press is a gesture too');
    assert.equal(s.oscillators, 0);

    // ---------- iOS-style rules ----------
    const ios = await ctx.newPage('sound-ios');
    await ios.addInitScript(INSTRUMENT, 'ios');
    await gotoApp(ios);
    await addCounter(ios);
    await ios.waitForTimeout(800);
    s = await audio(ios);
    assert.equal(s.ctxs, 0, 'no gesture: no context');

    // a key press cannot resume on iOS: the context exists but stays suspended, and the unlock keeps listening
    await ios.keyboard.press('Shift');
    await settle(ios);
    s = await audio(ios);
    assert.equal(s.ctxs, 1);
    assert.equal(s.states[0], 'suspended', 'a key press cannot unlock it on iOS');
    assert.equal(s.oscillators, 0, 'no tone while locked');
    // a click can: it resumes the context (the same one)
    await ios.mouse.click(600, 300);
    await settle(ios);
    s = await audio(ios);
    assert.equal(s.ctxs, 1, 'still one context');
    assert.equal(s.states[0], 'running', 'the click unlocked it');
    assert.equal(s.oscillators, 0, 'unlocking made no tone');
    assert.ok(s.buffers.every((b) => b.silent), 'every unlock buffer is silent');

    // now the first + press plays AT ONCE: the context already runs
    await ios.click('#probe-box .counter-btn-plus');
    await settle(ios);
    s = await audio(ios);
    assert.equal(s.oscillators, 1);
    assert.equal(s.events.find((e) => e.e === 'tone').state, 'running', 'the first tone starts on a running context (no wait for resume())');

    // the browser stops the context later (tab hidden / phone locked / interrupted): the next gesture unlocks it again
    await ios.evaluate(() => window.__audio.ctxs[0].suspend());
    await ios.waitForFunction(() => window.__audio.ctxs[0].state === 'suspended');
    await settle(ios);
    await ios.mouse.click(610, 310);
    await ios.waitForFunction(() => window.__audio.ctxs[0].state === 'running');
    s = await audio(ios);
    assert.equal(s.oscillators, 1, 're-unlocking made no tone either');
    await ios.click('#probe-box .counter-btn-plus');
    await settle(ios);
    s = await audio(ios);
    assert.equal(s.oscillators, 2);
    assert.equal(s.events.filter((e) => e.e === 'tone').at(-1).state, 'running');

    // ---------- the first gesture IS the +/- press (iOS rules): the tone follows once the context runs ----------
    const first = await ctx.newPage('sound-first-press');
    await first.addInitScript(INSTRUMENT, 'ios');
    await gotoApp(first);
    await addCounter(first);
    await first.click('#probe-box .counter-btn-plus');
    await first.waitForFunction(() => window.__audio.oscillators === 1);
    s = await audio(first);
    assert.equal(s.events.find((e) => e.e === 'tone').state, 'running', 'the tone waited for the context instead of being scheduled on a stopped clock');
    assert.equal(s.ctxs, 1);

    // ---------- a context that never runs stays silent (and nothing throws) ----------
    const locked = await ctx.newPage('sound-locked');
    const errors = [];
    locked.on('pageerror', (e) => errors.push(e.message));
    await locked.addInitScript(INSTRUMENT, 'ios');
    await locked.addInitScript(() => { window.__audio.blockAll = true; });
    await gotoApp(locked);
    await addCounter(locked);
    await locked.click('#probe-box .counter-btn-plus');
    await locked.click('#probe-box .counter-btn-plus');
    await locked.waitForTimeout(900);
    s = await audio(locked);
    assert.equal(s.oscillators, 0, 'a context that cannot run makes no tone at all (not a late one either)');
    assert.equal(await locked.textContent('#probe-box .counter-display'), '2', 'the counter itself still counts');
    assert.deepEqual(errors, [], 'no page errors');

    // ---------- the real app: a form's counter, after signing in (the sign-in click is the unlocking gesture) ----------
    // (covered by the checks above on the same renderCounter() the forms use; tests 33/34/38 press real counters in forms)
  }
};
