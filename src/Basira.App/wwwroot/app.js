'use strict';
// Tabs, split panes and terminal sessions.

const DEFAULTS = {
  theme: 'Classic', fontFamily: 'Cascadia Mono, Consolas, Courier New, monospace', fontSize: 14,
  cursorStyle: 'block', cursorBlink: true, background: '', foreground: '', cursorColor: '',
  padding: 6, opacity: 100, backgroundImage: '', backgroundTint: 80, scrollback: 10000,
  keepSessions: true, closeAction: 'kill', confirmClose: false, minimizeToTray: false, alwaysOnTop: false,
  saveHistory: true, notifySeconds: 10,
  showPath: true, showPid: true, showStats: true, showClock: false,
  editorFontSize: 14, editorWrap: false,
  defaultProfile: 'auto', shortcuts: {}, snippets: [], favorites: [], workspaces: [],
  profiles: [
    { id: 'auto', name: 'PowerShell', exe: 'auto' },
    { id: 'windows', name: 'Windows PowerShell 5.1', exe: 'powershell' },
    { id: 'cmd', name: 'Command Prompt', exe: 'cmd' },
  ],
};
const COLORS = [['', 'None'], ['#e74856', 'Red'], ['#f7630c', 'Orange'], ['#c19c00', 'Yellow'], ['#16c60c', 'Green'],
  ['#00b7c3', 'Teal'], ['#3b78ff', 'Blue'], ['#886ce4', 'Purple'], ['#e3008c', 'Pink']];
const ICONS = ['', '⚡', '🖥️', '🛡️', '🐍', '📦', '🔧', '🌐', '🗄️', '⭐'];
const isHex = value => /^#[0-9a-f]{6}$/i.test(value);

let settings = structuredClone(DEFAULTS);
let tabs = [], activeTab = null, commandHistory = [], info = {}, connected = false, backgroundData = null;
const panes = new Map(); // session id -> live terminal
const views = new Map(); // tab id -> container element

const current = () => tabs.find(t => t.id === activeTab);
const currentPane = () => panes.get(current()?.focus);
const profileOf = id => settings.profiles.find(p => p.id === id) ?? settings.profiles[0];
const leaves = node => node.sid ? [node] : [...leaves(node.a), ...leaves(node.b)];
const tabOf = sid => tabs.find(t => leaves(t.root).some(l => l.sid === sid));
const leafOf = sid => tabs.flatMap(t => leaves(t.root)).find(l => l.sid === sid);
const newLeaf = (profileId, cwd) => ({ sid: newId(), profileId, cwd });

function saveState() {
  send({ t: 'save', kind: 'state', data: { tabs, active: activeTab, editor: editorState() } });
}
const saveSettings = () => send({ t: 'save', kind: 'settings', data: settings });

// ---- appearance ----

function terminalTheme() {
  const theme = { ...(THEMES[settings.theme] ?? THEMES.Classic) };
  if (isHex(settings.background)) theme.background = settings.background;
  if (isHex(settings.foreground)) theme.foreground = settings.foreground;
  if (isHex(settings.cursorColor)) theme.cursor = settings.cursorColor;
  return theme;
}

const hasImage = () => !!(settings.backgroundImage && backgroundData);

function termOptions() {
  const theme = terminalTheme();
  if (hasImage()) theme.background = '#00000000';
  return {
    theme, fontFamily: settings.fontFamily, fontSize: +settings.fontSize || 14, cursorStyle: settings.cursorStyle,
    cursorBlink: settings.cursorBlink, scrollback: +settings.scrollback || 0,
  };
}

