'use strict';
// Small DOM helpers. All user-provided text goes through textContent, never innerHTML.
const host = window.chrome.webview;
const send = message => host.postMessage(JSON.stringify(message));
const $ = selector => document.querySelector(selector);
const newId = () => crypto.randomUUID();

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null) continue;
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (key === 'style') node.style.cssText = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false && c !== ''));
  return node;
}

let toastTimer;
function toast(text) {
  const box = $('#toast');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => box.hidden = true, 5000);
}

function hideMenu() { $('#menu').hidden = true; }
/** items: [label, action, hint] or null for a separator. */
function showMenu(x, y, items) {
  const menu = $('#menu');
  menu.replaceChildren(...items.map(item => item === null ? el('hr') :
    el('button', { role: 'menuitem', onclick: () => { hideMenu(); item[1](); } }, el('span', {}, item[0]), el('small', {}, item[2] ?? ''))));
  menu.hidden = false;
  menu.style.left = Math.min(x, innerWidth - menu.offsetWidth - 4) + 'px';
  menu.style.top = Math.min(y, innerHeight - menu.offsetHeight - 4) + 'px';
  menu.querySelector('button')?.focus();
}
addEventListener('mousedown', e => { if (!$('#menu').contains(e.target)) hideMenu(); });

let onModalClose;
function openModal(title, ...content) {
  if (!$('#modal').hidden) closeModal();
  $('#dialog').replaceChildren(el('h2', {}, title), ...content.flat());
  $('#modal').hidden = false;
  $('#dialog').querySelector('input,select,textarea,button')?.focus();
}
function closeModal(result = null) {
  if ($('#modal').hidden) return;
  $('#modal').hidden = true;
  $('#dialog').replaceChildren();
  const done = onModalClose;
  onModalClose = undefined;
  if (done) done(result);
  else window.focusTerminal?.();
}

/** fields: {key, label, value, type: 'text'|'checkbox'|'select'|'textarea', options}. Resolves to values or null. */
function ask(title, fields, okLabel = 'OK') {
  return new Promise(resolve => {
    const inputs = fields.map(f => {
      if (f.type === 'select') return el('select', {}, f.options.map(([value, text]) => el('option', { value, selected: value === f.value }, text)));
      if (f.type === 'textarea') return el('textarea', { rows: 3, value: f.value ?? '', spellcheck: false });
      return el('input', { type: f.type ?? 'text', value: f.value ?? '', checked: !!f.value, spellcheck: false });
    });
    const accept = () => closeModal(Object.fromEntries(fields.map((f, i) => [f.key, f.type === 'checkbox' ? inputs[i].checked : inputs[i].value])));
    openModal(title,
      el('div', { className: 'scroll', onkeydown: e => { if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') accept(); } },
        fields.map((f, i) => el('label', { className: 'field' }, el('span', {}, f.label), inputs[i]))),
      el('div', { className: 'buttons' }, el('button', { onclick: () => closeModal() }, 'Cancel'), el('button', { onclick: accept }, okLabel)));
    onModalClose = resolve;
  });
}

function confirmBox(text, okLabel = 'OK') {
  return new Promise(resolve => {
    const ok = el('button', { onclick: () => closeModal(true) }, okLabel);
    openModal('Confirm', el('div', { className: 'scroll', style: 'white-space:pre-wrap' }, text),
      el('div', { className: 'buttons' }, el('button', { onclick: () => closeModal() }, 'Cancel'), ok));
    onModalClose = result => resolve(!!result);
    ok.focus();
  });
}

/** Filterable list. items: {label, hint, run, extra: [[label, action]]}. */
function picker(title, items, placeholder = 'Type to filter') {
  let shown = items, selected = 0;
  const list = el('div', { className: 'scroll' });
  const choose = item => { closeModal(); item.run(); };
  const draw = () => {
    list.replaceChildren(...shown.slice(0, 200).map((item, i) =>
      el('div', { className: 'item' + (i === selected ? ' selected' : ''), onclick: () => choose(item) },
        el('span', { className: 'main', title: item.label }, item.label), el('small', {}, item.hint ?? ''),
        (item.extra ?? []).map(([label, action]) => el('button', { onclick: e => { e.stopPropagation(); action(); } }, label)))));
    if (!shown.length) list.append(el('div', { className: 'item' }, 'Nothing here yet.'));
    list.children[selected]?.scrollIntoView({ block: 'nearest' });
  };
  const input = el('input', {
    placeholder, spellcheck: false,
    oninput: () => {
      const words = input.value.toLowerCase().split(/\s+/);
      shown = items.filter(i => words.every(w => (i.label + ' ' + (i.hint ?? '')).toLowerCase().includes(w)));
      selected = 0;
      draw();
    },
    onkeydown: e => {
      if (e.key === 'ArrowDown') selected = Math.min(selected + 1, shown.length - 1);
      else if (e.key === 'ArrowUp') selected = Math.max(selected - 1, 0);
      else if (e.key === 'Enter') { e.preventDefault(); if (shown[selected]) choose(shown[selected]); return; }
      else return;
      e.preventDefault();
      draw();
    },
  });
  openModal(title, input, list);
  draw();
  input.focus();
}
