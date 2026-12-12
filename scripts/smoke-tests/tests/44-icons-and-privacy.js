// App icons + privacy page, as served: the install / home-screen PNGs have the EXACT sizes (512, 192, 180), the favicon is a
// multi-size .ico (16 / 32 / 48 / 256), every page links the favicon + apple-touch icon, the manifest keeps its entries, the
// service worker precaches the new files, and the privacy page's support email is a real mailto link (no TODO left).

const assert = require('node:assert/strict');

const PAGES = ['/index.html', '/scouting/', '/privacy.html', '/404.html'];

module.exports = {
  name: 'icons: exact PNG sizes, multi-size favicon.ico, links on every page, manifest + service worker; privacy page support mailto',
  async run(ctx) {
    const page = await ctx.newPage('static');
    await page.goto('/scouting/');
    const get = async (url) => {
      const res = await page.request.get(url);
      assert.equal(res.status(), 200, `${url} is served`);
      return { body: await res.body(), type: res.headers()['content-type'] || '', text: async () => res.text() };
    };
    const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
    for (const [file, size] of [['icon-512.png', 512], ['icon-192.png', 192], ['apple-touch-icon.png', 180]]) {
      const { body } = await get(`/icons/${file}`);
      assert.equal(body.slice(1, 4).toString(), 'PNG');
      assert.deepEqual(pngSize(body), [size, size], `${file} is exactly ${size}x${size}`);
    }
    // the favicon: an ICO with 16 / 32 / 48 / 256, each entry a PNG of that exact size
    const ico = (await get('/icons/favicon.ico')).body;
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'an ICO header');
    const n = ico.readUInt16LE(4);
    const entries = Array.from({ length: n }, (_, i) => {
      const o = 6 + 16 * i;
      const w = ico[o] || 256;
      const len = ico.readUInt32LE(o + 8);
      const off = ico.readUInt32LE(o + 12);
      return { w, size: pngSize(ico.slice(off, off + len)) };
    });
    assert.deepEqual(entries.map((e) => e.w), [16, 32, 48, 256]);
    entries.forEach((e) => assert.deepEqual(e.size, [e.w, e.w], `ICO entry ${e.w} is really ${e.w}x${e.w}`));
    // the two source SVGs + the legacy svg names, all with the full "Fe2O3" art (an 'e' path before the subscript 2)
    for (const f of ['Fe2O3-Scouting-icon.svg', 'Fe2O3-Scouting-icon-small.svg', 'icon-512.svg', 'icon-192.svg']) {
      const svg = (await get(`/icons/${f}`)).body.toString();
      assert.match(svg, /<svg[^>]*viewBox="0 0 512 512"/);
      assert.ok(svg.includes('#e94560'), `${f} has the artwork`);
    }
    assert.equal((await get('/icons/icon-512.svg')).body.toString(), (await get('/icons/Fe2O3-Scouting-icon.svg')).body.toString(), 'icon-512.svg is the main art');
    assert.equal((await get('/icons/icon-192.svg')).body.toString(), (await get('/icons/Fe2O3-Scouting-icon.svg')).body.toString(), 'icon-192.svg is the main art');
    // every page links the favicon and the apple-touch icon
    for (const url of PAGES) {
      const html = await (await page.request.get(url)).text();
      assert.match(html, /<link rel="icon" href="\/icons\/favicon\.ico"/, `${url} links the favicon`);
      assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/, `${url} links the apple-touch icon`);
    }
    // manifest: same entries and purposes as before
    const manifest = JSON.parse((await get('/manifest.json')).body.toString());
    assert.deepEqual(manifest.icons.map((i) => [i.src, i.sizes, i.type, i.purpose]), [['icons/icon-192.png', '192x192', 'image/png', 'any'], ['icons/icon-512.png', '512x512', 'image/png', 'any']]);
    // service worker precaches the icons it serves + the new files
    const sw = (await get('/scouting/sw.js')).body.toString();
    for (const f of ['/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/icons/favicon.ico', '/js/inline-messages.js']) assert.ok(sw.includes(`'${f}'`), `sw.js precaches ${f}`);
    // privacy page: the support email is a mailto link, no placeholder left
    const privacy = await (await page.request.get('/privacy.html')).text();
    assert.ok(privacy.includes('<a href="mailto:ftcfe2o3@gmail.com">ftcfe2o3@gmail.com</a>'), 'support email link');
    assert.ok(!/TODO|placeholder-todo/.test(privacy), 'no TODO placeholder left');
  }
};
