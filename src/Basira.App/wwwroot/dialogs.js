'use strict';
// Actions and keyboard shortcuts, command palette, sessions, history, snippets, workspaces, settings and profiles.

function cycleTab(step) {
  const index = tabs.findIndex(t => t.id === activeTab);
  activate(tabs[(index + step + tabs.length) % tabs.length].id);
}

function cyclePane(step) {
  const tab = current(), all = leaves(tab.root);
  const next = all[(all.findIndex(l => l.sid === tab.focus) + step + all.length) % all.length];
  if (tab.zoom) toggleZoom(next.sid);
  else setFocus(next.sid);
  window.focusTerminal();
}

function openSearch() {
  $('#search').hidden = false;
  $('#searchText').select();
}
function closeSearch() {
  $('#search').hidden = true;
  currentPane()?.search.clearDecorations();
  window.focusTerminal();
}
const find = back => currentPane()?.search[back ? 'findPrevious' : 'findNext']($('#searchText').value);

// id: [title, default shortcut, run]
const actions = Object.fromEntries(Object.entries({
  palette: ['Command palette', 'Ctrl+Shift+P', openPalette],
  newTab: ['New tab', 'Ctrl+Shift+T', () => newTab()],
  duplicateTab: ['Duplicate tab', 'Ctrl+Shift+D', () => duplicateTab(activeTab)],
  renameTab: ['Rename tab, color, icon', 'F2', () => renameTab(current())],
  pinTab: ['Pin or unpin tab', '', () => togglePin(current())],
  closePane: ['Close pane or tab', 'Ctrl+Shift+W', () => closePane(current().focus)],
  detachPane: ['Close pane, keep session running', '', () => closePane(current().focus, 'detach')],
  nextTab: ['Next tab', 'Ctrl+Tab', () => cycleTab(1)],
  previousTab: ['Previous tab', 'Ctrl+Shift+Tab', () => cycleTab(-1)],
  splitRight: ['Split right', 'Alt+Shift+Equal', () => split('row')],
  splitDown: ['Split down', 'Alt+Shift+Minus', () => split('col')],
  zoomPane: ['Maximize or restore pane', 'Ctrl+Shift+Z', () => toggleZoom(current().focus)],
  nextPane: ['Next pane', 'Alt+ArrowRight', () => cyclePane(1)],
  previousPane: ['Previous pane', 'Alt+ArrowLeft', () => cyclePane(-1)],
  paneToTab: ['Move pane to new tab', '', () => movePaneToTab(current().focus)],
  search: ['Search scrollback', 'Ctrl+Shift+F', openSearch],
  history: ['Command history and favorites', 'Ctrl+Shift+H', openHistory],
  snippets: ['Snippets', 'Ctrl+Shift+S', openSnippets],
  workspaces: ['Workspaces', '', openWorkspaces],
  sessions: ['Sessions', '', () => send({ t: 'list' })],
  editor: ['Show or hide code editor', 'Ctrl+Shift+E', () => toggleEditor()],
  openFile: ['Open file in editor', '', () => { toggleEditor(true); send({ t: 'openFile' }); }],
  settings: ['Settings', 'Ctrl+Comma', () => openSettings()],
  newWindow: ['New window', 'Ctrl+Shift+N', () => send({ t: 'newWindow' })],
  alwaysOnTop: ['Toggle always on top', '', () => { settings.alwaysOnTop = !settings.alwaysOnTop; saveSettings(); applyAppearance(); }],
  exportOutput: ['Export terminal output', '', () => send({ t: 'export', name: 'terminal.txt', text: bufferText(currentPane().term) })],
  logging: ['Start or stop logging', '', () => send({ t: 'log', id: current().focus, on: !currentPane().logging })],
}).map(([id, [title, key, run]]) => [id, { title, key, run }]));

const shortcutOf = id => settings.shortcuts[id] ?? actions[id].key;

function combo(e) {
  if (['Control', 'Shift', 'Alt', 'Meta'].includes(e.key)) return '';
  return [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.code.replace(/^(Key|Digit)/, '')].filter(Boolean).join('+');
}