function applyAppearance() {
  const theme = terminalTheme(), root = document.documentElement.style;
  root.setProperty('--bg', theme.background);
  root.setProperty('--fg', theme.foreground);
  root.setProperty('--panel', `color-mix(in srgb, ${theme.background} 90%, ${theme.foreground})`);
  root.setProperty('--hover', `color-mix(in srgb, ${theme.background} 78%, ${theme.foreground})`);
  root.setProperty('--line', `color-mix(in srgb, ${theme.background} 72%, ${theme.foreground})`);
  root.setProperty('--accent', theme.blue);
  root.setProperty('--pad', (+settings.padding || 0) + 'px');
  const tint = `color-mix(in srgb, ${theme.background} ${+settings.backgroundTint}%, transparent)`;
  $('#terminals').style.backgroundImage = hasImage() ? `linear-gradient(${tint}, ${tint}), url("${backgroundData}")` : '';
  for (const pane of panes.values()) {
    Object.assign(pane.term.options, termOptions());
    fitPane(pane);
  }
  send({ t: 'window', top: settings.alwaysOnTop, opacity: +settings.opacity, dark: !LIGHT_THEMES.includes(settings.theme) });
  applyEditorTheme();
}

// ---- panes and sessions ----

function fitPane(pane) {
  if (pane.term.element && pane.body.clientWidth && pane.body.clientHeight) pane.fit.fit();
}
const paneObserver = new ResizeObserver(entries => {
  for (const { target } of entries) {
    const pane = [...panes.values()].find(p => p.body === target);
    if (pane) fitPane(pane);
  }
});

function createPane(leaf) {
  const sid = leaf.sid;
  const term = new Terminal({ ...termOptions(), allowTransparency: true, allowProposedApi: true, windowsPty: { backend: 'conpty' } });
  const fit = new FitAddon.FitAddon(), search = new SearchAddon.SearchAddon();
  term.loadAddon(fit);
  term.loadAddon(search);
  const body = el('div', { className: 'term' });
  const title = el('span');
  const head = el('header', { draggable: true, hidden: true }, title, el('span', {},
    el('button', { title: 'Maximize or restore', onclick: () => toggleZoom(sid) }, '⛶'),
    el('button', { title: 'Close pane', onclick: () => closePane(sid) }, '×')));
  const element = el('div', { className: 'pane' }, head, body);
  const pane = { sid, term, fit, search, element, body, head, title, pid: 0, started: false, replaying: false, exited: false, enterAt: 0, logging: false };
  panes.set(sid, pane);
  paneObserver.observe(body);

  head.addEventListener('dragstart', e => e.dataTransfer.setData('pane', sid));
  element.addEventListener('dragover', e => { if (e.dataTransfer.types.includes('pane')) e.preventDefault(); });
  element.addEventListener('drop', e => { e.preventDefault(); swapPanes(e.dataTransfer.getData('pane'), sid); });
  element.addEventListener('focusin', () => setFocus(sid));
  body.addEventListener('contextmenu', e => { e.preventDefault(); setFocus(sid); paneMenu(e.clientX, e.clientY, pane); });

  // Returning false leaves the key to the browser, which copies or pastes natively.
  term.attachCustomKeyEventHandler(e => {
    if (!e.ctrlKey || e.altKey) return true;
    if (e.code === 'KeyV') return false;
    if (e.code === 'KeyC' && (e.shiftKey || term.hasSelection())) {
      if (e.type === 'keyup') term.clearSelection();
      return false;
    }
    return true;
  });
  term.onData(d => {
    if (pane.replaying) return; // answers to old terminal queries must not reach the shell
    if (pane.exited) { if (d === '\r') restartPane(pane); return; }
    if (d.includes('\r')) pane.enterAt = Date.now();
    send({ t: 'input', id: sid, d });
  });
  term.onBinary(d => send({ t: 'binary', id: sid, d }));
  term.onResize(({ cols, rows }) => { if (pane.started) send({ t: 'resize', id: sid, c: cols, r: rows }); });
  term.onBell(() => alertTab(pane, 'Bell'));
  term.parser.registerOscHandler(9, data => {
    if (!data.startsWith('9;')) return false;
    const leaf = leafOf(sid), cwd = data.slice(2);
    if (leaf && leaf.cwd !== cwd) {
      leaf.cwd = cwd;
      send({ t: 'cwd', id: sid, d: cwd });
      saveState();
      renderTabs();
      renderStatus();
    }
    return true;
  });
  term.parser.registerOscHandler(7701, data => {
    if (!pane.replaying) commandFinished(pane, new TextDecoder().decode(decode(data)));
    return true;
  });
  return pane;
}

