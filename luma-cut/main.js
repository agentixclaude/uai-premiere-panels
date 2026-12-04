/* UAI Luma Cut — panel logic.
   Build: client folder -> read clips -> plan (Standalone: audio trim + house grade / Claude: luma_plan.json)
          -> one FCP XML -> imported into the open project -> S-log columns -> save.
   Grade / Review: follow-up work on the built timeline. */
(function () {
  'use strict';
  var nodeReq = (typeof cep_node !== 'undefined' && cep_node.require) ? cep_node.require : (typeof require !== 'undefined' ? require : null);
  var fs = nodeReq('fs'), path = nodeReq('path'), os = nodeReq('os'), cp = nodeReq('child_process'), https = nodeReq('https'), crypto = nodeReq('crypto');
  var EXT_DIR = decodeURI(window.location.pathname).replace(/\/index\.html$/, '');
  var XB = nodeReq(path.join(EXT_DIR, 'lib', 'xmlbuild.js'));
  var MP4 = nodeReq(path.join(EXT_DIR, 'lib', 'mp4probe.js'));
  var SPEECH = nodeReq(path.join(EXT_DIR, 'lib', 'speech.js'));
  var CM = nodeReq(path.join(EXT_DIR, 'lib', 'colormode.js'));
  var DUPES = nodeReq(path.join(EXT_DIR, 'lib', 'dupes.js'));
  var LEARN = nodeReq(path.join(EXT_DIR, 'lib', 'learning.js'));
  var PROXY = nodeReq(path.join(EXT_DIR, 'lib', 'proxies.js'));
  var CM_TEMPLATE = path.join(EXT_DIR, 'lib', 'colormode_template.json');
  var HOME_DIR = path.join(os.homedir(), 'UAI Luma Cut');
  var MEMORY_FILE = path.join(HOME_DIR, 'grade_memory.jsonl');
  var BACKUP_DIR = path.join(HOME_DIR, 'backups');
  var PARK_FILE = path.join(HOME_DIR, 'Parking.prproj');     // blank project held open while the client project is edited
  var LOG_FILE = path.join(HOME_DIR, 'lumacut.log');
  function log(msg) { try { fs.mkdirSync(HOME_DIR, { recursive: true }); fs.appendFileSync(LOG_FILE, new Date().toISOString() + '  ' + msg + '\n'); } catch (e) {} }
  var REPO = 'agentixclaude/uai-premiere-panels';
  var VERSION_URL = 'https://raw.githubusercontent.com/' + REPO + '/main/luma-cut/version.json';
  var ZIP_URL = 'https://codeload.github.com/' + REPO + '/zip/refs/heads/main';
  var ENGINE_DIR = path.join(os.homedir(), 'UAI Luma Cut', 'engine');
  var LUT_REL = 'Lumetri/LUTs/Technical/ALEXA_Default_LogC2Rec709.cube';
  var VIDEO_RE = /\.(mp4|mov|mxf)$/i;

  var $ = function (id) { return document.getElementById(id); };
  var q = function (s) { return JSON.stringify(String(s)); };
  function evalJsx(script) { return new Promise(function (resolve) { window.__adobe_cep__.evalScript(script, function (r) { resolve(r); }); }); }
  async function jsx(script) { var r = await evalJsx(script); try { return JSON.parse(r); } catch (e) { return { error: r && r !== 'EvalScript error.' ? r : 'Premiere did not answer. Reopen the panel.' }; } }
  // Stills are deliverables (Final Output / Stills) and measurements, so they always come from the ORIGINAL media.
  // Premiere's frame export draws the proxy while proxies are shown: switch them off for the still, then back on.
  async function originalStill(script) {
    var was = await evalJsx('lcProxyHold()');
    try { return await evalJsx(script); } finally { if (was === 'OK:1') await evalJsx('lcProxyShow(1)'); }
  }
  function setStatus(id, text, tone) { var el = $(id); el.textContent = text || ''; el.className = 'status' + (tone ? ' tone-' + tone : ''); }
  function fmtDur(s) { s = Math.max(0, s); var m = Math.floor(s / 60), r = Math.round(s - m * 60); if (r === 60) { m++; r = 0; } return m + ':' + (r < 10 ? '0' : '') + r; }
  function store(k, v) { try { if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch (e) {} }
  function load(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }

  var SAMPLES_FILE = path.join(HOME_DIR, 'grade_samples.jsonl');          // old file, imported once into the learning store
  var DUPE_CACHE = path.join(HOME_DIR, 'dupe_cache.json');
  var learn = new LEARN.Store(path.join(HOME_DIR, 'learning'));
  try { learn.migrate(MEMORY_FILE, SAMPLES_FILE); } catch (e) { log('learning migrate: ' + e.message); }
  // 1.7.0: the 24 Nov reviews (AC#6 ×2, AC#7, AC#8) were all saved under AC#8; put each back under its own client
  try {
    var moved = learn.repair('2026-11-25-review-keys', [
      { at: '2026-11-24T09:43', key: 'AC6_GingerSweetan', client: 'AC6_GingerSweetan', ac: true },
      { at: '2026-11-24T11:19', key: 'AC7_MilagrosPhillips', client: 'AC7_MilagrosPhillips', ac: true },
      { at: '2026-11-24T11:37', key: 'AC6_GingerSweetan', client: 'AC6_GingerSweetan', ac: true },
      { at: '2026-11-24T12:32', key: 'AC8_StevenDobson', client: 'AC8_StevenDobson', ac: true }]);
    if (moved) log('learning repair: ' + moved + ' reviews moved to their own client');
  } catch (e) { log('learning repair: ' + e.message); }
  var state = { all: [], dup: { results: {}, checked: false, busy: false }, info: null, client: null, clips: [], skipped: [], mode: load('lc:mode2') || 'claude', cmode: load('lc:cmode') || 'auto', plan: null, request: null, busy: false, armed: 0, ffmpeg: SPEECH.findFfmpeg() };

  // ---------------- client folder ----------------
  function subdir(dir, re) {
    try { return fs.readdirSync(dir).filter(function (n) { return re.test(n) && fs.statSync(path.join(dir, n)).isDirectory(); })[0] || null; } catch (e) { return null; }
  }
  function clientName(folder) {
    var base = path.basename(folder).trim();
    var m = base.match(/^AC\s*#?\s*(\d+)[\s\-–_]*(.*)$/i);
    var words = function (s) { return s.split(/[^A-Za-z0-9]+/).filter(Boolean).map(function (w) { return w.charAt(0).toUpperCase() + w.slice(1); }).join(''); };
    if (m) return 'AC' + m[1] + (m[2] ? '_' + words(m[2]) : '');
    var h = base.match(/^#\s*(\d+)[\s\-–_]*(.*)$/);
    if (h) return h[1] + (h[2] ? '_' + words(h[2]) : '');
    return words(base) || 'Client';
  }
  function isAc(folder) { return /(^|[^A-Za-z])AC\s*#?\s*\d+/i.test(path.basename(folder)) || /^AC([^A-Za-z]|$)/i.test(path.basename(folder)); }
  function openClient(dir) {
    if (!dir || !fs.existsSync(dir)) { state.client = null; renderClient(); return; }
    var raw = subdir(dir, /^raw/i), proj = subdir(dir, /^(project ?files?|source|project)$/i), out = subdir(dir, /^final[ _-]?outputs?$/i);
    state.client = {
      dir: dir, name: clientName(dir), ac: isAc(dir),
      rawRel: raw, projRel: proj || 'Project File', outRel: out || 'Final Output'
    };
    state.client.rawDir = raw ? path.join(dir, raw) : null;
    state.client.projDir = path.join(dir, state.client.projRel);
    state.client.planFile = path.join(state.client.projDir, 'luma_plan.json');
    state.client.requestFile = path.join(state.client.projDir, 'luma_request.json');
    state.client.projectFile = path.join(state.client.projDir, state.client.name + '_GRADED.prproj');
    state.client.xmlFile = path.join(state.client.projDir, state.client.name + '_GRADED.xml');
    if (state.info && state.info.open && insideDir(state.info.projectPath, dir)) state.client.projectFile = state.info.projectPath;
    else { var ex = existingProject(state.client.projDir); if (ex) state.client.projectFile = ex; }
    if (typeof px !== 'undefined' && px.queue.length) { px.queue = []; px.runTotal = px.runDone + Object.keys(px.jobs).length; }
    store('lc:client', dir);
    scanClips(); loadPlan(); renderClient();
    px.stop = false; px.failed = {};
    if (px.auto) setTimeout(pxTick, 0);                                  // proxies start from the Raw folder now, not after Build
  }
  function insideDir(file, dir) { return !!file && !!dir && String(file).toLowerCase().indexOf(String(dir).toLowerCase().replace(/\/+$/, '') + '/') === 0; }
  // a .prproj the editor already made in the client's project folder (e.g. Source/#177 Brian Houghton.prproj)
  function existingProject(projDir) {
    try { return fs.readdirSync(projDir).filter(function (n) { return /\.prproj$/i.test(n) && n.charAt(0) !== '.'; })
      .map(function (n) { return path.join(projDir, n); }).sort(function (a, b) { return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs; })[0] || null; } catch (e) { return null; }
  }
  // the client folder of an open project: up to 3 levels up, the first folder holding a Raw* folder (null when none)
  function projectClientDir(projectPath) {
    var d = path.dirname(String(projectPath));
    for (var up = 0; up < 3 && d && d !== path.dirname(d); up++) { if (subdir(d, /^raw/i)) return d; d = path.dirname(d); }
    return null;
  }
  function rawSig() { var c = state.client; if (!c || !c.rawDir) return ''; try { return fs.readdirSync(c.rawDir).filter(function (n) { return VIDEO_RE.test(n) && n.charAt(0) !== '.'; }).sort().join('|'); } catch (e) { return ''; } }
  function scanClips() {
    state.clips = []; state.skipped = []; state.all = []; state.dup = { results: {}, checked: false, busy: false };
    var c = state.client; if (!c || !c.rawDir) return;
    c.rawSig = rawSig();
    var names = fs.readdirSync(c.rawDir).filter(function (n) { return VIDEO_RE.test(n) && n.charAt(0) !== '.'; }).sort();
    names.forEach(function (n) {
      var p = path.join(c.rawDir, n);
      try {
        var m = MP4.probe(p);
        state.all.push({ file: n, path: p, rel: path.relative(c.dir, p), w: m.w, h: m.h, raw_w: m.raw_w, raw_h: m.raw_h, rot: m.rot, fps: m.fps, frames: m.frames, seconds: m.seconds, transfer: m.transfer });
      } catch (e) { state.skipped.push({ file: n, why: e.message }); }
    });
    // duplicates are decided by content (lib/dupes.js); a stored answer is reused while every file is unchanged
    state.dup.checked = DUPES.cacheFresh(state.all, DUPE_CACHE);
    state.dup.results = state.dup.checked ? DUPES.cachedResults(state.all, DUPE_CACHE) : {};
    applyDupes();
  }
  function applyDupes() {
    var r = state.dup.results;
    state.skipped = state.skipped.filter(function (x) { return !x.dup; });
    state.clips = state.all.filter(function (c) {
      if (r[c.file] && r[c.file].status === 'identical') { state.skipped.push({ file: c.file, why: 'identical to ' + r[c.file].of, dup: true }); return false; }
      return true;
    });
  }
  async function checkDupes(quiet) {
    if (state.dup.busy || !state.all.length) return true;
    state.dup.busy = true; renderDupes(); renderTarget();
    try {
      var res = await DUPES.check(state.all, { cacheFile: DUPE_CACHE, ffmpeg: state.ffmpeg, progress: function (t) { $('dupstate').textContent = t + '…'; } });
      DUPES.markChecked(state.all, DUPE_CACHE, res.results);
      state.dup.results = res.results; state.dup.checked = true;
      applyDupes();
      log('duplicate check ' + state.client.name + ': ' + JSON.stringify(res.results));
    } catch (e) {
      state.dup.busy = false; renderDupes(); renderTarget();
      if (!quiet) setStatus('status', 'Duplicate check failed: ' + e.message, 'bad');
      return false;
    }
    state.dup.busy = false; renderClient();
    return true;
  }
  function renderDupes() {
    var d = state.dup, el = $('dupstate'), box = $('duplist'); box.innerHTML = '';
    $('dupcheck').disabled = d.busy || !state.all.length || state.busy;
    if (!state.client || !state.all.length) { el.textContent = 'No clips to check'; el.className = 'muted'; return; }
    if (d.busy) { el.className = 'muted'; return; }
    if (!d.checked) { el.textContent = 'Not checked yet · runs before Build'; el.className = 'muted'; return; }
    var keys = Object.keys(d.results), ident = keys.filter(function (k) { return d.results[k].status === 'identical'; }).length;
    el.textContent = !keys.length ? 'No duplicates · ' + state.all.length + ' different clips' : (ident ? ident + ' identical copy skipped' : '') + (keys.length - ident ? (ident ? ' · ' : '') + (keys.length - ident) + ' to check' : '');
    el.className = keys.length ? 'tone-warn' : 'tone-ok';
    keys.forEach(function (k) { var p = document.createElement('div'); p.className = 'dupe'; p.textContent = k + ' — ' + d.results[k].detail; box.appendChild(p); });
  }
  function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { return null; } }
  function loadPlan() {
    var c = state.client; state.plan = null; state.request = null;
    if (!c) return;
    state.request = readJson(c.requestFile);
    var plan = readJson(c.planFile);
    if (plan && Array.isArray(plan.clips) && plan.clips.length) state.plan = plan;
  }
  function planFor(file) {
    if (!state.plan) return null;
    for (var i = 0; i < state.plan.clips.length; i++) if (state.plan.clips[i].file === file) return state.plan.clips[i];
    return null;
  }
  function claudePlanReady() {
    return !!(state.plan && state.plan.source === 'claude' && (!state.request || state.plan.requestId === state.request.requestId));
  }

  // ---------------- render: build tab ----------------
  function renderClient() {
    var c = state.client, el = $('clientdir');
    el.textContent = c ? c.dir : 'Choose the client\'s folder (the one holding Raw Data and Project File).';
    el.className = 'path' + (c ? '' : ' empty');
    $('reveal').disabled = !c;
    var ac = $('acchip');
    ac.hidden = !c; ac.textContent = c && c.ac ? 'AC client' : 'Client'; ac.className = 'chip' + (c && c.ac ? ' accent' : '');
    var meta = '';
    if (c) {
      meta = !c.rawDir ? 'No Raw folder inside. Add one named "Raw" or "Raw Data".'
        : state.clips.length + (state.clips.length === 1 ? ' clip' : ' clips') + ' in ' + c.rawRel + (state.skipped.length ? ' · ' + state.skipped.length + ' skipped' : '') +
          ' · builds ' + c.name + '_GRADED';
    }
    $('clientmeta').textContent = meta;
    $('clientmeta').className = 'note' + (c && !c.rawDir ? ' tone-warn' : '');
    renderMode(); renderDupes(); renderClips(); renderTarget();
  }
  function renderMode() {
    Array.prototype.forEach.call($('mode').children, function (b) { b.className = b.getAttribute('data-v') === state.mode ? 'on' : ''; });
    var claude = state.mode === 'claude', auto = state.cmode === 'auto';
    $('claudebox').hidden = !claude;
    Array.prototype.forEach.call($('cmode').children, function (b) { b.className = b.getAttribute('data-v') === state.cmode ? 'on' : ''; });
    $('modenote').textContent = claude
      ? (auto ? 'Start does it all: imports RAW into the project, starts proxies and Claude at the same time; the sequences build by themselves when Claude\'s plan is ready.'
              : 'Start imports RAW, starts proxies and copies the prompt. Paste it into Claude (desktop app), then press Build when the plan is ready.')
      : state.ffmpeg ? 'No Claude: face + audio trim and the house grade with learned values, on this Mac. Analyse and build in one press.'
                     : 'ffmpeg is not installed, so clips keep their full length and are flagged. Install it with: brew install ffmpeg';
    $('modenote').className = 'note' + (!claude && !state.ffmpeg ? ' tone-warn' : '');
    $('claudestate').textContent = claudeRun.running ? claudeRun.phase : (claudeRun.msg || '');
    $('claudestop').hidden = !claudeRun.running;
    $('askclaude').hidden = !(claude && !auto && state.request && !claudePlanReady());
    $('claudeacts').hidden = $('claudestop').hidden && $('askclaude').hidden;
    var ps = $('planstate');
    if (claudePlanReady()) {
      var flags = state.plan.clips.filter(function (x) { return x.flag; }).length;
      ps.textContent = 'Plan ready · ' + state.plan.clips.length + ' clips' + (flags ? ' · ' + flags + ' to check' : '');
      ps.className = 'chip ok';
    } else if (claudeRun.running || (state.request && claude)) { ps.textContent = claudeRun.running ? 'Claude planning…' : 'Waiting for Claude…'; ps.className = 'chip warn'; }
    else { ps.textContent = 'No plan yet'; ps.className = 'chip'; }
    $('prompt').hidden = !(claude && !auto && state.request && !claudePlanReady());
    if (!$('prompt').hidden) $('prompt').textContent = promptText();
  }
  function seqKey(c) { var k = XB.sizeKey(c); return k.tier + ' ' + k.orient; }
  function renderClips() {
    var list = $('clips'); list.innerHTML = '';
    if (!state.client) { list.innerHTML = '<div class="empty">Choose a client folder to see its clips.</div>'; return; }
    if (!state.clips.length && !state.skipped.length) { list.innerHTML = '<div class="empty">No video files in the Raw folder.</div>'; return; }
    var groups = {}, order = [];
    state.clips.forEach(function (c) { var k = seqKey(c); if (!groups[k]) { groups[k] = []; order.push(k); } groups[k].push(c); });
    order.sort().forEach(function (k) {
      var h = document.createElement('div'); h.className = 'head';
      var g = groups[k];
      h.innerHTML = '<span></span><span class="muted"></span>';
      h.children[0].textContent = state.client.name + '_' + k.replace(' ', '_');
      h.children[1].textContent = g[0].w + '×' + g[0].h + ' · ' + g.length + (g.length === 1 ? ' clip' : ' clips');
      list.appendChild(h);
      g.forEach(function (c) {
        var p = usablePlan(c), row = document.createElement('div');
        var dupe = state.dup.results[c.file];
        row.className = 'clip' + (p && p.flag ? ' flag' : '') + (dupe ? ' flag' : '');
        row.innerHTML = '<span class="n"></span><span class="t"></span><span class="chip"></span>';
        row.children[0].textContent = c.file;
        row.children[0].title = p && p.flag ? p.flag : c.file;
        var fps = c.fps || 29.97;
        row.children[1].textContent = p ? fmtDur(p['in'] / fps) + ' → ' + fmtDur((p.out + 1) / fps) : fmtDur(c.seconds);
        var chip = row.children[2];
        if (!p) { chip.textContent = 'not trimmed'; }
        else if (p.flag) { chip.textContent = 'check'; chip.className = 'chip warn'; }
        else { chip.textContent = state.plan.source === 'claude' ? 'face' : 'audio'; chip.className = 'chip ok'; }
        if (dupe) { chip.textContent = 'check'; chip.className = 'chip warn'; row.children[0].title = dupe.detail; }
        list.appendChild(row);
      });
    });
    state.skipped.forEach(function (s) {
      var row = document.createElement('div'); row.className = 'clip skip';
      row.innerHTML = '<span class="n"></span><span class="t"></span><span class="chip">skipped</span>';
      row.children[0].textContent = s.file; row.children[1].textContent = s.why; list.appendChild(row);
    });
  }
  // a plan entry counts only for the current mode (a Standalone plan is not shown as Claude's)
  function usablePlan(c) {
    if (!state.plan) return null;
    if (state.mode === 'claude' && !claudePlanReady()) return null;
    return planFor(c.file);
  }
  function samePath(a, b) { return path.resolve(String(a)).toLowerCase() === path.resolve(String(b)).toLowerCase(); }
  function renderTarget() {
    var i = state.info, c = state.client, t = $('target'), np = $('newproj');
    var projectOk = !!(i && i.open), inClient = projectOk && c && String(i.projectPath).toLowerCase().indexOf(c.dir.toLowerCase() + '/') === 0;
    if (!c) { t.textContent = ''; np.hidden = true; }
    else if (!projectOk) { t.textContent = 'No project open'; t.className = 'muted tone-warn'; np.hidden = false; }
    else {
      t.textContent = 'Into ' + i.projectName.replace(/\.prproj$/i, '') + (inClient ? '' : ' (other folder)');
      t.className = 'muted' + (inClient ? '' : ' tone-warn');
      np.hidden = inClient;
    }
    var b = $('build');
    var starting = state.mode === 'claude' && !claudePlanReady();
    var ready = c && c.rawDir && state.clips.length && !state.busy && !state.dup.busy && !claudeRun.running && (starting || projectOk);
    b.disabled = !ready;
    if (starting) { b.className = 'primary' + (claudeRun.running ? ' busy' : ''); state.armed = 0;
      b.textContent = claudeRun.running ? 'Claude is planning… sequences build when it is done' : (state.cmode === 'auto' ? 'Start · RAW + proxies + Claude, then build' : 'Start · RAW + proxies + copy prompt'); return; }
    if (state.armed && Date.now() - state.armed < 4000) { b.textContent = 'Click again to replace the Sequences bin'; b.className = 'primary armed'; return; }
    state.armed = 0; b.className = 'primary';
    var rebuild = projectOk && i.hasSequencesBin;
    b.textContent = state.mode === 'claude' ? (rebuild ? 'Rebuild all sequences from Claude\'s plan' : 'Build all sequences from Claude\'s plan') : (rebuild ? 'Analyse and rebuild all sequences' : 'Analyse and build all sequences');
  }

  // ---------------- Claude mode ----------------
  function promptText() {
    var c = state.client;
    return 'Luma Cut: make the trim and grade plan for ' + c.name + '.\nRequest file: ' + c.requestFile +
      '\nEngine: ' + ENGINE_DIR + '\nLearning (approved rules + recent reviews and grade references): ' + learn.ctx + '\nWrite luma_plan.json next to the request file.';
  }
  function writeRequest() {
    var c = state.client;
    var req = {
      version: 1, requestId: crypto.randomBytes(6).toString('hex'), createdAt: new Date().toISOString(),
      client: c.name, ac: c.ac, clientDir: c.dir, projRel: c.projRel, rawRel: c.rawRel, engine: ENGINE_DIR, learning: learn.ctx, duplicates: state.dup.results,
      rules: { preRoll: SPEECH.PRE, postRoll: SPEECH.POST, house: XB.HOUSE },
      clips: state.clips.map(function (x) { return { file: x.file, rel: x.rel, path: x.path, w: x.w, h: x.h, raw_w: x.raw_w, raw_h: x.raw_h, rot: x.rot, fps: x.fps, frames: x.frames }; })
    };
    fs.mkdirSync(c.projDir, { recursive: true });
    fs.writeFileSync(c.requestFile, JSON.stringify(req, null, 1));
    state.request = req;
    return req;
  }
  function copyPrompt() { var p = cp.spawn('/usr/bin/pbcopy'); p.stdin.end(promptText()); }
  $('askclaude').addEventListener('click', function () { if (state.request) { copyPrompt(); setStatus('status', 'Prompt copied again.', 'ok'); } });
  Array.prototype.forEach.call($('cmode').children, function (b) {
    b.addEventListener('click', function () { if (claudeRun.running) return; state.cmode = b.getAttribute('data-v'); store('lc:cmode', state.cmode); renderMode(); renderTarget(); });
  });
  // ---- 1.12 Start: project open -> duplicates -> RAW imported -> proxies + Claude at the same time ----
  var CLAUDE_BIN = [path.join(os.homedir(), '.local', 'bin', 'claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].filter(function (f) { return fs.existsSync(f); })[0] || null;
  var claudeRun = { running: false, child: null, phase: '', msg: '', stopped: false, built: '', started: 0, total: 0 };
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  async function startClaude() {
    var c = state.client;
    if (!c || !c.rawDir || !state.clips.length) { setStatus('status', 'No RAW clips found for this client.', 'warn'); return; }
    if (state.busy || claudeRun.running) return;
    state.busy = true; renderTarget(); claudeRun.msg = '';
    try {
      var info = await jsx('lcInfo()');
      if (!info.open || !insideDir(info.projectPath, c.dir)) {
        progress(0.05, 1, 'Opening the client project…');
        fs.mkdirSync(c.projDir, { recursive: true });
        var r = await evalJsx('lcNewProject(' + q(c.projectFile) + ')');
        if (!/^OK/.test(r)) throw new Error('could not open the project: ' + String(r).replace(/^ERR:/, ''));
        for (var t = 0; t < 20 && !(info.open && insideDir(info.projectPath, c.dir)); t++) { await sleep(500); info = await jsx('lcInfo()'); }
        if (!info.open) throw new Error('the client project did not open');
      }
      state.info = info;
      if (!state.dup.checked) { progress(0.15, 1, 'Checking for duplicate files…'); if (!(await checkDupes(true))) throw new Error('duplicate check failed (press Check files to see why)'); }
      progress(0.3, 1, 'Importing ' + state.clips.length + ' RAW clips into the project…');
      var imp = await jsx('lcImportRaw(' + q(state.clips.map(function (x) { return x.path; }).join('\n')) + ',"RAW")');
      if (imp.error) throw new Error('RAW import: ' + imp.error);
      await evalJsx('lcSave()');
      px.stop = false; px.failed = {}; pxStart([]);
      progress(0.6, 1, 'Writing the request for Claude…');
      writeRequest();
      log('start ' + c.name + ': RAW imported ' + imp.imported + ' (already ' + imp.already + '), request ' + state.request.requestId + ', mode ' + state.cmode);
      $('progress').hidden = true;
      state.busy = false;
      if (state.cmode === 'auto') { runClaude(); setStatus('status', 'RAW in the project (' + (imp.imported + imp.already) + ' clips) · proxies running · Claude is planning. Sequences build by themselves.', 'ok'); }
      else { copyPrompt(); setStatus('status', 'RAW in the project · proxies running · prompt copied. Paste it into Claude, then press Build when the plan is ready.', 'ok'); }
    } catch (e) { state.busy = false; $('progress').hidden = true; setStatus('status', 'Stopped: ' + e.message, 'bad'); }
    renderMode(); renderClips(); renderTarget(); setTimeout(pxAttach, 1500);
  }
  function autoPrompt() {
    var c = state.client, py = PY || '/usr/bin/python3';
    return 'Luma Cut AUTO run, started from the Premiere panel. Nobody is watching: do not ask questions, do not touch Premiere.\n' +
      'Make the trim and grade plan for ' + c.name + '.\nRequest file: ' + c.requestFile + '\nEngine: ' + ENGINE_DIR + '\nLearning: ' + learn.ctx + '\n' +
      '1) Run with Bash (timeout 600000), exactly this command (PYTHONPATH is already set): ' + py + ' "' + path.join(ENGINE_DIR, 'luma_plan.py') + '" "' + c.requestFile + '" --budget 480\n' +
      '   Repeat the same command until it prints "plan written". It uses the client\'s Proxies folder when a proxy exists, else the original.\n' +
      '2) Read luma_plan.json and the learning file. Only for flagged clips, apply an approved learning rule where it clearly fits. Keep "source":"claude" and the same "requestId"; write valid JSON.\n' +
      '3) Answer with one line: clips, flagged.';
  }
  function workDir() { return state.request ? path.join(os.homedir(), '.lumacut_work', state.request.client + '_' + state.request.requestId) : null; }
  function runClaude() {
    var c = state.client;
    claudeRun.running = true; claudeRun.stopped = false; claudeRun.started = Date.now(); claudeRun.total = state.request.clips.length;
    if (!CLAUDE_BIN) return runEngine('Claude Code is not on this Mac: the engine plans on its own');
    var logf = path.join(c.projDir, 'luma_claude.log'), fd = fs.openSync(logf, 'w'), env = engineEnv();
    claudeRun.phase = 'Claude is planning: face, mouth, eyes, transcript, light…';
    // 1.12.1: Bash only for the engine's Python (no other shell commands), plus file tools for luma_plan.json
    var py = PY || '/usr/bin/python3';
    var ch = cp.spawn(CLAUDE_BIN, ['-p', autoPrompt(), '--allowedTools', 'Bash(' + py + ':*),Read,Write,Edit,Glob,Grep', '--permission-mode', 'acceptEdits', '--add-dir', c.dir, '--add-dir', HOME_DIR],
      { cwd: c.projDir, env: env, stdio: ['ignore', fd, fd] });
    claudeRun.child = ch;
    // 1.12.1 watchdog: a hung Claude run no longer stalls Start. Stopped after a hard cap (10 min + 3 min a clip)
    // or when no clip analysis has appeared for 15 min; the engine then finishes the plan.
    var cap = (10 + 3 * claudeRun.total) * 60000, stallMs = 15 * 60000, lastN = -1, lastChange = Date.now();
    var dog = setInterval(function () {
      if (claudeRun.child !== ch) { clearInterval(dog); return; }
      var n = 0; try { n = fs.readdirSync(workDir()).filter(function (f) { return /\.json$/.test(f); }).length; } catch (e) {}
      if (n !== lastN) { lastN = n; lastChange = Date.now(); }
      var why = Date.now() - claudeRun.started > cap ? 'took longer than ' + Math.round(cap / 60000) + ' min' : Date.now() - lastChange > stallMs ? 'no progress for 15 min' : '';
      if (why) { clearInterval(dog); claudeRun.timedOut = why; try { ch.kill('SIGTERM'); } catch (e) {} setTimeout(function () { try { ch.kill('SIGKILL'); } catch (e) {} }, 5000); }
    }, 30000);
    var done = function (why) {
      if (claudeRun.child !== ch) return;
      clearInterval(dog); if (claudeRun.timedOut) { why = claudeRun.timedOut; claudeRun.timedOut = ''; }
      claudeRun.child = null; try { fs.closeSync(fd); } catch (e) {}
      loadPlan();
      if (claudePlanReady()) return planDone();
      killStrayEngine();   // the engine run Claude started can outlive Claude: stop it before the engine takes over (or on Stop)
      if (claudeRun.stopped) { claudeRun.running = false; claudeRun.msg = 'Stopped'; renderMode(); renderTarget(); return; }
      log('claude auto ended without a plan: ' + why);
      runEngine('Claude ended without a plan (' + why + '): the engine finishes it');
    };
    ch.on('exit', function (code) { done('exit ' + code); });
    ch.on('error', function (e) { done(e.message); });
    renderMode(); renderTarget();
  }
  // 1.12.3: stops any luma_plan.py still running for this request (left behind by a stopped or timed-out Claude run)
  function killStrayEngine() {
    try {
      var re = function (x) { return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); };
      var r = cp.spawnSync('/usr/bin/pkill', ['-TERM', '-f', re('luma_plan.py') + '.*' + re(state.client.requestFile)]);
      if (r.status === 0) log('stopped a leftover engine run for ' + state.client.name);
    } catch (e) {}
  }
  function runEngine(why) {
    var py = PY || '/usr/bin/python3';
    claudeRun.running = true; claudeRun.phase = why + '…';
    var ch = cp.spawn(py, [path.join(ENGINE_DIR, 'luma_plan.py'), state.client.requestFile, '--budget', '100000'], { cwd: ENGINE_DIR, env: engineEnv() });
    claudeRun.child = ch;
    var tail = '';
    ch.stdout.on('data', function (d) { tail = (tail + d).slice(-2000); });
    ch.stderr.on('data', function (d) { tail = (tail + d).slice(-2000); });
    ch.on('exit', function (code) {
      if (claudeRun.child !== ch) return;
      claudeRun.child = null; loadPlan();
      if (claudePlanReady()) return planDone();
      claudeRun.running = false;
      claudeRun.msg = claudeRun.stopped ? 'Stopped' : 'Engine stopped without a plan (exit ' + code + '). See lumacut.log.';
      if (!claudeRun.stopped) { log('engine failed: ' + tail); setStatus('status', claudeRun.msg, 'bad'); }
      renderMode(); renderTarget();
    });
    renderMode(); renderTarget();
  }
  function planDone() {
    claudeRun.running = false;
    var flags = state.plan.clips.filter(function (x) { return x.flag; }).length;
    claudeRun.msg = 'Plan ready in ' + fmtDur((Date.now() - claudeRun.started) / 1000) + ' · ' + state.plan.clips.length + ' clips' + (flags ? ' · ' + flags + ' to check' : '');
    $('cprogress').hidden = true;
    renderMode(); renderClips(); renderTarget();
    if (state.cmode === 'auto' && claudeRun.built !== state.plan.requestId) { claudeRun.built = state.plan.requestId; setStatus('status', 'Claude\'s plan is ready · building the sequences…', 'ok'); build({ auto: true }); }
    else setStatus('status', 'Claude\'s plan is ready. Press Build.', 'ok');
  }
  $('claudestop').addEventListener('click', function () {
    if (!claudeRun.child) return;
    claudeRun.stopped = true; try { claudeRun.child.kill('SIGTERM'); } catch (e) {}
  });
  // watch for the plan (Manual: pasted into the Claude app) and show how many clips are analysed
  setInterval(function () {
    if (!state.client || state.mode !== 'claude' || claudePlanReady() || !state.request) return;
    var wd = workDir(), n = 0, total = state.request.clips.length;
    try { n = fs.readdirSync(wd).filter(function (f) { return /\.json$/.test(f); }).length; } catch (e) {}
    if (claudeRun.running || n) {
      var bar = $('cprogress'); bar.hidden = false; bar.firstChild.style.width = Math.round(100 * Math.min(n, total) / Math.max(1, total)) + '%';
      if (claudeRun.running) { claudeRun.phase = claudeRun.phase.replace(/ · \d+ of \d+ clips.*$/, '') + ' · ' + Math.min(n, total) + ' of ' + total + ' clips analysed · ' + fmtDur((Date.now() - claudeRun.started) / 1000); $('claudestate').textContent = claudeRun.phase; }
    }
    if (state.busy || claudeRun.running) return;
    var was = !!state.plan; loadPlan();
    if (claudePlanReady()) planDone();
    else if (state.plan && !was) { renderClips(); }
  }, 3000);

  // ---------------- Standalone analysis ----------------
  function analyseAudio(c, adj) {
    return new Promise(function (resolve) {
      var fps = c.fps || 29.97;
      if (!state.ffmpeg) return resolve({ inF: 0, outF: c.frames - 1, flag: 'ffmpeg missing - set IN/OUT by hand' });
      SPEECH.speechBounds(state.ffmpeg, c.path, function (err, b) {
        if (err) return resolve({ inF: 0, outF: c.frames - 1, flag: 'audio could not be read - set IN/OUT by hand' });
        resolve(SPEECH.trimFrames(b, fps, c.frames, adj));
      });
    });
  }
  // ---- trim v2 in Standalone: the same Python engine Claude mode uses (transcript + audio + face), when it is installed ----
  var PY = null, faceOk = null;
  function engineEnv() {
    var e = Object.assign({}, process.env);
    e.PYTHONPATH = path.join(os.homedir(), '.lumacut_deps') + (e.PYTHONPATH ? ':' + e.PYTHONPATH : '');
    e.PATH = '/opt/homebrew/bin:/usr/local/bin:' + (e.PATH || '');
    return e;
  }
  function faceEngineReady() {
    if (faceOk !== null) return faceOk;
    faceOk = false;
    try {
      if (!fs.existsSync(path.join(ENGINE_DIR, 'trim.py'))) return faceOk;
      ['/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'].forEach(function (p) { if (!PY && fs.existsSync(p)) PY = p; });
      if (!PY) return faceOk;
      cp.execFileSync(PY, ['-c', 'import mediapipe, numpy'], { env: engineEnv(), stdio: 'ignore', timeout: 40000 });
      faceOk = true;
    } catch (e) { log('face engine not ready: ' + String(e.message || e).slice(0, 120)); }
    return faceOk;
  }
  function faceTrim(c) {
    return new Promise(function (resolve) {
      var work = path.join(HOME_DIR, 'standalone_work');
      try { fs.mkdirSync(work, { recursive: true }); } catch (e) {}
      // proxies are frame-exact copies: analyse the 1080p proxy when it exists (fast), else the original
      var src = c.path, px = state.client ? PROXY.proxyPath(c.path, state.client.dir) : null;
      if (px && PROXY.hasFile(px)) src = px;
      cp.execFile(PY, [path.join(ENGINE_DIR, 'trim.py'), src, work, '--rot', String(c.rot || 0)], { env: engineEnv(), timeout: 900000, maxBuffer: 64 * 1024 * 1024 }, function (err, stdout) {
        if (err) { log('face trim failed ' + c.file + ': ' + String(err.message || err).slice(0, 160)); return resolve(null); }
        var res; try { res = JSON.parse(stdout.slice(stdout.indexOf('{'))); } catch (e) { return resolve(null); }
        if (!res || res.flag === 'no speech found' || !res.in || !res.out) return resolve(null);
        var inF = Math.max(0, Math.min(c.frames - 1, res.in.frame)), outF = Math.max(0, Math.min(c.frames - 1, res.out.frame));
        // engine v3: the OUT frame is used as found (the old "OUT 0.5 s earlier" rule is withdrawn - AC#13 OUTs were moved later)
        if (outF <= inF) return resolve(null);
        resolve({ inF: inF, outF: outF, flag: (res.flags || []).join('; ') });
      });
    });
  }
  function analyseClip(c, adj) {
    var audio = analyseAudio(c, adj);
    if (!faceEngineReady()) return audio;
    return faceTrim(c).then(function (f) {
      if (f) return f;
      return audio.then(function (a) { a.flag = (a.flag ? a.flag + '; ' : '') + 'face check failed - audio trim only'; return a; });
    });
  }
  // ---- grade priors (learned from past corrections; a starting point, Grade > Check light & colour sets the final values) ----
  function loadPriors() {
    var ps = [path.join(HOME_DIR, 'learning', 'grade_priors.json'), path.join(ENGINE_DIR, 'grade_priors.json')];
    for (var i = 0; i < ps.length; i++) { try { return JSON.parse(fs.readFileSync(ps[i], 'utf8')); } catch (e) {} }
    return null;
  }
  function groupOf(file) { var n = String(file).toUpperCase(); return n.indexOf('VG') === 0 ? 'outdoor' : n.indexOf('CAM') === 0 ? 'greenscreen' : 'office'; }
  function gradeWithPriors(file, house, pri) {
    var g = Object.assign({}, house), r = pri && pri.groups && pri.groups[groupOf(file)];
    if (!r) return g;
    Object.keys(r.offset || {}).forEach(function (k) { g[k] = Math.round(((g[k] || 0) + r.offset[k]) * 100) / 100; });
    Object.keys(r.set || {}).forEach(function (k) { g[k] = r.set[k]; });
    Object.keys(r.cap || {}).forEach(function (k) { if (k in g) g[k] = Math.min(r.cap[k][1], Math.max(r.cap[k][0], g[k])); });
    g.Exposure = Math.max(-0.6, Math.min(0.6, g.Exposure || 0));
    return g;
  }
  async function standalonePlan(progress) {
    var clips = [], learned = learn.standalone(), house = {};
    Object.keys(XB.HOUSE).forEach(function (k) { house[k] = XB.HOUSE[k] + (learned.grade[k] || 0); });
    if (learned.count) log('standalone uses ' + learned.count + ' learned rules: ' + JSON.stringify(learned));
    var pri = loadPriors(), faceMode = faceEngineReady();
    for (var i = 0; i < state.clips.length; i++) {
      var c = state.clips[i];
      progress(i, state.clips.length, (faceMode ? 'Face trim ' : 'Reading audio ') + (i + 1) + ' of ' + state.clips.length + ' — ' + c.file);
      var t = await analyseClip(c, learned.trim);
      clips.push({ file: c.file, path: c.path, w: c.w, h: c.h, rot: c.rot, fps: c.fps, frames: c.frames, 'in': t.inF, out: t.outF, flag: t.flag || (state.dup.results[c.file] ? state.dup.results[c.file].detail : ''), grade: gradeWithPriors(c.file, house, pri), group: groupOf(c.file) });
    }
    var plan = { version: 1, source: 'standalone', trim: faceMode ? 'face v2' : 'audio', client: state.client.name, createdAt: new Date().toISOString(), clips: clips };
    fs.mkdirSync(state.client.projDir, { recursive: true });
    fs.writeFileSync(state.client.planFile, JSON.stringify(plan, null, 1));
    state.plan = plan; state.request = null;
    try { fs.unlinkSync(state.client.requestFile); } catch (e) {}
    return plan;
  }

  // ---------------- build ----------------
  function findLut(appPath) {
    var tries = [];
    if (appPath) {
      var app = String(appPath).replace(/\/+$/, ''), m = app.match(/^(.*?\.app)/);
      if (m) tries.push(path.join(m[1], 'Contents', LUT_REL));
    }
    try {
      fs.readdirSync('/Applications').filter(function (n) { return /^Adobe Premiere Pro/.test(n); }).sort().reverse().forEach(function (d) {
        try { fs.readdirSync(path.join('/Applications', d)).filter(function (n) { return /\.app$/.test(n); }).forEach(function (a) { tries.push(path.join('/Applications', d, a, 'Contents', LUT_REL)); }); } catch (e) {}
      });
    } catch (e) {}
    for (var i = 0; i < tries.length; i++) if (fs.existsSync(tries[i])) return tries[i];
    return null;
  }
  function progress(i, n, text) {
    $('progress').hidden = false; $('progress').firstChild.style.width = Math.round(100 * i / Math.max(1, n)) + '%';
    setStatus('status', text);
  }
  async function build(opts) {
    var auto = !!(opts && opts.auto === true);
    if (state.busy) return;
    var info = await jsx('lcInfo()');
    state.info = info.error ? null : info;
    if (!info.open) { renderTarget(); setStatus('status', 'Open the client project, or press New project for this client.', 'warn'); return; }
    if (info.hasSequencesBin && !auto && !(state.armed && Date.now() - state.armed < 4000)) { state.armed = Date.now(); renderTarget(); setTimeout(renderTarget, 4100); return; }
    state.armed = 0;
    var lut = findLut(info.appPath);
    if (!lut) { setStatus('status', 'Premiere\'s ALEXA LUT was not found. Reinstall Premiere Pro.', 'bad'); return; }
    if (!state.dup.checked) {
      setStatus('status', 'Checking for duplicate files first…');
      if (!(await checkDupes(true))) { setStatus('status', 'Duplicate check failed, build stopped. Press Check files to see why.', 'bad'); return; }
    }
    state.busy = true; renderTarget(); $('build').className = 'primary busy';
    try {
      var plan = state.mode === 'claude' ? state.plan : await standalonePlan(progress);
      if (state.mode === 'claude' && !claudePlanReady()) throw new Error('Claude\'s plan is not ready yet');
      var keepFiles = {}; state.clips.forEach(function (c) { keepFiles[c.file] = c; });
      plan = Object.assign({}, plan, { clips: plan.clips.filter(function (x) { return keepFiles[x.file]; })
        .map(function (x) { return Object.assign({}, x, { transfer: keepFiles[x.file].transfer, rot: keepFiles[x.file].rot }); }) });   // colour tag + rotation from the file   // identical copies never reach the timeline
      progress(0.9, 1, 'Writing the XML…');
      var template = fs.readFileSync(path.join(EXT_DIR, 'lumetri', 'filter.xml'), 'utf8');
      var res = XB.build(plan, { template: template, lutPath: lut });
      fs.mkdirSync(state.client.projDir, { recursive: true });
      fs.writeFileSync(state.client.xmlFile, res.xml);
      if (info.hasSequencesBin) {
        progress(0.92, 1, 'Removing the old build…');
        var cl = await evalJsx('lcClearBuild()');
        if (!/^OK/.test(cl)) throw new Error(String(cl).replace(/^ERR:/, ''));
      }
      progress(0.95, 1, 'Importing into Premiere…');
      var imp = await jsx('lcImportXml(' + q(state.client.xmlFile) + ')');
      if (imp.error) throw new Error(imp.error.replace(/^ERR:/, ''));
      var dr = await evalJsx('lcDropRawBin("RAW")'); log('raw bin after build: ' + dr);
      var cols = fs.readFileSync(path.join(EXT_DIR, 'columns', 's-log.xml'), 'utf8');
      await evalJsx('lcColumns(' + q(cols) + ')');
      await evalJsx('lcSave()');
      progress(0.97, 1, 'Adding the default skin and green Color Shift…');
      var csErr = await writeDefaultColorShift();
      try { await writeBaseline('build'); } catch (e2) {}
      $('progress').firstChild.style.width = '100%';
      var flagged = res.review.length;
      setStatus('status', 'Built ' + res.sequences.map(function (s) { return s.name; }).join(', ') + ' · ' + plan.clips.length + ' clips' +
        (flagged ? ' · ' + flagged + ' to check in Review' : '') + (csErr ? ' · default Color Shift ' + csErr : ' · default skin + green Color Shift added') + '. To sort, click the Video Info header twice.', flagged || csErr ? 'warn' : 'ok');
    } catch (e) {
      setStatus('status', 'Stopped: ' + e.message, 'bad');
    }
    state.busy = false;
    setTimeout(function () { $('progress').hidden = true; }, 1200);
    await refresh();
  }
  $('build').addEventListener('click', function () { if (state.mode === 'claude' && !claudePlanReady()) startClaude(); else build(); });
  $('dupcheck').addEventListener('click', function () { if (!state.busy) checkDupes(false); });

  // ---------------- proxies: 1080p ProRes Proxy for 4K–8K clips, attached in Premiere ----------------
  // 1.11: encoding starts from the client's Raw folder as soon as the folder is chosen (the clips don't have to be in a
  // project yet), PX_PARALLEL at a time, and keeps going while Claude plans and while Build runs. Attaching is a separate
  // quick pass, by media path, whenever Premiere is idle, so a build that closes and reopens the project no longer
  // loses them ("clip is no longer in the project").
  var PX_PARALLEL = 3;   // M1 Max, 8K HEVC 4:2:2 (27 Nov): 1 at a time 0.75x real time, 2 at a time 1.7x, 3 at a time 2.3x, 4 at a time 2.5x
  var px = { auto: load('lc:pxauto') !== '0', jobs: {}, queue: [], stop: false, sizes: {}, failed: {}, attachFailed: {}, need: [], heavy: 0,
             enabled: true, open: false, msg: '', runTotal: 0, runDone: 0, attaching: false };
  function pxBusy() { return Object.keys(px.jobs).length > 0 || px.queue.length > 0; }
  function pxClientDir(info) { return info && info.projectPath ? clientDirOf(info.projectPath) : (state.client ? state.client.dir : null); }
  function pxProbe(ffprobe, media) {
    if (px.sizes[media] !== undefined) return Promise.resolve(px.sizes[media]);
    return new Promise(function (resolve) { PROXY.probe(ffprobe, media, function (info) { px.sizes[media] = info; resolve(info); }); });
  }
  // 4K+ clips in the client's Raw folder (identical copies left out), in plan order so the engine finds their proxies first
  function pxFolderList() {
    var c = state.client; if (!c || !c.rawDir) return [];
    return state.clips.filter(function (x) { return Math.max(x.raw_w || x.w || 0, x.raw_h || x.h || 0) >= PROXY.MIN_LONG_EDGE; })
      .map(function (x) { return { media: x.path, name: x.file, info: { w: x.raw_w || x.w, h: x.raw_h || x.h, dur: x.seconds || 0 }, out: PROXY.proxyPath(x.path, c.dir) }; });
  }
  // reads the open project: 4K+ clips with no proxy attached yet (also clips dropped in by hand from outside the client folder)
  async function pxScan() {
    var r = await jsx('lcProxyList()'), need = [], heavy = 0;     // built locally: two scans can overlap (tick + attach)
    px.open = !!r.open; px.enabled = !!r.enabled;
    if (r.error || !r.open || !state.ffmpeg) { px.need = []; px.heavy = 0; return; }
    var ffprobe = PROXY.ffprobeFor(state.ffmpeg); if (!ffprobe) return;
    var info = state.info && state.info.open ? state.info : await jsx('lcInfo()');
    var clientDir = pxClientDir(info), byMedia = {};
    (r.items || []).forEach(function (it) {
      if (!VIDEO_RE.test(it.media)) return;
      var m = byMedia[it.media] || (byMedia[it.media] = { media: it.media, name: it.name, missing: 0 });
      if (!it.has) m.missing++;
    });
    for (var media in byMedia) {
      if (!fs.existsSync(media)) continue;                              // offline media: nothing to read
      var size = await pxProbe(ffprobe, media);
      if (!PROXY.isHeavy(size)) continue;
      heavy++;
      if (byMedia[media].missing) need.push({ media: media, name: path.basename(media), info: size, out: PROXY.proxyPath(media, clientDir) });
    }
    px.need = need; px.heavy = heavy;
  }
  // queues every 4K+ clip (folder first, then the project's extras) whose proxy file is not on disk yet, then fills the slots
  function pxStart(extra) {
    if (!state.ffmpeg) return;
    px.stop = false;
    var queued = {};
    Object.keys(px.jobs).forEach(function (m) { queued[m] = true; });
    px.queue.forEach(function (c) { queued[c.media] = true; });
    pxFolderList().concat(extra || []).forEach(function (c) {
      if (queued[c.media] || px.failed[c.media] || PROXY.hasFile(c.out)) return;
      queued[c.media] = true; px.queue.push(c); px.runTotal++;
    });
    pxPump();
  }
  function pxPump() {
    while (!px.stop && px.queue.length && Object.keys(px.jobs).length < PX_PARALLEL) (function (c) {
      var job = { c: c, f: 0 };
      px.jobs[c.media] = job;
      job.h = PROXY.encode(state.ffmpeg, c.media, c.out, c.info, function (f) { job.f = f; pxProgress(); }, function (err) {
        delete px.jobs[c.media];
        if (err) { if (!px.stop) { px.failed[c.media] = true; log('proxy ' + c.media + ': ' + err.message); } }
        else px.runDone++;
        pxPump();
        if (!pxBusy()) pxFinished();
        pxAttach();                                                       // attach each one as it lands (only when Premiere is idle)
        pxRender();
      });
    })(px.queue.shift());
    pxRender();
  }
  function pxProgress() {
    var bar = $('pxprogress'), running = Object.keys(px.jobs).map(function (m) { return px.jobs[m]; });
    if (!running.length) return;
    var part = running.reduce(function (s, j) { return s + j.f; }, 0);
    bar.hidden = false;
    bar.firstChild.style.width = Math.round(100 * (px.runDone + part) / Math.max(1, px.runTotal)) + '%';
    $('pxstate').textContent = 'Proxies ' + px.runDone + ' of ' + px.runTotal + ' made · ' + running.length + ' encoding (' +
      running.map(function (j) { return j.c.name.replace(/\.[^.]+$/, '') + ' ' + Math.round(j.f * 100) + '%'; }).join(', ') + ')';
    $('pxstate').className = 'muted';
  }
  function pxFinished() {
    var failed = Object.keys(px.failed).map(function (m) { return path.basename(m); });
    px.msg = (px.stop ? 'Stopped · ' : '') + px.runDone + ' made' + (failed.length ? ' · failed: ' + failed.join(', ') : '');
    log('proxies: ' + px.msg);
    px.runTotal = 0; px.runDone = 0;
    var bar = $('pxprogress'); bar.firstChild.style.width = '100%'; setTimeout(function () { bar.hidden = true; }, 1200);
  }
  // attaches every proxy file that is ready to the clips that use its media, in one Premiere call; waits while Premiere is busy
  async function pxAttach() {
    if (px.attaching || state.busy || (typeof grade !== 'undefined' && grade.busy)) return;
    px.attaching = true;
    try {
      await pxScan();
      var ready = px.need.filter(function (c) { return PROXY.hasFile(c.out) && !px.jobs[c.media]; });
      if (ready.length && !state.busy) {
        var r = await jsx('lcProxyAttachAll(' + q(ready.map(function (c) { return c.media + '\t' + c.out; }).join('\n')) + ')');
        if (r.error) log('proxy attach: ' + r.error);
        (r.failed || []).forEach(function (f) { if (!px.attachFailed[f]) { px.attachFailed[f] = true; log('proxy attach ' + f); } });
        if (r.attached) {
          await evalJsx('lcProxyShow(1)');
          if (!state.busy && !(typeof grade !== 'undefined' && grade.busy)) await evalJsx('lcSave()');
          px.msg = r.attached + (r.attached === 1 ? ' proxy' : ' proxies') + ' attached · proxies on, project saved';
          await pxScan();
        }
      }
    } catch (e) { log('proxy attach: ' + e.message); }
    px.attaching = false;
    pxRender();
  }
  function pxRender() {
    var st = $('pxstate'), btn = $('pxmake'), busy = pxBusy();
    var folder = pxFolderList(), fready = folder.filter(function (c) { return PROXY.hasFile(c.out); }).length;
    var toMake = folder.length - fready + px.need.filter(function (c) { return !PROXY.hasFile(c.out); }).length;
    $('pxauto').className = 'switch end' + (px.auto ? ' on' : '');
    btn.textContent = busy ? 'Stop' : (!toMake && !px.need.length && px.heavy && !px.enabled ? 'Show proxies' : 'Make proxies');
    btn.disabled = !busy && (!state.ffmpeg || (!toMake && !px.need.length && (px.enabled || !px.heavy)));
    if (busy) return pxProgress();                                        // the encoders write their own progress
    if (!state.ffmpeg) { st.textContent = 'ffmpeg missing — install it with install.sh'; st.className = 'muted tone-warn'; return; }
    st.className = 'muted';
    if (folder.length) {
      st.textContent = 'Proxies ' + fready + ' of ' + folder.length + ' ready' +
        (state.busy ? ' · they attach when Build is done' : !px.open ? ' · they attach when the client project is open' : px.need.length ? ' · ' + px.need.length + ' waiting to attach' : ' · all attached' + (px.enabled ? '' : ', proxies are off')) +
        (px.msg ? ' · last run: ' + px.msg : '');
      return;
    }
    if (!px.open) { st.textContent = 'Choose a client folder or open a project'; return; }
    if (px.need.length) { st.textContent = px.need.length + ' of ' + px.heavy + ' 4K+ clip' + (px.heavy === 1 ? '' : 's') + ' need a proxy' + (px.msg ? ' · last run: ' + px.msg : ''); return; }
    st.textContent = px.msg || (px.heavy ? 'All ' + px.heavy + ' 4K+ clip' + (px.heavy === 1 ? ' has a proxy' : 's have proxies') + (px.enabled ? '' : ' · proxies are off') : 'No 4K+ clips in this project');
  }
  async function pxMake() {
    px.failed = {}; px.msg = '';
    var idle = !state.busy && !(typeof grade !== 'undefined' && grade.busy);
    if (idle) await pxScan();
    pxStart(idle ? px.need : []);
    if (!pxBusy() && idle) {
      await pxAttach();
      if (px.heavy && !px.enabled) { await evalJsx('lcProxyShow(1)'); px.enabled = true; }
    }
    pxRender();
  }
  $('pxmake').addEventListener('click', function () {
    if (pxBusy()) {
      px.stop = true; px.queue = []; px.runTotal = px.runDone + Object.keys(px.jobs).length;
      Object.keys(px.jobs).forEach(function (m) { if (px.jobs[m].h) px.jobs[m].h.cancel(); });
      $('pxstate').textContent = 'Stopping…'; return;
    }
    pxMake();
  });
  $('pxauto').addEventListener('click', function () {
    px.auto = !px.auto; store('lc:pxauto', px.auto ? '1' : '0'); pxRender();
    if (px.auto) pxTick();
  });
  // Auto: start from the Raw folder at once; while Premiere is idle, also pick up clips dropped into the project by hand
  // and attach what is ready. Encoding never waits for Build, Ask Claude or the grade; only the Premiere calls do.
  var pxTicking = false;
  async function pxTick() {
    if (pxTicking) return;
    pxTicking = true;
    try {
      var idle = !state.busy && !(typeof grade !== 'undefined' && grade.busy);
      if (idle && !px.attaching) await pxScan();
      if (px.auto && !px.stop) pxStart(idle ? px.need : []);
      if (idle) await pxAttach(); else pxRender();
    } catch (e) { log('proxy check: ' + e.message); }
    pxTicking = false;
  }
  setInterval(pxTick, 20000);
  $('newproj').addEventListener('click', async function () {
    var c = state.client; if (!c || state.busy) return;
    fs.mkdirSync(c.projDir, { recursive: true });
    var r = await evalJsx('lcNewProject(' + q(c.projectFile) + ')');
    if (/^OK/.test(r)) setStatus('status', (r === 'OK:opened' ? 'Opened ' : 'Created ') + path.basename(c.projectFile) + '.', 'ok');
    else setStatus('status', 'Could not create the project: ' + String(r).replace(/^ERR:/, ''), 'bad');
    setTimeout(refresh, 800);
  });

  // ---------------- folder buttons ----------------
  $('browse').addEventListener('click', async function () {
    if (state.busy) return;
    var start = state.client ? path.dirname(state.client.dir) : (state.info && state.info.open ? path.dirname(path.dirname(state.info.projectPath)) : '');
    var picked = await evalJsx('lcPickFolder(' + q(start) + ',"Choose the client folder")');
    if (picked && picked !== 'EvalScript error.') { openClient(picked); setStatus('status', ''); }
  });
  $('reveal').addEventListener('click', function () { if (state.client) cp.execFile('/usr/bin/open', [state.client.dir]); });
  Array.prototype.forEach.call($('mode').children, function (b) {
    b.addEventListener('click', function () {
      if (state.busy) return;
      state.mode = b.getAttribute('data-v'); store('lc:mode2', state.mode);
      loadPlan(); renderMode(); renderClips(); renderTarget(); setStatus('status', '');
    });
  });

  // ---------------- refresh ----------------
  async function refresh() {
    var info = await jsx('lcInfo()');
    state.info = info.error ? null : info;
    $('project').textContent = info.error ? info.error : info.open ? info.projectName.replace(/\.prproj$/i, '') : 'No project open';
    // 1.12: the client folder always follows the OPEN project (before, the last picked folder stuck after switching)
    if (info.open && !state.busy && !claudeRun.running) {
      var own = projectClientDir(info.projectPath);
      if (own && (!state.client || !samePath(own, state.client.dir))) {
        openClient(own);
        setStatus('status', 'Client folder follows the open project: ' + path.basename(own) + ' · ' + state.clips.length + ' clips in ' + (state.client.rawRel || 'no Raw folder'), 'ok');
      } else if (own && state.client) {
        state.client.projectFile = info.projectPath;
        if (rawSig() !== state.client.rawSig) { scanClips(); setStatus('status', 'RAW folder changed · ' + state.clips.length + ' clips', 'ok'); }
      }
    }
    if (!state.client && !info.open) { var last = load('lc:client'); if (last && fs.existsSync(last)) openClient(last); }
    if (state.client && !state.busy) { loadPlan(); }
    var pc = $('projchip');
    if (info.open && state.client) {
      var inClient = String(info.projectPath).toLowerCase().indexOf(state.client.dir.toLowerCase() + '/') === 0;
      pc.hidden = inClient; pc.textContent = 'other client'; pc.className = 'chip warn';
    } else pc.hidden = true;
    renderMode(); renderClips(); renderTarget();
    if (!state.busy) autoColumns(state.info);
    $('ffmpegstate').textContent = state.ffmpeg ? 'ffmpeg found' : 'ffmpeg missing';
    $('ffmpegstate').className = 'chip' + (state.ffmpeg ? ' ok' : ' warn');
    var eng = fs.existsSync(path.join(ENGINE_DIR, 'luma_plan.py'));
    $('enginestate').textContent = eng ? 'Claude engine installed' : 'Claude engine missing (run install.sh)';
    $('enginestate').className = 'chip' + (eng ? ' ok' : ' warn');
    pxTick();
  }
  $('refresh').addEventListener('click', function () { if (state.client) { scanClips(); } refresh(); refreshTab(); });

  // ---------------- tabs ----------------
  var activeTab = 'build';
  function showTab(name) {
    activeTab = name;
    Array.prototype.forEach.call($('tabs').children, function (b) { b.className = b.getAttribute('data-tab') === name ? 'on' : ''; });
    ['build', 'grade', 'review', 'about'].forEach(function (t) { $('tab-' + t).hidden = t !== name; });
    refreshTab();
  }
  function refreshTab() { if (activeTab === 'grade') gradeRefresh(); if (activeTab === 'review') reviewRefresh(); if (activeTab === 'about') renderLearnInfo(); }
  Array.prototype.forEach.call($('tabs').children, function (b) { b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); }); });

  // ---------------- grade ----------------
  // Live: Lumetri Basic (relative nudges) and Ultra Key. Apply: Color Mode > Color Shift on skin and green (file write).
  var G_LUM = [['exposure', 'Exposure', 0.1], ['contrast', 'Contrast', 2], ['highlights', 'Highlights', 5], ['shadows', 'Shadows', 5],
               ['temperature', 'Temperature', 2], ['tint', 'Tint', 2], ['saturation', 'Saturation', 2]];
  var LUM_ORDER = ['temperature', 'tint', 'saturation', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'];   // host order
  var G_KEY = [['Tolerance', 5], ['Pedestal', 5], ['Choke', 2], ['Soften', 2], ['Spill', 5]];
  var KEY_DEFAULT = [34, 133, 80];        // a typical lit green after the house grade, used only without ffmpeg
  var PRESETS = {
    over:   { label: 'Over-exposed',  lum: { exposure: -0.5, highlights: -15, whites: -10 }, skin: { hue: 3.5, sat: 3, lum: -3 }, green: { sat: 5, lum: -10 } },
    normal: { label: 'Normal',        lum: null,                                             skin: { hue: 3.5, sat: 3, lum: 0 },  green: { sat: 5, lum: 0 } },
    under:  { label: 'Under-exposed', lum: { exposure: 0.5, shadows: 15, blacks: 5 },        skin: { hue: 3.5, sat: 3, lum: 3 },  green: { sat: 5, lum: 10 } }
  };
  var grade = { clip: null, scope: 'selected', info: null, values: {}, shown: null, edits: { skin: {}, green: {} }, busy: false, lum: null, key: null };
  function plural(n) { return n + (n === 1 ? ' clip' : ' clips'); }
  function r2(v) { return Math.round(Number(v) * 100) / 100; }
  function sgn(v) { v = r2(v); return (v > 0 ? '+' : '') + v; }
  function keyedOn() { return !!(grade.key && grade.key.keyed); }
  function gRender() {
    var lv = grade.lum && grade.lum.values, lumOn = !!(grade.lum && grade.lum.graded) && !grade.busy;
    G_LUM.forEach(function (f) {
      $('gl-' + f[0]).textContent = lv && lv[f[0]] !== null && lv[f[0]] !== undefined ? r2(lv[f[0]]) : '–';
      $('gl-' + f[0]).parentNode.querySelectorAll('button').forEach(function (b) { b.disabled = !lumOn; });
    });
    var k = grade.key || { count: 0, keyed: 0 }, kv = k.values;
    $('gkey').className = 'switch end' + (k.keyed ? (k.keyed < k.count ? ' on mixed' : ' on') : '');
    $('gkey').disabled = grade.busy || !k.count;
    $('gkey').lastChild.textContent = k.keyed ? 'Green removed' + (k.keyed < k.count ? ' · ' + k.keyed + '/' + k.count : '') : 'Remove green';
    $('gkeyrows').hidden = !k.keyed; $('gkeynote').hidden = !k.keyed;
    G_KEY.forEach(function (f) {
      $('gk-' + f[0]).textContent = kv && kv[f[0]] !== null && kv[f[0]] !== undefined ? r2(kv[f[0]]) : '–';
      $('gk-' + f[0]).parentNode.querySelectorAll('button').forEach(function (b) { b.disabled = grade.busy; });
    });
    Array.prototype.forEach.call($('gpresets').children, function (b) { b.disabled = grade.busy || !(grade.info && grade.info.names && grade.info.names.length); });
  }
  // live rows: value shown is the first clip's; a step moves every clip in scope by the same amount
  function liveRow(box, id, label, step, onStep) {
    var row = document.createElement('div'); row.className = 'prow live';
    row.innerHTML = '<span></span><span class="v"></span><button>−</button><button>+</button>';
    row.children[0].textContent = label; row.children[1].id = id; row.children[1].textContent = '–';
    [-1, 1].forEach(function (sign, k) {
      var b = row.children[2 + k]; b.title = (sign > 0 ? '+' : '−') + step + ' on every clip in scope';
      b.addEventListener('click', function () { onStep(sign * step); });
    });
    $(box).appendChild(row);
  }
  var liveBusy = false;
  async function lumNudge(deltas) {
    if (liveBusy || grade.busy) return;
    liveBusy = true;
    var csv = LUM_ORDER.map(function (k) { return deltas[k] === undefined ? 'x' : deltas[k]; }).join(',');
    var r = await jsx('lcNudge(' + q(grade.scope) + ',' + q(csv) + ')');
    liveBusy = false;
    if (r.error) { setStatus('gstatus', r.error, 'bad'); return null; }
    grade.lum = r; gRender(); return r;
  }
  G_LUM.forEach(function (f) {
    liveRow('glum', 'gl-' + f[0], f[1], f[2], function (d) {
      var o = {}; o[f[0]] = d;
      lumNudge(o).then(function (r) { if (r) setStatus('gstatus', f[1] + ' ' + sgn(d) + ' on ' + plural(r.graded) + '.'); });
    });
  });
  G_KEY.forEach(function (f) {
    liveRow('gkeyrows', 'gk-' + f[0], f[0], f[1], async function (d) {
      if (liveBusy || grade.busy) return;
      liveBusy = true;
      var r = await jsx('lcKeySet(' + q(grade.scope) + ',' + q(f[0]) + ',' + d + ')');
      liveBusy = false;
      if (r.error) { setStatus('gstatus', r.error, 'bad'); return; }
      grade.key = r; gRender(); setStatus('gstatus', f[0] + ' ' + sgn(d) + ' on ' + plural(r.keyed) + '.');
    });
  });

  // Read Color Shift from the project as last saved. Never saves: saving on every look made Premiere save over and over
  // (save -> panel regains focus -> refresh -> save ...). Cached by file time, so returning to the panel costs nothing.
  var cmCache = { file: '', mtime: 0, values: {} };
  function readColorShift(projectPath) {
    var m = fs.statSync(projectPath).mtimeMs;
    if (cmCache.file === projectPath && cmCache.mtime === m) return cmCache.values;
    var values = CM.readAll(CM.load(projectPath));
    cmCache = { file: projectPath, mtime: m, values: values };
    return values;
  }
  async function gradeRefresh() {
    if (grade.busy) return;
    renderClipboard();
    var info = await jsx('lcTargetNames(' + q(grade.scope) + ')');
    grade.info = info.error ? null : info;
    if (info.error) { $('gtarget').textContent = info.error; grade.lum = null; grade.key = null; gRender(); return; }
    grade.lum = await jsx('lcLumState(' + q(grade.scope) + ')');
    grade.key = await jsx('lcKeyState(' + q(grade.scope) + ')');
    if (grade.lum.error) grade.lum = null;
    if (grade.key.error) grade.key = null;
    var names = info.names || [];
    var t = !names.length ? (grade.scope === 'selected' ? 'Select clips in the timeline, then press Refresh.' : 'No enabled clips on V1.')
      : plural(names.length) + (info.sequences > 1 ? ' in ' + info.sequences + ' sequences' : '') + ' — ' + (names.length > 1 ? 'showing ' + names[0] : names[0]);
    $('gtarget').textContent = t;
    gRender();
  }
  Array.prototype.forEach.call($('gscope').children, function (b) {
    b.addEventListener('click', function () {
      if (grade.busy) return;
      Array.prototype.forEach.call($('gscope').children, function (x) { x.className = x === b ? 'on' : ''; });
      grade.scope = b.getAttribute('data-v'); gradeRefresh();
    });
  });
  // exposure presets: Lumetri correction, live (Cmd+Z undoes)
  Array.prototype.forEach.call($('gpresets').children, function (b) {
    b.addEventListener('click', async function () {
      var p = PRESETS[b.getAttribute('data-v')]; if (!p || grade.busy) return;
      var r = p.lum ? await lumNudge(p.lum) : null;
      if (r) setStatus('gstatus', p.label + ': corrected on ' + plural(r.graded) + ' (press again for more, Cmd+Z undoes).', 'ok');
    });
  });

  // ---- one-click green removal (Ultra Key, key colour sampled per clip) ----
  var KEY_TMP = path.join(os.tmpdir(), 'uai_lumacut_key');
  function sampleFrame(png) {
    return new Promise(function (resolve) {
      if (!state.ffmpeg) return resolve(null);
      cp.execFile(state.ffmpeg, ['-v', 'error', '-i', png, '-vf', 'scale=64:36:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { encoding: 'buffer', maxBuffer: 1 << 20 }, function (err, out) {
          if (err || !out || out.length < 64 * 36 * 3) return resolve(null);
          var px = [];
          for (var y = 0; y < 22; y++) for (var x = 0; x < 64; x++) {
            if (y > 3 && x > 4 && x < 59) continue;                    // top band + the two upper sides: the backdrop, not the person
            var i = (y * 64 + x) * 3; px.push([out[i], out[i + 1], out[i + 2]]);
          }
          var green = px.filter(function (c) { return c[1] > 60 && c[1] > c[0] * 1.3 && c[1] > c[2] * 1.15; });
          if (green.length < px.length * 0.6) return resolve({ green: false });
          var med = [0, 1, 2].map(function (k) { var v = green.map(function (c) { return c[k]; }).sort(function (a, b) { return a - b; }); return v[v.length >> 1]; });
          resolve({ green: true, color: med });
        });
    });
  }
  async function keyOn() {
    var info = grade.info; if (!info) return;
    var targets = await jsx('lcKeyTargets(' + q(grade.scope) + ')');
    if (targets.error) { setStatus('gstatus', targets.error, 'bad'); return; }
    var todo = targets.filter(function (t) { return !t.keyed; });
    if (!todo.length) { setStatus('gstatus', 'Every clip in scope is already keyed.', 'ok'); return; }
    if (!state.ffmpeg && grade.scope !== 'selected') { setStatus('gstatus', 'ffmpeg is needed to find the green-screen clips. Use Selected, or install it with install.sh.', 'warn'); return; }
    var params = keyedOn() && grade.key.values ? G_KEY.map(function (f) { return grade.key.values[f[0]]; }).join(',') : '';
    fs.mkdirSync(KEY_TMP, { recursive: true });
    var keyed = 0, skipped = 0, failed = 0;
    for (var i = 0; i < todo.length; i++) {
      var t = todo[i]; setStatus('gstatus', 'Checking ' + (i + 1) + ' of ' + todo.length + ' — ' + t.name);
      var color = KEY_DEFAULT;
      if (state.ffmpeg) {
        var base = path.join(KEY_TMP, 'k' + i);
        var st = await originalStill('lcStillIn(' + q(t.seqId) + ',' + q(t.ticks) + ',' + q(base) + ')');
        var png = [base + '.png', base].filter(function (f) { return fs.existsSync(f); })[0];
        var smp = /^OK/.test(st) && png ? await sampleFrame(png) : null;
        try { if (png) fs.unlinkSync(png); } catch (e) {}
        if (!smp) { failed++; continue; }
        if (!smp.green) { skipped++; continue; }
        color = smp.color;
      }
      var r = await evalJsx('lcKeyAdd(' + q(t.seqId) + ',' + t.index + ',' + color[0] + ',' + color[1] + ',' + color[2] + ',' + q(params) + ')');
      if (r === 'OK') keyed++; else { failed++; log('key ' + t.name + ': ' + r); }
    }
    await evalJsx('lcOpenSeq(' + q(info.sequenceId) + ')');
    await evalJsx('lcGoto(' + q(info.position) + ')');
    setStatus('gstatus', 'Green removed on ' + plural(keyed) + (skipped ? ' · ' + skipped + ' not green-screen, left alone' : '') + (failed ? ' · ' + failed + ' could not be checked' : '') + '. Tune the key below; it updates live.', failed ? 'warn' : 'ok');
  }
  $('gkey').addEventListener('click', async function () {
    if (grade.busy || liveBusy) return;
    grade.busy = true; gRender();
    try {
      if (keyedOn()) {
        var info = grade.info, r = await evalJsx('lcKeyRemove(' + q(grade.scope) + ')');
        if (info) { await evalJsx('lcOpenSeq(' + q(info.sequenceId) + ')'); await evalJsx('lcGoto(' + q(info.position) + ')'); }
        setStatus('gstatus', /^OK:/.test(r) ? 'Key removed from ' + plural(parseInt(r.slice(3), 10)) + '.' : 'Could not remove the key: ' + String(r).replace(/^ERR:/, ''), /^OK:/.test(r) ? 'ok' : 'bad');
      } else await keyOn();
    } catch (e) { setStatus('gstatus', 'Stopped: ' + e.message, 'bad'); }
    grade.busy = false;
    await gradeRefresh();
  });

  // ---------------- Light check: measure each clip's GRADED frame, correct to the approved look, verify ----------------
  // No fixed offsets. For every clip in scope: export the graded mid-clip frame, read its light graph (face brightness,
  // highlight percentile) and colour balance (skin chroma), compare with the target for its setup, nudge Exposure /
  // Highlights / Temperature / Tint on that clip only, export again and re-measure (up to 3 rounds).
  // Targets = medians measured on the team's approved grade references (Review → Save grade reference), per setup
  // (office C00xx · green screen CAM · outdoor VG); defaults only when no reference exists yet.
  var LC_TMP = path.join(os.tmpdir(), 'uai_lumacut_light');
  var LC_DEFAULT_TARGET = { Y: 0.56, rg: 0.62, bg: -0.42, n: 0, from: 'default' };   // used only before any reference exists
  var LC_TOL = { ev: 0.08, chroma: 0.025 };
  var LC_CAPS = { outdoor: { temperature: [-4, 8], tint: [-2, 4] } };                  // VG: the reviews pulled +15 / +10 back to 4–8 / 0
  function setupOf(name) {
    var cam = String(name).replace(/\.[^.]+$/, '').toUpperCase();
    if (/^CAM\d/.test(cam)) return 'green';
    if (/^VG/.test(cam)) return 'outdoor';
    return 'office';
  }
  function lin(v) { v = v / 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function median(a) { if (!a.length) return null; a = a.slice().sort(function (x, y) { return x - y; }); return a[a.length >> 1]; }
  function pct(a, p) { if (!a.length) return null; a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; }
  // light graph + colour balance of one image (png/jpg): face/skin brightness, highlights, skin chroma
  function measureImage(file) {
    return new Promise(function (resolve) {
      if (!state.ffmpeg || !file) return resolve(null);
      var W = 128, H = 128;
      cp.execFile(state.ffmpeg, ['-v', 'error', '-i', file, '-vf', 'scale=' + W + ':' + H + ':flags=area', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
        { encoding: 'buffer', maxBuffer: 1 << 20 }, function (err, out) {
          if (err || !out || out.length < W * H * 3) return resolve(null);
          var all = [], skin = [], centre = [];
          for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
            var i = (y * W + x) * 3, r = out[i], g = out[i + 1], b = out[i + 2];
            var Y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
            all.push(Y);
            var inCentre = x > W * 0.2 && x < W * 0.8 && y > H * 0.06 && y < H * 0.78;
            if (!inCentre) continue;
            centre.push(Y);
            var span = r - b, hue = span > 0 ? (r - g) / span : -1;
            if (r > 55 && r > g && g > b && span >= 18 && hue > 0.12 && hue < 0.8 && Y < 0.96 && !(g > r * 0.98)) skin.push([r, g, b, Y]);
          }
          var res = { p995: pct(all, 0.995), p02: pct(all, 0.02), skinN: skin.length };
          if (skin.length >= 40) {
            var Ls = skin.map(function (c) { return [lin(c[0]) + 1e-4, lin(c[1]) + 1e-4, lin(c[2]) + 1e-4]; });
            res.Y = median(skin.map(function (c) { return c[3]; }));
            res.rg = median(Ls.map(function (c) { return Math.log(c[0] / c[1]); }));
            res.bg = median(Ls.map(function (c) { return Math.log(c[2] / c[1]); }));
          } else { res.Y = median(centre); res.noSkin = true; }      // no face found: centre brightness only, colour left alone
          resolve(res);
        });
    });
  }
  // targets per setup from the approved grade references (thumbs), cached per session
  var lcTargetCache = null;
  async function lightTargets() {
    if (lcTargetCache) return lcTargetCache;
    var s = learn.load(), per = { office: [], green: [], outdoor: [] };
    var refs = []; s.batches.forEach(function (b) { (b.references || []).forEach(function (r) { refs.push(r); }); });
    for (var i = 0; i < refs.length; i++) {
      var f = [refs[i].thumb, refs[i].image].filter(function (x) { return x && fs.existsSync(x); })[0];
      if (!f) continue;
      var m = await measureImage(f);
      if (m && !m.noSkin) per[setupOf(refs[i].clip)].push(m);
    }
    var pool = per.office.concat(per.green, per.outdoor), out = {};
    var agg = function (list, from) {
      return { Y: median(list.map(function (m) { return m.Y; })), rg: median(list.map(function (m) { return m.rg; })), bg: median(list.map(function (m) { return m.bg; })),
               p995: median(list.map(function (m) { return m.p995; })), n: list.length, from: from };
    };
    Object.keys(per).forEach(function (k) {
      out[k] = per[k].length >= 2 ? agg(per[k], 'references') : pool.length >= 3 ? agg(pool, 'all references') : Object.assign({}, LC_DEFAULT_TARGET);
    });
    lcTargetCache = out;
    return out;
  }
  function clampTo(v, lim) { return Math.max(lim[0], Math.min(lim[1], v)); }
  // one correction step from a measurement; returns {exposure, highlights, temperature, tint} deltas (0 = leave)
  function lightStep(m, t, cur, setup, round) {
    var d = { exposure: 0, highlights: 0, temperature: 0, tint: 0 }, damp = round === 0 ? 0.85 : 0.7;
    if (m.Y && t.Y) {
      var ev = Math.log(lin(t.Y * 255) / lin(m.Y * 255)) / Math.LN2;
      if (Math.abs(ev) > LC_TOL.ev) d.exposure = Math.round(clampTo(damp * ev, [-0.6, 0.6]) * 100) / 100;
    }
    var hiCap = Math.max(0.93, Math.min(0.985, (t.p995 || 0.95) + 0.02));
    if (m.p995 > hiCap && d.exposure >= 0) d.highlights = -8;                       // clipping: pull highlights, never via exposure alone
    if (!m.noSkin && t.rg !== null && t.bg !== null) {
      var dbg = m.bg - t.bg, drg = m.rg - t.rg;
      if (Math.abs(dbg) > LC_TOL.chroma) d.temperature = Math.round(clampTo(80 * dbg, [-6, 6]) * 10) / 10;   // bluer than target → warmer
      if (Math.abs(drg) > LC_TOL.chroma) d.tint = Math.round(clampTo(-60 * drg, [-4, 4]) * 10) / 10;         // redder/magenta → toward green
    }
    var caps = LC_CAPS[setup];
    if (caps && cur) {
      if (cur.temperature !== null && cur.temperature !== undefined) d.temperature = Math.round((clampTo(cur.temperature + d.temperature, caps.temperature) - cur.temperature) * 10) / 10;
      if (cur.tint !== null && cur.tint !== undefined) d.tint = Math.round((clampTo(cur.tint + d.tint, caps.tint) - cur.tint) * 10) / 10;
    }
    return d;
  }
  function stepCsv(d) { return LUM_ORDER.map(function (k) { return d[k] ? d[k] : 'x'; }).join(','); }
  function anyStep(d) { return !!(d.exposure || d.highlights || d.temperature || d.tint); }
  async function stillOf(t, tag) {
    var base = path.join(LC_TMP, 'l' + t.index + '_' + tag + '_' + Date.now());
    var st = await originalStill('lcStillIn(' + q(t.seqId) + ',' + q(t.ticks) + ',' + q(base) + ')');
    var f = [base + '.png', base + '.jpg', base].filter(function (x) { return fs.existsSync(x); })[0];
    var m = /^OK/.test(st) && f ? await measureImage(f) : null;
    try { if (f) fs.unlinkSync(f); } catch (e) {}
    return m;
  }
  async function lightCheck() {
    var info = grade.info; if (!info) { setStatus('gstatus', 'Open a client sequence first.', 'warn'); return; }
    if (!state.ffmpeg) { setStatus('gstatus', 'Light check needs ffmpeg. Install it with install.sh.', 'warn'); return; }
    var targets = await jsx('lcLightTargets(' + q(grade.scope) + ')');
    if (targets.error) { setStatus('gstatus', targets.error, 'bad'); return; }
    if (!targets.length) { setStatus('gstatus', grade.scope === 'selected' ? 'Select clips in the timeline first.' : 'No enabled clips on V1.', 'warn'); return; }
    fs.mkdirSync(LC_TMP, { recursive: true });
    setStatus('gstatus', 'Reading the approved grade references…');
    var T = await lightTargets(), report = [], changed = 0, okN = 0, failed = 0, noFace = 0;
    for (var i = 0; i < targets.length; i++) {
      var t = targets[i], setup = setupOf(t.name), tg = T[setup], cur = t.values, row = { clip: t.name, setup: setup, target: tg, rounds: [] };
      var total = { exposure: 0, highlights: 0, temperature: 0, tint: 0 };
      for (var round = 0; round < 3; round++) {
        setStatus('gstatus', 'Light check ' + (i + 1) + ' of ' + targets.length + ' — ' + t.name + (round ? ' (verify ' + round + ')' : ''));
        var m = await stillOf(t, round);
        if (!m) { row.error = 'frame export failed'; break; }
        var d = round < 2 ? lightStep(m, tg, cur, setup, round) : { exposure: 0, highlights: 0, temperature: 0, tint: 0 };
        if (round > 0 && total.highlights) d.highlights = 0;                      // highlights pulled once only
        row.rounds.push({ measured: m, step: d });
        if (!anyStep(d)) break;
        var nv = await jsx('lcNudgeAt(' + q(t.seqId) + ',' + t.index + ',' + q(stepCsv(d)) + ')');
        if (nv.error) { row.error = nv.error; break; }
        cur = nv; Object.keys(total).forEach(function (k) { total[k] = Math.round((total[k] + d[k]) * 100) / 100; });
      }
      var last = row.rounds[row.rounds.length - 1];
      row.total = total; row.values = cur;
      if (row.error) failed++; else if (anyStep(total)) changed++; else okN++;
      if (last && last.measured && last.measured.noSkin) noFace++;
      report.push(row);
    }
    await evalJsx('lcOpenSeq(' + q(info.sequenceId) + ')');
    await evalJsx('lcGoto(' + q(info.position) + ')');
    try {
      var logFile = path.join(path.dirname(info.projectPath), 'luma_lightcheck.json');
      fs.writeFileSync(logFile, JSON.stringify({ date: new Date().toISOString(), targets: T, clips: report }, null, 1));
    } catch (e) { log('light check log: ' + e.message); }
    var src = Object.keys(T).map(function (k) { return T[k].from; }).indexOf('default') >= 0 ? ' · no approved references for some setups yet: save grade references in Review so the targets come from your grades' : '';
    setStatus('gstatus', 'Light check: ' + plural(changed) + ' corrected, ' + plural(okN) + ' already on target' + (noFace ? ' · ' + noFace + ' without a face, brightness only' : '') +
      (failed ? ' · ' + failed + ' failed' : '') + '. Cmd+Z undoes.' + src, failed ? 'warn' : 'ok');
  }
  $('glight').addEventListener('click', async function () {
    if (grade.busy || liveBusy) return;
    grade.busy = true; gRender(); $('glight').disabled = true;
    try { await lightCheck(); } catch (e) { setStatus('gstatus', 'Light check stopped: ' + e.message, 'bad'); }
    grade.busy = false; $('glight').disabled = false;
    await gradeRefresh();
  });

  // ---------------- Copy / Paste grade (live, Cmd+Z undoes) ----------------
  // Copy keeps one clip's Overall (Lumetri Basic Correction); Paste sets it on the clips selected in the timeline
  // (the source clip is skipped). Skin / green Color Shift: Premiere's Color tab, Copy Grade / Paste Grade.
  function renderClipboard() {
    var c = grade.clip, box = $('gclipboard');
    if (!c) { box.className = 'card clipboard empty'; box.innerHTML = '<b>Nothing copied yet.</b><span>Select a graded clip in the timeline, then press Copy.</span>'; }
    else {
      var l = c.lumetri || {};
      box.className = 'card clipboard';
      box.innerHTML = '<b></b><span></span><span></span>';
      box.children[0].textContent = 'Copied from ' + c.from;
      box.children[1].textContent = 'Exposure ' + sgn(l.exposure || 0) + ' · Contrast ' + sgn(l.contrast || 0) + ' · Highlights ' + sgn(l.highlights || 0) + ' · Shadows ' + sgn(l.shadows || 0);
      box.children[2].textContent = 'Temperature ' + sgn(l.temperature || 0) + ' · Tint ' + sgn(l.tint || 0) + ' · Saturation ' + r2(l.saturation === undefined || l.saturation === null ? 100 : l.saturation);
    }
    $('gpaste').disabled = !c || grade.busy;
    $('gcopy').disabled = grade.busy;
  }
  $('gcopy').addEventListener('click', async function () {
    if (grade.busy) return;
    var src = await jsx('lcCopySource()');
    if (src.error) { setStatus('gstatus', src.error, 'warn'); return; }
    if (!src.lumetri) { setStatus('gstatus', src.name + ' has no S-Log grade to copy.', 'warn'); return; }
    grade.clip = { from: src.name, lumetri: src.lumetri };
    renderClipboard();
    setStatus('gstatus', 'Copied ' + src.name + '. Select the clips that should look the same, then press Paste.', 'ok');
  });
  $('gpaste').addEventListener('click', async function () {
    var c = grade.clip; if (!c || grade.busy) return;
    var csv = LUM_ORDER.map(function (k) { return c.lumetri[k] === null || c.lumetri[k] === undefined ? 'x' : c.lumetri[k]; }).join(',');
    var r = await jsx('lcPasteLum(' + q(csv) + ',' + q(c.from) + ')');
    if (r.error) { setStatus('gstatus', 'Not pasted: ' + r.error, 'bad'); return; }
    if (!r.pasted) { setStatus('gstatus', 'Select the clips that should get the look (not ' + c.from + ') in the timeline, then press Paste.', 'warn'); return; }
    setStatus('gstatus', 'Pasted ' + c.from + '\'s Overall on ' + plural(r.pasted) + (r.noLumetri ? ' (' + r.noLumetri + ' without an S-Log grade skipped)' : '') + '. Cmd+Z undoes.', 'ok');
    gradeRefresh();
  });
  renderClipboard();



  // ---------------- default Color Shift, written once right after Build ----------------
  // Premiere's scripting can't set Color Shift live, so the house defaults (Normal preset: skin Hue +3.5 Sat +3,
  // green Sat +5) are written into the saved project in the same step as the build (save -> park -> write -> reopen).
  // Grading afterwards is all live; per-clip skin / green changes are made in Premiere's Color tab.
  var csStatus = 'gstatus';
  function backupProject(file) {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    var stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    var dest = path.join(BACKUP_DIR, path.basename(file, '.prproj') + '_' + stamp + '.prproj');
    fs.copyFileSync(file, dest);
    var all = fs.readdirSync(BACKUP_DIR).filter(function (n) { return n.indexOf(path.basename(file, '.prproj') + '_') === 0; }).sort();
    while (all.length > 10) { try { fs.unlinkSync(path.join(BACKUP_DIR, all.shift())); } catch (e) {} }
    return dest;
  }
  function wait(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // The job is written to disk before the project closes, so if Premiere ever unloads the panel mid-way,
  // the panel finishes it (write + reopen) the next time it loads.
  var PENDING_FILE = path.join(HOME_DIR, 'pending_apply.json');
  async function finishApply(job) {
    var report = null, err = null;
    try {
      if (!job.written) {
        await wait(800);
        job.backup = backupProject(job.file);
        fs.writeFileSync(PENDING_FILE, JSON.stringify(job));
        setStatus(csStatus, 'Writing Color Shift…');
        var tpl = JSON.parse(fs.readFileSync(CM_TEMPLATE, 'utf8'));
        report = CM.applyAndSave(job.file, job.edits, tpl);
        log('written: ' + report.join(' | '));
        job.written = true; job.report = report;
        fs.writeFileSync(PENDING_FILE, JSON.stringify(job));
      } else report = job.report || [];
    } catch (e) { err = e; log('error: ' + (e.stack || e.message)); }
    setStatus(csStatus, 'Reopening…');
    var o = await evalJsx('lcReopen(' + q(job.file) + ',' + q(job.sequenceId) + ',' + q(job.position) + ',' + q(PARK_FILE) + ')');
    log('reopen: ' + o);
    if (o !== 'OK' && job.written && job.backup && fs.existsSync(job.backup)) {
      // Premiere refused the written file: put the backup back and open that, so the project is never left closed
      fs.copyFileSync(job.backup, job.file);
      o = await evalJsx('lcReopen(' + q(job.file) + ',' + q(job.sequenceId) + ',' + q(job.position) + ',' + q(PARK_FILE) + ')');
      log('restored backup, reopen: ' + o);
      if (!err) err = new Error('Premiere would not open the written project, so the backup was put back. Nothing changed.');
    }
    if (o === 'OK') { try { fs.unlinkSync(PENDING_FILE); } catch (e) {} }
    return { report: report, err: err, reopened: o === 'OK' };
  }
  renderClipboard();
  // Writes Color Shift for `names` (save -> park -> write -> reopen). editsFor(name) -> {skin, green}. Returns true when applied.
  async function writeColorShift(info, names, editsFor, btn) {
    btn = btn || { className: '' };
    if (!fs.existsSync(CM_TEMPLATE)) { setStatus(csStatus, 'Color Mode template is missing. Reinstall the panel.', 'bad'); return false; }
    var edits = {};
    names.forEach(function (n) { edits[n] = editsFor(n); });
    var job = { file: info.projectPath, sequenceId: info.sequenceId, position: info.position, edits: edits, names: names, createdAt: new Date().toISOString() };
    grade.busy = true; gRender(); renderClipboard(); btn.className += ' busy'; state.busy = true;
    var res;
    try {
      fs.mkdirSync(HOME_DIR, { recursive: true });
      fs.writeFileSync(PENDING_FILE, JSON.stringify(job));
      log('apply ' + JSON.stringify(edits) + ' in ' + job.file);
      setStatus(csStatus, 'Saving and parking the project…');
      var c = await evalJsx('lcCloseForEdit(' + q(PARK_FILE) + ')');
      log('close: ' + c);
      if (!/^OK/.test(c)) throw new Error(String(c).replace(/^ERR:/, ''));
      res = await finishApply(job);
    } catch (e) {
      log('error: ' + e.message);
      try { fs.unlinkSync(PENDING_FILE); } catch (e2) {}
      var o = await evalJsx('lcReopen(' + q(job.file) + ',' + q(job.sequenceId) + ',' + q(job.position) + ',' + q(PARK_FILE) + ')');
      res = { err: e, reopened: o === 'OK', report: null };
    }
    grade.busy = false; state.busy = false; btn.className = btn.className.replace(/ busy/g, '');
    var ok = false;
    if (res.err) setStatus(csStatus, 'Not applied: ' + res.err.message + (res.reopened ? '' : ' Reopen the project from File > Open Recent.'), 'bad');
    else if (!res.reopened) setStatus(csStatus, 'Written, but Premiere did not reopen the project. Open it from File > Open Recent.', 'warn');
    else ok = true;
    renderClipboard();
    if (activeTab === 'grade') await gradeRefresh();
    return ok;
  }
  // finish an Apply that was cut off (panel unloaded while the project was closed)
  async function resumePendingApply() {
    var job = readJson(PENDING_FILE); if (!job || !job.file) return;
    if (Date.now() - new Date(job.createdAt).getTime() > 30 * 60 * 1000) { try { fs.unlinkSync(PENDING_FILE); } catch (e) {} return; }
    var open = await evalJsx('lcOpenIndex(' + q(job.file) + ')');
    if (Number(open) >= 0) { log('pending job dropped: project is open again'); try { fs.unlinkSync(PENDING_FILE); } catch (e) {} return; }
    log('resuming pending apply');
    grade.busy = true; state.busy = true;
    var res = await finishApply(job);
    grade.busy = false; state.busy = false;
    setStatus('status', res.err ? 'An interrupted Grade Apply could not be finished: ' + res.err.message : 'Finished the interrupted Grade Apply on ' + plural(job.names.length) + '.', res.err ? 'bad' : 'ok');
  }
  async function writeDefaultColorShift() {
    var info = await jsx('lcTargetNames("all")');
    if (info.error || !info.names || !info.names.length) return 'no clips';
    var d = PRESETS.normal;
    csStatus = 'status';
    try {
      var ok = await writeColorShift(info, info.names, function () { return { skin: d.skin, green: d.green }; }, $('build'));
      return ok ? '' : 'not written';
    } finally { csStatus = 'gstatus'; }
  }

  // ---------------- review ----------------
  // List: Flagged by system (REVIEW markers) or All clips; a row click selects that exact timeline clip (by its node id).
  var review = { data: null, filter: load('lc:rfilter') || 'flagged' };
  function isFlag(mk) { return /review/i.test(mk.name + ' ' + mk.comments); }
  function flagsFor(name) { return review.data ? review.data.markers.filter(function (mk) { return isFlag(mk) && mk.name.replace(/^(IN|OUT) /, '') === name; }) : []; }
  function reviewClips() {
    var d = review.data; if (!d) return [];
    return d.clips.filter(function (c) { return review.filter === 'all' || flagsFor(c.name).length; });
  }
  async function reviewRefresh() {
    var d = await jsx('lcReview()'), list = $('rlist'); list.innerHTML = '';
    Array.prototype.forEach.call($('rfilter').children, function (x) { x.className = x.getAttribute('data-v') === review.filter ? 'on' : ''; });
    if (d.error) { review.data = null; list.innerHTML = '<div class="empty"></div>'; list.firstChild.textContent = d.error; renderLearnInfo(); return; }
    review.data = d;
    var frame = Number(d.timebase), nFlags = 0, seenFlag = {};
    d.clips.forEach(function (c) { if (!seenFlag[c.name] && flagsFor(c.name).length) { seenFlag[c.name] = 1; nFlags++; } });
    $('rsummary').textContent = nFlags ? nFlags + ' flagged by the system in ' + d.sequence : 'No system flags in ' + d.sequence;
    $('rsummary').className = nFlags ? 'tone-warn' : 'tone-ok';
    var head = document.createElement('div'); head.className = 'head';
    head.innerHTML = '<span></span><span class="muted"></span>';
    head.children[0].textContent = d.sequence; head.children[1].textContent = plural(d.clips.length) + (nFlags ? ' · ' + nFlags + ' flagged' : '');
    list.appendChild(head);
    var rows = reviewClips();
    if (!rows.length) { var e = document.createElement('div'); e.className = 'empty'; e.textContent = review.filter === 'all' ? 'No enabled clips on V1.' : 'Nothing flagged by the system. Switch to All clips to see every clip.'; list.appendChild(e); renderLearnInfo(); return; }
    rows.forEach(function (c) {
      var flags = flagsFor(c.name), row = document.createElement('div');
      row.className = 'rclip' + (flags.length ? ' flag' : '');
      row.innerHTML = '<div class="top"><button class="n link"></button><span class="muted"></span></div><div class="marks"><button></button><button></button></div>';
      var nb = row.querySelector('.n'); nb.textContent = c.name; nb.title = 'Select this clip in the timeline';
      nb.addEventListener('click', async function () {
        var r = await evalJsx('lcFocus(' + q(d.seqId) + ',' + q(c.nodeId) + ')');
        setStatus('rstatus', /^OK/.test(r) ? c.name + ' selected' : String(r).replace(/^ERR:/, ''), /^OK/.test(r) ? '' : 'warn');
      });
      row.querySelector('.top .muted').textContent = fmtDur(c.end - c.start);
      var bIn = row.querySelectorAll('.marks button')[0], bOut = row.querySelectorAll('.marks button')[1];
      bIn.textContent = 'IN ' + fmtDur(c.start); bOut.textContent = 'OUT ' + fmtDur(c.end);
      bIn.title = 'Jump to the first frame'; bOut.title = 'Jump to the last frame';
      bIn.addEventListener('click', function () { go(c.startTicks, c.name + ' IN'); });
      bOut.addEventListener('click', function () { go(String(Number(c.endTicks) - frame), c.name + ' OUT'); });
      if (flags.length) { var w = document.createElement('div'); w.className = 'why'; w.textContent = flags.map(function (f) { return f.comments; }).join(' · '); row.appendChild(w); }
      list.appendChild(row);
    });
    renderLearnInfo();
  }
  async function go(ticks, label) { await evalJsx('lcGoto(' + q(ticks) + ')'); setStatus('rstatus', label); }
  $('rsync').addEventListener('click', async function () {
    var r = await evalJsx('lcSyncMarkers()');
    if (/^OK:/.test(r)) setStatus('rstatus', r.slice(3) + ' markers placed on the clips\' first and last frames.', 'ok');
    else setStatus('rstatus', 'Could not re-sync: ' + String(r).replace(/^ERR:/, ''), 'bad');
    reviewRefresh();
  });
  Array.prototype.forEach.call($('rfilter').children, function (b) {
    b.addEventListener('click', function () { review.filter = b.getAttribute('data-v'); store('lc:rfilter', review.filter); reviewRefresh(); });
  });

  // ---------------- grade reference: final grade values + a compact still, in one action ----------------
  // Team copy: Final Output / Stills / <clip>_REF.jpg (1920 px). Learning copy: 320 px JPEG in ~/UAI Luma Cut/learning/thumbs.
  function finalOutputDir() {
    if (!state.info || !state.info.open) return state.client ? path.join(state.client.dir, state.client.outRel) : '';
    var clientDir = clientDirOf(state.info.projectPath);
    if (state.client && clientDir === state.client.dir) return path.join(state.client.dir, state.client.outRel);
    return path.join(clientDir, subdir(clientDir, /^final[ _-]?outputs?$/i) || 'Final Output');
  }
  function stillsDir() { var f = finalOutputDir(); return f ? path.join(f, 'Stills') : ''; }
  function stemOf(name) { return String(name).replace(/\.[A-Za-z0-9]{2,4}$/, '').replace(/[\/:*?"<>|]/g, '_'); }
  function sips(src, out, size, quality) {
    return new Promise(function (resolve) {
      cp.execFile('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', String(quality), '-Z', String(size), src, '--out', out], function (err) { resolve(!err && fs.existsSync(out)); });
    });
  }
  // the client of the project that is OPEN (not the folder last picked in Build): reviews and references are kept per client
  function clientDirOf(projectPath) {
    if (state.client && String(projectPath).toLowerCase().indexOf(state.client.dir.toLowerCase() + '/') === 0) return state.client.dir;
    var d = path.dirname(projectPath);
    for (var up = 0; up < 3 && d && d !== path.dirname(d); up++) {
      if (isAc(d) || subdir(d, /^raw/i) || subdir(d, /^final[ _-]?outputs?$/i)) return d;
      d = path.dirname(d);
    }
    d = path.dirname(projectPath);
    return /^(project ?files?|source|project)$/i.test(path.basename(d)) ? path.dirname(d) : d;
  }
  function batchMeta() {
    var dir = clientDirOf(state.info.projectPath), name = clientName(dir);
    return { key: name, client: name, ac: isAc(dir), project: state.info.projectPath };
  }
  $('rref').addEventListener('click', async function () {
    if (state.busy) return;
    await reviewRefresh();
    var d = review.data; if (!d) return;
    var seen = {}, clips = reviewClips().filter(function (c) { if (seen[c.name]) return false; seen[c.name] = true; return true; });
    if (!clips.length) { setStatus('rstatus', review.filter === 'all' ? 'No clips in this sequence.' : 'Nothing flagged. Switch to All clips to save references for every clip.', 'warn'); return; }
    state.busy = true; $('rref').disabled = true;
    try {
      var info = await jsx('lcInfo()'); state.info = info;
      var all = await snapshot(), frame = Number(d.timebase), dir = stillsDir(), meta = batchMeta(), n = 0, failed = 0;
      var tmpDir = path.join(HOME_DIR, 'tmp'), thumbDir = path.join(learn.thumbs, stemOf(meta.key));
      [dir, tmpDir, thumbDir].forEach(function (x) { fs.mkdirSync(x, { recursive: true }); });
      for (var i = 0; i < clips.length; i++) {
        var c = clips[i], stem = stemOf(c.name);
        setStatus('rstatus', 'Grade reference ' + (i + 1) + ' of ' + clips.length + ' — ' + stem);
        var mid = String(Math.round((Number(c.startTicks) + Number(c.endTicks)) / 2 / frame) * frame), raw = path.join(tmpDir, stem);
        var st = await originalStill('lcStill(' + q(mid) + ',' + q(raw) + ')');
        var src = [raw + '.png', raw + '.jpg', raw].filter(function (f) { return fs.existsSync(f); })[0];
        var image = path.join(dir, stem + '_REF.jpg'), thumb = path.join(thumbDir, stem + '.jpg');
        var okImg = src ? await sips(src, image, 1920, 82) : false, okThumb = src ? await sips(src, thumb, 320, 70) : false;
        if (src) { try { fs.unlinkSync(src); } catch (e1) {} }
        if (!/^OK/.test(st) || !okImg) { failed++; continue; }
        var g = all[c.name] || {}, cam = (stem.match(/^([A-Za-z]+\d*)/) || ['', ''])[1].toUpperCase();
        learn.addReference(meta, { clip: c.name, camera: cam, sequence: d.sequence, lumetri: g.lumetri || null, skin: g.skin || null, green: g.green || null,
          cut: g.cut || null, image: image, thumb: okThumb ? thumb : '', date: new Date().toISOString() });
        n++;
      }
      setStatus('rstatus', n + ' grade reference' + (n === 1 ? '' : 's') + ' saved (values + image in Final Output / Stills)' + (failed ? ' · ' + failed + ' failed' : '') + '.', failed ? 'warn' : 'ok');
    } catch (e) { setStatus('rstatus', 'Could not save the reference: ' + e.message, 'bad'); }
    state.busy = false; $('rref').disabled = false; renderLearnInfo();
  });
  $('ropen').addEventListener('click', function () { var dir = stillsDir(); if (dir) cp.execFile('/usr/bin/open', [fs.existsSync(dir) ? dir : path.dirname(dir)]); });

  // ---------------- Final check & save learning ----------------
  // Baseline = the state right after the build (or the last saved review). First click: compare and show the changes.
  // Second click: keep them as one batch in the learning store (rolling, last N batches) and move the baseline forward.
  var LUM_NAMES = { temperature: 'Temperature', tint: 'Tint', saturation: 'Saturation', exposure: 'Exposure', contrast: 'Contrast', highlights: 'Highlights', shadows: 'Shadows', whites: 'Whites', blacks: 'Blacks' };
  var rv = { changes: null, current: null, at: 0 };
  function baselineFile() { return state.info && state.info.open ? path.join(path.dirname(state.info.projectPath), 'luma_baseline.json') : ''; }
  function reviewLogFile() { return state.info && state.info.open ? path.join(path.dirname(state.info.projectPath), 'luma_review_log.json') : ''; }
  async function snapshot() {
    await evalJsx('lcSave()');
    var lum = await jsx('lcAllGrades()');
    if (lum.error) throw new Error(lum.error);
    var cuts = await jsx('lcAllCuts()'); if (cuts.error) cuts = {};
    var cm = {}; try { cm = CM.readAll(CM.load(state.info.projectPath)); } catch (e) {}
    var clips = {};
    Object.keys(lum).forEach(function (n) { clips[n] = { lumetri: lum[n], skin: cm[n] ? cm[n].skin : { hue: 0, sat: 0, lum: 0 }, green: cm[n] ? cm[n].green : { hue: 0, sat: 0, lum: 0 }, cut: cuts[n] || null }; });
    return clips;
  }
  async function writeBaseline(by) {
    var info = await jsx('lcInfo()'); if (!info.open) return;
    state.info = info;
    var clips = await snapshot();
    var tmp = baselineFile() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), by: by, clips: clips }, null, 1)); fs.renameSync(tmp, baselineFile());
  }
  function diff(base, cur) {
    var out = [];
    Object.keys(cur).forEach(function (n) {
      var b = base[n], c = cur[n], items = [];
      if (!b) return;
      Object.keys(LUM_NAMES).forEach(function (k) {
        var x = b.lumetri ? b.lumetri[k] : null, y = c.lumetri[k];
        if (x !== null && x !== undefined && y !== null && y !== undefined && Math.abs(y - x) >= 0.05) items.push({ area: 'Best grade', field: LUM_NAMES[k], from: x, to: y });
      });
      ['skin', 'green'].forEach(function (part) {
        ['hue', 'sat', 'lum'].forEach(function (k) {
          var x = (b[part] || {})[k] || 0, y = (c[part] || {})[k] || 0;
          if (Math.abs(y - x) >= 0.05) items.push({ area: part === 'skin' ? 'Skin' : 'Green screen', field: k.charAt(0).toUpperCase() + k.slice(1) + ' Shift', from: x, to: y });
        });
      });
      if (b.cut && c.cut) {
        if (Math.abs(c.cut['in'] - b.cut['in']) >= 0.03) items.push({ area: 'Trim', field: 'IN', from: b.cut['in'], to: c.cut['in'], unit: 's' });
        if (Math.abs(c.cut.out - b.cut.out) >= 0.03) items.push({ area: 'Trim', field: 'OUT', from: b.cut.out, to: c.cut.out, unit: 's' });
      }
      var cam = n.replace(/\.[^.]+$/, '').match(/^([A-Za-z]+\d*)/);
      if (items.length) out.push({ clip: n, camera: cam ? cam[1].toUpperCase() : '', items: items });
    });
    return out;
  }
  function sign(v) { v = Math.round(v * 100) / 100; return (v > 0 ? '+' : '') + v; }
  function kb(n) { return n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function renderLearnInfo() {
    var s = learn.load(), last = learn.lastReview(), used = learn.usage();
    var b = state.info && state.info.open ? readJson(baselineFile()) : null;
    $('rbase').textContent = b ? 'since ' + (b.by === 'review' ? 'last review' : 'build') + ' · ' + new Date(b.updatedAt).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'no baseline yet';
    $('rlearn').textContent = s.batches.length + ' of ' + s.retention + ' batches kept · ' + kb(used) + ' of ' + kb(s.maxBytes) + ' · ' + learn.activeRules().length + ' active rules' +
      (last ? ' · last review ' + last.client + ', ' + new Date(last.date).toLocaleDateString([], { day: 'numeric', month: 'short' }) : '');
    // About
    $('aretention').value = String(s.retention);
    $('ausage').textContent = kb(used) + ' of ' + kb(s.maxBytes) + ' · ' + s.batches.length + ' batch' + (s.batches.length === 1 ? '' : 'es') + ' · ' + learn.activeRules().length + ' active rules';
    $('apath').textContent = learn.dir;
  }
  function finalLabel() {
    var armed = rv.changes && rv.changes.length && Date.now() - rv.at < 10 * 60 * 1000;
    $('rfinal').textContent = armed ? 'Save learning · ' + rv.changes.reduce(function (a, c) { return a + c.items.length; }, 0) + ' changes on ' + plural(rv.changes.length) : 'Final check & save learning';
    $('rfinal').className = 'primary' + (armed ? ' confirm' : '');
    return armed;
  }
  function clearFinal() { rv.changes = null; $('rchanges').hidden = true; $('rnote').hidden = true; finalLabel(); }
  $('rfinal').addEventListener('click', async function () {
    if (state.busy) return;
    var info = await jsx('lcInfo()'); if (!info.open) { setStatus('rstatus', 'Open the client project first.', 'warn'); return; }
    state.info = info;
    if (finalLabel()) return saveLearning();
    var base = readJson(baselineFile());
    if (!base) {
      try { await writeBaseline('review'); } catch (e) { setStatus('rstatus', 'Could not read the project: ' + e.message, 'bad'); return; }
      setStatus('rstatus', 'This project had no baseline (built before tracking). Tracking starts now: make your changes, then run Final check again.', 'warn');
      renderLearnInfo(); return;
    }
    state.busy = true; $('rfinal').disabled = true; setStatus('rstatus', 'Comparing with the ' + (base.by === 'review' ? 'last review' : 'build') + '…');
    try { rv.current = await snapshot(); } catch (e) { state.busy = false; $('rfinal').disabled = false; setStatus('rstatus', 'Could not read the grade: ' + e.message, 'bad'); return; }
    state.busy = false; $('rfinal').disabled = false;
    rv.changes = diff(base.clips, rv.current); rv.at = Date.now();
    var box = $('rchanges'); box.innerHTML = '';
    if (!rv.changes.length) { clearFinal(); setStatus('rstatus', 'No changes since the ' + (base.by === 'review' ? 'last review' : 'build') + ': nothing new to learn.', 'ok'); return; }
    rv.changes.forEach(function (c) {
      var row = document.createElement('div'); row.className = 'c';
      row.innerHTML = '<span class="n"></span><span class="muted"></span><span class="d"></span>';
      row.children[0].textContent = c.clip; row.children[1].textContent = c.items.length + (c.items.length === 1 ? ' change' : ' changes');
      row.children[2].innerHTML = c.items.map(function (it) { var u = it.unit || ''; return it.area + ' ' + it.field + ' <b>' + sign(it.to - it.from) + u + '</b> (' + sign(it.from) + u + ' → ' + sign(it.to) + u + ')'; }).join(' · ');
      box.appendChild(row);
    });
    box.hidden = false; $('rnote').hidden = false; finalLabel();
    setStatus('rstatus', 'Check the list, add a note if useful, then press Save learning.');
  });
  async function saveLearning() {
    var meta = batchMeta(), note = $('rnote').value.trim(), changes = rv.changes;
    try {
      var r = learn.addReview(meta, changes, note, os.userInfo().username);
      var logf = readJson(reviewLogFile()) || []; logf.push({ date: new Date().toISOString(), note: note, changes: changes });
      fs.writeFileSync(reviewLogFile(), JSON.stringify(logf.slice(-20), null, 1));
      var tmp = baselineFile() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), by: 'review', clips: rv.current }, null, 1)); fs.renameSync(tmp, baselineFile());
      $('rnote').value = ''; clearFinal();
      setStatus('rstatus', 'Learning saved for ' + meta.client + ': ' + plural(changes.length) + '. Keeping the last ' + learn.load().retention + ' batches' + (r.dropped ? ' (' + r.dropped + ' older removed)' : '') + ' · ' + r.active + ' active rules.', 'ok');
    } catch (e) { setStatus('rstatus', 'Could not save the learning: ' + e.message, 'bad'); }
    renderLearnInfo();
  }

  // ---------------- About: learning storage ----------------
  $('aretention').addEventListener('change', function () {
    var n = parseInt($('aretention').value, 10), dropped = 0;
    try { dropped = learn.setRetention(n); } catch (e) {}
    $('astatus').textContent = 'Keeping the last ' + n + ' batch' + (n === 1 ? '' : 'es') + (dropped ? '; ' + dropped + ' older removed.' : '.');
    renderLearnInfo();
  });
  var resetArmed = 0;
  $('areset').addEventListener('click', function () {
    if (!(resetArmed && Date.now() - resetArmed < 4000)) { resetArmed = Date.now(); $('areset').textContent = 'Click again to erase all learning'; $('areset').className = 'danger'; setTimeout(function () { $('areset').textContent = 'Reset learning…'; $('areset').className = ''; resetArmed = 0; }, 4000); return; }
    resetArmed = 0; $('areset').textContent = 'Reset learning…'; $('areset').className = '';
    try { var bk = learn.reset(); $('astatus').textContent = 'Learning erased. A backup was kept: ' + path.basename(bk); } catch (e) { $('astatus').textContent = 'Reset failed: ' + e.message; }
    renderLearnInfo();
  });
  $('aopen').addEventListener('click', function () { fs.mkdirSync(learn.dir, { recursive: true }); cp.execFile('/usr/bin/open', [learn.dir]); });

  // ---------------- project panel: S-log columns by default ----------------
  // Set once per project per session when a client project is open (the build sets them too). No button, no save.
  var colsDone = {};
  async function autoColumns(info) {
    if (!info || !info.open || colsDone[info.projectPath]) return;
    var client = state.client && String(info.projectPath).toLowerCase().indexOf(state.client.dir.toLowerCase() + '/') === 0;
    if (!client && !info.hasSequencesBin) return;
    colsDone[info.projectPath] = true;
    var xml; try { xml = fs.readFileSync(path.join(EXT_DIR, 'columns', 's-log.xml'), 'utf8'); } catch (e) { return; }
    var r = await evalJsx('lcColumns(' + q(xml) + ')');
    if (r !== 'OK') delete colsDone[info.projectPath];      // try again on the next refresh
  }

  // ---------------- self-update (GitHub) ----------------
  function localVersion() { try { return JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'version.json'), 'utf8')).version; } catch (e) { return '0.0.0'; } }
  function newer(a, b) { var x = String(a).split('.'), y = String(b).split('.'); for (var i = 0; i < 3; i++) { var d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0); if (d) return d > 0; } return false; }
  function download(url, cb, hops) {
    https.get(url, { headers: { 'User-Agent': 'uai-luma-cut', 'Cache-Control': 'no-cache' } }, function (res) {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && (hops || 0) < 5) { res.resume(); return download(res.headers.location, cb, (hops || 0) + 1); }
      if (res.statusCode !== 200) { res.resume(); return cb(new Error('HTTP ' + res.statusCode)); }
      var chunks = []; res.on('data', function (d) { chunks.push(d); }); res.on('end', function () { cb(null, Buffer.concat(chunks)); });
    }).on('error', cb);
  }
  function checkUpdate() {
    $('ver').textContent = 'v' + localVersion();
    download(VERSION_URL + '?t=' + Date.now(), function (err, buf) {
      if (err) return;
      var remote; try { remote = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
      if (!remote.version || !newer(remote.version, localVersion())) return;
      $('updatetext').textContent = 'Version ' + remote.version + ' is available' + (remote.notes ? ' — ' + remote.notes : '');
      $('update').hidden = false;
    });
  }
  $('updatebtn').addEventListener('click', function () {
    if (state.busy) return;
    var btn = $('updatebtn'); btn.disabled = true; btn.textContent = 'Updating…';
    var fail = function (msg) { btn.disabled = false; btn.textContent = 'Try again'; $('updatetext').textContent = 'Update failed: ' + msg; };
    download(ZIP_URL, function (err, buf) {
      if (err) return fail(err.message);
      try {
        var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uai-luma-cut-'));
        var zip = path.join(tmp, 'update.zip'); fs.writeFileSync(zip, buf);
        cp.execFileSync('/usr/bin/unzip', ['-q', '-o', zip, '-d', tmp]);
        var root = fs.readdirSync(tmp).filter(function (n) { return fs.existsSync(path.join(tmp, n, 'luma-cut', 'CSXS', 'manifest.xml')); })[0];
        if (!root) throw new Error('package is incomplete');
        var src = path.join(tmp, root, 'luma-cut');
        if (fs.readFileSync(path.join(src, 'CSXS', 'manifest.xml'), 'utf8').indexOf('com.uai.lumacut') < 0) throw new Error('wrong package');
        cp.execFileSync('/bin/cp', ['-R', src + '/.', EXT_DIR]);
        var eng = path.join(tmp, root, 'engine');
        if (fs.existsSync(eng)) { fs.mkdirSync(ENGINE_DIR, { recursive: true }); cp.execFileSync('/bin/cp', ['-R', eng + '/.', ENGINE_DIR]); }
        $('update').className = 'update done'; btn.style.display = 'none';
        $('updatetext').textContent = 'Updated to v' + localVersion() + '. Restart Premiere to use it.';
      } catch (e) { fail(e.message); }
    });
  });

  // ---------------- start ----------------
  checkUpdate();
  renderClient();
  resumePendingApply();
  var lastFocus = 0;     // one re-read per return to the panel; never while building, applying or saving images
  window.addEventListener('focus', function () {
    var t = Date.now();
    if (state.busy || grade.busy || t - lastFocus < 1500) return;
    lastFocus = t; refresh(); refreshTab();
  });
  refresh();
  var AFTER_HISTORY = function () { refreshTab(); };

  // ---------------- Undo / Redo (Premiere's own history) ----------------
  // Cmd+Z inside a focused panel goes to the panel, not to Premiere, so the panel forwards it (buttons + keys).
  var histTimer = 0;
  async function history(dir) {
    var r = await evalJsx('uaiHistory(' + JSON.stringify(dir) + ')'), el = $('hmsg');
    var ok = /^OK:/.test(r), moved = ok ? r.slice(3) : '0';
    el.textContent = !ok ? 'Undo not available' : moved === '0' ? 'Nothing to ' + dir : (dir === 'undo' ? 'Undone' : 'Redone');
    el.className = 'hmsg' + (ok && moved !== '0' ? ' on' : '');
    clearTimeout(histTimer); histTimer = setTimeout(function () { el.textContent = ''; el.className = 'hmsg'; }, 2200);
    if (ok && moved !== '0' && typeof AFTER_HISTORY === 'function') AFTER_HISTORY();
  }
  $('hundo').addEventListener('click', function () { history('undo'); });
  $('hredo').addEventListener('click', function () { history('redo'); });
  document.addEventListener('keydown', function (ev) {
    if (!(ev.metaKey || ev.ctrlKey) || String(ev.key).toLowerCase() !== 'z') return;
    var t = ev.target && ev.target.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;     // text fields keep their own undo
    ev.preventDefault();
    history(ev.shiftKey ? 'redo' : 'undo');
  });

  // ---------------- About: New updates (changelog.json shipped with the panel) ----------------
  (function renderUpdates() {
    var box = $('updates'); if (!box) return;
    var log; try { log = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'changelog.json'), 'utf8')); } catch (e) { box.textContent = 'No update history in this install.'; return; }
    box.innerHTML = '';
    (log.entries || []).forEach(function (e, i) {
      var d = new Date(e.date), card = document.createElement('div');
      card.className = 'upd' + (i === 0 ? ' latest' : '');
      card.innerHTML = '<div class="uh"><b></b><span></span></div>';
      card.querySelector('b').textContent = 'v' + e.version + (i === 0 ? ' · installed' : '');
      card.querySelector('span').textContent = isNaN(d) ? e.date : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      (e.changes || []).forEach(function (c) {
        var row = document.createElement('div'); row.className = 'uc';
        row.innerHTML = '<span class="w"></span><span class="b"></span><span class="a">→</span><span class="n"></span>';
        row.children[0].textContent = c.what; row.children[1].textContent = c.before; row.children[3].textContent = c.now;
        card.appendChild(row);
      });
      box.appendChild(card);
    });
  })();
})();