// Capture phase: an application shortcut wins over the terminal and the editor.
addEventListener('keydown', e => {
  if (!$('#modal').hidden) {
    if (e.key === 'Escape') { e.preventDefault(); closeModal(); }
    return;
  }
  if (e.key === 'Escape') {
    hideMenu();
    if (!$('#search').hidden) closeSearch();
  }
  const pressed = combo(e);
  if (!pressed) return;
  if (editorKey(e, pressed)) return;
  const id = Object.keys(actions).find(a => shortcutOf(a) === pressed);
  if (!id || !tabs.length) return;
  e.preventDefault();
  e.stopPropagation();
  actions[id].run();
}, true);

function openPalette() {
  picker('Command palette', [
    ...Object.entries(actions).filter(([id]) => id !== 'palette').map(([id, a]) => ({ label: a.title, hint: shortcutOf(id), run: a.run })),
    ...settings.profiles.map(p => ({ label: `New tab: ${p.name}`, hint: 'profile', run: () => newTab(p.id) })),
    ...settings.profiles.map(p => ({ label: `Split with: ${p.name}`, hint: 'profile', run: () => split('row', p.id) })),
    ...tabs.map(t => ({ label: `Go to tab: ${tabName(t)}`, hint: 'tab', run: () => activate(t.id) })),
    ...settings.snippets.map(s => ({ label: `Snippet: ${s.name}`, hint: s.command, run: () => typeInto(s.command) })),
    ...settings.workspaces.map(w => ({ label: `Open workspace: ${w.name}`, hint: 'workspace', run: () => openWorkspace(w) })),
  ]);
}

// ---- history, snippets, workspaces, sessions ----

// Choosing an entry types it at the prompt; it is never run without the user pressing Enter.
function openHistory() {
  const favorites = settings.favorites;
  const entry = command => ({
    label: command,
    hint: favorites.includes(command) ? '★' : '',
    run: () => typeInto(command),
    extra: [[favorites.includes(command) ? 'Unstar' : 'Star', () => {
      settings.favorites = favorites.includes(command) ? favorites.filter(c => c !== command) : [...favorites, command];
      saveSettings();
      openHistory();
    }]],
  });
  picker('History and favorites', [...favorites, ...commandHistory.filter(c => !favorites.includes(c))].map(entry));
}

async function editSnippet(snippet) {
  const result = await ask(snippet ? 'Edit snippet' : 'New snippet', [
    { key: 'name', label: 'Name', value: snippet?.name },
    { key: 'command', label: 'Command', type: 'textarea', value: snippet?.command },
  ], 'Save');
  if (result?.name && result.command) {
    if (snippet) Object.assign(snippet, result);
    else settings.snippets.push(result);
    saveSettings();
  }
  openSnippets();
}

function openSnippets() {
  picker('Snippets', [
    { label: '+ New snippet', run: () => editSnippet() },
    ...settings.snippets.map(snippet => ({
      label: snippet.name, hint: snippet.command, run: () => typeInto(snippet.command),
      extra: [['Edit', () => editSnippet(snippet)],
        ['Delete', () => { settings.snippets.splice(settings.snippets.indexOf(snippet), 1); saveSettings(); openSnippets(); }]],
    })),
  ]);
}

const stripSessions = node => node.sid ? { profileId: node.profileId, cwd: node.cwd } : { ...node, a: stripSessions(node.a), b: stripSessions(node.b) };
const withSessions = node => node.a ? { ...node, a: withSessions(node.a), b: withSessions(node.b) } : { ...node, sid: newId() };

function openWorkspace(workspace) {
  for (const saved of workspace.tabs) {
    const root = withSessions(saved.root);
    addTab({ ...saved, id: newId(), root, focus: leaves(root)[0].sid });
  }
}

async function saveWorkspace() {
  const result = await ask('Save the open tabs as a workspace', [{ key: 'name', label: 'Workspace name' }], 'Save');
  if (result?.name.trim()) {
    const name = result.name.trim();
    settings.workspaces = [...settings.workspaces.filter(w => w.name !== name), {
      name,
      tabs: tabs.map(({ name, color, icon, pinned, root }) => ({ name, color, icon, pinned, root: stripSessions(root) })),
    }];
    saveSettings();
    toast(`Workspace "${name}" saved.`);
  }
  window.focusTerminal();
}

