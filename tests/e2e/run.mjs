// End-to-end test: starts the built app with a temporary data folder and drives its page over the
// WebView2 debugging port. Needs Node 22+. Usage: node tests/e2e/run.mjs [path-to-exe]
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const exe = resolve(process.argv[2] ?? 'src/Basira.App/bin/Release/net10.0-windows/Basira-PowerShell.exe');
const data = mkdtempSync(join(tmpdir(), 'basira-e2e-'));
const env = { ...process.env, BASIRA_DATA_DIR: data, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-port=9333' };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

let app, ws, cdp, failures = 0, passes = 0;
const errors = [];

async function launch() {
  app = spawn(exe, { env, stdio: 'ignore' });
  let page;
  for (let i = 0; i < 100 && !page; i++) {
    await sleep(200);
    try { page = (await (await fetch('http://127.0.0.1:9333/json')).json()).find(p => p.url.startsWith('https://basira.local/')); } catch { }
  }
  if (!page) throw new Error('the app did not start');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise(r => ws.onopen = r);
  let id = 0;
  const pending = new Map();
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') errors.push(m.params.entry.text);
    pending.get(m.id)?.(m);
  };
  cdp = (method, params = {}) => new Promise((done, failed) => {
    const timer = setTimeout(() => failed(new Error(`no answer from the page: ${params.expression ?? method}`)), 30000);
    pending.set(++id, m => { clearTimeout(timer); done(m); });
    ws.send(JSON.stringify({ id, method, params }));
  });
  await cdp('Runtime.enable');
  await cdp('Log.enable');
  // The target can be listed before its scripts have run.
  for (let i = 0; i < 100; i++) {
    const reply = await cdp('Runtime.evaluate', { expression: 'typeof connected !== "undefined" && connected', returnByValue: true });
    if (reply.result?.result?.value === true) return;
    await sleep(200);
  }
  throw new Error('the page did not finish loading');
}

async function js(expression) {
  const reply = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (reply.result.exceptionDetails) throw new Error(reply.result.exceptionDetails.exception?.description ?? expression);
  return reply.result.result.value;
}
async function until(expression, what = expression, seconds = 20) {
  for (let i = 0; i < seconds * 10; i++) {
    if (await js(expression)) return;
    await sleep(100);
  }
  throw new Error(`timed out: ${what}`);
}
const screen = () => js(`(() => { const t = currentPane().term, b = t.buffer.active; return [...Array(b.length).keys()].map(i => b.getLine(i).translateToString(true)).join('\\n').trimEnd(); })()`);
const see = (text, seconds) => until(`(() => { const p = currentPane(); if (!p) return false; return bufferText(p.term).includes(${JSON.stringify(text)}); })()`, `"${text}" on screen`, seconds);
const ready = () => until(`connected && !!currentPane()?.pid && /PS [A-Z]:/.test(bufferText(currentPane().term))`, 'a shell prompt', 40);
const type = text => cdp('Input.insertText', { text });
async function key(code, keyName, vk, modifiers = 0, text) { // modifiers: 1 Alt, 2 Ctrl, 8 Shift
  await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', code, key: keyName, windowsVirtualKeyCode: vk, modifiers, text });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', code, key: keyName, windowsVirtualKeyCode: vk, modifiers });
}
const enter = () => key('Enter', 'Enter', 13, 0, '\r');
const run = async command => { await js('currentPane().term.focus()'); await type(command); await enter(); };
async function shot(name) {
  const reply = await cdp('Page.captureScreenshot');
  if (process.env.E2E_SHOTS) writeFileSync(join(process.env.E2E_SHOTS, name + '.png'), Buffer.from(reply.result.data, 'base64'));
}
async function close() {
  const exited = new Promise(r => app.once('exit', r));
  js(`send({ t: 'close' })`).catch(() => { });
  await Promise.race([exited, sleep(10000).then(() => { throw new Error('the app did not close'); })]);
  ws.close();
  await sleep(1000);
}
async function check(name, body) {
  try { await body(); passes++; console.log('PASS', name); }
  catch (error) {
    failures++;
    console.log('FAIL', name, '\n     ', error.message);
    try { console.log((await screen()).split('\n').slice(-8).join('\n')); } catch { }
    try { await js('closeModal(); hideMenu()'); } catch { }
  }
}
const assert = (condition, message) => { if (!condition) throw new Error(message); };

