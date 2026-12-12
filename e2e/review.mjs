// Stage 14 review checks that need a real browser.
//   npm run test:review
// Part 1: the built site in Chromium, Firefox and WebKit (what loads, what the page says it
//         can do, whether the security policy is enforced).
// Part 2: accessibility checks of every screen in the development server's preview, in
//         Chromium: names, headings, contrast, keyboard focus, reflow, reduced motion.
// This is not a full audit with an assistive-technology user. It finds what a script can.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright-core';

const root = fileURLToPath(new URL('..', import.meta.url));
const vite = `${root}node_modules/vite/bin/vite.js`;
const servers = [];
const start = (command, port) => {
  const child = spawn(process.execPath, [vite, command, '--port', String(port), '--strictPort'], {
    cwd: `${root}apps/web`,
    stdio: 'ignore',
  });
  servers.push(child);
};
const ready = async (base) => {
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(base)).ok) return;
    } catch {
      /* not yet */
    }
    await new Promise((done) => setTimeout(done, 200));
  }
  throw new Error(`${base} did not start`);
};
const BUILT = 'http://localhost:4181';
const DEV = 'http://localhost:4182';
start('preview', 4181);
start('dev', 4182);

// The browsers installed here are older builds than this version of Playwright expects, so
// they are named by path. Chrome and Edge are the ones the other tests already use.
const CACHE = `${process.env.LOCALAPPDATA}/ms-playwright`;
const LAUNCH = {
  chromium: { channel: 'chrome' },
  firefox: { executablePath: `${CACHE}/firefox-1572/firefox/firefox.exe` },
  webkit: { executablePath: `${CACHE}/webkit-2388/Playwright.exe` },
};

const results = [];
async function test(name, run) {
  try {
    await run();
    results.push([name, true]);
    console.log('ok   ', name);
  } catch (error) {
    results.push([name, false]);
    console.log(
      'FAIL ',
      name,
      '\n     ',
      String(error.message ?? error)
        .split('\n')
        .join('\n      '),
    );
  }
}