/** Runs once the pane is in the page. attach=true reconnects to a running session. */
function startPane(pane, attach) {
  if (!pane.term.element) pane.term.open(pane.body);
  fitPane(pane);
  if (!connected) return;
  const leaf = leafOf(pane.sid);
  pane.started = true;
  pane.exited = false;
  if (attach) send({ t: 'attach', id: pane.sid, c: pane.term.cols, r: pane.term.rows });
  else send({ t: 'create', id: pane.sid, profile: profileOf(leaf.profileId), cwd: leaf.cwd ?? '', c: pane.term.cols, r: pane.term.rows });
}

function restartPane(pane) {
  send({ t: 'kill', id: pane.sid });
  pane.term.reset();
  startPane(pane, false);
}

/** how: 'kill' ends the process, 'detach' leaves it running in the broker. */
function disposePane(sid, how) {
  const pane = panes.get(sid);
  if (!pane) return;
  send({ t: how, id: sid });
  paneObserver.unobserve(pane.body);
  pane.term.dispose();
  pane.element.remove();
  panes.delete(sid);
}

function setFocus(sid) {
  const tab = tabOf(sid);
  if (!tab) return;
  if (tab.focus !== sid) { tab.focus = sid; saveState(); }
  for (const l of leaves(tab.root)) panes.get(l.sid)?.element.classList.toggle('focused', l.sid === sid);
  send({ t: 'watch', pid: currentPane()?.pid ?? 0 });
  renderStatus();
}

window.focusTerminal = () => currentPane()?.term.focus();

// ---- layout ----

function buildNode(node) {
  if (node.sid) return panes.get(node.sid).element;
  const first = el('div', { className: 'cell', style: `flex-grow:${node.ratio}` }, buildNode(node.a));
  const second = el('div', { className: 'cell', style: `flex-grow:${1 - node.ratio}` }, buildNode(node.b));
  const divider = el('div', {
    className: 'divider ' + node.dir, role: 'separator',
    onmousedown: down => {
      down.preventDefault();
      const box = divider.parentElement.getBoundingClientRect();
      const move = e => {
        const ratio = node.dir === 'row' ? (e.clientX - box.left) / box.width : (e.clientY - box.top) / box.height;
        node.ratio = Math.min(0.9, Math.max(0.1, ratio));
        first.style.flexGrow = node.ratio;
        second.style.flexGrow = 1 - node.ratio;
      };
      const up = () => { removeEventListener('mousemove', move); removeEventListener('mouseup', up); saveState(); };
      addEventListener('mousemove', move);
      addEventListener('mouseup', up);
    },
  });
  return el('div', { className: 'split ' + node.dir }, first, divider, second);
}

/** Rebuilds one tab's pane tree, creating and starting any pane that does not exist yet. */
function layout(tab, attach = false) {
  let view = views.get(tab.id);
  if (!view) {
    view = el('div', { className: 'view' });
    views.set(tab.id, view);
    $('#terminals').append(view);
  }
  const all = leaves(tab.root), fresh = [];
  for (const leaf of all) if (!panes.has(leaf.sid)) { createPane(leaf); fresh.push(leaf.sid); }
  if (!all.some(l => l.sid === tab.focus)) tab.focus = all[0].sid;
  if (!all.some(l => l.sid === tab.zoom)) delete tab.zoom;
  view.replaceChildren(tab.zoom ? panes.get(tab.zoom).element : buildNode(tab.root));
  for (const leaf of all) {
    const pane = panes.get(leaf.sid);
    pane.head.hidden = all.length < 2;
    pane.title.textContent = profileOf(leaf.profileId).name;
  }
  for (const sid of fresh) startPane(panes.get(sid), attach);
  if (tab.id === activeTab) setFocus(tab.focus);
}

function activate(id) {
  activeTab = id;
  const tab = current();
  delete tab.alert;
  for (const [tabId, view] of views) view.classList.toggle('active', tabId === id);
  renderTabs();
  setFocus(tab.focus);
  window.focusTerminal();
  saveState();
}

