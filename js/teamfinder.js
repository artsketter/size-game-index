/* Team finder: Discord sign-in (Supabase), a profile editor and a ranked list of people looking for a team.
   Needs js/supabase.js (see supabase/README.md) and the database from supabase/schema.sql.

   Everything people type is treated as untrusted: it is cleaned before it is saved, the database cleans and
   validates it again, and it is only ever put on the page as plain text (never as HTML). */
(() => {
  'use strict';

  /* Never run inside someone else's page (clickjacking). */
  if (window.top !== window.self) { document.documentElement.textContent = ''; return; }

  /* ---------- configuration: paste your own values (Supabase dashboard -> Project Settings -> API) ---------- */
  const SUPABASE_URL = 'https://dyupovkpeaawthkwxtkg.supabase.co/';
  const SUPABASE_KEY = 'sb_publishable_CWT6nX2QbdhdowuzrFFqbA_cHOtNe_R';   /* the publishable (or legacy "anon") key is meant to be public; never use a secret key here */

  /* limits: keep in sync with supabase/schema.sql */
  const NAME_MAX = 32, BIO_MAX = 500, LINKS_MAX = 6, LINK_MAX = 200;
  const LEVELS = [
    { id: 'beginner', label: 'Beginner' },
    { id: 'dabbler', label: 'Dabbler' },
    { id: 'active_jammer', label: 'Active jammer' },
    { id: 'active_developer', label: 'Active developer' }
  ];
  /* Preference lists, in display order. The ids must match supabase/add_preferences.sql. */
  const SIZES = [
    { id: 'micro', label: 'Micro' }, { id: 'mini', label: 'Mini' }, { id: 'amazon', label: 'Amazon' },
    { id: 'minigiant', label: 'Minigiant' }, { id: 'giant', label: 'Giant' }, { id: 'giga', label: 'Giga' },
    { id: 'terra', label: 'Terra' }
  ];
  const GENDERS = [
    { id: 'larger_female', label: 'Larger Female' }, { id: 'larger_male', label: 'Larger Male' },
    { id: 'larger_femboy', label: 'Larger Femboy' }, { id: 'larger_futa', label: 'Larger Futa' }
  ];
  const NICHES = [
    { id: 'furry', label: 'Furry' }, { id: 'expansion', label: 'Expansion' }, { id: 'muscle', label: 'Muscle' },
    { id: 'fart', label: 'Fart' }, { id: 'pee', label: 'Pee' }, { id: 'scat', label: 'Scat' }, { id: 'gore', label: 'Gore' }
  ];
  const SPECIALIZATIONS = [
    { id: 'programmer', label: 'Programmer' }, { id: '2d_artist', label: '2D Artist' },
    { id: '3d_artist', label: '3D Artist' }, { id: 'writer', label: 'Writer' },
    { id: 'sound_artist', label: 'Sound Artist' }, { id: 'game_designer', label: 'Game Designer' }
  ];
  const PREF_FIELDS = [
    { key: 'size_prefs', box: '#sizeBox', options: SIZES },
    { key: 'gender_prefs', box: '#genderBox', options: GENDERS },
    { key: 'niche_prefs', box: '#nicheBox', options: NICHES },
    { key: 'specializations', box: '#specBox', options: SPECIALIZATIONS }
  ];
  /* Keeps only known ids, without repeats, in the list's own order. */
  const inOrder = (options, chosen) => { const set = new Set(chosen || []); return options.filter(o => set.has(o.id)).map(o => o.id); };
  const labelOf = (options, id) => (options.find(o => o.id === id) || {}).label || id;
  const DISCORD_CDN = /^https:\/\/cdn\.discordapp\.com\//;

  const $ = (s, r = document) => r.querySelector(s);

  /* Builds DOM nodes. Strings become text, so user content can never turn into markup. */
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === false || v == null) continue;
      el.setAttribute(k, v === true ? '' : String(v));
    }
    kids.flat().forEach(c => { if (c != null && c !== false) el.append(c); });
    return el;
  }

  /* ---------- cleaning and checking what people type (mirrors the database rules) ---------- */
  const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
  const CONTROL_KEEP_NL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/g;
  const INVISIBLE = /[\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;   /* zero-width and right-to-left override characters */
  const cleanLine = s => String(s ?? '').replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  const cleanText = s => String(s ?? '').replace(/\r\n?/g, '\n').replace(CONTROL_KEEP_NL, ' ').replace(INVISIBLE, '')
    .replace(/\n{3,}/g, '\n\n').replace(/^[ \n]+|[ \n]+$/g, '');

  const LINK_BAD = /[\s\u0000-\u001F\u007F-\u009F<>"'`\\]/;
  function normalizeLink(raw) {
    const s = cleanLine(raw);
    if (!s) return { empty: true };
    if (LINK_BAD.test(s)) return { error: 'Links can’t contain spaces or quote characters.' };
    let u;
    try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s); }
    catch { return { error: 'That doesn’t look like a valid link.' }; }
    if (u.protocol !== 'https:') return { error: 'Links must start with https://' };
    if (u.username || u.password) return { error: 'Links can’t contain a username or password.' };
    if (!/^[a-z0-9.-]+$/i.test(u.hostname) || !u.hostname.includes('.')) return { error: 'That doesn’t look like a valid web address.' };
    if (u.href.length > LINK_MAX) return { error: `Links can be at most ${LINK_MAX} characters.` };
    if (LINK_BAD.test(u.href)) return { error: 'This link contains characters that aren’t allowed.' };
    return { url: u.href };
  }
  /* A link from the database, re-checked before it is shown or made clickable. */
  function linkView(raw) {
    const r = normalizeLink(raw);
    if (!r.url) return null;
    const u = new URL(r.url);
    let label = u.hostname.replace(/^www\./, '') + (u.pathname !== '/' ? u.pathname : '');
    if (label.length > 44) label = label.slice(0, 43) + '…';
    return { href: r.url, label };
  }

  /* ---------- small helpers ---------- */
  const levelIndex = id => LEVELS.findIndex(l => l.id === id);
  const levelLabel = id => (LEVELS[levelIndex(id)] || {}).label || '';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const initial = name => (Array.from(String(name || '?'))[0] || '?').toUpperCase();

  function sizedAvatarUrl(url, px) {
    const size = Math.min(512, 2 ** Math.ceil(Math.log2(px * 2)));
    return /[?&]size=/.test(url) ? url : url + (url.includes('?') ? '&' : '?') + 'size=' + size;
  }
  function avatar(p, px) {
    const wrap = h('span', { class: 'tf-avatar', 'aria-hidden': 'true' });
    wrap.style.setProperty('--s', px + 'px');
    const fallback = () => wrap.replaceChildren(h('span', { class: 'tf-initial' }, initial(p.display_name)));
    if (!p.avatar_url || !DISCORD_CDN.test(p.avatar_url)) { fallback(); return wrap; }
    const img = h('img', { src: sizedAvatarUrl(p.avatar_url, px), alt: '', width: px, height: px, loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', fallback, { once: true });
    wrap.append(img);
    return wrap;
  }

  /* ---------- state ---------- */
  let sb = null;                 /* Supabase client */
  let me = null;                 /* my own profile row */
  let skillOptions = [];
  let profiles = [];             /* other people's visible profiles */
  let selected = null;           /* discord id of the profile last opened */
  let activeUser = null;
  let pendingGateMsg = '';       /* message to show on the sign-in screen after signing out */
  const gate = $('#gate'), app = $('#app'), gallery = $('#gallery');
  const panel = $('#profilePanel'), scrim = $('#scrim'), profileBtn = $('#profileBtn'), dlg = $('#profileDialog');

  /* ---------- signed-out gate ---------- */
  function showGate(msg, isError) {
    gate.hidden = false;
    $('#gateLoading').hidden = true;
    $('#gateLogin').hidden = false;
    const box = $('#gateError');
    box.hidden = !msg;
    box.textContent = msg || '';
    box.className = isError ? 'tf-error' : 'tf-info';
    $('#loginBtn').disabled = false;
    app.hidden = true;
    profileBtn.hidden = true;
  }
  function showGateLoading(text) {
    gate.hidden = false;
    $('#gateLogin').hidden = true;
    $('#gateLoading').hidden = false;
    $('#gateLoading').textContent = text;
    app.hidden = true;
  }
  /* Remove every trace of other people's data from the page when signing out. */
  function wipe() {
    activeUser = null; me = null; profiles = []; selected = null; skillOptions = [];
    gallery.replaceChildren();
    $('#skillBox').replaceChildren();
    $('#linkList').replaceChildren();
    profileBtn.replaceChildren();
    if (dlg.open) dlg.close();
    closePanel(false);
  }

  /* ---------- ranking: same experience level first, then the most skills you don't have ---------- */
  function rankProfiles() {
    const myLevel = levelIndex(me.experience);
    const mine = new Set(me.skills || []);
    const mySizes = new Set(me.size_prefs || []);
    profiles.forEach(p => {
      p._sizes = inOrder(SIZES, p.size_prefs).filter(s => mySizes.has(s));   /* sizes we both like */
      const theirs = p.skills || [];
      const fresh = theirs.filter(s => !mine.has(s));
      const lvl = levelIndex(p.experience);
      const gap = myLevel < 0 || lvl < 0 ? null : Math.abs(myLevel - lvl);
      const levelPoints = gap === 0 ? 100 : gap === 1 ? 40 : gap === 2 ? 10 : 0;
      const complement = theirs.length ? fresh.length / theirs.length : 0;   /* share of their skills you lack */
      p._fresh = fresh;
      p._common = theirs.length - fresh.length;   /* skills you both have */
      p._gap = gap;
      p._score = levelPoints + complement * 60;
    });
  }
  const compare = (a, b) =>
    b._sizes.length - a._sizes.length ||          /* shared size preferences come first */
    b._score - a._score ||
    (b._gap === 0) - (a._gap === 0) ||
    b._fresh.length - a._fresh.length ||
    String(b.updated_at).localeCompare(String(a.updated_at));

  /* ---------- cards ---------- */
  function matchNodes(p) {
    const bits = [];
    if (p._sizes.length) bits.push(h('span', { class: 'tf-good' }, `${plural(p._sizes.length, 'size', 'sizes')} in common`));
    if (p._gap === 0) bits.push(h('span', { class: 'tf-good' }, 'Same level'));
    else if (p._gap === 1) bits.push('One level apart');
    if ((p.skills || []).length) {
      bits.push(`${plural(p._common, 'skill', 'skills')} in common`);
      bits.push(`${plural(p._fresh.length, 'skill', 'skills')} you don’t have`);
    }
    const out = [];
    bits.forEach((b, i) => { if (i) out.push(' · '); out.push(b); });
    return out;
  }
  function buildCard(p) {
    const match = matchNodes(p);
    const card = h('button', { type: 'button', class: 'card tf-card' + (p.discord_id === selected ? ' on' : ''), 'aria-pressed': String(p.discord_id === selected) },
      h('div', { class: 'thumb tf-thumb' }, avatar(p, 88)),
      h('div', { class: 'body' },
        h('div', {}, h('h3', {}, p.display_name), h('div', { class: 'tf-handle' }, '@' + p.discord_username)),
        p.bio ? h('p', { class: 'sum tf-sum' }, p.bio) : null,
        p.experience ? h('div', { class: 'meta' }, h('span', { class: 'boxed' }, levelLabel(p.experience))) : null,
        match.length ? h('div', { class: 'tf-match' }, match) : null));
    card.addEventListener('click', () => openProfile(p, card));
    return card;
  }
  /* My own card: shown first when my profile is visible. Clicking it opens the edit panel. */
  function buildMyCard() {
    const card = h('button', { type: 'button', class: 'card tf-card tf-me' },
      h('div', { class: 'thumb tf-thumb' }, avatar(me, 88)),
      h('div', { class: 'body' },
        h('div', {}, h('h3', {}, me.display_name), h('div', { class: 'tf-handle' }, '@' + me.discord_username)),
        me.bio ? h('p', { class: 'sum tf-sum' }, me.bio) : null,
        me.experience ? h('div', { class: 'meta' }, h('span', { class: 'boxed' }, levelLabel(me.experience))) : null,
        h('div', { class: 'tf-match' }, h('span', { class: 'tf-good' }, 'This is you'), ' · Click to edit')));
    card.addEventListener('click', openPanel);
    return card;
  }
  function renderList() {
    rankProfiles();
    const sorted = [...profiles].sort(compare);
    const cards = sorted.map(buildCard);
    if (me && me.visible) cards.unshift(buildMyCard());
    gallery.replaceChildren(...cards);
    $('#empty').hidden = sorted.length > 0;
    $('#count').textContent = sorted.length ? plural(sorted.length, 'person', 'people') : '';
  }
  function renderNotice() {
    const parts = [];
    if (!(me.gender_prefs || []).length) parts.push('Pick at least one gender preference. You’ll only see people who share one with you.');
    if (!me.experience || !(me.skills || []).length) parts.push('Set your experience level and software in your profile so the list can match you with the right people.');
    if (!me.visible) parts.push('Your profile is hidden, so other people can’t see you yet.');
    $('#notice').hidden = !parts.length;
    $('#noticeText').textContent = parts.join(' ');
  }

  /* ---------- pop-up with one person's full profile ---------- */
  function openProfile(p, card) {
    selected = p.discord_id;
    gallery.querySelectorAll('.tf-card.on').forEach(c => { c.classList.remove('on'); c.setAttribute('aria-pressed', 'false'); });
    card.classList.add('on');
    card.setAttribute('aria-pressed', 'true');

    $('#dlgAvatar').replaceChildren(avatar(p, 72));
    $('#dlgName').textContent = p.display_name;
    $('#dlgHandle').textContent = '@' + p.discord_username;
    $('#dlgLevel').replaceChildren(...(p.experience ? [h('span', { class: 'boxed' }, levelLabel(p.experience))] : []));
    $('#dlgMatch').replaceChildren(...matchNodes(p));
    $('#dlgBio').textContent = p.bio || '';
    $('#dlgBioSec').hidden = !p.bio;

    const skills = p.skills || [];
    $('#dlgSkills').replaceChildren(...skills.map(s => h('span', { class: 'chip' + (p._fresh.includes(s) ? ' tf-new' : '') }, s)));
    $('#dlgSkillsSec').hidden = !skills.length;

    /* Sizes, genders and niches: everything they picked, with the ones you share highlighted. */
    const prefChips = (options, theirs, ours) => {
      const shared = new Set(ours || []);
      return inOrder(options, theirs).map(id => h('span', { class: 'chip' + (shared.has(id) ? ' tf-shared' : '') }, labelOf(options, id)));
    };
    const sizeChips = prefChips(SIZES, p.size_prefs, me.size_prefs);
    $('#dlgSizes').replaceChildren(...sizeChips);
    $('#dlgSizeSec').hidden = !sizeChips.length;
    const genderChips = prefChips(GENDERS, p.gender_prefs, me.gender_prefs);
    $('#dlgGenders').replaceChildren(...genderChips);
    $('#dlgGenderSec').hidden = !genderChips.length;
    const nicheChips = prefChips(NICHES, p.niche_prefs, me.niche_prefs);
    $('#dlgNiches').replaceChildren(...nicheChips);
    $('#dlgNicheSec').hidden = !nicheChips.length;

    const specChips = inOrder(SPECIALIZATIONS, p.specializations).map(id => h('span', { class: 'chip' }, labelOf(SPECIALIZATIONS, id)));
    $('#dlgSpecs').replaceChildren(...specChips);
    $('#dlgSpecSec').hidden = !specChips.length;

    const links = (p.links || []).map(linkView).filter(Boolean);
    $('#dlgLinks').replaceChildren(...links.map(l => h('li', {}, h('a', { href: l.href, target: '_blank', rel: 'noopener noreferrer nofollow ugc' }, l.label))));
    $('#dlgLinksSec').hidden = !links.length;

    const dm = $('#dlgDiscord');
    dm.hidden = !/^[0-9]{5,25}$/.test(p.discord_id);
    if (!dm.hidden) dm.setAttribute('href', 'https://discord.com/users/' + p.discord_id);

    dlg.showModal();
  }
  $('#dlgClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', e => { if (e.target === dlg) dlg.close(); });   /* click on the dimmed background */

  /* ---------- side panel: my profile ---------- */
  function setStatus(msg, kind) {
    const st = $('#saveStatus');
    st.textContent = msg || '';
    st.className = 'tf-status' + (kind ? ' ' + kind : '');
  }
  function updateVisHint() {
    $('#visHint').textContent = me.visible
      ? 'Your profile is visible to everyone who is signed in.'
      : 'Your profile is hidden. Nobody else can see it until you turn this on.';
  }
  function updateBioCount() { $('#bioCount').textContent = `${$('#fBio').value.length} / ${BIO_MAX}`; }
  function updateSkillCount() {
    const n = $('#skillBox').querySelectorAll('input:checked').length;
    $('#skillCount').textContent = n ? `(${n} selected)` : '';
  }
  function syncAddLink() { $('#addLink').disabled = $('#linkList').children.length >= LINKS_MAX; }
  function addLinkRow(value = '') {
    const input = h('input', { type: 'url', maxlength: LINK_MAX, placeholder: 'https://…', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Social link' });
    input.value = value;
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); $('#linkError').hidden = true; });
    const remove = h('button', { type: 'button', class: 'tf-iconbtn', 'aria-label': 'Remove this link' }, '×');
    const row = h('li', { class: 'tf-linkrow' }, input, remove);
    remove.addEventListener('click', () => { row.remove(); syncAddLink(); });
    $('#linkList').append(row);
    syncAddLink();
    return input;
  }
  function buildExperienceSelect() {
    $('#fExp').replaceChildren(h('option', { value: '' }, 'Select…'), ...LEVELS.map(l => h('option', { value: l.id }, l.label)));
  }
  function buildPrefBoxes() {
    PREF_FIELDS.forEach(f => {
      $(f.box).replaceChildren(...f.options.map(o => {
        const cb = h('input', { type: 'checkbox' });
        cb.value = o.id;
        return h('label', { class: 'tf-check' }, cb, h('span', {}, o.label));
      }));
    });
  }
  function buildSkillBox() {
    const groups = new Map();
    skillOptions.forEach(o => { if (!groups.has(o.category)) groups.set(o.category, []); groups.get(o.category).push(o.name); });
    const box = $('#skillBox');
    box.replaceChildren();
    groups.forEach((names, category) => {
      const group = h('div', { class: 'tf-skillgroup' }, h('h3', {}, category));
      names.forEach(name => {
        const cb = h('input', { type: 'checkbox' });
        cb.value = name;
        group.append(h('label', { class: 'tf-check' }, cb, h('span', {}, name)));
      });
      box.append(group);
    });
  }
  function renderNavAvatar() {
    profileBtn.replaceChildren(avatar(me, 34));
    profileBtn.hidden = false;
  }
  function fillForm() {
    $('#fVisible').checked = !!me.visible;
    updateVisHint();
    $('#pAvatar').replaceChildren(avatar(me, 56));
    $('#fName').value = me.display_name || '';
    $('#fName').removeAttribute('aria-invalid');
    $('#pHandle').textContent = '@' + me.discord_username;
    $('#fBio').value = me.bio || '';
    updateBioCount();
    $('#fExp').value = levelIndex(me.experience) >= 0 ? me.experience : '';
    const mine = new Set(me.skills || []);
    $('#skillBox').querySelectorAll('input').forEach(cb => { cb.checked = mine.has(cb.value); });
    updateSkillCount();
    PREF_FIELDS.forEach(f => {
      const chosen = new Set(me[f.key] || []);
      $(f.box).querySelectorAll('input').forEach(cb => { cb.checked = chosen.has(cb.value); });
    });
    $('#linkList').replaceChildren();
    (me.links || []).forEach(l => addLinkRow(l));
    syncAddLink();
    $('#linkError').hidden = true;
    setStatus('');
  }
  function openPanel() {
    if (!me) return;
    fillForm();
    panel.hidden = false;
    scrim.hidden = false;
    profileBtn.setAttribute('aria-expanded', 'true');
    $('#panelClose').focus();
  }
  function closePanel(restoreFocus = true) {
    if (panel.hidden) return;
    panel.hidden = true;
    scrim.hidden = true;
    profileBtn.setAttribute('aria-expanded', 'false');
    if (restoreFocus) profileBtn.focus();
  }

  /* Reads and checks the form. Returns { values } or { errors }. */
  function readForm() {
    const errors = [];
    const nameInput = $('#fName');
    nameInput.removeAttribute('aria-invalid');
    const name = cleanLine(nameInput.value);
    if (!name) { errors.push('Display name can’t be empty.'); nameInput.setAttribute('aria-invalid', 'true'); }
    else if (name.length > NAME_MAX) { errors.push(`Display name can be at most ${NAME_MAX} characters.`); nameInput.setAttribute('aria-invalid', 'true'); }

    const bio = cleanText($('#fBio').value);
    if (bio.length > BIO_MAX) errors.push(`The description can be at most ${BIO_MAX} characters.`);

    const exp = $('#fExp').value;
    const experience = levelIndex(exp) >= 0 ? exp : null;

    const known = new Set(skillOptions.map(o => o.name));
    const skills = [...$('#skillBox').querySelectorAll('input:checked')].map(cb => cb.value).filter(v => known.has(v));

    const links = [];
    let linkProblem = '';
    $('#linkList').querySelectorAll('input').forEach(input => {
      input.removeAttribute('aria-invalid');
      const r = normalizeLink(input.value);
      if (r.empty) return;
      if (r.error) { input.setAttribute('aria-invalid', 'true'); linkProblem = linkProblem || r.error; return; }
      if (!links.includes(r.url)) links.push(r.url);
    });
    const linkBox = $('#linkError');
    linkBox.hidden = !linkProblem;
    linkBox.textContent = linkProblem;
    if (linkProblem) errors.push(linkProblem);
    if (links.length > LINKS_MAX) errors.push(`You can add up to ${LINKS_MAX} links.`);

    const prefs = {};
    PREF_FIELDS.forEach(f => {
      prefs[f.key] = inOrder(f.options, [...$(f.box).querySelectorAll('input:checked')].map(cb => cb.value));
    });

    return errors.length ? { errors } : { values: { display_name: name, bio, experience, skills, links, ...prefs } };
  }
  const friendly = (error, fallback) => (error && error.code === '22023' && error.message) ? error.message : fallback;

  async function saveProfile(values, okMessage) {
    const { data, error } = await sb.from('profiles').update(values).eq('user_id', me.user_id).select().single();
    if (error) { console.error('Team finder: save failed', error); return { error }; }
    me = data;
    renderNotice();
    if (okMessage !== undefined) setStatus(okMessage, 'ok');
    return { data };
  }
  $('#profileForm').addEventListener('submit', async e => {
    e.preventDefault();
    const r = readForm();
    if (r.errors) { setStatus(r.errors[0], 'error'); return; }
    const btn = $('#saveBtn');
    btn.disabled = true;
    setStatus('Saving…');
    const res = await saveProfile(r.values, 'Saved.');
    btn.disabled = false;
    if (res.error) { setStatus(friendly(res.error, 'Couldn’t save your profile. Please try again.'), 'error'); return; }
    fillForm();
    setStatus('Saved.', 'ok');
    renderNavAvatar();
    try { profiles = await fetchOthers(); }      /* a new gender preference changes who you can see */
    catch (err) { console.error('Team finder: reloading the list failed', err); }
    renderList();      /* my skills and sizes may have changed, so the ranking may too */
  });
  $('#fVisible').addEventListener('change', async e => {
    const box = e.target, want = box.checked;
    box.disabled = true;
    const res = await saveProfile({ visible: want });
    box.disabled = false;
    if (res.error) { box.checked = !want; setStatus(friendly(res.error, 'Couldn’t change that. Please try again.'), 'error'); return; }
    updateVisHint();
    renderList();      /* add or remove my own card at the top of the list */
    setStatus(want ? 'Your profile is now visible.' : 'Your profile is now hidden.', 'ok');
  });
  $('#fBio').addEventListener('input', updateBioCount);
  $('#skillBox').addEventListener('change', updateSkillCount);
  $('#addLink').addEventListener('click', () => { if ($('#linkList').children.length < LINKS_MAX) addLinkRow('').focus(); });
  $('#fName').addEventListener('input', e => e.target.removeAttribute('aria-invalid'));

  profileBtn.addEventListener('click', () => (panel.hidden ? openPanel() : closePanel()));
  $('#panelClose').addEventListener('click', () => closePanel());
  scrim.addEventListener('click', () => closePanel());
  $('#noticeBtn').addEventListener('click', openPanel);
  addEventListener('keydown', e => { if (e.key === 'Escape' && !dlg.open) closePanel(); });

  $('#logoutBtn').addEventListener('click', async () => { await sb.auth.signOut(); });
  $('#deleteBtn').addEventListener('click', async () => {
    if (!confirm('Delete your account and profile permanently? This can’t be undone.')) return;
    const { error } = await sb.rpc('delete_my_account');
    if (error) { console.error('Team finder: delete failed', error); setStatus('Couldn’t delete your account. Please try again.', 'error'); return; }
    pendingGateMsg = 'Your account and profile have been deleted.';
    await sb.auth.signOut({ scope: 'local' });
    wipe();
    showGate(pendingGateMsg, false);
  });

  /* ---------- loading data after sign-in ---------- */
  /* Other people's visible profiles. The database only returns people who share at least one gender
     preference with you (see supabase/add_preferences.sql). */
  async function fetchOthers() {
    const { data, error } = await sb.rpc('list_profiles');
    if (error) throw error;
    return data || [];
  }
  async function loadAll(userId) {
    $('#loadError').hidden = true;
    const [prof, opts] = await Promise.all([
      sb.rpc('sync_my_profile'),
      sb.from('skill_options').select('name,category,sort').order('sort')
    ]);
    if (prof.error) throw prof.error;
    if (opts.error) throw opts.error;
    const mine = Array.isArray(prof.data) ? prof.data[0] : prof.data;
    if (!mine) throw new Error('No profile was returned.');
    const others = await fetchOthers();
    if (activeUser !== userId) return;          /* signed out while loading */

    me = mine;
    skillOptions = opts.data || [];
    profiles = others;
    buildSkillBox();
    renderNavAvatar();
    renderNotice();
    renderList();
    gate.hidden = true;
    app.hidden = false;
  }
  async function begin(session) {
    const userId = session.user.id;
    if (activeUser === userId) return;           /* already running for this person */
    activeUser = userId;
    pendingGateMsg = '';
    showGateLoading('Loading…');
    try { await loadAll(userId); }
    catch (e) {
      console.error('Team finder: loading failed', e);
      if (activeUser !== userId) return;
      gate.hidden = true;
      app.hidden = false;
      $('#loadError').hidden = false;
    }
  }
  $('#retryBtn').addEventListener('click', async () => {
    if (!activeUser) return;
    try { await loadAll(activeUser); } catch (e) { console.error('Team finder: loading failed', e); $('#loadError').hidden = false; }
  });

  /* ---------- sign-in ---------- */
  function authErrorFromUrl() {
    const q = new URLSearchParams(location.search), hsh = new URLSearchParams(location.hash.slice(1));
    return q.get('error_description') || hsh.get('error_description') || '';
  }
  $('#loginBtn').addEventListener('click', async () => {
    $('#loginBtn').disabled = true;
    /* "custom:discord" is set up in Supabase -> Authentication -> Providers. Asking only for "openid identify"
       means Discord shares the username and avatar but never the email address. */
    const { error } = await sb.auth.signInWithOAuth({
      provider: 'custom:discord',
      options: { redirectTo: location.origin + location.pathname, scopes: 'openid identify' }
    });
    if (error) { console.error('Team finder: sign-in failed', error); showGate('Couldn’t start the Discord sign-in. Please try again.', true); }
  });

  /* ---------- dark mode toggle (same as the other pages) ---------- */
  (() => {
    const btn = $('#themeToggle');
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

  /* ---------- start ---------- */
  async function init() {
    buildExperienceSelect();
    buildPrefBoxes();
    if (!window.supabase || !window.supabase.createClient) { showGate('The sign-in library is missing. Add js/supabase.js (see supabase/README.md).', true); return; }
    if (/YOUR-/.test(SUPABASE_URL + SUPABASE_KEY)) { showGate('Add your Supabase URL and key at the top of js/teamfinder.js.', true); return; }

    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
      auth: { flowType: 'pkce', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true }
    });
    const urlError = authErrorFromUrl();

    sb.auth.onAuthStateChange((event, session) => {
      setTimeout(() => {   /* don't call Supabase from inside this callback */
        if (event === 'SIGNED_OUT') { wipe(); showGate(pendingGateMsg, false); }
        else if (session && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) begin(session);
      }, 0);
    });

    const { data } = await sb.auth.getSession();
    if (location.search || location.hash) history.replaceState(null, '', location.pathname);   /* drop ?code=… and error details */
    if (data && data.session) begin(data.session);
    else showGate(urlError ? 'Discord sign-in didn’t complete: ' + urlError : '', !!urlError);
  }
  init().catch(e => { console.error('Team finder: start-up failed', e); showGate('Something went wrong while starting. Please refresh the page.', true); });
})();