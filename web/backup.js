'use strict';
/* Settings: backup and restore, diagnostics. */
const BK = { busy: false };
const bkSize = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1000)) + ' KB';
async function bkLoad() {
  let r; try { r = await api('/api/backup/list'); } catch { return; }
  $('#bkDir').textContent = r.dir;
  $('#bk_list').innerHTML = r.backups.length ? `<table class="dc-q"><thead><tr><th>Backup</th><th>Size</th><th></th></tr></thead><tbody>${r.backups.map(b => `<tr><td><b>${esc(b.name)}</b><div class="dc-fn">${esc(new Date(b.at).toLocaleString())}${b.auto ? ' &middot; automatic' : ''}${b.safety ? ' &middot; made before a restore' : ''}</div></td><td>${bkSize(b.size)}</td><td style="text-align:right"><a class="btn" href="/api/backup/download?name=${encodeURIComponent(b.name)}" download>Download</a> <button class="btn" data-rs="${esc(b.name)}">Restore</button> <button class="btn" data-rm="${esc(b.name)}">Delete</button></td></tr>`).join('')}</tbody></table>` : '<div class="hint">No backups yet.</div>';
  $$('[data-rm]', $('#bk_list')).forEach(b => b.onclick = async () => { await api('/api/backup/delete', { name: b.dataset.rm }); bkLoad(); });
  $$('[data-rs]', $('#bk_list')).forEach(b => b.onclick = async () => { const blob = await fetch('/api/backup/download?name=' + encodeURIComponent(b.dataset.rs)).then(x => x.blob()); bkRestore(blob, b.dataset.rs); });
}
async function bkRestore(blob, label) {
  if (BK.busy) return;
  if (!confirm(`Restore ${label || 'this backup'}?\n\nThis replaces your current settings, chats, notes and document library with the ones in the backup. A safety backup of what you have now is made first, so you can undo it.`)) return;
  BK.busy = true; $('#bk_status').textContent = 'Restoring...';
  try {
    const r = await fetch('/api/backup/restore', { method: 'POST', body: blob }).then(x => x.json());
    if (r.error) { $('#bk_status').textContent = ''; return toast('Could not restore: ' + r.error, 7000); }
    storeDirty = false; clearTimeout(storeTimer);            // the page still holds the old chats: do not write them back over the restored ones
    $('#bk_status').textContent = 'Restored. Reloading...'; toast('Restored: ' + r.restored.join(', '), 4000); setTimeout(() => location.reload(), 900);
  } catch (e) { toast('Restore failed: ' + e.message, 6000); } finally { BK.busy = false; }
}
$('#bk_make').onclick = async () => {
  $('#bk_status').textContent = 'Backing up...'; try { if (typeof flushStore === 'function') await flushStore(); } catch { }
  const r = await api('/api/backup/create', { library: $('#bk_lib').checked, keys: $('#bk_keys').checked }); $('#bk_status').textContent = r.error ? '' : `Saved ${r.name} (${bkSize(r.size)}).`; if (r.error) toast(r.error, 6000); bkLoad();
};
$('#bk_restore').onclick = () => $('#bk_file').click();
$('#bk_file').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) bkRestore(f, f.name); };
async function diagText() { const r = await api('/api/diagnostics'); return r.text; }
$('#app_diag').onclick = async () => { const t = await diagText(); try { await navigator.clipboard.writeText(t); toast('Diagnostics copied. Paste them into your bug report.', 4000); } catch { toast('Could not copy; use "Save diagnostics..." instead.', 4000); } };
$('#app_diagSave').onclick = async () => { const t = await diagText(), a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([t], { type: 'text/plain' })); a.download = 'studio-gpt-diagnostics.txt'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
if (typeof renderSettings === 'function') { const _r = renderSettings; renderSettings = function () { _r(); bkLoad(); }; }