function addTab(tab, attach) {
  tabs.push(tab);
  activeTab = tab.id;
  layout(tab, attach);
  activate(tab.id);
  return tab;
}

function newTab(profileId = settings.defaultProfile, cwd) {
  const profile = profileOf(profileId);
  if (profile.admin && !info.admin) { send({ t: 'admin', profile: profile.id }); if (tabs.length) return; }
  const leaf = newLeaf(profile.admin && !info.admin ? 'auto' : profile.id, cwd);
  return addTab({ id: newId(), name: '', color: profile.color ?? '', icon: profile.icon ?? '', pinned: false, root: leaf, focus: leaf.sid });
}

/** Opens a tab on a session that is already running in the broker. */
function reattachTab(session) {
  if (panes.has(session.id)) return activate(tabOf(session.id).id);
  const profile = settings.profiles.find(p => p.name === session.title) ?? settings.profiles[0];
  const leaf = { sid: session.id, profileId: profile.id, cwd: session.directory };
  addTab({ id: newId(), name: '', color: profile.color ?? '', icon: profile.icon ?? '', pinned: false, root: leaf, focus: leaf.sid }, true);
}

/** Returns the tree with the leaf replaced; a null replacement collapses the split. */
function replaceNode(node, sid, replacement) {
  if (node.sid) return node.sid === sid ? replacement(node) : node;
  const a = replaceNode(node.a, sid, replacement), b = replaceNode(node.b, sid, replacement);
  if (!a) return b;
  if (!b) return a;
  node.a = a;
  node.b = b;
  return node;
}
const removeLeaf = (tab, sid) => tab.root = replaceNode(tab.root, sid, () => null);

function split(direction, profileId) {
  const tab = current(), leaf = leafOf(tab.focus);
  const profile = profileOf(profileId ?? leaf.profileId);
  if (profile.admin && !info.admin) { send({ t: 'admin', profile: profile.id }); return; }
  const added = newLeaf(profile.id, leaf.cwd); // same directory as the pane being split
  tab.root = replaceNode(tab.root, tab.focus, old => ({ dir: direction, ratio: 0.5, a: old, b: added }));
  delete tab.zoom;
  tab.focus = added.sid;
  layout(tab);
  window.focusTerminal();
  saveState();
}

function swapPanes(from, to) {
  const a = leafOf(from), b = leafOf(to);
  if (!a || !b || from === to) return;
  const copy = { ...a };
  Object.assign(a, b);
  Object.assign(b, copy);
  for (const tab of tabs) layout(tab);
  saveState();
}

/** targetId: another tab, or undefined for a new tab. */
function movePaneToTab(sid, targetId) {
  const source = tabOf(sid), target = tabs.find(t => t.id === targetId), leaf = leafOf(sid);
  if (!source || source === target) return;
  const only = leaves(source.root).length === 1;
  if (!target && only) return;
  if (!only) removeLeaf(source, sid);
  let destination = target;
  if (target) {
    target.root = { dir: 'row', ratio: 0.5, a: target.root, b: leaf };
    target.focus = sid;
  } else {
    destination = { id: newId(), name: '', color: '', icon: '', pinned: false, root: leaf, focus: sid };
    tabs.push(destination);
  }
  if (only) removeTab(source);
  else layout(source);
  layout(destination);
  activate(destination.id);
}

function toggleZoom(sid) {
  const tab = tabOf(sid);
  if (tab.zoom === sid) delete tab.zoom;
  else tab.zoom = sid;
  tab.focus = sid;
  layout(tab);
  window.focusTerminal();
}

async function closePane(sid, how = settings.closeAction) {
  const tab = tabOf(sid);
  if (leaves(tab.root).length === 1) return closeTab(tab.id, how);
  if (settings.confirmClose && how === 'kill' && !await confirmBox('Terminate this terminal session?', 'Terminate')) return;
  removeLeaf(tab, sid);
  disposePane(sid, how);
  layout(tab);
  window.focusTerminal();
  saveState();
}

