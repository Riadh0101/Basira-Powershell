'use strict';
// Code editor (Monaco), loaded the first time it is shown. Last script: it starts the app.

let monacoReady = null, editor = null;
let docs = [], activeDoc = null, untitled = 0;

const LANGUAGES = {
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', json: 'json', xml: 'xml', config: 'xml', xaml: 'xml', csproj: 'xml',
  py: 'python', js: 'javascript', mjs: 'javascript', ts: 'typescript', cs: 'csharp', md: 'markdown', html: 'html', htm: 'html',
  css: 'css', sql: 'sql', yml: 'yaml', yaml: 'yaml', sh: 'shell', bat: 'bat', cmd: 'bat', ini: 'ini',
};
const languageOf = path => LANGUAGES[path.split('.').pop().toLowerCase()] ?? 'plaintext';
const isDirty = doc => doc.model.getAlternativeVersionId() !== doc.saved;
const fileName = path => path.split('\\').pop();
const doc = () => docs.find(d => d.id === activeDoc);

function editorState() {
  return { open: !$('#editor').hidden, width: $('#editor').style.width, docs: docs.filter(d => d.path).map(d => ({ path: d.path })), active: doc()?.path };
}

function loadMonaco() {
  monacoReady ??= new Promise((resolve, reject) => {
    const script = el('script', { src: 'vendor/monaco/vs/loader.js', onerror: reject });
    script.onload = () => {
      self.MonacoEnvironment = { getWorkerUrl: () => new URL('vendor/monaco/vs/base/worker/workerMain.js', location.href).href };
      require.config({ paths: { vs: new URL('vendor/monaco/vs', location.href).href } });
      require(['vs/editor/editor.main'], () => {
        applyEditorTheme();
        editor = monaco.editor.create($('#editorHost'), {
          model: null, automaticLayout: true, fontSize: +settings.editorFontSize, wordWrap: settings.editorWrap ? 'on' : 'off',
          theme: 'basira', autoIndent: 'full', matchBrackets: 'always', lineNumbers: 'on',
        });
        resolve();
      }, reject);
    };
    document.head.append(script);
  });
  return monacoReady;
}

function applyEditorTheme() {
  if (!window.monaco?.editor) return;
  const theme = terminalTheme();
  monaco.editor.defineTheme('basira', {
    base: LIGHT_THEMES.includes(settings.theme) ? 'vs' : settings.theme === 'High Contrast' ? 'hc-black' : 'vs-dark',
    inherit: true,
    rules: [],
    colors: { 'editor.background': theme.background, 'editor.foreground': theme.foreground, 'editorCursor.foreground': theme.cursor },
  });
  monaco.editor.setTheme('basira');
  editor?.updateOptions({ fontSize: +settings.editorFontSize, wordWrap: settings.editorWrap ? 'on' : 'off' });
}

async function toggleEditor(show = $('#editor').hidden) {
  $('#editor').hidden = $('#editorResize').hidden = !show;
  if (show) {
    await loadMonaco();
    if (!docs.length) addDoc('', '', 'utf8');
    editor.focus();
  } else window.focusTerminal();
  saveState();
}

function addDoc(path, content, encoding) {
  const name = path ? fileName(path) : `untitled-${++untitled}.ps1`;
  const model = monaco.editor.createModel(content, languageOf(path || name));
  const added = { id: newId(), path, name, encoding, model, saved: model.getAlternativeVersionId() };
  model.onDidChangeContent(() => { renderDocs(); reportDirty(); });
  docs.push(added);
  showDoc(added.id);
  return added;
}

function showDoc(id) {
  activeDoc = id;
  editor.setModel(doc()?.model ?? null);
  renderDocs();
  saveState();
}

const reportDirty = () => send({ t: 'dirty', value: docs.some(isDirty) });

async function closeDoc(id) {
  const target = docs.find(d => d.id === id);
  if (isDirty(target) && !await confirmBox(`Discard the unsaved changes in ${target.name}?`, 'Discard')) return;
  docs.splice(docs.indexOf(target), 1);
  target.model.dispose();
  reportDirty();
  if (docs.length) showDoc(activeDoc === id ? docs.at(-1).id : activeDoc);
  else { editor.setModel(null); renderDocs(); toggleEditor(false); }
}