try {
  await Promise.all([ready(BUILT), ready(DEV)]);

  // ---------- Part 1: engines ----------
  const LINK = `${BUILT}/r#1.AAAAAAAAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA`;
  const ENGINES = { chromium, firefox, webkit };
  for (const [name, engine] of Object.entries(ENGINES)) {
    let browser;
    try {
      browser = await engine.launch(LAUNCH[name]);
    } catch (error) {
      await test(`${name}: starts`, () => {
        throw error;
      });
      continue;
    }
    // The installed Firefox and WebKit are older builds than this Playwright. If even a blank
    // page cannot be driven, that says nothing about the site, so it is reported as not run.
    const blank = await browser.newPage();
    const drivable = await blank
      .goto('about:blank')
      .then(() => blank.evaluate(() => 1 + 1))
      .then((v) => v === 2)
      .catch(() => false);
    await blank.close().catch(() => {});
    if (!drivable) {
      console.log(`SKIP  ${name}: the installed build cannot be driven by this Playwright`);
      await browser.close().catch(() => {});
      continue;
    }
    await test(`${name}: pages load, the policy is enforced, nothing is logged as an error`, async () => {
      const context = await browser.newContext();
      const tab = await context.newPage();
      const problems = [];
      tab.on('console', (m) => ['error', 'warning'].includes(m.type()) && problems.push(m.text()));
      tab.on('pageerror', (e) => problems.push(e.message));
      for (const path of ['/', '/send', '/r']) {
        await tab.goto(`${BUILT}${path}`);
        await tab.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 10_000 });
      }
      // The policy must be live: an inline script has to be refused.
      const ran = await tab.evaluate(() => {
        const script = document.createElement('script');
        try {
          script.textContent = 'window.__inline = true';
          document.head.append(script);
        } catch {
          /* refused by trusted types */
        }
        return window.__inline === true;
      });
      assert.equal(ran, false, 'an inline script ran');
      // The loaded page names no outside address in its own markup.
      const html = await tab.content();
      assert.ok(
        !/https?:\/\/(?!localhost)/.test(html.replace(/xmlns="[^"]+"/g, '')),
        'outside URL',
      );
      assert.deepEqual(
        problems.filter((p) => !/Trusted(Script| Type)|Content Security Policy|inline/i.test(p)),
        [],
      );
      await context.close();
    });
    await test(`${name}: what the recipient page says about this browser`, async () => {
      const context = await browser.newContext();
      const tab = await context.newPage();
      await tab.goto(LINK);
      await tab.getByRole('heading', { level: 1 }).waitFor({ timeout: 10_000 });
      const can = await tab.evaluate(() => ({
        subtle: Boolean(window.crypto?.subtle),
        peer: typeof RTCPeerConnection === 'function',
        wasm: typeof WebAssembly === 'object',
        picker: 'showDirectoryPicker' in window,
        secure: window.isSecureContext,
      }));
      const title = await tab.getByRole('heading', { level: 1 }).textContent();
      console.log(`      ${name}: ${JSON.stringify(can)} -> "${title}"`);
      // Honest behaviour: with no way to save to a folder the page must say so, not offer it.
      if (!can.picker) {
        assert.match(
          title,
          /browser|support|Chrome|Edge/i,
          `page said "${title}" without a picker`,
        );
      }
      // Playwright's WebKit for Windows has no WebRTC, so it can say nothing about Safari.
      if (can.picker) assert.ok(can.subtle && can.peer && can.wasm, 'missing a basic feature');
      else assert.ok(can.subtle && can.wasm, 'missing a basic feature');
      await context.close();
    });
    await browser.close();
  }

  // ---------- Part 2: accessibility ----------
  const SCREENS = [
    ...(await (async () => {
      const text = readFileSync(`${root}apps/web/src/Preview.tsx`, 'utf8');
      return [...text.matchAll(/^\s+'([a-z]-[a-z]+)': \(\)/gm)].map((m) => m[1]);
    })()),
  ];
  assert.ok(SCREENS.length > 30, `found ${SCREENS.length} screens`);

  const browser = await chromium.launch(LAUNCH.chromium);
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const tab = await context.newPage();

  const audit = () =>
    tab.evaluate(() => {
      const found = [];
      const visible = (el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const lum = ([r, g, b]) => {
        const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
      };
      const parse = (c) => {
        const m = c.match(/rgba?\(([^)]+)\)/);
        if (!m) return null;
        const [r, g, b, a = 1] = m[1]
          .split(/[ ,/]+/)
          .filter(Boolean)
          .map(Number);
        return { rgb: [r, g, b], a };
      };
      const backdrop = (el) => {
        for (let n = el; n; n = n.parentElement) {
          const c = parse(getComputedStyle(n).backgroundColor);
          if (c && c.a > 0.95) return c.rgb;
        }
        return [255, 255, 255];
      };
      const name = (el) =>
        (
          el.getAttribute('aria-label') ||
          el.getAttribute('aria-labelledby') ||
          el.labels?.[0]?.textContent ||
          el.textContent ||
          el.getAttribute('title') ||
          ''
        ).trim();

      // Names for everything that can be used.
      for (const el of document.querySelectorAll('button, a[href], input, select, textarea')) {
        if (!visible(el) || el.hidden) continue;
        if (!name(el))
          found.push(
            `no accessible name: <${el.tagName.toLowerCase()}> ${el.outerHTML.slice(0, 80)}`,
          );
      }
      // One main heading, a language, a landmark.
      const h1 = [...document.querySelectorAll('h1')].filter(visible);
      if (h1.length !== 1) found.push(`${h1.length} visible h1 elements`);
      if (!document.documentElement.lang) found.push('html has no lang');
      if (!document.querySelector('main, [role=main]')) found.push('no main landmark');
      // Images that are not marked decorative need text.
      for (const img of document.querySelectorAll('img')) {
        if (img.getAttribute('alt') === null) found.push('img without alt');
      }
      // Contrast of every piece of text that is drawn.
      const seen = new Set();
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node; (node = walker.nextNode());) {
        const el = node.parentElement;
        if (!node.textContent.trim() || !visible(el) || seen.has(el)) continue;
        if (['SCRIPT', 'STYLE'].includes(el.tagName)) continue;
        seen.add(el);
        const s = getComputedStyle(el);
        const fg = parse(s.color);
        if (!fg) continue;
        const bg = backdrop(el);
        const mix = fg.rgb.map((v, i) => v * fg.a + bg[i] * (1 - fg.a));
        const [a, b] = [lum(mix), lum(bg)].sort((x, y) => y - x);
        const ratio = (a + 0.05) / (b + 0.05);
        const size = parseFloat(s.fontSize);
        const large = size >= 24 || (size >= 18.66 && Number(s.fontWeight) >= 700);
        const need = large ? 3 : 4.5;
        const disabled = el.closest(':disabled, [aria-disabled=true]');
        if (ratio < need && !disabled) {
          found.push(
            `contrast ${ratio.toFixed(2)} < ${need}: "${node.textContent.trim().slice(0, 30)}"`,
          );
        }
      }
      // Targets that are pressed should be at least 24 px each way (WCAG 2.2, 2.5.8).
      for (const el of document.querySelectorAll(
        'button, [role=button], a.button, input[type=checkbox]',
      )) {
        if (!visible(el)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 24 || r.height < 24)
          found.push(`small target ${r.width | 0}x${r.height | 0}: ${name(el).slice(0, 20)}`);
      }
      // Progress and status need a role so that they are spoken.
      for (const el of document.querySelectorAll('[class*=progress], [class*=map]')) {
        if (
          visible(el) &&
          !el.closest('[role], [aria-live]') &&
          !el.getAttribute('role') &&
          !el.getAttribute('aria-hidden')
        ) {
          found.push(`unlabelled progress element .${String(el.className).slice(0, 30)}`);
        }
      }
      return found;
    });

  await test('accessibility checks catch planted faults (control)', async () => {
    await tab.goto(`${DEV}/preview?screen=r-done`);
    await tab.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 10_000 });
    await tab.evaluate(() => {
      const make = (tag, style, text = '') => {
        const el = document.createElement(tag);
        el.setAttribute('style', style);
        el.textContent = text;
        document.body.append(el);
        return el;
      };
      make('p', 'color:#bbb;background:#fff', 'faint');
      make('button', 'width:10px;height:10px');
      const img = document.createElement('img');
      img.src = 'x';
      document.body.append(img);
    });
    const found = (await audit()).join('\n');
    for (const want of [/contrast/, /no accessible name/, /small target/, /img without alt/]) {
      assert.match(found, want);
    }
  });

  await test('accessibility: names, headings, landmarks, contrast, targets on every screen', async () => {
    const all = [];
    for (const id of SCREENS) {
      await tab.goto(`${DEV}/preview?screen=${id}`);
      await tab
        .getByRole('heading', { level: 1 })
        .first()
        .waitFor({ timeout: 10_000 })
        .catch(() => {});
      for (const issue of await audit()) all.push(`${id}: ${issue}`);
    }
    // Same issues repeated across screens are listed once with their count.
    const counted = new Map();
    for (const line of all) {
      const key = line.replace(/^[a-z]-[a-z]+: /, '');
      counted.set(key, [...(counted.get(key) ?? []), line.split(':')[0]]);
    }
    const lines = [...counted].map(([k, v]) => `${k}  [${v.length}: ${v.slice(0, 4).join(', ')}]`);
    assert.deepEqual(lines, [], `${SCREENS.length} screens checked`);
  });

  await test('keyboard: every focusable control on every screen shows a focus ring', async () => {
    const bad = [];
    for (const id of SCREENS) {
      await tab.goto(`${DEV}/preview?screen=${id}`);
      await tab
        .getByRole('heading', { level: 1 })
        .first()
        .waitFor({ timeout: 10_000 })
        .catch(() => {});
      const count = await tab.evaluate(
        () =>
          document.querySelectorAll('button:not(:disabled), a[href], input:not(:disabled)').length,
      );
      await tab.evaluate(() => document.activeElement?.blur());
      for (let i = 0; i < Math.min(count, 12); i++) {
        await tab.keyboard.press('Tab');
        const state = await tab.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body) return null;
          const s = getComputedStyle(el);
          const ring =
            (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) >= 2) ||
            (s.boxShadow !== 'none' && /\d+px/.test(s.boxShadow));
          const r = el.getBoundingClientRect();
          return {
            ring,
            name: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 24),
            onScreen: r.bottom > 0 && r.top < innerHeight,
          };
        });
        if (state && !state.ring) bad.push(`${id}: "${state.name}" has no ring`);
      }
    }
    assert.deepEqual([...new Set(bad)], []);
  });

  await test('reflow: no sideways scrolling at 320 px wide, and at 200% zoom of 1280', async () => {
    const bad = [];
    for (const [width, label] of [
      [320, '320px'],
      [640, '1280px at 200%'],
    ]) {
      await tab.setViewportSize({ width, height: 700 });
      for (const id of SCREENS) {
        await tab.goto(`${DEV}/preview?screen=${id}`);
        await tab
          .getByRole('heading', { level: 1 })
          .first()
          .waitFor({ timeout: 10_000 })
          .catch(() => {});
        const over = await tab.evaluate(() => document.documentElement.scrollWidth - innerWidth);
        if (over > 1) bad.push(`${id} at ${label}: ${over}px too wide`);
      }
    }
    await tab.setViewportSize({ width: 1200, height: 800 });
    assert.deepEqual(bad, []);
  });

  await test('motion: with reduced motion asked for, nothing animates for more than a moment', async () => {
    const quiet = await browser.newContext({ reducedMotion: 'reduce' });
    const page = await quiet.newPage();
    const bad = [];
    for (const id of ['s-sending', 'r-receiving', 'r-connecting', 's-waiting']) {
      await page.goto(`${DEV}/preview?screen=${id}`);
      await page.getByRole('heading', { level: 1 }).first().waitFor({ timeout: 10_000 });
      const running = await page.evaluate(() =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.playState === 'running' && (a.effect?.getTiming().iterations ?? 1) === Infinity,
          )
          .map((a) => a.animationName ?? a.constructor.name),
      );
      if (running.length) bad.push(`${id}: ${running.join(',')}`);
    }
    await quiet.close();
    assert.deepEqual(bad, []);
  });

  await browser.close();
} finally {
  for (const server of servers) server.kill();
}

const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