function removeTab(tab) {
  const index = tabs.indexOf(tab);
  tabs.splice(index, 1);
  views.get(tab.id)?.remove();
  views.delete(tab.id);
  if (!tabs.length) { newTab(); return; }
  if (activeTab === tab.id) activate(tabs[Math.min(index, tabs.length - 1)].id);
  else { renderTabs(); saveState(); }
}

async function closeTab(id, how = settings.closeAction) {
  const tab = tabs.find(t => t.id === id);
  if (!tab) return;
  if (tab.pinned && !await confirmBox('This tab is pinned. Close it?', 'Close')) return;
  if (settings.confirmClose && how === 'kill' && !await confirmBox('Terminate the sessions in this tab?', 'Terminate')) return;
  for (const leaf of leaves(tab.root)) disposePane(leaf.sid, how);
  removeTab(tab);
}

const cloneNode = node => node.sid ? newLeaf(node.profileId, node.cwd) : { ...node, a: cloneNode(node.a), b: cloneNode(node.b) };

function duplicateTab(id) {
  const tab = tabs.find(t => t.id === id);
  const copy = { ...tab, id: newId(), pinned: false, root: cloneNode(tab.root) };
  delete copy.zoom;
  tabs.splice(tabs.indexOf(tab) + 1, 0, copy);
  activeTab = copy.id;
  layout(copy);
  activate(copy.id);
}

const sortPinned = () => tabs.sort((a, b) => b.pinned - a.pinned);

function togglePin(tab) {
  tab.pinned = !tab.pinned;
  sortPinned();
  renderTabs();
  saveState();
}

function moveTab(id, beforeId) {
  const from = tabs.findIndex(t => t.id === id), to = tabs.findIndex(t => t.id === beforeId);
  if (from < 0 || to < 0 || from === to) return;
  tabs.splice(to, 0, ...tabs.splice(from, 1));
  sortPinned();
  renderTabs();
  saveState();
}

function tabName(tab) {
  if (tab.name) return tab.name;
  const leaf = leaves(tab.root).find(l => l.sid === tab.focus) ?? leaves(tab.root)[0];
  const folder = leaf.cwd?.replace(/\\+$/, '').split('\\').pop();
  return profileOf(leaf.profileId).name + (folder ? ` · ${folder}` : '');
}

async function renameTab(tab) {
  const preset = COLORS.some(([c]) => c === tab.color);
  const result = await ask('Tab appearance', [
    { key: 'name', label: 'Name (empty = automatic)', value: tab.name },
    { key: 'icon', label: 'Icon', type: 'select', value: tab.icon, options: ICONS.map(i => [i, i || 'None']) },
    { key: 'color', label: 'Color', type: 'select', value: preset ? tab.color : 'custom', options: [...COLORS, ['custom', 'Custom HEX below']] },
    { key: 'hex', label: 'Custom HEX (#rrggbb)', value: preset ? '' : tab.color },
  ]);
  window.focusTerminal();
  if (!result) return;
  if (result.color === 'custom' && !isHex(result.hex)) return toast('A HEX color looks like #3b8eea.');
  Object.assign(tab, { name: result.name.trim(), icon: result.icon, color: result.color === 'custom' ? result.hex : result.color });
  renderTabs();
  saveState();
}

function tabMenu(x, y, tab) {
  showMenu(x, y, [
    ['Rename, color, icon…', () => renameTab(tab)],
    ['Duplicate', () => duplicateTab(tab.id)],
    [tab.pinned ? 'Unpin' : 'Pin', () => togglePin(tab)],
    null,
    ['Close and terminate', () => closeTab(tab.id, 'kill')],
    ['Close, keep sessions running', () => closeTab(tab.id, 'detach')],
  ]);
}