try {
  await launch();
  let firstPid, keptPid;
  const script = join(data, "o'brien script.ps1");

  await check('starts a real PowerShell 7 session', async () => {
    await ready();
    await run(`'ver=' + $PSVersionTable.PSVersion.Major + ' cols=' + [Console]::WindowWidth`);
    await see(`ver=7 cols=${await js('currentPane().term.cols')}`);
    firstPid = await js('currentPane().pid');
  });

  await check('Ctrl+C interrupts a running command', async () => {
    await run('Start-Sleep 60');
    await sleep(800);
    await key('KeyC', 'c', 67, 2);
    await sleep(1000); // Ctrl+C flushes pending input, so wait for the prompt
    await run(`'inter' + 'rupted'`);
    await see('interrupted');
  });

  await check('directory is tracked and history recorded', async () => {
    await run('cd C:\\Windows');
    await until(`leafOf(current().focus).cwd === 'C:\\\\Windows'`, 'cwd');
    await until(`commandHistory.includes('cd C:\\\\Windows')`, 'history');
    await run(`$apiKey = 'x'`);
    await sleep(800);
    assert(!await js(`commandHistory.some(c => c.includes('apiKey'))`), 'a sensitive command was saved');
  });

  await check('new tab by shortcut has its own process; rename, color, pin, reorder, duplicate', async () => {
    await key('KeyT', 'T', 84, 10);
    await until('tabs.length === 2', 'second tab');
    await ready();
    assert(await js('currentPane().pid') !== firstPid, 'same process');
    await run(`$only = 'tab2'; 'v=' + $only`);
    await see('v=tab2');
    await key('F2', 'F2', 113);
    await until(`!$('#modal').hidden`, 'rename dialog');
    await js(`(() => { const i = document.querySelectorAll('#dialog input, #dialog select'); i[0].value = 'Server <b>'; i[2].value = 'custom'; i[3].value = '#12ab34'; document.querySelector('#dialog .buttons button:last-child').click(); })()`);
    await until(`current().name === 'Server <b>' && current().color === '#12ab34'`, 'rename applied');
    assert(await js(`[...document.querySelectorAll('#tabs .label')].some(l => l.textContent === 'Server <b>')`), 'name not shown as text');
    await js('togglePin(current())');
    assert(await js('tabs[0].name') === 'Server <b>', 'pinned tab should come first');
    await js('togglePin(current()); moveTab(tabs[0].id, tabs[1].id)');
    assert(await js('tabs[1].name') === 'Server <b>', 'reorder');
    await js('duplicateTab(current().id)');
    await until('tabs.length === 3');
    await ready();
    await run(`'isolated=' + [string]::IsNullOrEmpty($only)`);
    await see('isolated=True');
    await js(`closeTab(current().id, 'kill')`);
    await until('tabs.length === 2');
  });

  await check('split, same directory, resize, move, maximize, close pane', async () => {
    await js(`activate(tabs.find(t => !t.name).id)`);
    await key('Equal', '+', 187, 9);
    await until('leaves(current().root).length === 2', 'split');
    await ready();
    await run(`'here=' + $PWD.Path`);
    await see('here=C:\\Windows');
    await js(`split('col')`);
    await until('leaves(current().root).length === 3');
    await ready();
    const sizes = await js(`leaves(current().root).map(l => panes.get(l.sid).term.cols)`);
    const full = await js(`Math.max(...[...panes.values()].map(p => p.term.cols))`);
    assert(sizes.every(c => c > 10 && c < full), 'panes did not shrink: ' + sizes);
    await shot('splits');
    await js('toggleZoom(current().focus)');
    await until(`currentPane().term.cols > ${sizes[2]}`, 'maximized pane is wider');
    await js('toggleZoom(current().focus)');
    const before = await js('leaves(current().root).map(l => l.sid)');
    await js(`swapPanes('${before[0]}', '${before[2]}')`);
    assert(await js('leaves(current().root)[0].sid') === before[2], 'swap');
    await js(`movePaneToTab('${before[2]}')`);
    await until('tabs.length === 3 && leaves(current().root).length === 1', 'moved to new tab');
    await js(`closeTab(current().id, 'kill')`);
    await js(`activate(tabs.find(t => leaves(t.root).length === 2).id)`);
    await js(`closePane(current().focus, 'kill')`);
    await until('leaves(current().root).length === 1');
  });

  await check('profiles: cmd, startup command, encrypted environment value, bad executable', async () => {
    await js(`newTab('cmd')`);
    await see('Microsoft Windows');
    await run('echo cmd-%OS%');
    await see('cmd-Windows_NT');
    await js(`closeTab(current().id, 'kill')`);
    await js(`(async () => {
      const value = await protect('s3cret-value');
      settings.profiles.push({ id: 'p', name: 'Custom', exe: 'powershell', args: '-NoProfile', dir: '%WINDIR%', command: "'started:' + $env:BASIRA_SECRET", env: [{ name: 'BASIRA_SECRET', value }], color: '#ff0000', icon: '⭐' });
      settings.profiles.push({ id: 'broken', name: 'Broken', exe: 'C:\\\\nope\\\\x.exe' });
      saveSettings();
      newTab('p');
    })()`);
    await see('started:s3cret-value', 40);
    const saved = readFileSync(join(data, 'settings.json'), 'utf8');
    assert(!saved.includes('s3cret-value') && saved.includes('dpapi:'), 'secret stored in clear text');
    assert(await js(`current().color === '#ff0000' && current().icon === '⭐'`), 'profile color and icon');
    await js(`closeTab(current().id, 'kill'); newTab('broken')`);
    await until(`!$('#toast').hidden && $('#toast').textContent.includes('Executable not found')`, 'error shown');
    await js(`closeTab(current().id, 'kill')`);
  });

  await check('themes and appearance apply', async () => {
    const themes = await js('Object.keys(THEMES)');
    assert(themes.length === 9, 'nine themes');
    for (const theme of themes) await js(`settings.theme = '${theme}'; applyAppearance()`);
    await js(`Object.assign(settings, { theme: 'Dracula', fontSize: 16, cursorStyle: 'bar', opacity: 95, alwaysOnTop: true }); saveSettings(); applyAppearance()`);
    assert(await js(`currentPane().term.options.theme.background === '#282a36' && currentPane().term.options.fontSize === 16`), 'not applied to terminal');
    await js('openSettings()');
    await shot('settings');
    for (const section of await js('Object.keys(SECTIONS)')) await js(`openSettings('${section}')`);
    await js('closeModal()');
  });

  await check('command palette, search, history, snippets, workspaces', async () => {
    await key('KeyP', 'P', 80, 10);
    await until(`!$('#modal').hidden`, 'palette');
    await type('split right');
    await enter();
    await until('leaves(current().root).length === 2', 'palette ran the action');
    await ready();
    await js(`closePane(current().focus, 'kill')`);
    await until('leaves(current().root).length === 1');
    await run(`'needle-' + 'in-haystack'`);
    await see('needle-in-haystack');
    await js(`openSearch(); $('#searchText').value = 'needle-in'; find(false)`);
    assert(await js(`currentPane().term.getSelection() === 'needle-in'`), 'search did not select');
    await js('closeSearch(); currentPane().term.clearSelection(); openHistory()');
    assert(await js(`document.querySelectorAll('#dialog .item').length > 1`), 'history empty');
    await js('closeModal()');
    await js(`settings.snippets = [{ name: 'hello', command: "'snip-' + 'pet'" }]; openSnippets()`);
    await js(`[...document.querySelectorAll('#dialog .item')].find(i => i.textContent.startsWith('hello')).click()`);
    await enter();
    await see('snip-pet');
    const count = await js('tabs.length');
    await js(`saveWorkspace(); true`); // resolves only once the dialog is answered
    await js(`document.querySelector('#dialog input').value = 'w'; document.querySelector('#dialog .buttons button:last-child').click()`);
    await until(`settings.workspaces.length === 1`, 'workspace saved');
    await js('openWorkspace(settings.workspaces[0])');
    await until(`tabs.length === ${count * 2}`, 'workspace opened');
    while (await js('tabs.length') > count) await js(`closeTab(tabs.at(-1).id, 'kill')`);
  });

  await check('editor: highlight, open-state, unsaved marker, find, zoom', async () => {
    await key('KeyE', 'E', 69, 10);
    await until(`!!editor && docs.length === 1`, 'editor', 30);
    await js(`editor.focus(); docs[0].model.setValue("function Get-Thing { 'x' }\\n")`);
    await until(`isDirty(docs[0])`, 'dirty');
    await sleep(500);
    assert(await js(`document.querySelector('#editorHost .view-lines').textContent.includes('function')`), 'text not rendered');
    assert(await js(`new Set([...document.querySelectorAll('#editorHost .view-line span span')].map(s => s.className)).size > 1`), 'no syntax colouring');
    const size = await js('settings.editorFontSize');
    await key('Equal', '=', 187, 2);
    await until(`settings.editorFontSize === ${size + 1}`, 'zoom');
    await js(`editor.getAction('actions.find').run()`);
    await until(`!!document.querySelector('#editorHost .find-widget.visible')`, 'find widget');
    await shot('editor');
    await js(`docs[0].saved = docs[0].model.getAlternativeVersionId(); reportDirty(); toggleEditor(false)`);
  });

  await check('closing the window keeps sessions; reopening restores tabs and reattaches', async () => {
    await js(`activate(tabs.find(t => t.name === 'Server <b>').id)`);
    keptPid = await js('currentPane().pid');
    await run(`$kept = 'still-here'`);
    await sleep(800);
    const names = await js('tabs.map(t => t.name)');
    await close();
    assert(alive(keptPid), 'session ended with the window');
    // Put a script into the saved editor state, as if it had been open.
    writeFileSync(script, "Write-Output ('from-' + 'script')\n");
    const stateFile = join(data, 'state-0.json');
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    state.editor = { open: true, docs: [{ path: script }] };
    writeFileSync(stateFile, JSON.stringify(state));
    await launch();
    await until('connected && tabs.length === 2 && !!currentPane()?.pid', 'restored', 40);
    assert(JSON.stringify(await js('tabs.map(t => t.name)')) === JSON.stringify(names), 'tab names');
    assert(await js('currentPane().pid') === keptPid, 'not the same process');
    await see(`$kept = 'still-here'`);
    await run(`'back=' + $kept`);
    await see('back=still-here');
    assert(await js(`settings.theme === 'Dracula' && settings.fontSize === 16`), 'settings not restored');
  });

  await check('editor: restores a file, runs it, saves it', async () => {
    await until(`docs.length === 1 && docs[0].path.endsWith('script.ps1')`, 'file restored', 30);
    await js('editor.focus()');
    await key('F5', 'F5', 116);
    await see('from-script');
    await js(`editor.focus(); docs[0].model.setValue("Write-Output 'edited'\\n")`);
    await key('KeyS', 's', 83, 2);
    await until('!isDirty(docs[0])', 'saved');
    assert(readFileSync(script, 'utf8') === "Write-Output 'edited'\n", 'file content');
    await js('toggleEditor(false)');
  });

  await check('a second window opens with its own layout', async () => {
    await js(`send({ t: 'newWindow' })`);
    for (let i = 0; i < 150 && !existsSync(join(data, 'state-1.json')); i++) await sleep(200);
    assert(existsSync(join(data, 'state-1.json')), 'no second layout');
    const second = execFileSync('powershell.exe', ['-NoProfile', '-Command',
      `Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid}" | Where-Object { $_.Name -eq 'Basira-PowerShell.exe' -and $_.CommandLine -notlike '*--broker*' } | ForEach-Object ProcessId`]).toString().trim();
    assert(second, 'second window process not found');
    process.kill(+second);
  });

  await check('detach keeps a session; the session list reopens and terminates it', async () => {
    await js(`closeTab(current().id, 'detach')`);
    await until('tabs.length === 1');
    assert(alive(keptPid), 'detach killed it');
    await js(`send({ t: 'list' })`);
    await until(`!$('#modal').hidden && $('#dialog').textContent.includes('PID ${keptPid}')`, 'session listed');
    await js(`[...document.querySelectorAll('#dialog .item')].find(i => i.textContent.includes('PID ${keptPid}')).click()`);
    await until(`tabs.length === 2 && currentPane().pid === ${keptPid}`, 'reattached');
    await run(`'again=' + $kept`);
    await see('again=still-here');
    await js(`closeTab(current().id, 'kill')`);
    await sleep(1500);
    assert(!alive(keptPid), 'still running after terminate');
  });

  await check('a crashed session service is reported and can be restarted', async () => {
    const shell = await js('currentPane().pid');
    // The service is the parent of the shell this run created.
    const broker = +execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${shell}").ParentProcessId`]).toString().trim();
    assert(broker > 0, 'could not find the session service');
    process.kill(broker);
    await until(`!$('#banner').hidden`, 'banner');
    await sleep(2000);
    assert(!alive(shell), 'orphaned shell left behind');
    await js(`document.querySelector('#banner button').click()`);
    await until(`connected && currentPane().pid !== ${shell}`, 'restarted', 40);
    await run(`'fresh-' + 'shell'`);
    await see('fresh-shell');
  });

  await check('with keep-running off, closing the window ends the sessions', async () => {
    await js(`settings.keepSessions = false; saveSettings()`);
    const pid = await js('currentPane().pid');
    await close();
    await sleep(1500);
    assert(!alive(pid), 'session survived');
  });

  await check('no script or security-policy errors', async () => assert(!errors.length, errors.join('\n      ')));
} catch (error) {
  failures++;
  console.log('FAIL (aborted)', error.message);
} finally {
  if (app && app.exitCode === null) app.kill();
  try { execFileSync(exe, ['--stop-broker'], { env, timeout: 15000 }); } catch { }
  await sleep(1000);
  try { rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { console.log('left behind:', data); }
  console.log(`\n${passes} passed, ${failures} failed`);
  process.exit(failures ? 1 : 0);
}
