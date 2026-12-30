/** @template {Element} T @param {string} id @param {new () => T} type @returns {T} */
function element(id, type) {
  const found = document.getElementById(id);
  if (!(found instanceof type)) throw new Error(`Missing #${id}`);
  return found;
}

const editor = element('editor', HTMLTextAreaElement);
const preview = element('preview', HTMLIFrameElement);
const status = element('status', HTMLElement);
const saveButton = element('save', HTMLButtonElement);
const exportButton = element('export', HTMLButtonElement);

const RENDER_DELAY = 150;
/** The session token from the address printed in the terminal. */
const token = location.hash.slice(1);

let name = '';
let canSave = false;
let revision = '';
/** The text as last loaded or saved. */
let savedText = '';
let saving = false;

class RequestFailed extends Error {
  /** @param {string} message @param {number} code */
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/** @param {string} path @param {object} [body] */
async function request(path, body) {
  const response = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'X-Session-Token': token,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body ? JSON.stringify(body) : null,
  }).catch(() => {
    throw new RequestFailed('The preview server is not running', 0);
  });
  const result = await response.json();
  if (!response.ok) throw new RequestFailed(result.error, response.status);
  return result;
}

/** @param {string} message */
function report(message) {
  // Setting the same text again would make some screen readers repeat it.
  if (status.textContent !== message) status.textContent = message;
}

/** @param {unknown} error */
const reportError = (error) =>
  report(`Error: ${error instanceof Error ? error.message : String(error)}`);

const isDirty = () => editor.value !== savedText;

function updateState() {
  saveButton.disabled = saving || !isDirty();
  if (canSave) report(isDirty() ? 'Unsaved changes' : 'Saved');
  else report('Not linked to a file. Use Export HTML to keep the result');
}

/** Replaces the preview, keeping the reader's place. @param {string} html */
function show(html) {
  const top = preview.contentWindow?.scrollY ?? 0;
  preview.addEventListener('load', () => preview.contentWindow?.scrollTo(0, top), { once: true });
  preview.srcdoc = html;
}

let rendering = false;
let renderAgain = false;

/** Renders the latest text, with at most one request in progress. */
async function render() {
  renderAgain = rendering;
  if (rendering) return;
  rendering = true;
  try {
    show((await request('/api/render', { markdown: editor.value })).html);
    updateState();
  } catch (error) {
    reportError(error);
  }
  rendering = false;
  if (renderAgain) void render();
}

async function save() {
  if (!canSave || saving || !isDirty()) return;
  saving = true;
  updateState();
  const markdown = editor.value;
  try {
    let result;
    try {
      result = await request('/api/save', { markdown, revision });
    } catch (error) {
      if (!(error instanceof RequestFailed) || error.code !== 409) throw error;
      if (!confirm(`${name} was changed by another program. Replace it with your version?`)) {
        throw new Error('Not saved: the file was changed by another program', { cause: error });
      }
      result = await request('/api/save', { markdown, revision, overwrite: true });
    }
    revision = result.revision;
    savedText = markdown;
    saving = false;
    updateState();
  } catch (error) {
    saving = false;
    updateState();
    reportError(error);
  }
}

async function exportHtml() {
  try {
    const { html } = await request('/api/render', { markdown: editor.value, forExport: true });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    link.download = `${name.replace(/\.(?:md|markdown)$/i, '')}.html`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    report(`Exported ${link.download}`);
  } catch (error) {
    reportError(error);
  }
}

/** @type {ReturnType<typeof setTimeout> | undefined} */
let timer;
editor.addEventListener('input', () => {
  updateState();
  clearTimeout(timer);
  timer = setTimeout(render, RENDER_DELAY);
});
saveButton.addEventListener('click', save);
exportButton.addEventListener('click', exportHtml);
document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
    event.preventDefault();
    void save();
  }
});
// Pasting the full address into this tab changes only the part after "#", which does not reload.
addEventListener('hashchange', () => location.reload());
addEventListener('beforeunload', (event) => {
  if (isDirty()) event.preventDefault();
});

try {
  const loaded = await request('/api/document');
  ({ name, canSave, revision } = loaded);
  editor.value = loaded.text;
  // The browser normalizes line endings, so compare against what it kept.
  savedText = editor.value;
  document.title = `${name} - Markdown preview`;
  element('name', HTMLElement).textContent = name;
  saveButton.hidden = !canSave;
  editor.disabled = false;
  exportButton.disabled = false;
  updateState();
  await render();
} catch (error) {
  reportError(error);
}
