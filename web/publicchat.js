'use strict';
/* Settings for the optional public chat page (Server Settings > Public chat page). Saved as cfg.publicChat; each change applies at once. */
const PCD = { on: false, port: 8080, title: 'Chat', welcome: '', system: '', code: '', maxTokens: 1024, perMin: 20, maxUsers: 2, trustProxy: false, think: false, attach: true, docs: true, search: true, share: true, accounts: false, signup: true, email: 'optional', googleId: '', daily: 0, maxAccounts: 1000, shareDir: '', zipMaxGB: 20, messaging: false, msgRoomName: 'General', msgDMs: true, msgDays: 30, msgAttach: true, msgMaxMB: 10, msgQuotaMB: 200, msgDiskGB: 5, msgAnyType: false, announce: '', announceKind: 'info', announceEnd: 0, maintenance: false, terms: '', termsAll: true, queueMax: 10, pwa: true, reports: true, autoBlock: true, smtpHost: '', smtpPort: 465, smtpSecure: 'ssl', smtpUser: '', mailFrom: '', mailName: '', verifyEmail: false, turnstile: false, turnstileSite: '' };
let pcTimer = null;
const pcCfg = () => (cfg.publicChat = { ...PCD, ...(cfg.publicChat || {}) });
function pcFill() {
  const c = pcCfg();
  $('#pc_on').checked = c.on; $('#pc_port').value = c.port; $('#pc_title').value = c.title === 'Chat' ? '' : c.title; $('#pc_welcome').value = c.welcome; $('#pc_system').value = c.system; $('#pc_code').value = c.code;
  $('#pc_max').value = c.maxTokens; $('#pc_rate').value = c.perMin; $('#pc_users').value = c.maxUsers; $('#pc_proxy').checked = c.trustProxy; $('#pc_think').checked = c.think; $('#pc_attach').checked = c.attach !== false; $('#pc_docs').checked = c.docs !== false; $('#pc_search').checked = c.search !== false; $('#pc_share').checked = c.share !== false;
  $('#pc_acc').checked = !!c.accounts; $('#pc_signup').checked = c.signup !== false; $('#pc_email').value = c.email || 'optional'; $('#pc_google').value = c.googleId || ''; $('#pc_daily').value = c.daily || ''; $('#pc_maxacc').value = c.maxAccounts === 1000 ? '' : c.maxAccounts;
  const loc = t => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
  $('#pc_sharedir').value = c.shareDir || ''; $('#pc_zipgb').value = c.zipMaxGB;
  $('#pc_msg').checked = !!c.messaging; $('#pc_msgroom').value = c.msgRoomName; $('#pc_msgdays').value = c.msgDays; $('#pc_msgdms').checked = c.msgDMs !== false; $('#pc_msgattach').checked = c.msgAttach !== false; $('#pc_msgmax').value = c.msgMaxMB; $('#pc_msgquota').value = c.msgQuotaMB; $('#pc_msgdisk').value = c.msgDiskGB; $('#pc_msgany').checked = !!c.msgAnyType; $('#pc_sharecheckout').textContent = '';
  $('#pc_ann').value = c.announce; $('#pc_annkind').value = c.announceKind; $('#pc_annend').value = c.announceEnd ? loc(c.announceEnd) : ''; $('#pc_maint').checked = !!c.maintenance; $('#pc_terms').value = c.terms; $('#pc_termsall').checked = c.termsAll !== false;
  $('#pc_queue').value = c.queueMax; $('#pc_reports').checked = c.reports !== false; $('#pc_pwa').checked = c.pwa !== false; $('#pc_autoblock').checked = c.autoBlock !== false;
  $('#pc_smtphost').value = c.smtpHost; $('#pc_smtpsecure').value = c.smtpSecure; $('#pc_smtpport').value = c.smtpPort; $('#pc_smtpuser').value = c.smtpUser; $('#pc_mailfrom').value = c.mailFrom; $('#pc_mailname').value = c.mailName; $('#pc_verify').checked = !!c.verifyEmail;
  $('#pc_cap').checked = !!c.turnstile; $('#pc_capsite').value = c.turnstileSite;
  $('#pc_box').classList.toggle('hidden', !c.on); $('#pc_accbox').classList.toggle('hidden', !c.accounts); pcStatus(); pcSecrets(); pcMsgStats(); if (c.on) pcReports(); if (c.on && c.accounts) pcUsers();
}
function pcRead() {
  const c = pcCfg(), n = (id, d, lo, hi) => { const v = parseInt($(id).value, 10); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  c.on = $('#pc_on').checked; c.port = n('#pc_port', 8080, 1024, 65535); c.title = $('#pc_title').value.trim() || 'Chat'; c.welcome = $('#pc_welcome').value.trim(); c.system = $('#pc_system').value;
  c.code = $('#pc_code').value.trim(); c.maxTokens = n('#pc_max', 1024, 16, 8192); c.perMin = n('#pc_rate', 20, 1, 600); c.maxUsers = n('#pc_users', 2, 1, 32); c.trustProxy = $('#pc_proxy').checked; c.think = $('#pc_think').checked; c.attach = $('#pc_attach').checked; c.docs = $('#pc_docs').checked; c.search = $('#pc_search').checked; c.share = $('#pc_share').checked;
  c.accounts = $('#pc_acc').checked; c.signup = $('#pc_signup').checked; c.email = $('#pc_email').value; c.googleId = $('#pc_google').value.trim(); c.daily = n('#pc_daily', 0, 0, 100000); c.maxAccounts = n('#pc_maxacc', 1000, 1, 100000);
  c.shareDir = $('#pc_sharedir').value.trim(); c.zipMaxGB = n('#pc_zipgb', 20, 0, 1000);
  c.messaging = $('#pc_msg').checked; c.msgRoomName = $('#pc_msgroom').value.trim(); c.msgDays = n('#pc_msgdays', 30, 0, 3650); c.msgDMs = $('#pc_msgdms').checked; c.msgAttach = $('#pc_msgattach').checked; c.msgMaxMB = n('#pc_msgmax', 10, 1, 200); c.msgQuotaMB = n('#pc_msgquota', 200, 10, 5000); c.msgDiskGB = n('#pc_msgdisk', 5, 1, 500); c.msgAnyType = $('#pc_msgany').checked;
  c.announce = $('#pc_ann').value.trim(); c.announceKind = $('#pc_annkind').value; { const t = $('#pc_annend').value ? new Date($('#pc_annend').value).getTime() : 0; c.announceEnd = Number.isFinite(t) ? t : 0; } c.maintenance = $('#pc_maint').checked; c.terms = $('#pc_terms').value.trim(); c.termsAll = $('#pc_termsall').checked;
  c.queueMax = n('#pc_queue', 10, 0, 50); c.reports = $('#pc_reports').checked; c.pwa = $('#pc_pwa').checked; c.autoBlock = $('#pc_autoblock').checked;
  c.smtpHost = $('#pc_smtphost').value.trim(); c.smtpSecure = $('#pc_smtpsecure').value; c.smtpPort = n('#pc_smtpport', 465, 1, 65535); c.smtpUser = $('#pc_smtpuser').value.trim(); c.mailFrom = $('#pc_mailfrom').value.trim(); c.mailName = $('#pc_mailname').value.trim(); c.verifyEmail = $('#pc_verify').checked;
  c.turnstile = $('#pc_cap').checked; c.turnstileSite = $('#pc_capsite').value.trim();
  $('#pc_box').classList.toggle('hidden', !c.on); $('#pc_accbox').classList.toggle('hidden', !c.accounts);
  saveCfg(); clearTimeout(pcTimer); pcTimer = setTimeout(() => { pcStatus(); pcMsgStats(); if (c.on && c.accounts) pcUsers(); }, 900);
}
async function pcStatus() {
  const box = $('#pc_status'); if (!box) return;
  let r; try { r = await api('/api/public/status'); } catch { return; }
  if (!r.on) { box.className = 'pc-status'; box.textContent = 'Off.'; $('#pc_links').textContent = ''; return; }
  if (r.error) { box.className = 'pc-status bad'; box.textContent = r.error; }
  else if (r.listening) { box.className = 'pc-status ok'; box.textContent = `On, listening on port ${r.port}. ${r.total} message${r.total === 1 ? '' : 's'} answered since Studio started` + (r.active ? `, ${r.active} answering now.` : '.') + (loaded && loaded.ready ? '' : ' No model is loaded, so visitors see "offline" until you load one.') + (r.accounts ? ` ${r.users} account${r.users === 1 ? '' : 's'}${r.signedIn ? ', ' + r.signedIn + ' signed in' : ''}.` : '') + (r.share ? ` ${r.shareFiles ? r.shareFiles + ' file' + (r.shareFiles === 1 ? '' : 's') + ' in the share folder.' : 'The share folder is empty.'}` : '') + (r.sharedDocs ? ` The assistant can read ${r.sharedDocs} shared document${r.sharedDocs === 1 ? '' : 's'}.` : ''); }
  else { box.className = 'pc-status'; box.textContent = 'Starting...'; }
  { const sn = $('#pc_sharenote'); if (sn && r.shareDir) sn.textContent = (r.share ? `Sharing ${r.shareFiles} file${r.shareFiles === 1 ? '' : 's'} from ${r.shareDir.dir}.` : 'File sharing is off.') + (r.shareDir.error ? ' Problem with the chosen folder (the default one is used instead): ' + r.shareDir.error : ''); }
  if (r.on && r.toolsOff) box.textContent += ` Web search is paused: the loaded model could not make a tool call (${r.toolsOff}). Everything else, including shared files, still works.`;
  if (r.on && r.reportsNew) box.textContent += ` ${r.reportsNew} new report${r.reportsNew === 1 ? '' : 's'} to review (Usage and reports, below).`;
  let ips = []; try { ips = (await api('/api/netinfo')).ips || []; } catch { }
  const links = ['http://127.0.0.1:' + r.port + '/ (this PC)', ...ips.map(i => 'http://' + i.ip + ':' + r.port + '/ (local network)')];
  $('#pc_links').innerHTML = 'Addresses: ' + links.map(esc).join(' &nbsp;|&nbsp; ') + '. For the internet use your public address or tunnel name with port ' + r.port + '.';
}
['#pc_msg', '#pc_msgdms', '#pc_msgattach', '#pc_msgany', '#pc_maint', '#pc_termsall', '#pc_reports', '#pc_pwa', '#pc_autoblock', '#pc_verify', '#pc_cap', '#pc_annkind', '#pc_smtpsecure', '#pc_on', '#pc_proxy', '#pc_think', '#pc_attach', '#pc_docs', '#pc_search', '#pc_share', '#pc_acc', '#pc_signup'].forEach(s => $(s).onchange = pcRead);
['#pc_msgroom', '#pc_msgdays', '#pc_msgmax', '#pc_msgquota', '#pc_msgdisk', '#pc_sharedir', '#pc_zipgb', '#pc_ann', '#pc_annend', '#pc_terms', '#pc_queue', '#pc_smtphost', '#pc_smtpport', '#pc_smtpuser', '#pc_mailfrom', '#pc_mailname', '#pc_capsite', '#pc_port', '#pc_title', '#pc_welcome', '#pc_system', '#pc_code', '#pc_max', '#pc_rate', '#pc_users', '#pc_daily', '#pc_maxacc', '#pc_email', '#pc_google'].forEach(s => $(s).addEventListener('change', pcRead));
/* People with an account: switch off, new password, delete. Chats are never visible here (they live in each person's browser). */
const pcAgo = t => { if (!t) return 'never'; const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + ' h ago' : new Date(t).toLocaleDateString(); };
async function pcUsers() {
  const box = $('#pc_ulist'); if (!box) return; let r; try { r = await api('/api/public/users'); } catch { return; }
  const u = r.users || [];
  box.innerHTML = u.length ? `<table class="pc-u"><thead><tr><th>Name</th><th>Joined</th><th>Last seen</th><th>Messages (today / all)</th><th></th></tr></thead><tbody>${u.map(x => `<tr><td class="n">${esc(x.name)}${x.email ? ` <span class="off" style="color:var(--dim)">${esc(x.email)}</span>` : ''}${x.google ? ' <span class="off" style="color:var(--dim)">(Google)</span>' : ''}${x.ev ? ' <span class="off" style="color:var(--dim)" title="Email confirmed">\u2713</span>' : ''}${x.pending ? ' <span class="off" style="color:var(--dim)">(waiting for email code)</span>' : ''}${x.off ? ` <span class="off">(blocked${x.until ? ' until ' + esc(new Date(x.until).toLocaleString()) : ''}${x.reason ? ': ' + esc(x.reason) : ''})</span>` : ''}</td><td>${esc(new Date(x.created).toLocaleDateString())}</td><td>${esc(pcAgo(x.last))}</td><td>${x.today} / ${x.total}</td><td style="text-align:right;white-space:nowrap">${pcCfgMsg ? `<button class="btn" data-uop="${x.nomsg ? 'unmute' : 'mute'}" data-uid="${esc(x.id)}" data-un="${esc(x.name)}">${x.nomsg ? 'Unmute chat' : 'Mute chat'}</button> ` : ''}<button class="btn" data-uop="${x.off ? 'enable' : 'block'}" data-uid="${esc(x.id)}" data-un="${esc(x.name)}">${x.off ? 'Unblock' : 'Block\u2026'}</button><button class="btn" data-uop="reset" data-uid="${esc(x.id)}" data-un="${esc(x.name)}">New password</button><button class="btn dn" data-uop="delete" data-uid="${esc(x.id)}" data-un="${esc(x.name)}">Delete</button></td></tr>`).join('')}</tbody></table>` : '<div class="hint">Nobody has signed up yet.</div>';
}
$('#pc_smtpsecure').addEventListener('change', () => { const p = parseInt($('#pc_smtpport').value, 10); if (!p || p === 465 || p === 587 || p === 25) { $('#pc_smtpport').value = ({ ssl: 465, starttls: 587, none: 25 })[$('#pc_smtpsecure').value]; pcRead(); } });
$('#pc_ulist').addEventListener('click', async e => {
  const b = e.target.closest('[data-uop]'); if (!b) return; const op = b.dataset.uop, name = b.dataset.un || '';
  if (op === 'block') { pcBlockId = b.dataset.uid; $('#pc_blocktitle').textContent = `Block "${name}"`; $('#pc_blockwhy').value = ''; $('#pc_blockform').classList.remove('hidden'); $('#pc_blockwhy').focus(); return; }
  if (op === 'delete' && !confirm(`Delete the account "${name}"? They will be signed out and cannot sign in again. Their chats stay in their own browser. This cannot be undone.`)) return;
  if (op === 'reset' && !confirm(`Make a new password for "${name}"? Their old password stops working and they are signed out everywhere.`)) return;
  const r = await api('/api/public/users/action', { op, id: b.dataset.uid }), note = $('#pc_unote');
  note.textContent = r.error ? r.error : op === 'reset' ? `New password for ${name}: ${r.password}  (shown only now: copy it and send it to them. They can change it after signing in.)` : '';
  pcUsers(); pcStatus();
});
let pcBlockId = '';
$('#pc_blockno').onclick = () => $('#pc_blockform').classList.add('hidden');
$('#pc_blockgo').onclick = async () => { const r = await api('/api/public/users/action', { op: 'disable', id: pcBlockId, minutes: parseInt($('#pc_blockfor').value, 10) || 0, reason: $('#pc_blockwhy').value.trim() }); $('#pc_blockform').classList.add('hidden'); $('#pc_unote').textContent = r.error || ''; pcUsers(); pcStatus(); };
/* secrets (email password, CAPTCHA secret key) live in their own file, not in settings */
async function pcSecrets() {
  let r; try { r = await api('/api/public/secrets', {}); } catch { return; }
  $('#pc_smtppass').placeholder = r.smtpPass ? 'saved (type a new one to replace it)' : ''; $('#pc_capsecret').placeholder = r.turnstileSecret ? 'saved (type a new one to replace it)' : '';
  $('#pc_passnote').textContent = r.smtpPass ? 'A password is saved.' : 'No password saved.'; $('#pc_capnote').textContent = r.turnstileSecret ? 'A secret key is saved.' : 'No secret key saved.';
}
async function pcSetSecret(key, input, value) { await api('/api/public/secrets', { [key]: value }); if (input) $(input).value = ''; await pcSecrets(); pcStatus(); toast(value === null ? 'Forgotten.' : 'Saved.'); }
$('#pc_passsave').onclick = () => { const v = $('#pc_smtppass').value; if (!v) { toast('Type the password first.'); return; } pcSetSecret('smtpPass', '#pc_smtppass', v); };
$('#pc_passclear').onclick = () => pcSetSecret('smtpPass', '#pc_smtppass', null);
$('#pc_capsave').onclick = () => { const v = $('#pc_capsecret').value.trim(); if (!v) { toast('Paste the secret key first.'); return; } pcSetSecret('turnstileSecret', '#pc_capsecret', v); };
$('#pc_capclear').onclick = () => pcSetSecret('turnstileSecret', '#pc_capsecret', null);
$('#pc_mailtest').onclick = async () => {
  const b = $('#pc_mailtest'), note = $('#pc_mailnote'); b.disabled = true; note.textContent = 'Sending...';
  try { pcRead(); await new Promise(r => setTimeout(r, 400)); const r = await api('/api/public/mailtest', { to: $('#pc_mailto').value.trim() }); note.textContent = r.ok ? 'Sent. Check that inbox (and the spam folder). Password reset and email confirmation will now work.' : (r.error || 'It did not work.'); }
  catch { note.textContent = 'Studio could not be reached.'; } b.disabled = false;
};
/* activity, blocked addresses, reports */
async function pcUsage() {
  const box = $('#pc_usage'), bl = $('#pc_blocks'); let r; try { r = await api('/api/public/usage', {}); } catch { return; }
  const mx = Math.max(1, ...r.days.map(d => d.msgs)), t = r.days[r.days.length - 1], wk = r.days.slice(-7);
  box.innerHTML = `<div class="pc-bars">${r.days.map(d => `<i style="height:${Math.round(d.msgs / mx * 100)}%" title="${esc(d.date)}: ${d.msgs} message${d.msgs === 1 ? '' : 's'}, ${d.users + d.anon} active"></i>`).join('')}</div><div style="display:flex;justify-content:space-between;font-size:11px"><span>${esc(r.days[0].date.slice(5))}</span><span>last 14 days (messages a day)</span><span>today</span></div>` +
    `Today: ${t.msgs} message${t.msgs === 1 ? '' : 's'}, ${t.users + t.anon} ${t.users + t.anon === 1 ? 'person' : 'people'} active, ${t.signups} sign-up${t.signups === 1 ? '' : 's'}, ${t.queued} waited in line, ${t.turned} turned away. Last 7 days: ${wk.reduce((a, d) => a + d.msgs, 0)} messages. Right now: ${r.active} answering, ${r.waiting} waiting.` +
    (r.top.length ? `<br>Most active (7 days): ${r.top.map(x => `${esc(x.name)} (${x.week})`).join(', ')}.` : '') + (r.accounts && r.accounts.pending ? `<br>${r.accounts.pending} account${r.accounts.pending === 1 ? ' is' : 's are'} waiting for an email code.` : '');
  bl.innerHTML = r.blocks.length ? 'Blocked addresses: ' + r.blocks.map(b => `${esc(b.ip)} (${Math.ceil(b.left / 60)} min left) <button class="btn" data-unblock="${esc(b.ip)}">Unblock</button>`).join(' &nbsp; ') : 'No addresses are blocked right now.';
}
$('#pc_blocks').addEventListener('click', async e => { const b = e.target.closest('[data-unblock]'); if (!b) return; await api('/api/public/unblock', { ip: b.dataset.unblock }); pcUsage(); });
async function pcReports() {
  let r; try { r = await api('/api/public/reports', {}); } catch { return; }
  const L = r.reports || [], nn = L.filter(x => x.status === 'new').length; $('#pc_repbadge').textContent = nn ? `(${nn} new)` : '';
  $('#pc_replist').innerHTML = L.length ? L.map(x => `<details class="pc-rep ${x.status}"><summary>${x.kind === 'message' ? 'Message by ' + esc(x.who) + ', reported by ' + esc(x.by || '?') : esc(x.who || 'a visitor')} \u00b7 ${esc(new Date(x.t).toLocaleString())}${x.note ? ' \u00b7 ' + esc(x.note.slice(0, 70)) : ''}${x.status === 'done' ? ' (reviewed)' : ''}</summary>` +
    `<b>${x.kind === 'message' ? 'Where' : 'Their message'}</b><pre>${esc(x.q || '(not included)')}</pre><b>${x.kind === 'message' ? 'The message' : 'The answer'}</b><pre>${esc(x.a)}</pre>${x.note ? `<b>Their note</b><pre>${esc(x.note)}</pre>` : ''}` +
    `<button class="btn" data-rop="${x.status === 'done' ? 'new' : 'done'}" data-rid="${esc(x.id)}">${x.status === 'done' ? 'Mark as new' : 'Mark reviewed'}</button> <button class="btn dn" data-rop="delete" data-rid="${esc(x.id)}">Delete</button>${x.uid && x.who ? ` <button class="btn dn" data-rblock="${esc(x.uid)}" data-rname="${esc(x.who)}">Block ${esc(x.who)}\u2026</button>` : ''}</details>`).join('') : '<div class="hint">No reports.</div>';
}
$('#pc_replist').addEventListener('click', async e => {
  const b = e.target.closest('[data-rop]'), k = e.target.closest('[data-rblock]');
  if (b) { await api('/api/public/reports/action', { op: b.dataset.rop, id: b.dataset.rid }); pcReports(); pcStatus(); }
  if (k) { pcBlockId = k.dataset.rblock; $('#pc_blocktitle').textContent = `Block "${k.dataset.rname}"`; $('#pc_blockwhy').value = ''; $('#pc_blockform').classList.remove('hidden'); $('#pc_blockform').scrollIntoView({ block: 'center' }); }
});
$('#pc_repclear').onclick = async () => { await api('/api/public/reports/action', { op: 'clear' }); pcReports(); };
$('#pc_usagerefresh').onclick = () => { pcUsage(); pcReports(); };
document.querySelectorAll('.pc-sec').forEach(d => d.addEventListener('toggle', () => { if (d.open) { pcUsage(); pcReports(); } }));
$('#pc_sharecheck').onclick = async () => {
  const out = $('#pc_sharecheckout'); out.textContent = 'Looking...';
  try { const r = await api('/api/public/sharecheck', { dir: $('#pc_sharedir').value.trim() });
    out.innerHTML = r.ok ? `<b>${esc(r.dir)}</b>: ${r.files}${r.truncated ? '+' : ''} file${r.files === 1 ? '' : 's'} in ${r.folders} folder${r.folders === 1 ? '' : 's'} would be shared${r.truncated ? ' (it is a very large folder: only the first part is listed; choose a smaller folder)' : ''}.${r.sample.length ? ' For example: ' + r.sample.map(esc).join(', ') + '.' : ''}${(r.warnings || []).map(w => '<br><b>Note:</b> ' + esc(w)).join('')}` : esc(r.error || 'That did not work.');
  } catch { out.textContent = 'Studio could not be reached.'; }
};
let pcCfgMsg = false;
async function pcMsgStats() {
  let r; try { r = await api('/api/public/msg/stats', {}); } catch { return; } pcCfgMsg = !!r.on;
  const mb = n => n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
  $('#pc_msgstats').textContent = r.on ? `${r.messages} message${r.messages === 1 ? '' : 's'} stored (${r.room} in the room, ${r.dms} direct), ${r.files} file${r.files === 1 ? '' : 's'} (${mb(r.bytes)}). ${r.online} ${r.online === 1 ? 'person is' : 'people are'} online.` : 'Messaging is off.';
}
$('#pc_msgrefresh').onclick = pcMsgStats;
const pcMsgDo = async (op, ask) => { if (ask && !confirm(ask)) return; const r = await api('/api/public/msg/action', { op }); toast(r.error || (r.removed + ' removed.')); pcMsgStats(); };
$('#pc_msgold').onclick = () => pcMsgDo('purgeOld');
$('#pc_msgroomclear').onclick = () => pcMsgDo('clearRoom', 'Delete every message in the room (and their files)? This cannot be undone.');
$('#pc_msgall').onclick = () => pcMsgDo('purgeAll', 'Delete ALL messages and files, in the room and in every direct conversation? This cannot be undone.');
document.querySelectorAll('.pc-sec').forEach(d => d.addEventListener('toggle', () => { if (d.open) pcMsgStats(); }));
$('#pc_urefresh').onclick = () => { pcUsers(); pcStatus(); };
$('#pc_gen').onclick = () => { $('#pc_code').value = [...crypto.getRandomValues(new Uint8Array(6))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 8); pcRead(); };
{ const open = $('#btnSrvSettings').onclick; $('#btnSrvSettings').onclick = (e) => { pcFill(); return open && open.call($('#btnSrvSettings'), e); }; }
/* Close Server Settings by clicking the dark area outside it, or with Esc */
$('#srvModal').addEventListener('mousedown', e => { if (e.target === $('#srvModal')) $('#srvModal').classList.add('hidden'); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#srvModal').classList.contains('hidden')) $('#srvModal').classList.add('hidden'); });
/* Resizable Developer Logs: drag the bar above them; the size is remembered */
(() => {
  const split = $('#logSplit'), panel = $('#logPanel'), host = $('#dev-server'); if (!split || !panel) return;
  const clampH = h => Math.max(80, Math.min(host.clientHeight - 140, h));
  const apply = h => panel.style.setProperty('--logh', clampH(h) + 'px');
  try { const v = parseInt(localStorage.getItem('studio_logh'), 10); if (v) apply(v); } catch { }
  let startY = 0, startH = 0;
  split.addEventListener('pointerdown', e => { startY = e.clientY; startH = panel.getBoundingClientRect().height; split.setPointerCapture(e.pointerId); split.classList.add('drag'); document.body.classList.add('resizing'); e.preventDefault(); });
  split.addEventListener('pointermove', e => { if (split.hasPointerCapture(e.pointerId)) apply(startH + (startY - e.clientY)); });
  const end = e => { if (!split.classList.contains('drag')) return; split.classList.remove('drag'); document.body.classList.remove('resizing'); try { localStorage.setItem('studio_logh', String(Math.round(panel.getBoundingClientRect().height))); } catch { } };
  split.addEventListener('pointerup', end); split.addEventListener('pointercancel', end);
  split.addEventListener('dblclick', () => { panel.style.removeProperty('--logh'); try { localStorage.removeItem('studio_logh'); } catch { } });
})();
