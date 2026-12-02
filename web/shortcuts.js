'use strict';
/* Phase 8: keyboard shortcuts and the list that shows them. (Enter / Shift+Enter in the message box and Ctrl+L for the model picker already existed.) */
const MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
const SHORTCUTS = [
  ['Navigation', [
    ['N', 'New chat'], ['K', 'Search your chats'], ['L', 'Choose a model'], ['I', 'Jump to the message box'], ['B', 'Show or hide the chat list'], ['.', 'Show or hide the settings panel'], [',', 'Open Settings'], ['/', 'Show this list'],
    ['Alt+1 ... 7', 'Chat, Server, Models, Discover, Library, Compare, Settings'] ]],
  ['In a chat', [
    ['Enter', 'Send the message'], ['Shift+Enter', 'New line'], ['Mod+Enter', 'Send (also while editing a message)'], ['Esc', 'Stop the reply that is being written'],
    ['Up', 'In an empty message box: edit your last message'], ['Mod+Shift+Enter', 'Regenerate the last reply'], ['Mod+Shift+C', 'Copy the last reply'], ['Mod+Shift+Space', 'Dictate with the microphone'], ['Mod+Shift+E', 'Eject the loaded model'] ]],
  ['Windows and dialogs', [['Esc', 'Close a dialog'], ['?', 'Show this list (when not typing)']]],
];
const keyLabel = k => k.replace(/Mod\+/g, MAC ? '\u2318' : 'Ctrl+').replace(/^([A-Z.,\/])$/, (m, c) => (MAC ? '\u2318' : 'Ctrl+') + c).replace('Shift+', MAC ? '\u21E7' : 'Shift+').replace('Alt+', MAC ? '\u2325' : 'Alt+');
function showShortcuts() {
  $('#keysBody').innerHTML = SHORTCUTS.map(([g, rows]) => `<div class="keys-group"><h4>${g}</h4>${rows.map(([k, d]) => `<div class="keys-row"><span>${esc(d)}</span><span class="kbds">${esc(keyLabel(k)).split('+').map(x => `<kbd>${x}</kbd>`).join('+').replace(/\+(?=<kbd>[^<]*<\/kbd>$)/, '+')}</span></div>`).join('')}</div>`).join('') + `<div class="hint">In a web browser the browser keeps a few of these for itself (for example Ctrl+N); they work in the desktop app.</div>`;
  $('#keysModal').classList.remove('hidden');
}
const hideKeys = () => $('#keysModal').classList.add('hidden');
$('#keysClose').onclick = hideKeys;
$('#keysModal').addEventListener('mousedown', e => { if (e.target.id === 'keysModal') hideKeys(); });
$('#app_keys').onclick = showShortcuts;

document.addEventListener('keydown', e => {
  const t = e.target, typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable, mod = MAC ? e.metaKey : e.ctrlKey, k = e.key;
  const open = $$('.modal-wrap:not(.hidden)'), modal = open.length > 0;
  if (k === 'Escape') { if ($('#keysModal') && !$('#keysModal').classList.contains('hidden')) { hideKeys(); e.preventDefault(); return; } if (!modal && typeof streaming !== 'undefined' && streaming && !(t.closest && t.closest('.msg textarea'))) { e.preventDefault(); send(); } return; }
  if (modal) return;
  const view = v => { showView(v); };
  if (mod && !e.altKey && !e.shiftKey) {
    if (k === 'n' || k === 'N') { e.preventDefault(); view('chat'); newChat(); $('#input').focus(); return; }
    if (k === 'k' || k === 'K') { e.preventDefault(); view('chat'); $('#sidebar').classList.remove('hidden'); $('#chatSearch').focus(); $('#chatSearch').select(); return; }
    if (k === 'i' || k === 'I') { e.preventDefault(); view('chat'); $('#input').focus(); return; }
    if (k === 'b' || k === 'B') { e.preventDefault(); $('#btnSidebar').click(); return; }
    if (k === '.') { e.preventDefault(); $('#btnPanel').click(); return; }
    if (k === ',') { e.preventDefault(); view('settings'); return; }
    if (k === '/') { e.preventDefault(); showShortcuts(); return; }
    if (k === 'Enter' && t.id === 'input') { e.preventDefault(); send(); return; }
  }
  if (mod && e.shiftKey && !e.altKey) {
    if (k === 'Enter') { const b = $$('#messages [data-a=regen]').pop(); if (b) { e.preventDefault(); b.click(); } return; }
    if (k === 'C' || k === 'c') { const c = curChat(), m = c && [...c.messages].reverse().find(x => x.role === 'assistant'); if (m && !(window.getSelection && String(getSelection()))) { e.preventDefault(); navigator.clipboard.writeText(m.content || '').then(() => toast('Copied the last reply', 1500)); } return; }
    if (k === ' ' || e.code === 'Space') { e.preventDefault(); if (typeof micClick === 'function') micClick(); return; }
    if (k === 'E' || k === 'e') { e.preventDefault(); if (loaded.ready || loaded.loading) eject(); return; }
  }
  if (e.altKey && !mod && !e.shiftKey && /^[1-7]$/.test(k)) { const b = $$('#nav button')[+k - 1]; if (b) { e.preventDefault(); b.click(); } return; }
  if (!typing && k === '?') { e.preventDefault(); showShortcuts(); return; }
  if (k === 'ArrowUp' && t.id === 'input' && !t.value && !e.shiftKey && !mod && !e.altKey && !(typeof streaming !== 'undefined' && streaming)) { const b = $$('#messages [data-a=edit]').pop(); if (b) { e.preventDefault(); b.click(); } }
});