function renderTabs() {
  $('#tabs').replaceChildren(...tabs.map(tab => el('div', {
    className: 'tab' + (tab.id === activeTab ? ' active' : '') + (tab.alert ? ' alert' : ''),
    role: 'tab', tabIndex: 0, draggable: true, title: tabName(tab), 'aria-selected': String(tab.id === activeTab),
    style: isHex(tab.color) ? `border-top-color:${tab.color}` : '',
    onclick: () => activate(tab.id),
    ondblclick: () => renameTab(tab),
    onkeydown: e => { if (e.key === 'Enter') activate(tab.id); },
    onauxclick: e => { if (e.button === 1) closeTab(tab.id); },
    oncontextmenu: e => { e.preventDefault(); tabMenu(e.clientX, e.clientY, tab); },
    ondragstart: e => e.dataTransfer.setData('tab', tab.id),
    ondragover: e => e.preventDefault(),
    ondrop: e => {
      e.preventDefault();
      const pane = e.dataTransfer.getData('pane');
      if (pane) movePaneToTab(pane, tab.id);
      else moveTab(e.dataTransfer.getData('tab'), tab.id);
    },
  },
    tab.pinned ? el('span', { title: 'Pinned' }, '📌') : null,
    tab.icon ? el('span', {}, tab.icon) : null,
    el('span', { className: 'label' }, tabName(tab)),
    el('button', { title: 'Close tab', onclick: e => { e.stopPropagation(); closeTab(tab.id); } }, '×'))));
}

let lastStats = '';
function renderStatus() {
  const tab = current(), leaf = tab && leafOf(tab.focus), pane = currentPane();
  if (!leaf) return;
  $('#status').replaceChildren(...[
    profileOf(leaf.profileId).name,
    settings.showPath && leaf.cwd,
    settings.showPid && pane?.pid ? `PID ${pane.pid}` : '',
    settings.showStats && lastStats,
    pane?.logging && '● Logging',
    info.admin && 'Administrator: changes are not saved',
    settings.showClock && new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
  ].filter(Boolean).map(text => el('span', {}, text)));
}

// ---- events from shells ----

function alertTab(pane, reason) {
  const tab = tabOf(pane.sid);
  if (!tab) return;
  if (tab.id !== activeTab) { tab.alert = true; renderTabs(); }
  send({ t: 'notify', title: tabName(tab), text: reason });
}

const SENSITIVE = /password|passwd|pwd=|secret|token|apikey|api_key|-asplaintext|connectionstring/i;
function commandFinished(pane, command) {
  if (pane.enterAt && settings.notifySeconds > 0 && Date.now() - pane.enterAt > settings.notifySeconds * 1000)
    alertTab(pane, 'Command finished');
  pane.enterAt = 0;
  if (!settings.saveHistory || SENSITIVE.test(command)) return;
  commandHistory = [command, ...commandHistory.filter(c => c !== command)].slice(0, 1000);
  send({ t: 'save', kind: 'history', data: commandHistory });
}

function typeInto(text, run) {
  const pane = currentPane();
  if (!pane) return;
  pane.term.paste(text); // bracketed paste: multi-line text is not run line by line
  if (run) send({ t: 'input', id: pane.sid, d: '\r' });
  pane.term.focus();
}

