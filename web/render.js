'use strict';
/* Reply renderer: safe markdown + syntax highlighting (highlight.js) + LaTeX (KaTeX) + tables + images.
   Everything is HTML-escaped first; the only HTML that gets through is produced by this file, highlight.js and KaTeX. */
(function () {
  const E = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const loadedImgs = new Set();                    // remote images the user clicked "load" on (this session)
  const hlCache = new Map(), mathCache = new Map();
  const ALIAS = { sh: 'bash', shell: 'bash', zsh: 'bash', ps: 'powershell', ps1: 'powershell', pwsh: 'powershell', bat: 'dos', cmd: 'dos', batch: 'dos', jsonc: 'json', json5: 'json', jsx: 'javascript', tsx: 'typescript', vue: 'xml', svelte: 'xml', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', golang: 'go', rs: 'rust', yml: 'yaml', md: 'markdown', docker: 'dockerfile', tex: 'latex' };

  function highlight(code, lang) {
    const key = lang + '\u0000' + code, hit = hlCache.get(key); if (hit !== undefined) return hit;
    let out = E(code);
    try {
      const l = ALIAS[lang.toLowerCase()] || lang.toLowerCase();
      if (l && window.hljs && hljs.getLanguage(l)) out = hljs.highlight(code, { language: l, ignoreIllegals: true }).value;
    } catch (e) { }
    if (hlCache.size > 400) hlCache.clear(); hlCache.set(key, out); return out;
  }
  function math(tex, display) {
    const key = (display ? 'D' : 'I') + tex, hit = mathCache.get(key); if (hit) return hit;
    let out;
    try { if (!window.katex) throw 0; out = katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxExpand: 1000, maxSize: 30 }); }
    catch (e) { out = `<code>${E(tex)}</code>`; }
    if (display) out = `<div class="mathblock">${out}</div>`;
    if (mathCache.size > 400) mathCache.clear(); mathCache.set(key, out); return out;
  }
  const hostOf = u => { try { return new URL(u).host; } catch (e) { return 'remote'; } };
  const unesc = s => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

  function md(src, opts) {
    opts = opts || {};
    const ph = [];                                         // placeholders: {html, block}
    const PH = i => '' + i + '', PHRE = /(\d+)/g;
    const stash = (html, block) => PH(ph.push({ html, block: !!block }) - 1);
    const restore = s => { for (let k = 0; k < 6 && //.test(s); k++) s = s.replace(PHRE, (_, i) => ph[i].html); return s; };
    let text = String(src).replace(/[]/g, '').replace(/\r\n?/g, '\n');

    /* 1. fenced code blocks */
    const L0 = text.split('\n'), keep = [];
    for (let i = 0; i < L0.length; i++) {
      const m = L0[i].match(/^(\s*)(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/);
      if (!m) { keep.push(L0[i]); continue; }
      const ind = m[1].length, ch = m[2][0], len = m[2].length, body = []; let closed = false, j = i + 1;
      for (; j < L0.length; j++) {
        const t = L0[j].trim();
        if (t.length >= len && t[0] === ch && t.split(ch).join('') === '') { closed = true; break; }
        body.push(L0[j].replace(new RegExp('^\\s{0,' + ind + '}'), ''));
      }
      const lang = (m[3] || '').replace(/[^\w+#.-]/g, '').slice(0, 20), code = body.join('\n');
      const live = !closed && opts.live;                   // still streaming: skip highlighting until the fence closes
      const inner = live ? E(code) : highlight(code, lang);
      keep.push(' '.repeat(Math.min(ind, 12)) + stash(`<div class="codeblock"><pre><code class="hljs${lang ? ' language-' + E(lang) : ''}">${inner}</code></pre><div class="codebar"><span>${E(lang || 'code')}</span><button class="codecopy" type="button">&#10064; Copy code</button></div></div>`, true));
      i = closed ? j : L0.length;
    }
    text = keep.join('\n');

    /* 2. inline code, then math */
    text = text.replace(/(``+)(?!`)([^\n]+?)\1(?!`)|`([^`\n]+)`/g, (_, a, b, c) => stash(`<code>${E((b || c || '').trim())}</code>`));
    const okTex = t => t.trim() && !//.test(t);
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, (a, t) => okTex(t) ? stash(math(t.trim(), true), true) : a);
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, (a, t) => okTex(t) ? stash(math(t.trim(), true), true) : a);
    text = text.replace(/\\\(([\s\S]+?)\\\)/g, (a, t) => okTex(t) ? stash(math(t.trim(), false)) : a);
    text = text.replace(/(?<![\\$\w])\$(?![\s$])((?:\\.|[^$\\\n])+?)(?<![\s\\])\$(?![\d$])/g, (a, t) => okTex(t) ? stash(math(t, false)) : a);

    /* inline formatting */
    function inl(raw) {
      let s = E(raw);
      s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*&quot;)?\)/g, (_, alt, url) => {
        const u = unesc(url);
        if (/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+\/=]+$/i.test(u)) return stash(`<img class="mdimg" src="${E(u)}" alt="${alt}">`);
        if (/^https?:\/\//i.test(u)) {
          const cfgOn = typeof cfg !== 'undefined' && cfg.render && cfg.render.remoteImages;
          if (cfgOn || loadedImgs.has(u)) return stash(`<img class="mdimg" src="${E(u)}" alt="${alt}" loading="lazy" referrerpolicy="no-referrer">`);
          return stash(`<button type="button" class="rimg" data-src="${E(u)}" data-alt="${alt}" title="Remote image - click to load it from ${E(hostOf(u))}">&#128444; ${alt ? alt : 'Image'} <small>load from ${E(hostOf(u))}</small></button>`);
        }
        return alt;                                           // anything else (file:, javascript:, relative) is dropped
      });
      s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+|\/share\/[^)\s]+)\)/g, (_, label, url) => stash(`<a href="${url}" target="_blank" rel="noopener noreferrer"${url[0] === '/' ? ' download' : ''} style="color:var(--link)">${inl2(label)}</a>`));
      return restore(inl2(s, true));
    }
    function inl2(s, done) {
      s = s.replace(/\*\*(?=\S)([^\n]+?)\*\*/g, '<b>$1</b>').replace(/(^|[^\w])__(?=\S)([^\n]+?)__(?!\w)/g, '$1<b>$2</b>');
      s = s.replace(/(^|[^*\w])\*(?![\s*])([^*\n]+?)\*(?!\*)/g, '$1<i>$2</i>').replace(/(^|[^\w])_(?![\s_])([^_\n]+?)_(?![\w])/g, '$1<i>$2</i>');
      s = s.replace(/~~(?=\S)([^\n]+?)~~/g, '<s>$1</s>');
      return s;
    }

    /* block parser */
    const LI = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/, HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/, HEAD = /^\s{0,3}(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/, BQ = /^\s{0,3}>/;
    const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
    const indentOf = l => l.match(/^\s*/)[0].replace(/\t/g, '    ').length;
    const blockPH = l => { const m = l.trim().match(/^(\d+)$/); return m && ph[m[1]].block ? ph[m[1]] : null; };
    const cells = l => { let t = l.trim(); if (t[0] === '|') t = t.slice(1); if (/[^\\]\|$/.test(t)) t = t.slice(0, -1); return t.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim()); };
    const tableStart = (ls, i) => i + 1 < ls.length && ls[i].includes('|') && DELIM.test(ls[i + 1]) && ls[i + 1].includes('-') && cells(ls[i + 1]).length >= 1 && (ls[i + 1].includes('|') || cells(ls[i]).length === 1);
    const startsBlock = (ls, i) => HR.test(ls[i]) || HEAD.test(ls[i]) || BQ.test(ls[i]) || LI.test(ls[i]) || blockPH(ls[i]) || tableStart(ls, i);

    function blocks(ls, tight) {
      let out = '', i = 0; const n = ls.length;
      while (i < n) {
        const ln = ls[i]; let m;
        if (!ln.trim()) { i++; continue; }
        const bp = blockPH(ln); if (bp) { out += bp.html; i++; continue; }
        if (HR.test(ln)) { out += '<hr>'; i++; continue; }
        if ((m = ln.match(HEAD))) { out += `<h${m[1].length}>${inl(m[2])}</h${m[1].length}>`; i++; continue; }
        if (BQ.test(ln)) { const inner = []; while (i < n && BQ.test(ls[i])) { inner.push(ls[i].replace(/^\s{0,3}>\s?/, '')); i++; } out += `<blockquote>${blocks(inner)}</blockquote>`; continue; }
        if (tableStart(ls, i)) {
          const head = cells(ls[i]), al = cells(ls[i + 1]).map(c => /^:-*:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:/.test(c) ? 'left' : '');
          const cell = (t, k, tag) => `<${tag}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${inl(t || '')}</${tag}>`;
          let h = `<div class="tablewrap"><table><thead><tr>${head.map((c, k) => cell(c, k, 'th')).join('')}</tr></thead><tbody>`; i += 2;
          while (i < n && ls[i].trim() && ls[i].includes('|') && !blockPH(ls[i])) { const r = cells(ls[i]); h += `<tr>${head.map((_, k) => cell(r[k], k, 'td')).join('')}</tr>`; i++; }
          out += h + '</tbody></table></div>'; continue;
        }
        if ((m = ln.match(LI))) { const r = list(ls, i); out += r.html; i = r.next; continue; }
        const para = [ln]; i++;
        while (i < n && ls[i].trim() && !startsBlock(ls, i)) { para.push(ls[i]); i++; }
        const h = para.map(x => inl(x.trim())).join('<br>');
        out += tight ? `<div class="lp">${h}</div>` : `<p>${h}</p>`;
      }
      return out;
    }

    function list(ls, i) {
      const n = ls.length, first = ls[i].match(LI), base = indentOf(ls[i]), ordered = /\d/.test(first[2]), tag = ordered ? 'ol' : 'ul';
      const start = ordered ? parseInt(first[2]) : 1; let html = '';
      while (i < n) {
        const mm = ls[i].match(LI); if (!mm || blockPH(ls[i])) break;
        const ind = indentOf(ls[i]); if (ind < base || ind > base + 1 || /\d/.test(mm[2]) !== ordered) break;
        let t = mm[3], box = '';
        const tk = t.match(/^\[([ xX])\]\s+(.*)$/); if (tk) { box = `<input type="checkbox" disabled${tk[1] !== ' ' ? ' checked' : ''}> `; t = tk[2]; }
        const sub = []; let j = i + 1;
        while (j < n) {
          const l = ls[j];
          if (!l.trim()) { let k = j + 1; while (k < n && !ls[k].trim()) k++; if (k < n && indentOf(ls[k]) > base + 1) { sub.push(''); j++; continue; } break; }
          const ii = indentOf(l);
          if (ii > base + 1) { sub.push(l); j++; continue; }
          if (!LI.test(l) && ii <= base + 1 && ls[j - 1].trim() && !startsBlock(ls, j)) { sub.push(l); j++; continue; }   // lazy continuation
          break;
        }
        let min = Infinity; sub.forEach(l => { if (l.trim()) min = Math.min(min, indentOf(l)); });
        const dedented = sub.map(l => l.trim() ? l.replace(/\t/g, '    ').slice(Math.min(min, l.length - l.trimStart().length)) : '');
        html += `<li>${box}${inl(t)}${sub.length ? blocks(dedented, true) : ''}</li>`;
        i = j;
      }
      return { html: `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${html}</${tag}>`, next: i };
    }

    return restore(blocks(text.split('\n')));
  }

  /* click-to-load for remote images (privacy: nothing is fetched from the internet until the user asks) */
  document.addEventListener('click', e => {
    const b = e.target.closest && e.target.closest('.rimg'); if (!b) return;
    const u = b.dataset.src; loadedImgs.add(u);
    const img = document.createElement('img'); img.className = 'mdimg'; img.src = u; img.alt = b.dataset.alt || ''; img.referrerPolicy = 'no-referrer';
    img.onerror = () => { const s = document.createElement('span'); s.className = 'rimg bad'; s.textContent = 'Image could not be loaded'; img.replaceWith(s); };
    b.replaceWith(img);
  });
  window.md = md;
})();