function openWorkspaces() {
  picker('Workspaces', [
    { label: '+ Save current tabs as a workspace', run: saveWorkspace },
    ...settings.workspaces.map(w => ({
      label: w.name, hint: `${w.tabs.length} tab(s)`, run: () => openWorkspace(w),
      extra: [['Delete', () => { settings.workspaces.splice(settings.workspaces.indexOf(w), 1); saveSettings(); openWorkspaces(); }]],
    })),
  ]);
}

handlers.list = m => {
  const sessions = m.sessions ?? [];
  picker('Sessions', sessions.map(s => ({
    label: `${s.title ?? 'Session'}  ${s.directory ?? ''}`,
    hint: `PID ${s.pid} · ${s.exitCode !== null && s.exitCode !== undefined ? 'exited' : panes.has(s.id) ? 'open here' : s.attached ? 'open in another window' : 'running, no tab'}`,
    run: () => reattachTab(s),
    extra: [['Terminate', async () => {
      if (!await confirmBox(`Terminate ${s.title ?? 'this session'} (PID ${s.pid})?`, 'Terminate')) return;
      if (panes.has(s.id)) await closePane(s.id, 'kill');
      else send({ t: 'kill', id: s.id });
      send({ t: 'list' });
    }]],
  })));
};

// ---- profiles ----

const envText = env => (env ?? []).map(v => `${v.name}=${v.value.startsWith('dpapi:') ? '<encrypted>' : v.value}`).join('\n');

/** NAME=value per line. A leading * on the name stores the value encrypted. */
async function parseEnv(text, old) {
  const result = [];
  for (const line of text.split('\n')) {
    const at = line.indexOf('=');
    if (at < 1) continue;
    let name = line.slice(0, at).trim(), value = line.slice(at + 1).replace(/\r$/, '');
    const secret = name.startsWith('*');
    if (secret) name = name.slice(1);
    if (value === '<encrypted>') value = old?.find(v => v.name === name)?.value ?? '';
    else if (secret) value = await protect(value);
    result.push({ name, value });
  }
  return result;
}

async function editProfile(profile) {
  const p = profile ?? { id: newId(), name: 'New profile', exe: 'auto' };
  const result = await ask('Profile', [
    { key: 'name', label: 'Name', value: p.name },
    { key: 'exe', label: 'Executable (auto, pwsh, powershell, cmd, or full path)', value: p.exe },
    { key: 'args', label: 'Arguments', value: p.args },
    { key: 'dir', label: 'Startup directory', value: p.dir },
    { key: 'command', label: 'Startup command', value: p.command },
    { key: 'env', label: 'Environment (NAME=value; *NAME=value encrypts)', type: 'textarea', value: envText(p.env) },
    { key: 'admin', label: 'Run as administrator (opens a new window)', type: 'checkbox', value: p.admin },
    { key: 'icon', label: 'Tab icon', type: 'select', value: p.icon ?? '', options: ICONS.map(i => [i, i || 'None']) },
    { key: 'color', label: 'Tab color (#rrggbb or empty)', value: p.color },
  ], 'Save');
  if (result) {
    if (result.color && !isHex(result.color)) toast('Color ignored: a HEX color looks like #3b8eea.');
    Object.assign(p, result, { color: isHex(result.color) ? result.color : '', env: await parseEnv(result.env, p.env) });
    if (!profile) settings.profiles.push(p);
    saveSettings();
  }
  openSettings('Profiles');
}

handlers.profiles = async m => {
  const text = value => typeof value === 'string' ? value : '';
  const imported = (Array.isArray(m.data) ? m.data : []).filter(p => p && text(p.name) && text(p.exe)).map(p => ({
    id: newId(), name: text(p.name), exe: text(p.exe), args: text(p.args), dir: text(p.dir), command: text(p.command),
    env: (Array.isArray(p.env) ? p.env : []).map(v => ({ name: text(v?.name), value: text(v?.value) })).filter(v => v.name),
    admin: p.admin === true, icon: ICONS.includes(p.icon) ? p.icon : '', color: isHex(p.color) ? p.color : '',
  }));
  if (!imported.length) return toast('No profiles found in that file.');
  // Profiles run programs, so show exactly what would be added.
  const summary = imported.map(p => `${p.name}: ${p.exe} ${p.args}\n  startup command: ${p.command || '(none)'}${p.admin ? '\n  runs as administrator' : ''}`).join('\n');
  if (await confirmBox(`Import these profiles? Only import files you trust.\n\n${summary}`, 'Import')) {
    settings.profiles.push(...imported);
    saveSettings();
  }
  openSettings('Profiles');
};

