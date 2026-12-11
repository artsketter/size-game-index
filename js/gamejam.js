(() => {
  'use strict';

  const VAULT_DIR = 'gamejam';        /* folder with the notes, attachments and manifest.json */
  const HOME_NOTE = 'Welcome';      /* opened when the address has no #note (falls back to the first recommended note) */
  const REC_TAG = 'recommended';    /* notes with this tag are listed at the top of the explorer */
  const SITE_TITLE = 'Game Jam Guide';
  const IMG_RE = /\.(png|jpe?g|gif|webp|svg|avif|bmp)$/i;

  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const lower = s => s.toLowerCase();
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} }
  };

  /* Dark mode toggle (same behaviour as the other pages) */
  (() => {
    const btn = $('#themeToggle'); if (!btn) return;
    const root = document.documentElement;
    const sync = () => {
      const dark = root.dataset.theme !== 'light';
      btn.textContent = dark ? '☀' : '☾';
      btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    };
    btn.onclick = () => {
      root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light';
      try { localStorage.setItem('theme', root.dataset.theme); } catch {}
      sync();
    };
    sync();
  })();

  /* ---------- vault index ---------- */
  let notes = [], recommended = [];
  const byId = new Map(), byName = new Map(), filesByPath = new Map(), filesByName = new Map();
  const mdCache = new Map();
  let current = null, navToken = 0;

  async function loadVault() {
    const res = await fetch(`${VAULT_DIR}/manifest.json`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`manifest.json: HTTP ${res.status}`);
    const m = await res.json();
    notes = (m.notes || []).map(n => {
      const id = n.path.replace(/\.md$/i, ''), parts = id.split('/');
      const rawTags = n.tags || [];
      return { id, path: n.path, title: parts[parts.length - 1], dir: parts.slice(0, -1).join('/'), rawTags, tags: rawTags.map(lower) };
    });
    notes.forEach(n => {
      byId.set(lower(n.id), n);
      const k = lower(n.title);
      if (!byName.has(k)) byName.set(k, []);
      byName.get(k).push(n);
    });
    (m.files || []).forEach(f => {
      filesByPath.set(lower(f), f);
      const k = lower(f.split('/').pop());
      if (!filesByName.has(k)) filesByName.set(k, f);
    });
    recommended = notes.filter(n => n.tags.includes(REC_TAG)).sort((a, b) => collator.compare(a.title, b.title));
  }

  /* Obsidian-style lookup: [[Note]] by file name (nearest folder wins), [[Folder/Note]] by path */
  function resolveNote(target, fromDir) {
    const t = lower(target.trim().replace(/\.md$/i, '').replace(/^\/+/, ''));
    if (!t) return null;
    if (byId.has(t)) return byId.get(t);
    if (t.includes('/')) return notes.find(n => lower(n.id).endsWith('/' + t)) || null;
    const list = byName.get(t);
    if (!list) return null;
    return list.find(n => lower(n.dir) === lower(fromDir)) || list.slice().sort((a, b) => a.id.length - b.id.length)[0];
  }
  function resolveFile(target) {
    const t = lower(target.trim().replace(/^\/+/, ''));
    return filesByPath.get(t) || filesByName.get(t.split('/').pop()) || null;
  }
  const fileUrl = p => `${VAULT_DIR}/${p.split('/').map(encodeURIComponent).join('/')}`;
  const routeOf = (id, heading) => `#${id.split('/').map(encodeURIComponent).join('/')}${heading ? '#' + encodeURIComponent(heading) : ''}`;
  const slug = s => s.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-');
  const decode = s => { try { return decodeURIComponent(s); } catch { return s; } };
  function joinPath(dir, rel) {
    try { return decodeURIComponent(new URL(encodeURI(rel), 'http://v/' + encodeURI(dir ? dir + '/' : '')).pathname.slice(1)); }
    catch { return rel; }
  }
  const isExternal = href => /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('//');

  /* Image options, written after the file name or inside the alt text, separated by |
       ![[pic.png|right|300]]   ![right|300](pic.png)
     wrap modes: left / right (text flows around the image), center (own line, centred); size: 300 or 300x200 */
  const WRAP_MODES = ['left', 'right', 'center'];
  function imgOptions(spec) {
    const o = { mode: '', width: '', height: '', alt: '' }, alt = [];
    String(spec || '').split('|').map(s => s.trim()).filter(Boolean).forEach(part => {
      const size = /^(\d+)(?:x(\d+))?$/.exec(part);
      if (size) { o.width = size[1]; o.height = size[2] || ''; }
      else if (WRAP_MODES.includes(lower(part))) o.mode = lower(part);
      else alt.push(part);
    });
    o.alt = alt.join(' ');
    return o;
  }
  const imgAttrs = o => `${o.mode ? ` data-wrap="${o.mode}"` : ''}${o.width ? ` width="${o.width}"` : ''}${o.height ? ` height="${o.height}"` : ''}`;

  /* ---------- markdown: Obsidian extensions for marked ---------- */
  function renderWikilink(t) {
    const dir = current ? current.dir : '';
    if (t.embed) {
      if (IMG_RE.test(t.target)) {
        const f = resolveFile(t.target);
        if (!f) return `<span class="gj-unresolved" title="File not found">${esc(t.target)}</span>`;
        const o = imgOptions(t.alias);
        return `<img class="gj-img" src="${esc(fileUrl(f))}" alt="${esc(o.alt || t.target)}"${imgAttrs(o)} loading="lazy">`;
      }
      const note = resolveNote(t.target, dir);
      if (note) return `<a class="gj-wikilink" href="${routeOf(note.id, t.heading)}">${esc(note.title)}</a>`;
      const f = resolveFile(t.target);
      if (f) return `<a class="gj-wikilink" href="${esc(fileUrl(f))}" target="_blank" rel="noopener">${esc(t.target)}</a>`;
      return `<span class="gj-unresolved" title="File not found">${esc(t.target)}</span>`;
    }
    const label = t.alias || (t.target ? t.target + (t.heading ? ' > ' + t.heading : '') : t.heading);
    const note = t.target ? resolveNote(t.target, dir) : current;
    if (!note) return `<span class="gj-unresolved" title="Note not found">${esc(label)}</span>`;
    const heading = t.heading && !t.heading.startsWith('^') ? t.heading : '';
    return `<a class="gj-wikilink" href="${routeOf(note.id, heading)}">${esc(label)}</a>`;
  }

  marked.use({
    gfm: true,
    breaks: true,   /* Obsidian's default: a single line break stays a line break */
    extensions: [
      {
        name: 'wikilink', level: 'inline',
        start(src) { const i = src.search(/!?\[\[/); return i < 0 ? undefined : i; },
        tokenizer(src) {
          const m = /^(!?)\[\[([^\]|#]*)(?:#([^\]|]*))?(?:\|([^\]]*))?\]\]/.exec(src);
          if (!m) return;
          return { type: 'wikilink', raw: m[0], embed: !!m[1], target: m[2].trim(), heading: (m[3] || '').trim(), alias: (m[4] || '').trim() };
        },
        renderer: renderWikilink
      },
      {
        name: 'highlight', level: 'inline',
        start(src) { const i = src.indexOf('=='); return i < 0 ? undefined : i; },
        tokenizer(src) {
          const m = /^==(?!=)([\s\S]+?)==/.exec(src);
          if (m) return { type: 'highlight', raw: m[0], tokens: this.lexer.inlineTokens(m[1]) };
        },
        renderer(t) { return `<mark>${this.parser.parseInline(t.tokens)}</mark>`; }
      }
    ]
  });

  const stripFrontmatter = md => md.replace(/^\uFEFF?---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/, '');

  /* ---------- post-processing of the rendered HTML ---------- */
  const CALLOUT_RE = /^\[!([\w-]+)\]([+-]?)[ \t]*(.*?)(?:<br\s*\/?>\s*|\n|$)([\s\S]*)$/i;
  function callouts(root) {
    root.querySelectorAll('blockquote').forEach(bq => {
      const p = bq.firstElementChild;
      if (!p || p.tagName !== 'P') return;
      const m = CALLOUT_RE.exec(p.innerHTML.trim());
      if (!m) return;
      const [, type, fold, title, rest] = m, kind = lower(type);
      const box = document.createElement(fold ? 'details' : 'div');
      box.className = 'gj-callout';
      box.dataset.callout = kind;
      if (fold === '+') box.open = true;
      const head = document.createElement(fold ? 'summary' : 'div');
      head.className = 'gj-callout-title';
      const label = document.createElement('span');   /* one flex item, so inline code stays in the text flow */
      label.innerHTML = title.trim() || kind[0].toUpperCase() + kind.slice(1);
      head.append(label);
      const body = document.createElement('div');
      body.className = 'gj-callout-body';
      if (rest.trim()) p.innerHTML = rest; else p.remove();
      body.append(...bq.childNodes);
      box.append(head, body);
      bq.replaceWith(box);
    });
  }

  function tagify(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: n => n.nodeValue.includes('#') && !n.parentElement.closest('code,pre,a') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const re = /(^|[\s(])#([\p{L}\p{N}_/-]*\p{L}[\p{L}\p{N}_/-]*)/gu;
    nodes.forEach(node => {
      const text = node.nodeValue, frag = document.createDocumentFragment();
      let last = 0, m, hit = false;
      re.lastIndex = 0;
      while ((m = re.exec(text))) {
        const start = m.index + m[1].length;
        frag.append(text.slice(last, start));
        const chip = document.createElement('span');
        chip.className = 'gj-tag';
        chip.textContent = '#' + m[2];
        frag.append(chip);
        last = start + 1 + m[2].length;
        hit = true;
      }
      if (hit) { frag.append(text.slice(last)); node.replaceWith(frag); }
    });
  }

  function enhance(root, note) {
    /* heading ids, so [[Note#Heading]] links can scroll to them */
    const used = new Map();
    root.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach(h => {
      let id = slug(h.textContent) || 'section';
      const n = used.get(id) || 0;
      used.set(id, n + 1);
      h.id = n ? `${id}-${n}` : id;
    });

    callouts(root);

    /* plain markdown links: external, links to other notes, links to files, links within this note */
    root.querySelectorAll('a[href]').forEach(a => {
      if (a.classList.contains('gj-wikilink')) return;
      const href = a.getAttribute('href');
      if (isExternal(href)) { a.target = '_blank'; a.rel = 'noopener'; return; }
      if (href.startsWith('#')) { a.setAttribute('href', routeOf(note.id, decode(href.slice(1)))); return; }
      const [pathPart, hashPart] = href.split('#');
      const abs = joinPath(note.dir, decode(pathPart));
      if (/\.md$/i.test(abs)) {
        const target = byId.get(lower(abs.replace(/\.md$/i, '')));
        if (target) a.setAttribute('href', routeOf(target.id, hashPart ? decode(hashPart) : ''));
      } else {
        a.setAttribute('href', fileUrl(abs));
        a.target = '_blank'; a.rel = 'noopener';
      }
    });

    /* images written as ![alt](path) are relative to the note's folder */
    root.querySelectorAll('img:not(.gj-img)').forEach(img => {
      const src = img.getAttribute('src') || '';
      if (!isExternal(src) && !src.startsWith('data:')) img.setAttribute('src', fileUrl(joinPath(note.dir, decode(src))));
      img.loading = 'lazy';
      const o = imgOptions(img.getAttribute('alt'));
      if (o.mode || o.width) {
        img.alt = o.alt;
        if (o.mode) img.dataset.wrap = o.mode;
        if (o.width) img.setAttribute('width', o.width);
        if (o.height) img.setAttribute('height', o.height);
      }
    });

    /* a paragraph that holds nothing but a floated image shouldn't add a gap above the text it sits beside */
    root.querySelectorAll('img[data-wrap=left],img[data-wrap=right]').forEach(img => {
      const p = img.parentElement;
      if (p.tagName === 'P' && p.children.length === 1 && !p.textContent.trim()) p.classList.add('gj-floatonly');
    });

    root.querySelectorAll('table').forEach(t => {
      const wrap = document.createElement('div');
      wrap.className = 'gj-tablewrap';
      t.replaceWith(wrap);
      wrap.append(t);
    });

    tagify(root);

    /* the file name is already shown as the page title, so drop a first heading that repeats it */
    const first = root.firstElementChild;
    if (first && first.tagName === 'H1' && slug(first.textContent) === slug(note.title)) first.remove();
  }

  /* ---------- showing a note ---------- */
  const noteEl = $('#note');

  async function getMarkdown(note) {
    if (mdCache.has(note.id)) return mdCache.get(note.id);
    const res = await fetch(fileUrl(note.path));
    if (!res.ok) throw new Error(`${note.path}: HTTP ${res.status}`);
    const text = await res.text();
    mdCache.set(note.id, text);
    return text;
  }

  function markActive(note) {
    document.querySelectorAll('.gj-link').forEach(a => {
      const on = a.dataset.id === note.id;
      a.classList.toggle('on', on);
      if (on) {
        a.setAttribute('aria-current', 'page');
        for (let d = a.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
      } else a.removeAttribute('aria-current');
    });
  }

  function scrollToHeading(heading) {
    const id = heading ? slug(heading) : '';
    const target = id ? noteEl.querySelector('#' + CSS.escape(id)) : null;
    if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
  }

  async function showNote(note, heading) {
    const token = ++navToken;
    if (current !== note) {
      let md;
      try { md = await getMarkdown(note); }
      catch (e) {
        console.error('Game Jam Guide: could not load note', e);
        if (token === navToken) noteEl.innerHTML = '<p class="gj-msg">Couldn’t load this note. Try refreshing the page.</p>';
        return;
      }
      if (token !== navToken) return;   /* a newer navigation won */
      current = note;                   /* the wikilink renderer reads this while parsing */
      const crumb = note.dir ? `<div class="gj-crumb">${esc(note.dir.split('/').join(' / '))}</div>` : '';
      const tags = note.rawTags.map(t => `<span class="gj-tag">#${esc(t)}</span>`).join('');
      noteEl.innerHTML = `<header class="gj-head">${crumb}<h1 class="gj-title">${esc(note.title)}</h1>${tags ? `<div class="gj-tags">${tags}</div>` : ''}</header><div class="gj-body">${marked.parse(stripFrontmatter(md))}</div>`;
      enhance($('.gj-body', noteEl), note);
      document.title = `${note.title} – ${SITE_TITLE}`;
      markActive(note);
    }
    scrollToHeading(heading);
  }

  function showMissing() {
    current = null;
    noteEl.innerHTML = '<h1 class="gj-title">Note not found</h1><p class="gj-msg">That note doesn’t exist in this guide. <a href="#">Back to the start</a></p>';
    document.title = `Not found – ${SITE_TITLE}`;
    document.querySelectorAll('.gj-link.on').forEach(a => a.classList.remove('on'));
  }

  function parseHash() {
    const raw = location.hash.slice(1);
    if (!raw) return { id: '', heading: '' };
    const [p, h] = raw.split('#');
    return { id: p.split('/').map(decode).join('/'), heading: h ? decode(h) : '' };
  }

  async function route() {
    const { id, heading } = parseHash();
    const note = id ? byId.get(lower(id)) : (byId.get(lower(HOME_NOTE)) || recommended[0] || notes[0]);
    if (!note) return showMissing();
    await showNote(note, heading);
  }

  /* ---------- explorer ---------- */
  const folderState = store.get('gj-folders', {});

  function buildTree() {
    const root = { name: '', path: '', folders: new Map(), notes: [] };
    notes.forEach(n => {
      let node = root;
      n.dir.split('/').filter(Boolean).forEach((part, i, arr) => {
        const path = arr.slice(0, i + 1).join('/');
        if (!node.folders.has(part)) node.folders.set(part, { name: part, path, folders: new Map(), notes: [] });
        node = node.folders.get(part);
      });
      node.notes.push(n);
    });
    return root;
  }

  function treeHTML(node, depth) {
    const folders = [...node.folders.values()].sort((a, b) => collator.compare(a.name, b.name));
    const items = node.notes.slice().sort((a, b) => collator.compare(a.title, b.title));
    const open = f => (folderState[f.path] === undefined ? depth === 0 : folderState[f.path]) ? ' open' : '';
    return folders.map(f => `<details class="gj-folder" data-path="${esc(f.path)}"${open(f)}><summary>${esc(f.name)}</summary><div class="gj-children">${treeHTML(f, depth + 1)}</div></details>`).join('') +
      items.map(n => `<a class="gj-link" data-id="${esc(n.id)}" href="${routeOf(n.id)}">${esc(n.title)}</a>`).join('');
  }

  function renderExplorer() {
    $('#recSection').hidden = !recommended.length;
    $('#recList').innerHTML = recommended.map(n =>
      `<li><a class="gj-link" data-id="${esc(n.id)}" href="${routeOf(n.id)}"><span>${esc(n.title)}</span>${n.dir ? `<span class="gj-sub">${esc(n.dir.split('/').pop())}</span>` : ''}</a></li>`).join('');
    const tree = $('#tree');
    tree.innerHTML = treeHTML(buildTree(), 0);
    tree.addEventListener('toggle', e => {   /* remember which folders are open */
      const d = e.target;
      if (d.matches && d.matches('details.gj-folder')) { folderState[d.dataset.path] = d.open; store.set('gj-folders', folderState); }
    }, true);
  }

  /* mobile slide-over */
  const gj = $('#gj'), toggle = $('#explorerToggle'), scrim = $('#scrim');
  const setOpen = open => { gj.classList.toggle('open', open); toggle.setAttribute('aria-expanded', open); scrim.hidden = !open; };
  toggle.onclick = () => setOpen(!gj.classList.contains('open'));
  scrim.onclick = () => setOpen(false);
  addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });
  $('#explorer').addEventListener('click', e => { if (e.target.closest('a.gj-link')) setOpen(false); });

  /* ---------- start ---------- */
  (async () => {
    try { await loadVault(); }
    catch (e) {
      console.error('Game Jam Guide: could not load vault/manifest.json. Run vault/build_manifest.bat to create it.', e);
      noteEl.innerHTML = '<p class="gj-msg">Couldn’t load the guide. Try refreshing the page.</p>';
      return;
    }
    renderExplorer();
    addEventListener('hashchange', route);
    route();
  })();
})();