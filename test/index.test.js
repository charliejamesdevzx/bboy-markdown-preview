import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { MAX_INPUT_LENGTH, renderDocument, renderMarkdown } from '../src/index.js';
import { sanitize } from '../src/render.js';
import { createRenderer } from '../src/renderer.js';

const TAGS =
  'p br hr em strong s code pre blockquote span ul ol li table thead tbody tr th td a img h1 h2 h3 h4 h5 h6'.split(
    ' ',
  );
const ATTRIBUTES = 'href title rel target src alt start class'.split(' ');

/**
 * Accepts only a tiny subset of HTML, so anything unexpected fails whatever a browser would make
 * of it. Every "<" must start a known tag whose attributes are known and double-quoted.
 * @param {string} html
 */
function assertInert(html) {
  const rest = html.replace(
    /<(\/?)([a-z][a-z0-9]*)((?:\s[a-z]+="[^"<>]*")*)\s*\/?>/g,
    (_all, _close, tag, attributes) => {
      assert.ok(TAGS.includes(tag), `tag ${tag} in ${html}`);
      for (const [, name = '', value = ''] of attributes.matchAll(/\s([a-z]+)="([^"]*)"/g)) {
        assert.ok(ATTRIBUTES.includes(name), `attribute ${name} in ${html}`);
        if (name !== 'href' && name !== 'src') continue;
        // Browsers decode entities before they read the scheme.
        const url = new URL(value.replaceAll('&amp;', '&'), 'https://base.test');
        const allowed = name === 'href' ? ['http:', 'https:', 'mailto:'] : ['https:', 'data:'];
        assert.ok(allowed.includes(url.protocol), `scheme ${url.protocol} in ${html}`);
        assert.doesNotMatch(value, /&(?!amp;|quot;|lt;|gt;)/, `odd entity in ${html}`);
        if (name === 'src' && url.protocol === 'https:') assert.equal(url.host, 'base.test');
        if (url.protocol === 'data:') assert.match(value, /^data:image\/(?:png|gif|jpeg|webp);/);
      }
      return '';
    },
  );
  assert.doesNotMatch(rest, /</, `stray "<" in ${html}`);
}

const HTML_ATTACKS = [
  '<script>alert(1)</script>',
  '<SCRIPT SRC=//evil.test/x.js></SCRIPT>',
  '<scr<script>ipt>alert(1)</scr</script>ipt>',
  '<img src=x onerror=alert(1)>',
  '<img src="x" onerror="alert(1)"',
  '<img/src="x"/onerror=alert(1)>',
  '<img src=//evil.test/x.png>',
  '<img src="data:image/svg+xml,<svg onload=alert(1)>">',
  '<img srcset="https://evil.test/x 1x">',
  '<svg onload=alert(1)>',
  '<svg><script>alert(1)</script></svg>',
  '<svg><animate onbegin=alert(1) attributeName=x dur=1s>',
  '<svg><use href="data:image/svg+xml,x#x"/></svg>',
  '<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">',
  '<noscript><p title="</noscript><img src=x onerror=alert(1)>">',
  '<iframe src="javascript:alert(1)"></iframe>',
  '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  '<object data="javascript:alert(1)"></object>',
  '<embed src="javascript:alert(1)">',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="java&#10;script:alert(1)">x</a>',
  '<a href="&#x6A;avascript:alert(1)">x</a>',
  '<a href=" \u0001javascript:alert(1)">x</a>',
  '<a href="data:text/html,<script>alert(1)</script>">x</a>',
  '<a href="//evil.test">x</a><a href="vbscript:x">y</a>',
  '<a href="https://e.test" onclick="alert(1)" style="position:fixed">x</a>',
  '<base href="https://evil.test/"><link rel=stylesheet href="https://evil.test/x.css">',
  '<meta http-equiv="refresh" content="0;url=https://evil.test">',
  '<style>@import "https://evil.test/x.css";</style>',
  '<div style="background:url(https://evil.test/x)">x</div>',
  '<form action="https://evil.test"><input name=x autofocus onfocus=alert(1)><button>x</button></form>',
  '<details open ontoggle=alert(1)>x</details>',
  '<video><source onerror=alert(1)></video>',
  '<template><img src=x onerror=alert(1)></template>',
  '<textarea></textarea><script>alert(1)</script>',
  '<title></title><img src=x onerror=alert(1)>',
  '<!--><img src=x onerror=alert(1)>-->',
  '<![CDATA[<img src=x onerror=alert(1)>]]>',
  '<?php echo 1 ?><x onclick=alert(1)>',
  '<p id="editor" name="body" class="x">clobber</p>',
  '<code class="language-js&quot; onclick=&quot;alert(1)">x</code>',
];