const exportProfiles = () => send({ // encrypted values only work for this Windows user, so they are left out
  t: 'exportProfiles',
  data: settings.profiles.map(p => ({ ...p, env: (p.env ?? []).filter(v => !v.value.startsWith('dpapi:')) })),
});

// ---- settings ----

function control(key, type, options) {
  const change = value => { settings[key] = value; saveSettings(); applyAppearance(); renderStatus(); };
  if (type === 'checkbox') return el('input', { type, checked: settings[key], onchange: e => change(e.target.checked) });
  if (type === 'select') return el('select', { onchange: e => change(e.target.value) },
    options.map(([value, text]) => el('option', { value, selected: value === settings[key] }, text)));
  if (type === 'color') return el('span', {},
    el('input', { type, value: isHex(settings[key]) ? settings[key] : terminalTheme()[key === 'cursorColor' ? 'cursor' : key], onchange: e => change(e.target.value) }),
    el('button', { onclick: () => { change(''); openSettings('Appearance'); } }, 'Theme default'));
  return el('input', { type, value: settings[key], spellcheck: false, onchange: e => change(type === 'number' ? +e.target.value : e.target.value) });
}

const field = (label, node) => el('label', { className: 'field' }, el('span', {}, label), node);
const setting = (label, key, type, options) => field(label, control(key, type, options));
const note = text => el('p', {}, text);
const button = (label, onclick) => el('button', { onclick }, label);

