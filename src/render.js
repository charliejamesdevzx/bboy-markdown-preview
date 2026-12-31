import { createHash } from 'node:crypto';
import MarkdownIt from 'markdown-it';
import sanitizeHtml from 'sanitize-html';

/** Ceiling on Markdown size, in characters. */
export const MAX_INPUT_LENGTH = 1_000_000;

/**
 * @typedef {{ remoteImages?: boolean, relativeImages?: boolean }} RenderOptions
 *   remoteImages (default false) loads images from other sites, which tells them you opened the
 *   document. relativeImages (default true) keeps images that are addressed by a relative path.
 */

const HEADINGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'];
const TEXT_TAGS = ['p', 'br', 'hr', 'em', 'strong', 's', 'code', 'pre', 'blockquote', 'span'];
const LIST_TAGS = ['ul', 'ol', 'li'];
const TABLE_TAGS = ['table', 'thead', 'tbody', 'tr', 'th', 'td'];
const ALIGNMENTS = ['align-left', 'align-center', 'align-right'];

/** Raw HTML in the source is shown as text, never interpreted. */
const markdown = new MarkdownIt({ html: false });

/**
 * Decides where an image comes from by resolving it the way a browser would.
 * @param {string} src
 * @returns {'embedded' | 'relative' | 'remote' | 'unsafe'}
 */
function imageSource(src) {
  const base = 'https://relative.invalid';
  try {
    const url = new URL(src, base);
    if (url.protocol === 'data:') {
      // SVG is left out because it can carry scripts and links of its own.
      return /^image\/(?:png|gif|jpeg|webp)[;,]/i.test(url.pathname) ? 'embedded' : 'unsafe';
    }
    if (url.origin === base) return 'relative';
    return url.protocol === 'https:' || url.protocol === 'http:' ? 'remote' : 'unsafe';
  } catch {
    return 'unsafe';
  }
}

const defaultImage = markdown.renderer.rules.image;
markdown.renderer.rules.image = (tokens, index, options, env, self) => {
  const token = tokens[index];
  const source = imageSource(String(token?.attrGet('src') ?? ''));
  const allowed =
    source === 'embedded' ||
    (source === 'relative' && env?.relativeImages) ||
    (source === 'remote' && env?.remoteImages);
  if (allowed && defaultImage) return defaultImage(tokens, index, options, env, self);
  const alt = self.renderInlineAsText(token?.children ?? [], options, env);
  const label = alt ? `Image not loaded: ${alt}` : 'Image not loaded';
  return `<span class="blocked-image">[${markdown.utils.escapeHtml(label)}]</span>`;
};

// Column alignment normally becomes a style attribute, which the content policy forbids.
for (const rule of ['th_open', 'td_open']) {
  markdown.renderer.rules[rule] = (tokens, index, options, _env, self) => {
    const token = tokens[index];
    const align = /^text-align:(left|center|right)$/.exec(String(token?.attrGet('style') ?? ''));
    if (token) token.attrs = align ? [['class', `align-${align[1]}`]] : null;
    return self.renderToken(tokens, index, options);
  };
}

/** @param {boolean} remoteImages @returns {import('sanitize-html').Options} */
const sanitizeOptions = (remoteImages) => ({
  allowedTags: [...HEADINGS, ...TEXT_TAGS, ...LIST_TAGS, ...TABLE_TAGS, 'a', 'img'],
  allowedAttributes: {
    a: ['href', 'title', 'rel', 'target'],
    img: ['src', 'alt', 'title'],
    ol: ['start'],
  },
  allowedClasses: {
    code: ['language-*'],
    span: ['blocked-image'],
    td: ALIGNMENTS,
    th: ALIGNMENTS,
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  allowedSchemesByTag: { img: remoteImages ? ['data', 'http', 'https'] : ['data'] },
  allowProtocolRelative: false,
  transformTags: {
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...attribs, rel: 'noopener noreferrer', target: '_blank' },
    }),
    img: (tagName, { src = '', ...attribs }) => ({
      tagName,
      attribs: imageSource(src) === 'unsafe' ? attribs : { src, ...attribs },
    }),
  },
});