const MARKDOWN_ATTACKS = [
  '[x](javascript:alert(1))',
  '[x](JaVaScRiPt:alert(1))',
  '[x](java\tscript:alert(1))',
  '[x](<java\nscript:alert(1)>)',
  '[x](&#106;avascript:alert(1))',
  '[x](javascript&colon;alert(1))',
  '[x](\\javascript:alert(1))',
  '[x](\u0001javascript:alert(1))',
  '[x](vbscript:x) [x](file:///etc/passwd) [x](blob:https://e.test/x)',
  '[x](data:text/html;base64,PHNjcmlwdD4=)',
  '[x](//evil.test/x) [x](/\\evil.test/x)',
  '[x][r]\n\n[r]: javascript:alert(1)',
  '<javascript:alert(1)>',
  '<https://e.test/"onmouseover="alert(1)>',
  '[x](https://e.test "t\\" onclick=\\"alert(1)")',
  '[x](https://e.test/"onclick="alert(1))',
  '![x](javascript:alert(1))',
  '![x](data:image/svg+xml;base64,PHN2Zz4=)',
  '![x](https://evil.test/x.png) ![x](//evil.test/x.png) ![x](\\\\evil.test\\x.png)',
  '![x](/\\evil.test/x.png) ![x](/%09/evil.test/x.png) ![x](https:evil.test/x.png)',
  '![x" onerror="alert(1)](x.png) ![](https://evil.test/<img src=x onerror=alert(1)>)',
  '![<img src=x onerror=alert(1)>](https://evil.test/x)',
  '![x][r]\n\n[r]: https://evil.test/x.png "<script>"',
  '```"><script>alert(1)</script>\nx\n```',
  '```js" onclick="alert(1)\nx\n```',
  '`<script>alert(1)</script>`',
  '    <script>alert(1)</script>',
  '|<script>alert(1)</script>|\n|:-:|\n|<img src=x onerror=alert(1)>|',
  '# <svg onload=alert(1)>',
  '&lt;script&gt;alert(1)&lt;/script&gt;',
  '\\<script>alert(1)\\</script>',
];

test('hostile Markdown and HTML produce only inert output', () => {
  for (const attack of [...HTML_ATTACKS, ...MARKDOWN_ATTACKS]) {
    for (const text of [
      attack,
      `text ${attack}`,
      `- > ${attack}`,
      `**${attack}**`,
      `[${attack}](x)`,
    ]) {
      assertInert(renderMarkdown(text));
    }
  }
});

test('the sanitizer is safe on its own, without the Markdown parser', () => {
  for (const attack of HTML_ATTACKS) {
    const html = sanitize(attack, false);
    assertInert(html);
    assert.doesNotMatch(html.replace(/&lt;[^<]*/g, ''), /onerror|onload|onclick|script:/i);
  }
  const link = sanitize('<a href="https://e.test" target="x" rel="opener">x</a>', false);
  assert.equal(link, '<a href="https://e.test" target="_blank" rel="noopener noreferrer">x</a>');
});

test('the test oracle rejects dangerous HTML', () => {
  for (const html of [
    '<script>',
    '<a href="javascript:x">',
    '<img src="https://evil.test/x">',
    '<p onclick="x">',
    '<p',
    '<img src=x>',
  ]) {
    assert.throws(() => assertInert(html), html);
  }
});

test('renders ordinary Markdown', () => {
  assert.equal(renderMarkdown('# Hi *there*'), '<h1>Hi <em>there</em></h1>\n');
  assert.equal(
    renderMarkdown('~~a~~ **b** `c<d`'),
    '<p><s>a</s> <strong>b</strong> <code>c&lt;d</code></p>\n',
  );
  assert.equal(
    renderMarkdown('3. x\n   - y'),
    '<ol start="3">\n<li>x\n<ul>\n<li>y</li>\n</ul>\n</li>\n</ol>\n',
  );
  assert.equal(
    renderMarkdown('```js\na\n```'),
    '<pre><code class="language-js">a\n</code></pre>\n',
  );
  assert.equal(renderMarkdown('<b>x</b>'), '<p>&lt;b&gt;x&lt;/b&gt;</p>\n');
  assert.equal(renderMarkdown(''), '');
  const table = renderMarkdown('|a|b|c|\n|:-|:-:|-|\n|1|2|3|');
  assert.match(
    table,
    /<th class="align-left">a<\/th>\n<th class="align-center">b<\/th>\n<th>c<\/th>/,
  );
  assert.match(table, /<td class="align-center">2<\/td>/);
});