function renderDocs() {
  $('#docTabs').replaceChildren(...docs.map(d => el('div', {
    className: 'tab' + (d.id === activeDoc ? ' active' : ''), role: 'tab', tabIndex: 0, title: d.path || d.name,
    onclick: () => showDoc(d.id),
  },
    el('span', { className: 'label' }, (isDirty(d) ? '● ' : '') + d.name),
    el('button', { title: 'Close file', onclick: e => { e.stopPropagation(); closeDoc(d.id); } }, '×'))));
}

/** The host answers with fileSaved. The dirty marker clears only for the version that was actually written. */
function save(as = false, run = false) {
  const d = doc();
  if (!d) return;
  if (run && !/\.ps1$/i.test(d.path || d.name)) return toast('Only PowerShell (.ps1) files can be run.');
  d.pending = d.model.getAlternativeVersionId();
  send({ t: 'saveFile', doc: d.id, path: d.path, content: d.model.getValue(), encoding: d.encoding, as, run });
}

function zoomEditor(step) {
  settings.editorFontSize = Math.min(40, Math.max(8, +settings.editorFontSize + step));
  saveSettings();
  applyEditorTheme();
}

/** Editor-only keys. Returns true when handled here or when the key belongs to Monaco. */
function editorKey(e, pressed) {
  if (!$('#editor').contains(document.activeElement)) return false;
  const run = {
    'Ctrl+S': () => save(), 'Ctrl+Shift+S': () => save(true), 'Ctrl+O': () => send({ t: 'openFile' }),
    'Ctrl+N': () => addDoc('', '', 'utf8'), F5: () => save(false, true),
    'Ctrl+Equal': () => zoomEditor(1), 'Ctrl+Minus': () => zoomEditor(-1),
  }[pressed];
  if (!run) return false; // Ctrl+F, Ctrl+H, Ctrl+G and the rest are Monaco's own
  e.preventDefault();
  e.stopPropagation();
  run();
  return true;
}

async function restoreEditor(state) {
  if (!state) return;
  if (state.width) $('#editor').style.width = state.width;
  if (!state.open && !state.docs?.length) return;
  await loadMonaco();
  $('#editor').hidden = $('#editorResize').hidden = !state.open;
  if (!state.docs?.length) addDoc('', '', 'utf8');
  for (const d of state.docs ?? []) send({ t: 'openPath', path: d.path });
}

handlers.fileOpened = async m => {
  await loadMonaco();
  if (!m.restoring) await toggleEditor(true);
  const existing = docs.find(d => d.path.toLowerCase() === m.path.toLowerCase());
  if (existing) return showDoc(existing.id);
  const blank = docs.find(d => !d.path && !isDirty(d) && !d.model.getValue());
  addDoc(m.path, m.content, m.encoding);
  if (blank) { docs.splice(docs.indexOf(blank), 1); blank.model.dispose(); renderDocs(); saveState(); }
};

handlers.fileSaved = m => {
  const d = docs.find(x => x.id === m.doc);
  if (!d) return;
  d.path = m.path;
  d.name = fileName(m.path);
  d.saved = d.pending;
  monaco.editor.setModelLanguage(d.model, languageOf(d.path));
  renderDocs();
  reportDirty();
  saveState();
  if (m.run) typeInto(`& ${m.literal}`, true);
};

$('#editorTools').append(
  ...[['New', () => addDoc('', '', 'utf8')], ['Open…', () => send({ t: 'openFile' })], ['Save', () => save()], ['Save as…', () => save(true)],
    ['▶ Run (F5)', () => save(false, true)], ['Find', () => editor.getAction('actions.find').run()],
    ['Replace', () => editor.getAction('editor.action.startFindReplaceAction').run()],
    ['Go to line', () => { editor.focus(); editor.getAction('editor.action.gotoLine').run(); }],
    ['Wrap', () => { settings.editorWrap = !settings.editorWrap; saveSettings(); applyEditorTheme(); }],
    ['A−', () => zoomEditor(-1)], ['A+', () => zoomEditor(1)], ['Hide', () => toggleEditor(false)],
  ].map(([label, action]) => el('button', { onclick: action }, label)));

$('#editorResize').onmousedown = down => {
  down.preventDefault();
  const move = e => $('#editor').style.width = Math.min(innerWidth - 150, Math.max(250, innerWidth - e.clientX)) + 'px';
  const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveState(); };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
};

send({ t: 'init' });