const SECTIONS = {
  Appearance: () => [
    setting('Theme', 'theme', 'select', Object.keys(THEMES).map(n => [n, n])),
    setting('Font family', 'fontFamily', 'text'),
    setting('Font size', 'fontSize', 'number'),
    setting('Cursor', 'cursorStyle', 'select', [['block', 'Block'], ['underline', 'Underline'], ['bar', 'Bar']]),
    setting('Blinking cursor', 'cursorBlink', 'checkbox'),
    setting('Background color', 'background', 'color'),
    setting('Text color', 'foreground', 'color'),
    setting('Cursor color', 'cursorColor', 'color'),
    setting('Terminal padding (px)', 'padding', 'number'),
    setting('Window opacity (40–100%)', 'opacity', 'number'),
    field('Background image', el('span', {},
      button('Choose…', () => send({ t: 'pickImage' })),
      button('Remove', () => { settings.backgroundImage = ''; backgroundData = null; saveSettings(); applyAppearance(); }))),
    setting('Image tint strength (0–100%)', 'backgroundTint', 'number'),
  ],
  Terminal: () => [
    setting('Scrollback lines', 'scrollback', 'number'),
    setting('Notify after commands longer than (seconds, 0 = off)', 'notifySeconds', 'number'),
    setting('Status bar: directory', 'showPath', 'checkbox'),
    setting('Status bar: process id', 'showPid', 'checkbox'),
    setting('Status bar: CPU and memory of the shell', 'showStats', 'checkbox'),
    setting('Status bar: clock', 'showClock', 'checkbox'),
  ],
  Tabs: () => [
    setting('Default profile', 'defaultProfile', 'select', settings.profiles.map(p => [p.id, p.name])),
    setting('Closing a tab or pane', 'closeAction', 'select', [['kill', 'Terminates the session'], ['detach', 'Keeps the session running']]),
    setting('Ask before terminating', 'confirmClose', 'checkbox'),
  ],
  Sessions: () => [
    setting('Keep sessions running when the window closes', 'keepSessions', 'checkbox'),
    setting('Minimize to the system tray', 'minimizeToTray', 'checkbox'),
    setting('Always on top', 'alwaysOnTop', 'checkbox'),
    note('Sessions survive closing the window. They do not survive signing out or restarting Windows.'),
    button('Manage running sessions…', () => send({ t: 'list' })),
  ],
  Profiles: () => [
    ...settings.profiles.map(p => el('div', { className: 'item' },
      el('span', { className: 'main' }, `${p.icon ?? ''} ${p.name}`), el('small', {}, p.exe),
      button('Edit', () => editProfile(p)),
      button('Delete', () => {
        if (settings.profiles.length === 1) return toast('At least one profile is needed.');
        settings.profiles.splice(settings.profiles.indexOf(p), 1);
        saveSettings();
        openSettings('Profiles');
      }))),
    el('div', { className: 'buttons' }, button('New profile', () => editProfile()),
      button('Import…', () => send({ t: 'importProfiles' })), button('Export…', exportProfiles)),
  ],
  Editor: () => [
    setting('Font size', 'editorFontSize', 'number'),
    setting('Word wrap', 'editorWrap', 'checkbox'),
  ],
  Shortcuts: () => [
    note('Click a box and press the new keys. Backspace removes the shortcut.'),
    ...Object.entries(actions).map(([id, a]) => field(a.title, el('input', {
      value: shortcutOf(id), readOnly: true,
      onkeydown: e => {
        if (e.key === 'Tab' && !e.ctrlKey) return;
        const pressed = e.key === 'Backspace' ? '' : combo(e);
        e.preventDefault();
        e.stopPropagation();
        if (e.key !== 'Backspace' && (!pressed || e.key === 'Escape')) return;
        if (pressed && !e.ctrlKey && !e.altKey && !/^F\d+$/.test(e.code)) return toast('Use Ctrl, Alt or a function key.');
        const other = Object.keys(actions).find(o => o !== id && pressed && shortcutOf(o) === pressed);
        if (other) return toast(`Already used by "${actions[other].title}".`);
        settings.shortcuts[id] = pressed;
        e.target.value = pressed;
        saveSettings();
      },
    }))),
    button('Restore default shortcuts', () => { settings.shortcuts = {}; saveSettings(); openSettings('Shortcuts'); }),
  ],
  Security: () => [
    setting('Save command history', 'saveHistory', 'checkbox'),
    button('Clear saved history', () => { commandHistory = []; send({ t: 'save', kind: 'history', data: [] }); toast('History cleared.'); }),
    note('Commands that mention passwords, secrets or tokens are not saved. PowerShell keeps its own history file separately.'),
    note('Environment values written as *NAME=value are encrypted for your Windows account.'),
    note('Administrator profiles open a separate window and always ask Windows for permission.'),
  ],
  Advanced: () => [
    note(`Basira-PowerShell ${info.version}. PowerShell 7 ${info.hasPwsh ? 'is' : 'is not'} installed.`),
    button('Restore default settings', async () => {
      if (await confirmBox('Restore all settings? Profiles, snippets and workspaces are removed.', 'Restore')) {
        settings = structuredClone(DEFAULTS);
        backgroundData = null;
        saveSettings();
        applyAppearance();
      }
    }),
  ],
};

function openSettings(section = 'Appearance') {
  openModal('Settings',
    el('div', { className: 'settings' },
      el('nav', {}, Object.keys(SECTIONS).map(name => el('button', { className: name === section ? 'active' : '', onclick: () => openSettings(name) }, name))),
      el('div', { className: 'scroll' }, SECTIONS[section]())),
    el('div', { className: 'buttons' }, button('Close', () => closeModal())));
}

handlers.image = m => {
  backgroundData = m.data;
  settings.backgroundImage = m.path;
  saveSettings();
  applyAppearance();
};

// ---- toolbar ----

$('#newTab').onclick = () => newTab();
$('#newTab').ondragover = e => { if (e.dataTransfer.types.includes('pane')) e.preventDefault(); };
$('#newTab').ondrop = e => { e.preventDefault(); movePaneToTab(e.dataTransfer.getData('pane')); };
$('#newMenu').onclick = e => {
  const box = e.target.getBoundingClientRect();
  showMenu(box.left, box.bottom, settings.profiles.map(p => [`${p.icon ?? ''} ${p.name}`, () => newTab(p.id)]));
};
for (const item of document.querySelectorAll('[data-action]')) item.onclick = () => actions[item.dataset.action].run();
$('#searchText').oninput = () => find(false);
$('#searchText').onkeydown = e => { if (e.key === 'Enter') find(e.shiftKey); };
$('#searchNext').onclick = () => find(false);
$('#searchPrevious').onclick = () => find(true);
$('#searchClose').onclick = closeSearch;
setInterval(() => { if (settings.showClock) renderStatus(); }, 15000);