test('links get safe attributes and allowed schemes', () => {
  for (const href of [
    'https://e.test/?a=1&amp;b=2',
    'http://e.test/',
    'mailto:a@e.test',
    'b.md',
    '#x',
  ]) {
    assert.match(
      renderMarkdown(`[x](${href})`),
      new RegExp(
        `<a href="${href.replaceAll('?', '\\?')}" rel="noopener noreferrer" target="_blank">x</a>`,
      ),
    );
  }
});

test('images are blocked according to their source', () => {
  const remote = '![a & b](https://e.test/x.png)';
  assert.equal(
    renderMarkdown(remote),
    '<p><span class="blocked-image">[Image not loaded: a &amp; b]</span></p>\n',
  );
  assert.match(
    renderMarkdown(remote, { remoteImages: true }),
    /<img src="https:\/\/e\.test\/x\.png"/,
  );
  assert.doesNotMatch(renderMarkdown('![x](//e.test/x)', { remoteImages: true }), /e\.test/);
  assert.match(
    renderMarkdown('![x](img/a.png "t")'),
    /<img src="img\/a\.png" alt="x" title="t" \/>/,
  );
  assert.doesNotMatch(renderMarkdown('![x](a.png)', { relativeImages: false }), /<img/);
  assert.match(renderMarkdown('![x](data:image/png;base64,AAAA)'), /<img src="data:image\/png/);
});

test('documents carry a strict policy that matches their stylesheet', () => {
  const html = renderDocument('hi', { title: '</title><script>alert(1)</script>' });
  assert.doesNotMatch(html, /<script/);
  const policy = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)?.[1] ?? '';
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  const hash = createHash('sha256').update(style).digest('base64');
  assert.equal(
    policy,
    `default-src 'none'; img-src 'self' data:; style-src 'sha256-${hash}'; base-uri 'none'; form-action 'none'`,
  );
  // The policy must come before anything it should govern.
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<style>'));
  assert.match(renderDocument('hi', { remoteImages: true }), /img-src 'self' data: https: http:;/);
});

test('limits size and nesting', () => {
  assert.throws(() => renderMarkdown('x'.repeat(MAX_INPUT_LENGTH + 1)), RangeError);
  assert.throws(() => renderMarkdown(/** @type {any} */ (null)), TypeError);
  assert.equal(renderMarkdown('x'.repeat(MAX_INPUT_LENGTH)).length, MAX_INPUT_LENGTH + 8);
  assertInert(renderMarkdown('> '.repeat(50_000)));
  assertInert(renderMarkdown(`${'*a '.repeat(20_000)}${'['.repeat(20_000)}`));
});

test('the background renderer stops slow documents and recovers', async () => {
  const renderer = createRenderer(1000);
  try {
    // Repeated reference brackets make the parser look ahead again and again.
    const slow = renderer.render('[a]['.repeat(MAX_INPUT_LENGTH / 4));
    const next = renderer.render('# ok');
    await assert.rejects(slow, /longer than 1 seconds/);
    assert.equal(await next, renderDocument('# ok'));
    await assert.rejects(renderer.render('x'.repeat(MAX_INPUT_LENGTH + 1)), RangeError);
  } finally {
    await renderer.close();
  }
  const fresh = createRenderer();
  try {
    assert.equal(
      await fresh.render('# ok', { title: 't' }),
      renderDocument('# ok', { title: 't' }),
    );
    const results = await Promise.all(['a', 'b', 'c'].map((text) => fresh.render(text)));
    assert.deepEqual(
      results,
      ['a', 'b', 'c'].map((text) => renderDocument(text)),
    );
  } finally {
    await fresh.close();
  }
});

test('a document can declare its language', () => {
  assert.match(
    renderDocument('Kumusta', { lang: 'fil-ph' }),
    /^<!DOCTYPE html>\n<html lang="fil-PH">\n/,
  );
  // The language is unknown unless it is given, and a wrong one is worse than none.
  assert.match(renderDocument('hi'), /^<!DOCTYPE html>\n<html>\n/);
  for (const lang of ['', 'en_US', 'english language', 'en" onload="alert(1)']) {
    assert.throws(() => renderDocument('hi', { lang }), /Language must be/, lang);
  }
});