/**
 * Second line of defense: keeps only known tags, attributes and URL schemes, whatever the
 * Markdown parser produced.
 * @param {string} html
 * @param {boolean} remoteImages
 */
export const sanitize = (html, remoteImages) => sanitizeHtml(html, sanitizeOptions(remoteImages));

/**
 * Converts Markdown to a sanitized HTML fragment.
 * @param {string} text
 * @param {RenderOptions} [options]
 */
export function renderMarkdown(text, { remoteImages = false, relativeImages = true } = {}) {
  if (typeof text !== 'string') throw new TypeError('Markdown must be a string');
  if (text.length > MAX_INPUT_LENGTH) {
    throw new RangeError(`Markdown exceeds ${MAX_INPUT_LENGTH} characters`);
  }
  return sanitize(markdown.render(text, { remoteImages, relativeImages }), remoteImages);
}

const STYLE = `
:root { color-scheme: light dark; }
body { max-width: 46rem; margin: 0 auto; padding: 1.5rem; font: 1rem/1.6 system-ui, sans-serif;
  color: #1f2328; background: #ffffff; overflow-wrap: break-word; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; }
a { color: #0550ae; }
img { max-width: 100%; height: auto; }
pre, code { font-family: ui-monospace, monospace; font-size: 0.9em; background: #f0f2f4; }
code { padding: 0.15em 0.3em; border-radius: 4px; }
pre { padding: 1em; overflow-x: auto; border-radius: 6px; }
pre code { padding: 0; font-size: 1em; }
blockquote { margin-inline: 0; padding-inline-start: 1em; border-inline-start: 4px solid #8c959f; }
table { display: block; overflow-x: auto; border-collapse: collapse; }
th, td { padding: 0.4em 0.8em; border: 1px solid #8c959f; }
.align-left { text-align: left; }
.align-center { text-align: center; }
.align-right { text-align: right; }
.blocked-image { color: #59636e; font-style: italic; }
@media (prefers-color-scheme: dark) {
  body { color: #e6edf3; background: #0d1117; }
  a { color: #79b8ff; }
  pre, code { background: #1c2128; }
  .blocked-image { color: #9da7b3; }
}
`;

/** CSP source that allows exactly the stylesheet above. */
export const STYLE_SOURCE = `'sha256-${createHash('sha256').update(STYLE).digest('base64')}'`;

/** @param {boolean} remoteImages */
export const imagePolicy = (remoteImages) =>
  `img-src 'self' data:${remoteImages ? ' https: http:' : ''}`;

/**
 * Checks a BCP 47 language tag, such as "en" or "pt-BR", and returns its standard spelling. A valid
 * tag has only letters, digits and hyphens, so it is safe in an attribute.
 * @param {string} tag
 */
export function languageTag(tag) {
  try {
    const [canonical] = Intl.getCanonicalLocales(tag);
    if (canonical !== undefined) return canonical;
  } catch {
    // Reported below.
  }
  throw new RangeError('Language must be a tag such as en or pt-BR');
}

/**
 * Converts Markdown to a complete HTML page that cannot run scripts.
 * @param {string} text
 * @param {RenderOptions & { title?: string, lang?: string }} [options] lang tells screen readers and
 *   translators the language of the text; without it the page does not claim one
 */
export function renderDocument(text, options = {}) {
  const { title = 'Document', remoteImages = false, lang } = options;
  const policy = [
    "default-src 'none'",
    imagePolicy(remoteImages),
    `style-src ${STYLE_SOURCE}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  return `<!DOCTYPE html>
<html${lang === undefined ? '' : ` lang="${languageTag(lang)}"`}>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${markdown.utils.escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
${renderMarkdown(text, options)}</body>
</html>
`;
}