function bufferText(term) {
  const buffer = term.buffer.active, lines = [];
  for (let i = 0; i < buffer.length; i++) {
    const line = buffer.getLine(i), text = line.translateToString(true);
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join('\r\n').trimEnd() + '\r\n';
}

function paneMenu(x, y, pane) {
  const selection = pane.term.getSelection();
  showMenu(x, y, [
    ['Copy', () => { if (selection) send({ t: 'copy', text: selection }); }, 'Ctrl+C'],
    ['Paste', () => send({ t: 'paste', id: pane.sid }), 'Ctrl+V'],
    ['Select all', () => pane.term.selectAll()],
    ['Search…', () => openSearch()],
    null,
    ['Split right', () => split('row')],
    ['Split down', () => split('col')],
    ['Maximize or restore', () => toggleZoom(pane.sid)],
    ['Move to new tab', () => movePaneToTab(pane.sid)],
    null,
    ['Clear', () => pane.term.clear()],
    ['Export output…', () => send({ t: 'export', name: 'terminal.txt', text: bufferText(pane.term) })],
    [pane.logging ? 'Stop logging' : 'Log to file…', () => send({ t: 'log', id: pane.sid, on: !pane.logging })],
    null,
    ['Close pane, terminate', () => closePane(pane.sid, 'kill')],
    ['Close pane, keep running', () => closePane(pane.sid, 'detach')],
  ]);
}

// ---- messages from the host ----

const decode = base64 => Uint8Array.from(atob(base64), c => c.charCodeAt(0));

function setPid(pane, pid) {
  pane.pid = pid;
  if (pane === currentPane()) { send({ t: 'watch', pid }); renderStatus(); }
}

const protectWaiting = new Map();
/** Encrypts a value for the current Windows user (DPAPI) before it is stored. */
const protect = value => new Promise(resolve => {
  const ref = newId();
  protectWaiting.set(ref, resolve);
  send({ t: 'protect', ref, value });
});

const handlers = {
  init(m) {
    info = m;
    settings = { ...structuredClone(DEFAULTS), ...(m.settings ?? {}) };
    if (!settings.profiles?.length) settings.profiles = structuredClone(DEFAULTS.profiles);
    commandHistory = Array.isArray(m.history) ? m.history : [];
    backgroundData = m.image;
    saveSettings(); // tells the host about keepSessions and minimizeToTray
    applyAppearance();
  },
  connected() {
    connected = true;
    $('#banner').hidden = true;
    restoreEditor(info.state?.editor);
    if (info.profile) {
      const profile = profileOf(info.profile);
      const leaf = newLeaf(profile.id);
      addTab({ id: newId(), name: '', color: profile.color ?? '', icon: profile.icon ?? '', pinned: false, root: leaf, focus: leaf.sid });
    } else if (info.state?.tabs?.length) {
      tabs = info.state.tabs;
      activeTab = tabs.some(t => t.id === info.state.active) ? info.state.active : tabs[0].id;
      for (const tab of tabs) layout(tab, true);
      activate(activeTab);
    } else newTab();
  },
  reconnected() {
    connected = true;
    $('#banner').hidden = true;
    for (const pane of panes.values()) { pane.term.reset(); startPane(pane, true); }
  },
  lost() {
    connected = false;
    const banner = $('#banner');
    banner.replaceChildren('The session service stopped; its terminals have ended. ',
      el('button', { onclick: () => send({ t: 'reconnect' }) }, 'Restart sessions'));
    banner.hidden = false;
  },
  output(m, pane) { pane.term.write(decode(m.d), () => send({ t: 'ack' })); },
  replay(m, pane) {
    setPid(pane, m.pid);
    pane.replaying = true;
    pane.term.write(decode(m.d), () => { pane.replaying = false; send({ t: 'ack' }); });
  },
  created(m, pane) {
    if (m.error) {
      pane.exited = true;
      pane.term.write(`\r\nCould not start: ${m.error}\r\nPress Enter to try again.\r\n`);
    } else setPid(pane, m.pid);
  },
  // The saved session is gone (reboot, sign-out, or it was terminated): start a fresh one.
  missing(m, pane) {
    pane.term.write('\x1b[90m[previous session ended; started a new one]\x1b[0m\r\n');
    startPane(pane, false);
  },
  exit(m, pane) {
    pane.exited = true;
    pane.term.write(`\r\n[process exited with code ${m.code}] Press Enter to restart.\r\n`);
  },
  detached(m, pane) { pane.term.write('\r\n[this session was opened in another window]\r\n'); },
  logging(m, pane) { pane.logging = m.on; renderStatus(); },
  paste(m, pane) { pane.term.paste(m.text); pane.term.focus(); },
  stats(m) { lastStats = `CPU ${m.cpu}% · ${m.memory} MB`; renderStatus(); },
  error(m) { toast(m.text); },
  protected(m) { protectWaiting.get(m.ref)?.(m.value); protectWaiting.delete(m.ref); },
};

// Messages about one terminal; anything for a pane that is already closed is only acknowledged.
const PER_PANE = ['output', 'replay', 'created', 'missing', 'exit', 'detached', 'logging', 'paste'];
host.addEventListener('message', ({ data: m }) => {
  const pane = panes.get(m.id);
  if (PER_PANE.includes(m.t) && !pane) {
    if (m.t === 'output' || m.t === 'replay') send({ t: 'ack' });
    return;
  }
  handlers[m.t]?.(m, pane);
});
