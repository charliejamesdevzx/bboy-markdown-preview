# bboy-markdown-preview

A local Markdown editor with live preview, and a converter from Markdown to standalone HTML pages. Output is sanitized, scripts never run, and nothing is sent to an online service.

The runtime dependencies are [markdown-it](https://www.npmjs.com/package/markdown-it), which parses CommonMark, tables and strikethrough, and [sanitize-html](https://www.npmjs.com/package/sanitize-html).

## Install

Requires Node.js 22 or later.

```bash
npm install --global github:charliejamesdevzx/bboy-markdown-preview#v1.0.0
```

## Edit with live preview

```console
$ bboy-markdown-preview serve notes.md --port 8791
Editing notes.md at http://127.0.0.1:8791/#Jv3…
Press Ctrl+C to stop
```

Open the full address in a current browser. The part after `#` is a random token, shortened here, that is new each time and gives access to the document. The page shows the Markdown beside the preview, or above it on a narrow screen, and follows your light or dark setting.

- **Save** (or Ctrl+S, Cmd+S) writes to the file named on the command line. Nothing is written until you save, and no other file can be written. If another program changed the file in the meantime, you are asked before it is replaced.
- **Export HTML** downloads the document as a standalone page.

Without a file name the editor starts empty and offers only Export HTML. Without `--port` it picks any free port.

## Convert to HTML

```bash
bboy-markdown-preview render notes.md -o notes.html
bboy-markdown-preview render --title "Trip notes" < notes.md > notes.html
```

Add `--lang` with a language tag, such as `--lang pt-BR`, so that screen readers pronounce the page correctly and browsers offer the right translation. It works with `serve` too. Without it the page does not declare a language.

`-o` never replaces an existing file unless you add `--force`. Exit codes are `0` for success, `1` when a document cannot be rendered, and `2` for a usage or file error.

## Images

Images from other sites are replaced with a note such as `[Image not loaded: Map]`, because loading them tells the site that you opened the document. Add `--remote-images` to load them, in either command.

Embedded `data:` images work when they are PNG, GIF, JPEG or WebP. Images with a relative path are kept in rendered and exported pages, but the live preview shows a note instead because the server does not serve your files.

## Library

```js
import { renderDocument, renderMarkdown, startServer } from 'bboy-markdown-preview';

renderMarkdown('# Hi <b>'); // '<h1>Hi &lt;b&gt;</h1>\n'
renderDocument('# Hi', { title: 'Greeting', lang: 'en', remoteImages: false }); // a complete page

const server = await startServer({ file: 'notes.md', port: 0 });
server.url; // 'http://127.0.0.1:…/#…', including the session token
await server.close();
```

## Limits and security

- HTML in the Markdown source is shown as text. The generated HTML then passes through an allowlist of tags, attributes and URL schemes: links may use `http`, `https`, `mailto` or a relative address.
- Rendered pages carry a Content Security Policy that blocks scripts, forms and outside styles. It is only a second layer if you copy the page's content into another site, where that site's rules apply.
- The server listens on `127.0.0.1` only. It rejects unexpected `Host` headers, cross-origin and non-JSON writes, and oversized requests. The preview is in a sandboxed frame without script permission.
- Reading, rendering and saving need the session token, so other users of the same computer cannot open the document. Do not share the address while the editor runs. The token cannot protect you from programs running under your own account, which can read your files anyway.
- Documents are limited to 1 million characters and must be UTF-8. The commands and the server stop rendering after 10 seconds, since some unusual Markdown is slow to parse. `renderMarkdown` and `renderDocument` have no time limit, so run them in a worker thread if you accept documents from strangers.
- Saving keeps consistent CRLF line endings. A file that mixes line endings is saved with LF.
- Headings have no anchors, so links to a section such as `[x](#section)` do not jump. There is no syntax highlighting, and bare web addresses are not turned into links.

See [SECURITY.md](SECURITY.md) to report a vulnerability and [CONTRIBUTING.md](CONTRIBUTING.md) to contribute.

## License

[MIT](LICENSE)
