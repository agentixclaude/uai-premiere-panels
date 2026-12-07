/* UAI Smart Export — panel logic (1.12.0)
   Export:  Colour grading export = one Media Encoder job per enabled V1 clip, 4K, AC rule (under the cap) or Client rule
            (8K→4K 4.5–4.8 GB ≤200 Mbps, 4K ≤90 Mbps under 2 GB), file named after the clip, 1-frame clean edge.
            Every preset is H.264 VBR 1-pass = Media Encoder hardware encoding (CBR / 2-pass fall back to software).
            Normal export = whole sequence, clips by cuts (cuts.js) or markers named "Clip …"; match source, medium VBR.
   Type:    Export type picked from the folder/names (detectType): AC#N = Agency Client, AI#/AS# = Normal + 1.2x, #NNN client
            folder on a Studio drive = Clone Client, else Normal; can be overridden per project (warns on mismatch).
   Outputs: Master; Normal also a 1.2x copy (Auto for AI#/AS# series, or Normal only), made from the master after it passes QC.
   QC:      each queued file is watched; when Media Encoder has finished it, qc.js checks frames, loudness, duration,
            codec/size. Results stay with the project.
   Deliver: passed files copied into a Google Drive for desktop folder and/or uploaded to Frame.io (frameio.js: same name =
            new version on top, share links copied), QC report, Asana/Slack prompt for Claude.
   Guard:   warns when the saved project's Viewer Gamma is not 1.96 and can set it (save, close, rewrite, reopen);
            with Auto 1.96 on, a project that opens unedited with another gamma is set to 1.96 straight away. */
(function () {
  var nodeReq = (typeof cep_node !== 'undefined' && cep_node.require) ? cep_node.require : (typeof require !== 'undefined' ? require : null);
  var fs = nodeReq('fs'), path = nodeReq('path'), os = nodeReq('os'), cp = nodeReq('child_process'), zlib = nodeReq('zlib');
  var EXT_DIR = decodeURI(window.location.pathname).replace(/\/index\.html$/, '');
  var TEMPLATE = path.join(EXT_DIR, 'preset', 'base.epr');
  var APP_DIR = path.join(os.homedir(), 'Library', 'Application Support', 'UAI Smart Export');
  var PRESET_DIR = path.join(APP_DIR, 'presets');
  var REPO = 'agentixclaude/uai-premiere-panels';
  var VERSION_URL = 'https://raw.githubusercontent.com/' + REPO + '/main/panel/version.json';
  var ZIP_URL = 'https://codeload.github.com/' + REPO + '/zip/refs/heads/main';
  var https = nodeReq('https');
  var AUDIO_MBPS = 0.32, SAFETY = 0.95, BPP = 0.16;
  var N = window.UAINaming, Q = window.UAIQC, C = window.UAICuts, F = window.UAIFrameio;
  window.addEventListener('error', function (e) {     // show script errors in the panel instead of failing silently
    var el = document.getElementById('status'); if (el) { el.textContent = 'Panel error: ' + e.message + ' (' + String(e.filename || '').split('/').pop() + ':' + e.lineno + ')'; el.className = 'status tone-bad'; }
  });

  var $ = function (id) { return document.getElementById(id); };
  var each = function (list, fn) { Array.prototype.forEach.call(list, fn); };
  var q = function (s) { return JSON.stringify(String(s)); };
  function evalJsx(script) { return new Promise(function (resolve) { window.__adobe_cep__.evalScript(script, function (r) { resolve(r); }); }); }
  function store(k, v) { try { if (v === undefined) return window.localStorage.getItem(k); if (v === null) window.localStorage.removeItem(k); else window.localStorage.setItem(k, v); } catch (e) {} return null; }

  // ---------- settings ----------
  var DEF = { capGb: 1.9, capMbps: 200, rule: 'auto', replace: false, autostart: false,
    tplGrade: '{Raw}', tplNormal: '{Raw}', neverGrade: false, neverNormal: true,
    autoqc: true, chkFrames: true, chkLoud: true, lufs: -14, chkDur: true, chkCodec: true, notify: true,
    pack720: true, packMB: 16, packSheet: true, packCover: true, guard: true, autoGamma: true, social: false, review: false,
    upMaster: true, upSocial: true, upReview: true, upReport: true, asanaOn: false, asanaProj: 'Creative Requests', slackOn: false, slackCh: '', driveAcct: '',
    speedMode: 'auto', speedFactor: 1.2, upSpeed: true, driveOn: true, fioOn: false };
  var cfg = {};
  (function loadCfg() {
    var saved = {}; try { saved = JSON.parse(store('cfg110') || '{}') || {}; } catch (e) {}
    Object.keys(DEF).forEach(function (k) { cfg[k] = k in saved ? saved[k] : DEF[k]; });
    if (!store('cfg110')) {      // carry the 1.9 options over once
      var o = function (k) { return store('opt:' + k); };
      if (o('capgb') !== null) cfg.capGb = parseFloat(o('capgb')) || 2;
      if (o('capmbps') !== null) cfg.capMbps = parseFloat(o('capmbps')) || 200;
      if (o('replace') !== null) cfg.replace = o('replace') === '1';
      if (o('autostart') !== null) cfg.autostart = o('autostart') === '1';
    }
  })();
  function saveCfg() { store('cfg110', JSON.stringify(cfg)); }
  // 1.11.0: AC cap moved from 2 GB to 1.9 GB (once; a custom cap under 2 GB is kept)
  if (!store('cap19')) { if (!(cfg.capGb < 2)) cfg.capGb = 1.9; store('cap19', '1'); saveCfg(); }

  // 1.12: every export is named after its raw (source media) file, once for existing settings
  if (!store('raw112')) { cfg.tplGrade = '{Raw}'; cfg.tplNormal = '{Raw}'; store('raw112', '1'); }
  // 1.12: Social copy and Review pack chips are gone (Frames on QC still makes a contact sheet); 1.2x is Auto or Off
  cfg.social = false; cfg.review = false; if (cfg.speedMode !== 'normal') cfg.speedMode = 'auto';
  if (!cfg.existsNormal) cfg.existsNormal = cfg.neverNormal === false ? (cfg.replace ? 'replace' : 'skip') : 'version';
  if (!cfg.existsGrade) cfg.existsGrade = cfg.neverGrade ? 'version' : cfg.replace ? 'replace' : 'skip';
  saveCfg();
  var state = { info: null, ninfo: null, mode: 'normal', etype: 'normal', pick: 'auto', detected: { type: 'normal', why: '' },
    scope: 'all', nscope: ({ cuts: 1, marks: 1 })[store('opt:nscope')] ? store('opt:nscope') : 'seq',
    outDir: '', plan: [], busy: false, off: {}, qcItems: [], qcBusy: false, tab: 'export', gammaHidden: {} };

  // ---------- folders ----------
  function findFinalOutput(projectPath) {
    var projDir = path.dirname(projectPath), bases = [path.dirname(projDir), path.dirname(path.dirname(projDir))];
    for (var i = 0; i < bases.length; i++) {
      try {
        var hit = fs.readdirSync(bases[i]).filter(function (n) { return /^final[ _-]?outputs?$/i.test(n); })[0];
        if (hit && fs.statSync(path.join(bases[i], hit)).isDirectory()) return path.join(bases[i], hit);
      } catch (e) {}
    }
    return path.join(path.dirname(projDir), 'Final Output');
  }
  function defaultOutDir(p) {
    var fo = findFinalOutput(p);
    if (state.mode === 'normal' && !fs.existsSync(fo)) return path.join(path.dirname(p), 'Exports');
    return fo;
  }
  function loadOutDir() { var p = state.info.projectPath; state.outDir = store('out:' + p) || defaultOutDir(p); }
  function showOutDir() {
    var el = $('outdir');
    el.textContent = state.outDir ? '‎' + state.outDir + '‎' : 'Open a saved project';
    el.title = state.outDir;
    el.className = 'path' + (state.outDir && fs.existsSync(state.outDir) ? '' : ' missing');
    $('resetdir').hidden = !(state.info && store('out:' + state.info.projectPath));
  }
  function dirFiles(d) { try { return fs.readdirSync(d).filter(function (n) { return /\.mp4$/i.test(n); }); } catch (e) { return []; } }
  function openPath(p, reveal) {
    if (!p) return;
    var target = fs.existsSync(p) ? p : path.dirname(p);
    cp.execFile('/usr/bin/open', reveal && fs.existsSync(p) ? ['-R', p] : [target]);
  }

  // ---------- rules ----------
  // ---------- export type (auto from folder / names) ----------
  // order matters: AC#N wins (AC clients also sit in "Clone Client Group" folders), then AI#/AS# series (Normal + 1.2x),
  // then a #NNN client folder on a Studio drive (AI #660 also has #660), else Normal
  var AC_RE = /(^|[^A-Za-z0-9])AC\s*#?\s*\d+/i;
  function detectType(info) {
    var p = String(info && info.projectPath || ''), segs = p.split('/'), names = [];
    ((info && info.sequences) || []).forEach(function (s) { names.push(s.name); (s.clips || []).forEach(function (c) { names.push(c.name); }); });
    var acSeg = segs.filter(function (x) { return AC_RE.test(x); })[0];
    if (acSeg) return { type: 'agency', why: '“' + acSeg.trim() + '” in the path' };
    var acName = names.filter(function (x) { return AC_RE.test(x); })[0];
    if (acName) return { type: 'agency', why: '“' + acName + '” in the project' };
    var sSeg = segs.filter(isSpeedSeries)[0] || names.filter(isSpeedSeries)[0];
    if (sSeg) return { type: 'normal', series: true, why: '“' + String(sSeg).trim() + '” = AI/AS series' };
    var studio = /^\/Volumes\/[^/]*studio/i.test(p);
    var cSeg = segs.filter(function (x) { return /^\s*#\s*\d{1,4}(\D|$)/.test(x) || /^\d{2,4}_[A-Za-z]/.test(x); })[0];
    if (studio && cSeg) return { type: 'clone', why: '“' + cSeg.trim() + '” on ' + segs[2] };
    return { type: 'normal', why: 'no client or series tag' };
  }
  var TYPE_LABEL = { normal: 'Normal', clone: 'Clone Client', agency: 'Agency Client' };
  function applyType() {
    state.etype = state.pick === 'auto' ? state.detected.type : state.pick;
    state.mode = state.etype === 'normal' ? 'normal' : 'grade';
  }
  function isAcPath(p) { return String(p).split('/').some(function (seg) { return /^AC\s*#?\s*\d+([^0-9]|$)/i.test(seg) || /(^|[^A-Za-z])AC\s*#\s*\d+/i.test(seg); }); }
  function gradeRule() { return state.etype === 'agency' ? 'ac' : 'client'; }
  function frameFor(w, h) {
    var longSide = Math.max(w, h);
    if (longSide <= 3840) return { w: w, h: h };
    var k = 3840 / longSide, r = function (v) { return Math.round(v * k / 2) * 2; };
    return { w: r(w), h: r(h) };
  }
  // colour-grading bitrate + size band for one clip (srcW/srcH = the sequence frame = the source size class)
  function gradeRate(srcW, srcH, dur) {
    if (gradeRule() === 'ac') return { mbps: Math.max(1, Math.min(cfg.capMbps, Math.floor(cfg.capGb * SAFETY * 8000 / dur - AUDIO_MBPS))), band: { maxGb: cfg.capGb }, rule: 'AC' };
    if (Math.max(srcW, srcH) > 3840) return { mbps: Math.max(1, Math.min(200, Math.floor(4.65 * 8000 / dur - AUDIO_MBPS))), band: { minGb: 4.5, maxGb: 4.8 }, rule: '8K→4K' };
    return { mbps: Math.max(1, Math.min(90, Math.floor(2 * SAFETY * 8000 / dur - AUDIO_MBPS))), band: { maxGb: 2 }, rule: '4K' };
  }

  // ---------- speed (1.2x) ----------
  // AI#083 / AS#12 / AI083 style series in the sequence name or the project path
  function isSpeedSeries(s) { return /(^|[^A-Za-z0-9])A[IS]\s*#\s*\d+/i.test(String(s)) || /(^|[^A-Za-z0-9])A[IS]\d{2,4}(?!\d)/i.test(String(s)); }
  function speedOf(seqName) {
    if (state.mode !== 'normal') return 'normal';
    if (cfg.speedMode !== 'auto') return cfg.speedMode;
    return isSpeedSeries(seqName) || (state.info && isSpeedSeries(state.info.projectPath)) ? 'both' : 'normal';
  }
  function wantsFast(x) { return !!x && x.normal !== false && (x.speed === 'fast' || x.speed === 'both'); }
  function fastLabel() { return (Math.round((Number(cfg.speedFactor) || 1.2) * 100) / 100) + 'x'; }

  // ---------- plan ----------
  function tpl() { return state.mode === 'normal' ? cfg.tplNormal : cfg.tplGrade; }
  function existsMode() { return state.mode === 'normal' ? cfg.existsNormal : cfg.existsGrade; }
  function never() { return existsMode() === 'version'; }
  function replaceOn() { return existsMode() === 'replace'; }
  function projName() { return state.info ? state.info.projectName.replace(/\.prproj$/i, '') : ''; }
  function buildPlan() {
    if (!state.info) return [];
    var plan = [], taken = {}, files = dirFiles(state.outDir), proj = projName();
    var nameFor = function (seqName, clip, w, h, raw) {
      return N.pick(tpl(), { project: proj, sequence: seqName, clip: clip, raw: raw, ratio: N.ratio(w, h) }, files, taken, { never: never() });
    };
    // raw file of a Normal range = the video item covering most of it (lower track wins a tie)
    var rawIn = function (s, a, b) {
      var best = null, bo = 0;
      (s.items || []).forEach(function (it) {
        if (!it.f || !/^V/.test(it.t)) return;
        var o = Math.min(b, Number(it.e)) - Math.max(a, Number(it.s)), tn = parseInt(String(it.t).slice(1), 10) || 99;
        if (o > bo || (o === bo && o > 0 && best && tn < best.tn)) { bo = o; best = { f: it.f, tn: tn }; }
      });
      return best ? best.f : '';
    };
    var finish = function (p, nm) {
      p.stem = nm.stem; p.out = path.join(state.outDir, nm.stem + '.mp4');
      p.exists = fs.existsSync(p.out); p.prev = nm.prev ? path.join(state.outDir, nm.prev + '.mp4') : '';
      p.version = nm.version; plan.push(p);
    };
    if (state.mode === 'grade') {
      state.info.sequences.forEach(function (s) {
        if (state.scope === 'active' && s.id !== state.info.activeId) return;
        var f = frameFor(s.w, s.h), fps = C.TICKS / Number(s.timebase);
        s.clips.forEach(function (c) {
          if (!c.enabled || (state.scope === 'selected' && !c.selected)) return;
          var dur = c.end - c.start; if (dur <= 0) return;
          var r = gradeRate(s.w, s.h, dur), edge = dur > 10 / fps ? 1 / fps : 0;
          finish({ key: s.id + '|' + c.start, on: true, seqId: s.id, seqName: s.name, start: c.start, end: c.end, dur: dur,
            expectDur: dur - 2 * edge, seqStart: c.start + edge, fps: fps, srcIn: c.inPoint, srcOut: c.outPoint, mbps: r.mbps, band: r.band, rule: r.rule,
            w: f.w, h: f.h, gb: (r.mbps + AUDIO_MBPS) * dur / 8000, markers: s.markers || [], speed: 'normal', sub: r.rule + ' · ' + r.mbps + ' Mbps' },
            nameFor(s.name, c.name, f.w, f.h, c.raw));
        });
      });
      return plan;
    }
    if (!state.ninfo) return plan;
    var nestedNames = {};
    state.ninfo.sequences.forEach(function (s) { (s.nested || []).forEach(function (n) { nestedNames[n] = true; }); });
    state.ninfo.sequences.forEach(function (s) {
      if (!s.items || !s.items.length) return;
      var tb = Number(s.timebase), fps = C.TICKS / tb, f = frameFor(s.w, s.h);
      var mbps = Math.max(6, Math.min(60, Math.round(f.w * f.h * fps * BPP / 1e6))), nested = !!nestedNames[s.name];
      var add = function (clipName, inF, outF, dur, key, sub) {
        var rawF = inF < 0 ? rawIn(s, 0, dur * C.TICKS) : rawIn(s, inF * tb, outF * tb);
        finish({ normal: true, key: key, on: !(key in state.off ? state.off[key] : nested), nested: nested, sub: sub,
          seqId: s.id, seqName: s.name, inF: inF, outF: outF, dur: dur, expectDur: dur, seqStart: inF < 0 ? 0 : inF / fps,
          fpsTicks: tb, fps: fps, mbps: mbps, maxMbps: Math.round(mbps * 1.3), w: f.w, h: f.h, gb: (mbps + AUDIO_MBPS) * dur / 8000,
          band: null, markers: s.markers || [], speed: speedOf(s.name), raw: rawF }, nameFor(s.name, clipName, f.w, f.h, rawF));
      };
      if (state.nscope === 'seq') {
        var endT = Number(s.end);
        if (!(endT > 0)) endT = Math.max.apply(null, s.items.map(function (it) { return Number(it.e); }));
        var dur = endT / C.TICKS; if (!(dur > 0)) return;
        add('', -1, -1, dur, s.id, 'whole timeline');
      } else if (state.nscope === 'cuts') {
        C.detect(s).forEach(function (c) {
          add('Clip' + (c.label < 10 ? '0' : '') + c.label, c.a, c.b, (c.b - c.a) / fps, s.id + ':' + c.a + '-' + c.b,
              'longest: ' + c.layer + ' (' + c.track + ') · ' + c.layers + ' layers');
        });
      } else {
        C.detectMarkers(s).forEach(function (m) {
          add(N.camel(m.name), m.a, m.b, (m.b - m.a) / fps, s.id + ':m' + m.a, 'marker “' + m.name + '”');
        });
      }
    });
    return plan;
  }
  function fmtDur(s) { var m = Math.floor(s / 60), r = Math.round(s - m * 60); if (r === 60) { m++; r = 0; } return m + ':' + (r < 10 ? '0' : '') + r; }
  function fmtFrames(fr, fps) { var s = fr / fps, h = Math.floor(s / 3600); return (h ? h + ':' + (Math.floor(s / 60) % 60 < 10 ? '0' : '') : '') + fmtDur(h ? s - h * 3600 : s); }
  function selected() { return state.plan.filter(function (p) { return p.on !== false; }); }
  function outputsPer() { return 1 + (selected().some(wantsFast) ? 1 : 0); }

  // ---------- render: Export ----------
  function chipFor(p) {
    if (p.exists) return { t: replaceOn() ? 'replace' : 'exists', c: 'warn' };
    if (p.version > 1) return { t: 'v' + (p.version < 10 ? '0' : '') + p.version, c: 'accent' };
    return { t: p.on === false ? 'off' : 'ready', c: '' };
  }
  function render() {
    state.plan = buildPlan();
    syncMode();
    var list = $('list'), lastSeq = null, total = 0, maxGb = 0, normal = state.mode === 'normal';
    list.innerHTML = '';
    state.plan.forEach(function (p, i) {
      if (p.seqId !== lastSeq) {
        var head = document.createElement('div'); head.className = 'head' + (normal ? ' sel' : '');
        if (normal) {
          head.innerHTML = '<label><input type="checkbox"><span></span></label><span class="muted"></span>';
          head.querySelector('label span').textContent = p.seqName + (p.nested ? ' · nested' : '');
          var kids = state.plan.filter(function (x) { return x.seqId === p.seqId; }), hb = head.querySelector('input');
          hb.checked = kids.every(function (x) { return x.on; }); hb.indeterminate = !hb.checked && kids.some(function (x) { return x.on; });
          hb.disabled = state.busy;
          hb.addEventListener('change', function () { if (state.busy) return; kids.forEach(function (x) { state.off[x.key] = !hb.checked; }); render(); });
          head.children[1].textContent = p.w + '×' + p.h + ' · ' + (Math.round(p.fps * 100) / 100) + ' fps · ' + p.mbps + ' Mbps';
        } else {
          head.innerHTML = '<span></span><span class="muted"></span>';
          head.children[0].textContent = p.seqName; head.children[1].textContent = p.w + '×' + p.h + ' · ' + p.rule;
        }
        list.appendChild(head); lastSeq = p.seqId;
      }
      var row = document.createElement(normal ? 'label' : 'div'); row.id = 'clip' + i;
      row.className = 'clip' + (normal ? ' sel' + (p.on ? '' : ' off') : '');
      row.innerHTML = (normal ? '<input type="checkbox">' : '') + '<span class="n"></span><span class="t"></span><span class="chip"></span>';
      var k = normal ? 1 : 0;
      if (normal) {
        var cb = row.children[0]; cb.checked = p.on; cb.disabled = state.busy;
        cb.addEventListener('change', function () { if (state.busy) return; state.off[p.key] = !cb.checked; render(); });
      }
      row.children[k].textContent = p.stem;
      if (normal) row.children[k + 1].textContent = (p.inF < 0 ? fmtDur(p.dur) : fmtFrames(p.inF, p.fps) + ' → ' + fmtFrames(p.outF, p.fps)) + (p.speed === 'both' ? ' · +' + fastLabel() : p.speed === 'fast' ? ' · ' + fastLabel() + ' only' : '');
      else { var a = isFinite(p.srcIn) ? p.srcIn : p.start, b = isFinite(p.srcOut) ? p.srcOut : p.end; row.children[k + 1].textContent = fmtDur(a) + ' → ' + fmtDur(b); }
      row.title = p.stem + '.mp4 · ' + (p.sub || '') + ' · ' + fmtDur(p.dur) + ' · ' + p.mbps + ' Mbps · ≈' + p.gb.toFixed(2) + ' GB';
      var ch = chipFor(p), chip = row.children[k + 2]; chip.textContent = ch.t; chip.className = 'chip ' + ch.c;
      list.appendChild(row);
      if (p.on !== false) { total += p.dur; maxGb = Math.max(maxGb, p.gb); }
    });
    if (!state.plan.length) {
      var e = document.createElement('div'); e.className = 'empty';
      e.textContent = !state.info ? 'Open a saved project.' : normal
        ? (!state.ninfo ? 'Reading sequences…' : state.nscope === 'cuts' ? 'No clips found: the sequences are empty.' : state.nscope === 'marks' ? 'No sequence markers named “Clip …”. Add markers named Clip 1, Clip 2… (or one marker with a duration per clip).' : 'No sequence has anything on its tracks.')
        : state.scope === 'selected' ? 'Select clips in the timeline, then press Refresh.' : 'No enabled clips on V1.';
      list.appendChild(e);
    }
    var n = selected().length, unit = normal && state.nscope === 'seq' ? ['video', 'videos'] : ['clip', 'clips'];
    $('count').textContent = normal ? n + ' of ' + state.plan.length + ' ' + (state.plan.length === 1 ? unit[0] : unit[1]) : n + ' ' + (n === 1 ? unit[0] : unit[1]);
    $('summary').textContent = !n ? '' : normal ? fmtDur(total) + ' total' : 'largest ≈ ' + maxGb.toFixed(2) + ' GB';
    var per = outputsPer();
    $('go').textContent = (!normal && state.scope === 'all' ? 'Export all (' + n + ')' : 'Export ' + n) + (per > 1 ? ' × ' + per + ' outputs' : '');
    $('go').disabled = !n || state.busy;
    renderOutline();
  }
  function renderOutline() {
    var normal = state.mode === 'normal', first = selected()[0];
    var preview = first ? first.stem : N.pick(tpl(), { project: projName() || 'Project', sequence: 'Sequence', clip: normal ? 'Clip01' : 'CAM1-0001', raw: normal ? 'AI#083_raw.mov' : 'C0020.MP4', ratio: '9x16' }, [], {}, {}).stem;
    var rule = normal ? 'match source · medium' : (gradeRule() === 'ac' ? 'Agency · under ' + cfg.capGb + ' GB' : 'Clone · 8K→4K 4.5–4.8 GB · 4K <2 GB');
    var el = $('outlinetext'); el.innerHTML = '';
    el.appendChild(document.createTextNode('H.264 · ' + rule + (cfg.autoqc ? ' · Auto QC' : '') + ' · '));
    var b = document.createElement('b'); b.textContent = preview; el.appendChild(b);
    $('autostart2').checked = !!cfg.autostart;
    var tw = $('typewarn'), mism = state.info && state.pick !== 'auto' && state.pick !== state.detected.type;
    tw.hidden = !mism; if (mism) { tw.textContent = 'folder says ' + TYPE_LABEL[state.detected.type]; tw.title = 'Auto would pick ' + TYPE_LABEL[state.detected.type] + ' (' + state.detected.why + '). Set Export type to Auto to follow the folder.'; }
    var sp = $('speed'), anyFast = selected().some(wantsFast);
    sp.hidden = !normal; sp.value = cfg.speedMode; sp.className = 'spd' + (anyFast ? ' on' : '');
    sp.options[0].textContent = fastLabel() + ': Auto' + (normal && cfg.speedMode === 'auto' ? (anyFast ? ' ✓' : ' · not a series') : '');
    sp.title = 'Auto = Master + ' + fastLabel() + ' for AI#/AS# series, Master only for everything else. ' + fastLabel() + ' keeps the voice pitch; saved in a Speed folder next to the exports.';
  }
  var TONE = { queued: 'ok', ok: 'ok', skipped: 'warn', failed: 'bad', '': 'busy' };
  function setRow(i, cls, text) {
    var row = $('clip' + i); if (!row) return;
    var chip = row.querySelector('.chip');
    row.className = 'clip ' + (row.querySelector('input') ? 'sel ' : '') + cls; chip.textContent = text; chip.className = 'chip ' + (TONE[cls] || '');
    row.scrollIntoView({ block: 'nearest' });
  }
  function syncMode() {
    var normal = state.mode === 'normal';
    $('mode').value = state.pick; $('scope').value = state.scope; $('nscope').value = state.nscope;
    $('mode').options[0].textContent = 'Auto · ' + TYPE_LABEL[state.detected.type];
    $('mode').title = 'Auto: ' + TYPE_LABEL[state.detected.type] + (state.detected.why ? ' (' + state.detected.why + ')' : '') + '. AC#N = Agency Client · AI#/AS# = Normal + 1.2x · #NNN client folder on a Studio drive = Clone Client · else Normal';
    $('scope').hidden = normal; $('nscope').hidden = !normal;
    $('selall').hidden = !normal; $('selactive').hidden = !normal;
    showChip();
  }
  function showChip() {
    var chip = $('acchip'); if (!state.info) { chip.hidden = true; return; }
    chip.hidden = false;
    if (state.mode === 'normal') { chip.textContent = 'Normal' + (state.detected.series && state.etype === 'normal' ? ' · AI/AS' : ''); chip.className = 'chip'; chip.title = 'Normal export: match source, medium bitrate, no size cap'; return; }
    var r = gradeRule();
    chip.textContent = r === 'ac' ? 'Agency Client' : 'Clone Client'; chip.className = 'chip' + (r === 'ac' ? ' accent' : '');
    chip.title = r === 'ac' ? 'Agency rule: 4K, every file under ' + cfg.capGb + ' GB' : 'Clone Client rule: 8K→4K 4.5–4.8 GB (≤200 Mbps), 4K ≤90 Mbps under 2 GB';
  }

  // ---------- preset ----------
  function setParam(xml, ident, value) {
    var re = new RegExp('(<ParamValue>)[^<]*(</ParamValue>(?:(?!</ExporterParam>)[\\s\\S])*?<ParamIdentifier>' + ident + '</ParamIdentifier>)');
    if (!re.test(xml)) throw new Error('preset is missing ' + ident);
    return xml.replace(re, function (m, a, b) { return a + value + b; });
  }
  function uuid() {
    var h = nodeReq('crypto').randomBytes(16).toString('hex');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-4' + h.slice(13, 16) + '-a' + h.slice(17, 20) + '-' + h.slice(20, 32);
  }
  function makePreset(p) {
    fs.mkdirSync(PRESET_DIR, { recursive: true });
    var x = fs.readFileSync(TEMPLATE, 'utf8');
    x = setParam(x, 'ADBEVideoWidth', p.w);
    x = setParam(x, 'ADBEVideoHeight', p.h);
    if (p.h > 2304 || p.w > 4096) x = setParam(x, 'ADBEVideoMPEGProfileLevel', 62);
    x = setParam(x, 'ADBEVideoTargetBitrate', p.mbps + '.');
    x = setParam(x, 'ADBEVideoBitrateEncoding', 2);   // VBR 1-pass: the only mode Media Encoder hardware-encodes (1 = CBR → software)
    if (p.normal) {
      x = setParam(x, 'ADBEVideoMaxBitrate', p.maxMbps + '.');
      x = setParam(x, 'ADBEVideoFPS', p.fpsTicks);
    } else x = setParam(x, 'ADBEVideoMaxBitrate', Math.min(300, Math.round(p.mbps * 1.2)) + '.');
    x = x.replace(/<PresetName>[^<]*<\/PresetName>/, '<PresetName>UAI ' + (p.normal ? 'Normal Export ' : 'Smart Export ') + p.w + 'x' + p.h + ' ' + p.mbps + 'Mbps</PresetName>');
    x = x.replace(/<PresetID>[^<]*<\/PresetID>/, '<PresetID>' + uuid() + '</PresetID>');
    var file = path.join(PRESET_DIR, (p.normal ? 'N_' + Math.round(p.fps * 1000) + '_' : '') + p.w + 'x' + p.h + '_' + p.mbps + 'Mbps.epr');
    fs.writeFileSync(file, x, 'utf8');
    return file;
  }

  // ---------- run ----------
  function status(id, t, tone) { var el = $(id); el.textContent = t; el.className = 'status' + (tone ? ' tone-' + tone : ''); }
  async function refresh() {
    if (state.busy) return;
    var raw = await evalJsx('ugInfo()'), info = null;
    try { info = JSON.parse(raw); } catch (e) { info = { error: 'Premiere did not answer. Reopen the panel.' }; }
    if (info.error) { state.info = null; $('project').textContent = info.error; state.outDir = ''; showOutDir(); showChip(); render(); renderQC(); checkGamma(); return; }
    var changed = !state.info || state.info.projectPath !== info.projectPath;
    state.info = info;
    state.detected = detectType(info);
    if (changed) { state.off = {}; state.pick = store('etype:' + info.projectPath) || 'auto'; }
    var wasMode = state.mode; applyType();
    if (changed) loadQC();
    if (state.mode === 'normal') {
      var ni = null; try { ni = JSON.parse(await evalJsx('ugNormalInfo()')); } catch (e) { ni = null; }
      state.ninfo = ni && !ni.error ? ni : null;
      if (ni && ni.error) status('status', ni.error, 'bad');
    }
    $('project').textContent = projName();
    if (changed || wasMode !== state.mode) loadOutDir();
    if (changed) { loadDeliver(); checkGamma(); autoGamma(); }
    showOutDir(); render(); renderQC();
  }
  async function run() {
    if (state.busy || !state.plan.length) return;
    var plan = state.plan.slice(), done = 0, skipped = 0, failed = 0, saved = {}, todo = selected().length, k = 0, queued = [];
    state.busy = true; $('go').disabled = true;
    try {
      fs.mkdirSync(state.outDir, { recursive: true }); showOutDir();
      for (var i = 0; i < plan.length; i++) {
        var p = plan[i];
        if (p.on === false) continue;
        k++;
        if (fs.existsSync(p.out)) {
          if (!replaceOn()) { skipped++; setRow(i, 'skipped', 'exists'); continue; }
          fs.unlinkSync(p.out);
        }
        status('status', 'Queuing ' + k + ' of ' + todo + ' — ' + p.stem);
        setRow(i, '', '…');
        if (!(p.seqId in saved) && !(p.normal && p.inF < 0)) saved[p.seqId] = await evalJsx('ugGetInOut(' + q(p.seqId) + ')');
        var preset = makePreset(p);
        var r = p.normal
          ? await evalJsx('ugQueueFrames(' + q(p.seqId) + ',' + p.inF + ',' + p.outF + ',' + q(p.out) + ',' + q(preset) + ')')
          : await evalJsx('ugQueue(' + q(p.seqId) + ',' + p.start + ',' + p.end + ',' + q(p.out) + ',' + q(preset) + ')');
        if (/^OK:/.test(r)) { done++; setRow(i, 'queued', 'queued'); queued.push(p); }
        else { failed++; setRow(i, 'failed', 'failed'); console.error(p.stem, r); state.lastError = r; }
      }
      for (var id in saved) {
        var io = String(saved[id]).split('|');
        if (io.length === 2 && isFinite(parseFloat(io[0])) && isFinite(parseFloat(io[1])))
          await evalJsx('ugSetInOut(' + q(id) + ',' + parseFloat(io[0]) + ',' + parseFloat(io[1]) + ')');
      }
      if (done && cfg.autostart) await evalJsx('ugStartQueue()');
      if (queued.length) addQC(queued, true);
      status('status', done + ' queued' + (skipped ? ', ' + skipped + ' skipped (file exists)' : '') + (failed ? ', ' + failed + ' failed: ' + String(state.lastError).replace(/^ERR:/, '') : '')
             + (done ? (cfg.autostart ? ' — encoding started.' : ' — press Start Queue in Media Encoder.') + (cfg.autoqc ? ' QC checks each file when it is done.' : '') : ''), failed ? 'bad' : done ? 'ok' : 'warn');
    } catch (e) { status('status', 'Stopped: ' + e.message, 'bad'); }
    state.busy = false; render();
  }

  // ---------- QC ----------
  function qcKey() { return state.info ? 'qc:' + state.info.projectPath : ''; }
  function loadQC() {
    state.qcItems = []; try { state.qcItems = JSON.parse(store(qcKey()) || '[]') || []; } catch (e) {}
    state.qcItems.forEach(function (it) { if (it.state === 'checking' || it.state === 'queued') it.state = it.res ? 'checked' : 'rendered'; it.opened = false; });
    watchStart();
  }
  function saveQC() { if (qcKey()) store(qcKey(), JSON.stringify(state.qcItems.slice(-300))); }
  function itemFrom(p, file, watching) {
    return { key: file, file: file, stem: path.basename(file, '.mp4'), seqId: p.seqId, seqName: p.seqName, seqStart: p.seqStart, w: p.w, h: p.h, fps: p.fps,
             expectDur: p.expectDur, band: p.band, normal: !!p.normal, markers: p.markers || [], speed: p.speed || 'normal', state: watching ? 'rendering' : 'rendered', res: null, derived: {}, opened: false, sizes: [] };
  }
  function addQC(plan, watching) {
    plan.forEach(function (p) {
      var it = itemFrom(p, p.out, watching), old = state.qcItems.filter(function (x) { return x.key === it.key; })[0];
      if (old) state.qcItems.splice(state.qcItems.indexOf(old), 1);
      state.qcItems.push(it);
    });
    saveQC(); renderQC(); if (watching) watchStart();
  }
  var watchTimer = 0;
  function watchStart() { if (!watchTimer && state.qcItems.some(function (x) { return x.state === 'rendering'; })) watchTimer = setInterval(watchTick, 4000); }
  var ticking = false;
  async function watchTick() {
    if (ticking) return; ticking = true;
    var waiting = state.qcItems.filter(function (x) { return x.state === 'rendering'; });
    if (!waiting.length) { clearInterval(watchTimer); watchTimer = 0; ticking = false; return; }
    for (var i = 0; i < waiting.length; i++) {
      var it = waiting[i], st = null;
      try { st = fs.statSync(it.file); } catch (e) { continue; }
      it.sizes = (it.sizes || []).concat([st.size]).slice(-3);
      if (st.size > 0 && it.sizes.length === 3 && it.sizes[0] === it.sizes[2] && Date.now() - st.mtimeMs > 6000) {
        var pr = await Q.probe(it.file);
        if (!pr.error && pr.dur > 0) { it.state = 'rendered'; saveQC(); if (cfg.autoqc) qcQueue([it]); else renderQC(); }
      }
    }
    ticking = false;
  }
  var qcPending = [];
  function qcCfg(it) { return { chkFrames: cfg.chkFrames, chkLoud: cfg.chkLoud, lufs: cfg.lufs, chkDur: cfg.chkDur, chkCodec: cfg.chkCodec, loudInfo: !it.normal }; }
  function qcQueue(items) {
    items.forEach(function (it) { if (qcPending.indexOf(it) < 0) { it.state = 'queued'; qcPending.push(it); } });
    renderQC(); if (!state.qcBusy) qcLoop();
  }
  async function qcLoop() {
    state.qcBusy = true; $('qrun').disabled = true;
    var ran = 0;
    while (qcPending.length) {
      var it = qcPending.shift();
      if (!fs.existsSync(it.file)) { it.state = 'missing'; it.res = null; renderQC(); continue; }
      it.state = 'checking'; renderQC();
      status('qstatus', 'Checking ' + it.stem + '…');
      try { it.res = await Q.check(it.file, it, qcCfg(it)); } catch (e) { it.res = { error: e.message, checks: {}, pass: false, at: Date.now() }; }
      it.state = 'checked'; ran++;
      if (it.res.pass && wantsFast(it)) { try { await derive(it); } catch (e) { console.error(e); } }
      saveQC(); renderQC();
    }
    state.qcBusy = false; $('qrun').disabled = false;
    var c = qcCounts();
    status('qstatus', ran ? c.pass + ' passed, ' + c.fix + ' to fix' + (c.missing ? ', ' + c.missing + ' not found' : '') + (c.wait ? ', ' + c.wait + ' still rendering' : '') + '.' : '', c.fix ? 'bad' : 'ok');
    if (ran && cfg.notify && !c.wait) Q.notify('UAI Smart Export · QC done', c.pass + ' passed, ' + c.fix + ' to fix — ' + projName());
    renderDeliver();
  }
  async function derive(it) {
    it.derived = it.derived || {};
    var info = it.res.info, dir = path.dirname(it.file);
    if (wantsFast(it) && !(it.derived.speed && fs.existsSync(it.derived.speed))) {
      var fac = Number(cfg.speedFactor) || 1.2;
      status('qstatus', 'Making the ' + fastLabel() + ' copy of ' + it.stem + '…');
      it.derived.speed = await Q.speed(it.file, info, path.join(dir, 'Speed'), it.stem, fac);
      it.derived.speedCheck = it.derived.speed ? await Q.speedCheck(it.file, it.derived.speed, fac, info.audio) : { ok: false, txt: 'ffmpeg could not make it' };
    }
  }
  function qcCounts() {
    var c = { pass: 0, fix: 0, wait: 0, missing: 0 };
    state.qcItems.forEach(function (it) {
      if (it.state === 'rendering' || it.state === 'queued' || it.state === 'checking') c.wait++;
      else if (it.state === 'missing') c.missing++;
      else if (it.res) { if (it.res.pass) c.pass++; else c.fix++; }
    });
    return c;
  }
  function checkAll() {
    if (!state.info) { showTab('qc'); status('qstatus', 'Open a saved project first.', 'warn'); return; }
    showTab('qc');
    if (!state.qcItems.length) {      // nothing exported from this panel yet: check the files listed on Export
      state.qcItems = selected().map(function (p) { var f = p.version > 0 ? p.prev : p.out; return f ? itemFrom(p, f, false) : null; }).filter(Boolean);
      saveQC();
    }
    if (!state.qcItems.length) { status('qstatus', 'Nothing to check: no files listed on Export.', 'warn'); renderQC(); return; }
    qcQueue(state.qcItems.filter(function (it) { return it.state !== 'rendering'; }));
  }
  function dotCls(c) { return !c ? 'off' : c.ok === true ? 'ok' : c.ok === false ? 'bad' : c.ok === 'warn' ? 'warn' : 'off'; }
  function renderQC() {
    var box = $('qlist'), c = qcCounts();
    $('qpass').textContent = c.pass; $('qfix').textContent = c.fix; $('qfix').className = c.fix ? 'tone-bad' : '';
    var last = state.qcItems.reduce(function (m, it) { return Math.max(m, it.res ? it.res.at || 0 : 0); }, 0);
    $('qwhen').textContent = c.wait ? c.wait : last ? new Date(last).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—';
    $('qwhenl').textContent = c.wait ? 'rendering / in check' : last ? 'last check' : 'not checked';
    var badge = $('qcbadge'); badge.hidden = !(c.fix || c.wait); badge.textContent = c.fix || c.wait; badge.className = 'badge' + (c.fix ? '' : ' ok');
    if (!state.qcItems.length) { box.innerHTML = '<div class="empty">Export, then each file is checked here when Media Encoder finishes. Or press Check all.</div>'; renderDeliver(); return; }
    box.innerHTML = '';
    state.qcItems.forEach(function (it) {
      var wrap = document.createElement('div'); wrap.className = 'qwrap';
      var btn = document.createElement('button'), r = it.res, ck = r ? r.checks || {} : {};
      var tag = it.state === 'rendering' ? ['rendering', 'busy'] : it.state === 'queued' ? ['waiting', 'busy'] : it.state === 'checking' ? ['checking', 'busy'] : it.state === 'missing' ? ['missing', 'warn'] : r ? (r.pass ? (r.warn ? ['check', 'warn'] : ['passed', 'ok']) : ['fix', 'bad']) : ['not checked', ''];
      btn.className = 'qrow' + (r && !r.pass ? ' bad' : '');
      btn.innerHTML = '<span class="n"></span><span class="dots"><i class="dot"></i><i class="dot"></i><i class="dot"></i><i class="dot"></i></span><span class="chip"></span>';
      btn.children[0].textContent = it.stem;
      if (r && r.info) { var sm = document.createElement('small'); sm.textContent = fmtDur(r.info.dur) + ' · ' + (r.info.bytes >= 1e9 ? (r.info.bytes / 1e9).toFixed(2) + ' GB' : Math.round(r.info.bytes / 1e6) + ' MB'); btn.children[0].appendChild(sm); }
      ['frames', 'loud', 'dur', 'codec'].forEach(function (k, j) { btn.children[1].children[j].className = 'dot ' + (it.state === 'checking' ? 'run' : dotCls(ck[k])); });
      btn.children[2].textContent = tag[0]; btn.children[2].className = 'chip ' + tag[1];
      btn.addEventListener('click', function () { it.opened = !it.opened; renderQC(); });
      wrap.appendChild(btn);
      if (it.opened) wrap.appendChild(qcDetail(it));
      box.appendChild(wrap);
    });
    renderDeliver();
  }
  function qcDetail(it) {
    var d = document.createElement('div'), r = it.res, ck = r ? r.checks || {} : {};
    d.className = 'qdet';
    var line = function (k, v, cls) { var x = document.createElement('div'); x.className = 'ck'; x.innerHTML = '<span></span><span></span>'; x.children[0].textContent = k; x.children[1].textContent = v; if (cls) x.children[1].className = cls; d.appendChild(x); };
    if (!r) line('Status', it.state === 'rendering' ? 'waiting for Media Encoder to finish the file' : it.state === 'missing' ? 'file not found: ' + it.file : 'not checked yet');
    else {
      if (r.error) line('File', r.error, 'bad');
      [['frames', 'Start / end'], ['loud', 'Loudness'], ['dur', 'Duration'], ['codec', 'Codec · size']].forEach(function (k) { if (ck[k[0]]) line(k[1], ck[k[0]].txt, ck[k[0]].ok === true ? 'ok' : ck[k[0]].ok === false ? 'bad' : ck[k[0]].ok === 'warn' ? 'warn' : ''); });
    }
    var der = it.derived || {}, rv = der.review || {};
    if (rv.sheet && fs.existsSync(rv.sheet)) { var th = document.createElement('div'); th.className = 'thumbs'; var img = document.createElement('img'); img.src = 'file://' + rv.sheet.split('/').map(encodeURIComponent).join('/') + '?t=' + Date.now(); th.appendChild(img); d.appendChild(th); }
    var got = []; if (der.social) got.push('Social'); if (der.speed) got.push(path.basename(der.speed).replace(/^.*_/, '').replace(/\.mp4$/, '')); if (rv.review) got.push('Review 720p'); if (rv.sheet) got.push('Contact sheet'); if (rv.cover) got.push('Cover PNG');
    if (got.length) line('Made', got.join(' · '), 'ok');
    if (der.speedCheck) line(fastLabel() + ' copy', der.speedCheck.txt + (der.speedCheck.ok ? ' · listen to one before sending' : ''), der.speedCheck.ok ? 'ok' : 'bad');
    if (der.speed && fs.existsSync(der.speed)) { var pl = document.createElement('div'); pl.className = 'row'; var pb = document.createElement('button'); pb.textContent = 'Play ' + fastLabel(); pb.addEventListener('click', function (e) { e.stopPropagation(); openPath(der.speed); }); pl.appendChild(pb); d.appendChild(pl); }
    var row = document.createElement('div'); row.className = 'row';
    var mk = function (label, fn, cls) { var b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls; b.addEventListener('click', function (e) { e.stopPropagation(); fn(b); }); row.appendChild(b); return b; };
    if (r && (!r.pass || r.warn) && it.seqId) mk('Go to problem', async function () {
      var at = (it.seqStart || 0) + (r.problemAt !== null && r.problemAt !== undefined ? r.problemAt : 0);
      var res = await evalJsx('ugGotoSeq(' + q(it.seqId) + ',' + at + ')');
      status('qstatus', /^OK/.test(res) ? 'Playhead at ' + fmtDur(at) + ' in ' + it.seqName + '.' : 'Could not open the sequence: ' + String(res).replace(/^ERR:/, ''), /^OK/.test(res) ? 'ok' : 'bad');
    }, 'danger');
    var exists = fs.existsSync(it.file);
    mk('Play', function () { openPath(it.file); }).disabled = !exists;
    mk('Show in Finder', function () { openPath(it.file, true); });
    mk('Re-check', function () { it.derived = {}; qcQueue([it]); }).disabled = state.qcBusy && it.state !== 'checked';
    if (!rv.sheet && exists) mk('Frames', async function (b) {
      b.disabled = true; b.textContent = 'Making…';
      var info = r && r.info ? r.info : await Q.probe(it.file);
      var pack = await Q.reviewPack(it.file, info, path.join(path.dirname(it.file), 'Review'), it.stem, { pack720: false, packSheet: true, packCover: false }, 0);
      it.derived = it.derived || {}; it.derived.review = Object.assign({}, it.derived.review || {}, pack); saveQC(); renderQC();
    });
    mk('Remove', function () { state.qcItems.splice(state.qcItems.indexOf(it), 1); saveQC(); renderQC(); }, 'ghost');
    d.appendChild(row);
    return d;
  }

  // ---------- Deliver ----------
  function driveAccounts() {
    var base = path.join(os.homedir(), 'Library', 'CloudStorage'), dirs = [];
    try { dirs = fs.readdirSync(base).filter(function (n) { return /^GoogleDrive-/.test(n); }); } catch (e) {}
    return dirs.map(function (n) {
      var my = fs.existsSync(path.join(base, n, 'My Drive')) ? path.join(base, n, 'My Drive') : path.join(base, n);
      return { root: my, account: n.replace(/^GoogleDrive-/, '') };
    });
  }
  var drives = [], drive = null;
  function loadDeliver() {
    drives = driveAccounts();
    drive = drives.filter(function (d) { return d.account === cfg.driveAcct; })[0] || drives[0] || null;
    var sel = $('driveacctsel'); sel.innerHTML = '';
    drives.forEach(function (d) { var o = document.createElement('option'); o.value = d.account; o.textContent = d.account; sel.appendChild(o); });
    if (!drives.length) { var o = document.createElement('option'); o.textContent = 'Drive for desktop not found'; sel.appendChild(o); }
    sel.disabled = !drives.length; if (drive) sel.value = drive.account;
    var saved = state.info ? store('drive:' + state.info.projectPath) : null;
    state.driveDir = saved || (drive ? path.join(drive.root, 'UAI Deliveries', projName() || 'Export') : '');
    $('asana-task').value = state.info ? store('task:' + state.info.projectPath) || '' : '';
    fio.results = [];
    renderDeliver();
  }
  function outgoing() {
    var files = [], held = [];
    state.qcItems.forEach(function (it) {
      if (!it.res || !it.res.pass) { if (it.res || it.state === 'missing') held.push(it); return; }
      var d = it.derived || {};
      if (cfg.upMaster && it.speed !== 'fast' && fs.existsSync(it.file)) files.push({ it: it, f: it.file, kind: 'Master' });
      if (cfg.upSpeed && d.speed && d.speedCheck && d.speedCheck.ok && fs.existsSync(d.speed)) files.push({ it: it, f: d.speed, kind: fastLabel(), sub: 'Speed' });
    });
    return { files: files, held: held, passed: state.qcItems.filter(function (it) { return it.res && it.res.pass; }) };
  }
  function driveLabel(p) { return p && drive && p.indexOf(drive.root) === 0 ? 'Drive' + p.slice(drive.root.length) : p; }
  var armed = 0;
  function renderDeliver() {
    var o = outgoing(), box = $('dlist');
    $('up-speed-l').hidden = !state.qcItems.some(function (it) { return it.normal !== false && wantsFast(it); }) && state.mode !== 'normal';
    $('dpass').textContent = o.passed.length + ' passed QC';
    $('dheld').hidden = !o.held.length; $('dheld').textContent = o.held.length + ' held · needs fix';
    $('driveacct').textContent = drive ? 'Drive for desktop' : 'any folder';
    $('drivedir').textContent = state.driveDir ? '‎' + driveLabel(state.driveDir) + '‎' : '—';
    $('drivedir').title = state.driveDir || '';
    $('drivenote').textContent = drive ? 'Copied into the Drive folder on this Mac; Drive for desktop uploads it.' : 'Google Drive for desktop is not set up on this Mac: choose any folder, or install Drive for desktop and sign in.';
    $('asanasum').textContent = cfg.asanaOn ? 'QC 1 · ' + (cfg.asanaProj || 'Creative Requests') : 'off';
    $('slacksum').textContent = cfg.slackOn ? (cfg.slackCh || 'channel not chosen') : 'off';
    var vids = F && cfg.fioOn ? fioVideos(o) : [];
    var n = cfg.driveOn ? o.files.length + (cfg.upReport && o.passed.length ? 1 : 0) : 0, bytes = o.files.reduce(function (s, x) { try { return s + fs.statSync(x.f).size; } catch (e) { return s; } }, 0);
    $('dcount').textContent = n ? n + ' files · ' + (bytes / 1e9).toFixed(2) + ' GB' : '';
    box.innerHTML = '';
    if (!o.files.length && !o.held.length) box.innerHTML = '<div class="empty">Run QC first: only files that pass go out.</div>';
    o.files.forEach(function (x) {
      var r = document.createElement('div'); r.className = 'drow'; r.innerHTML = '<span class="n"></span><span class="lnk"></span>';
      r.children[0].textContent = path.basename(x.f); r.children[0].title = x.f;
      var res = fio.results.filter(function (y) { return y.file === x.f; })[0], cell = r.children[1];
      if (res && res.url) {
        var a = document.createElement('a'); a.href = '#'; a.textContent = res.url.replace(/^https?:\/\//, ''); a.title = res.url + (res.replaced ? ' · version ' + res.versions + ' on top' : '');
        a.addEventListener('click', function (e) { e.preventDefault(); cp.execFile('/usr/bin/open', [res.url]); });
        var b = document.createElement('button'); b.textContent = 'Copy'; b.addEventListener('click', function () { pbcopy(res.url); b.textContent = 'Copied'; setTimeout(function () { b.textContent = 'Copy'; }, 1500); });
        cell.appendChild(a); cell.appendChild(b);
      } else if (res && res.pct !== undefined) { var pc = document.createElement('span'); pc.className = 'pct'; pc.textContent = res.err ? 'failed' : Math.round(res.pct * 100) + '%'; if (res.err) pc.title = res.err; cell.appendChild(pc); }
      var ch = document.createElement('span'); ch.className = 'chip ok'; ch.textContent = x.kind; cell.appendChild(ch);
      box.appendChild(r);
    });
    if (cfg.upReport && o.passed.length) { var rr = document.createElement('div'); rr.className = 'drow'; rr.innerHTML = '<span class="n">QC report (.md)</span><span class="chip ok">Report</span>'; box.appendChild(rr); }
    o.held.forEach(function (it) { var r = document.createElement('div'); r.className = 'drow held'; r.innerHTML = '<span class="n"></span><span class="chip bad">held</span>'; r.children[0].textContent = it.stem + '.mp4'; box.appendChild(r); });
    var steps = []; if (n && state.driveDir) steps.push('copy ' + n + ' files'); if (vids.length && fioReady()) steps.push('Frame.io ' + vids.length); if (cfg.asanaOn) steps.push('Asana'); if (cfg.slackOn) steps.push('Slack');
    if (!armed) $('handoff').textContent = steps.length ? 'Hand off: ' + steps.join(' + ') : 'Hand off';
    $('handoff').disabled = !!state.handing || !o.passed.length || !(n && state.driveDir || vids.length && fioReady() || cfg.asanaOn || cfg.slackOn);
    renderFio();
  }
  // ---------- Frame.io ----------
  var fio = { projects: null, folders: {}, loading: false, results: [], busy: false };
  function fioDestKey() { return state.info ? 'fio:' + state.info.projectPath : ''; }
  function fioDest() {
    var d = null; try { d = JSON.parse(store(fioDestKey()) || 'null'); } catch (e) {}
    return d || (F && F.get().dest) || null;
  }
  function fioSaveDest(d) { if (fioDestKey()) store(fioDestKey(), JSON.stringify(d)); if (F) F.set({ dest: d }); }
  function fioVideos(o) { return o.files.filter(function (x) { return /\.mp4$/i.test(x.f) && x.kind !== 'Review'; }); }
  function fioReady() { return !!(F && cfg.fioOn && F.isConnected() && fioDest() && fioDest().projectId); }
  function opt(sel, value, text) { var o = document.createElement('option'); o.value = value; o.textContent = text; sel.appendChild(o); return o; }
  function renderFio() {
    if (!F) { $('fiocard').hidden = true; return; }
    var set = F.isSetUp(), con = F.isConnected(), c = F.get(), d = fioDest();
    $('fioredir').textContent = F.REDIRECT;
    $('fiosetup').hidden = set && !fio.keys;
    if (document.activeElement !== $('fio-id')) $('fio-id').value = c.clientId || '';
    if (document.activeElement !== $('fio-secret')) $('fio-secret').value = c.clientSecret || '';
    $('fio-connect').textContent = con ? 'Reconnect' : 'Connect';
    $('fio-connect').hidden = con && !fio.keys;
    $('fio-out').hidden = !con; $('fio-keys').hidden = !set;
    $('fiouser').textContent = con ? (c.user && (c.user.name || c.user.email) ? 'Signed in · ' + (c.user.name || c.user.email) : 'Signed in') : set ? 'Not connected' : 'Set up once:';
    $('fiodest').hidden = !con;
    $('fionote').title = 'Same name in the folder = new version on top (same link, comments kept).';
    $('fiosum').textContent = !cfg.fioOn ? 'off' : !con ? 'not connected' : d && d.projectName ? d.projectName + (d.folderName ? ' › ' + d.folderName : '') : 'choose a project';
    if (con && !fio.projects && !fio.loading) fioLoadProjects();
    if (con) fioFillSelects();
  }
  function fioFillSelects() {
    var d = fioDest() || {}, ps = $('fio-proj'), fs2 = $('fio-folder');
    ps.innerHTML = '';
    if (!fio.projects) { opt(ps, '', fio.loading ? 'Loading projects…' : 'Projects not loaded'); }
    else {
      opt(ps, '', 'Choose a project…');
      fio.projects.forEach(function (p) { opt(ps, p.id, p.name + (p.workspace_name ? '  ·  ' + p.workspace_name : '')); });
      ps.value = d.projectId && fio.projects.some(function (p) { return p.id === d.projectId; }) ? d.projectId : '';
    }
    fs2.innerHTML = '';
    var proj = fio.projects && fio.projects.filter(function (p) { return p.id === ps.value; })[0];
    if (!proj) { opt(fs2, '', '—'); fs2.disabled = true; return; }
    fs2.disabled = false;
    opt(fs2, '__root', 'Project root');
    var subs = fio.folders[proj.id];
    if (!Array.isArray(subs)) { opt(fs2, '__loading', 'Loading folders…'); if (!subs) fioLoadFolders(proj); subs = []; }
    else subs.forEach(function (f) { opt(fs2, f.id, f.name); });
    var pn = projName();
    if (pn && !subs.some(function (f) { return f.name.toLowerCase() === pn.toLowerCase(); })) opt(fs2, '__new', 'New folder: ' + pn);
    // default = this Premiere project's own folder: raw names (C0020) repeat across jobs, and same name = new version on top
    var own = subs.filter(function (f) { return pn && f.name.toLowerCase() === pn.toLowerCase(); })[0];
    fs2.value = d.projectId === proj.id && d.folderKey && [].some.call(fs2.options, function (o) { return o.value === d.folderKey; }) ? d.folderKey : own ? own.id : pn ? '__new' : '__root';
  }
  async function fioLoadProjects() {
    fio.loading = true; fioNote('Loading Frame.io projects…');
    try {
      var c = F.get(), accs = await F.accounts();
      if (!accs.length) throw new Error('this Adobe ID has no Frame.io account');
      var acc = accs.filter(function (a) { return a.id === c.accountId; })[0] || accs[0];
      if (acc.id !== c.accountId) F.set({ accountId: acc.id });
      fio.projects = (await F.projectsAll(acc.id)).sort(function (a, b) { return String(a.name).localeCompare(b.name); });
      fioNote(fio.projects.length + (fio.projects.length === 1 ? ' project' : ' projects') + ' in ' + (acc.display_name || 'the account') + '.');
    } catch (e) { fioNote(e.message, 'bad'); }
    fio.loading = false; renderFio();
  }
  async function fioLoadFolders(proj) {
    if (fio.folders[proj.id] === 'loading') return;
    fio.folders[proj.id] = 'loading';
    try { fio.folders[proj.id] = (await F.subfolders(F.get().accountId, proj.root_folder_id)).sort(function (a, b) { return String(a.name).localeCompare(b.name); }); }
    catch (e) { fio.folders[proj.id] = []; fioNote(e.message, 'bad'); }
    fioFillSelects();
  }
  function fioPick() {
    var ps = $('fio-proj'), fs2 = $('fio-folder'), proj = fio.projects && fio.projects.filter(function (p) { return p.id === ps.value; })[0];
    if (!proj) { fioSaveDest(null); renderFio(); return; }
    var key = fs2.value && fs2.value !== '__loading' ? fs2.value : '__root', subs = Array.isArray(fio.folders[proj.id]) ? fio.folders[proj.id] : [];
    var f = subs.filter(function (x) { return x.id === key; })[0];
    fioSaveDest({ accountId: F.get().accountId, projectId: proj.id, projectName: proj.name, rootId: proj.root_folder_id, folderKey: key,
      folderName: key === '__root' ? '' : key === '__new' ? projName() : f ? f.name : '' });
    renderFio(); renderDeliver();
  }
  function fioNote(t, tone) { var el = $('fionote'); el.textContent = t || ''; el.className = 'note' + (tone ? ' tone-' + tone : ''); }
  async function fioConnect() {
    var id = $('fio-id').value.trim(), sec = $('fio-secret').value.trim();
    if (id && sec) F.set({ clientId: id, clientSecret: sec });
    $('fio-connect').disabled = true;
    try { var u = await F.connect(function (t) { fioNote(t); }); fio.keys = false; fio.projects = null; fioNote('Connected as ' + (u.name || u.email) + '.', 'ok'); if (!cfg.fioOn) { cfg.fioOn = true; saveCfg(); writeEl($('fio-on'), true); } }
    catch (e) { fioNote(e.message, 'bad'); }
    $('fio-connect').disabled = false; renderFio(); renderDeliver();
  }
  async function fioFolderId(d) {
    if (d.folderKey === '__root' || !d.folderKey) return d.rootId;
    if (d.folderKey === '__new') {
      var id = await F.folderPath(d.accountId, d.rootId, [d.folderName || projName()]);
      d.folderKey = id; fioSaveDest(d); delete fio.folders[d.projectId];
      return id;
    }
    return d.folderKey;
  }
  function fioLinksText(list) { return list.filter(function (r) { return r.url; }).map(function (r) { return r.name + (r.replaced ? ' (v' + r.versions + ')' : '') + ': ' + r.url; }).join('\n'); }

  function qcReport(o) {
    var lines = ['# QC report — ' + projName(), '', 'Checked by UAI Smart Export ' + localVersion() + ' · ' + new Date().toLocaleString(), '',
      '| File | Result | Start / end | Loudness | Duration | Codec · size |', '|---|---|---|---|---|---|'];
    state.qcItems.forEach(function (it) {
      if (!it.res) return;
      var c = it.res.checks || {}, t = function (k) { return c[k] ? String(c[k].txt).replace(/\|/g, '/') : ''; };
      lines.push('| ' + it.stem + '.mp4 | ' + (it.res.pass ? 'passed' : 'FIX') + ' | ' + t('frames') + ' | ' + t('loud') + ' | ' + t('dur') + ' | ' + t('codec') + ' |');
    });
    var sp = state.qcItems.filter(function (it) { return it.derived && it.derived.speedCheck; });
    if (sp.length) { lines.push('', '| ' + fastLabel() + ' copy | Check |', '|---|---|'); sp.forEach(function (it) { lines.push('| ' + path.basename(it.derived.speed || it.stem) + ' | ' + (it.derived.speedCheck.ok ? 'passed' : 'FIX') + ' · ' + String(it.derived.speedCheck.txt).replace(/\|/g, '/') + ' |'); }); }
    lines.push('', o.passed.length + ' passed · ' + o.held.length + ' held');
    return lines.join('\n');
  }
  function pbcopy(text) { return new Promise(function (res) { try { var p = cp.spawn('/usr/bin/pbcopy', [], { env: Object.assign({}, process.env, { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' }) }); p.on('error', function () { res(); }); p.on('close', function () { res(); }); p.stdin.on('error', function () {}); p.stdin.end(text); } catch (e) { res(); } }); }
  function copyFile(a, b) { return new Promise(function (res, rej) { fs.copyFile(a, b, function (e) { if (e) rej(e); else res(); }); }); }
  async function handoff() {
    if (state.handing) return;
    var o = outgoing(), n = cfg.driveOn ? o.files.length + (cfg.upReport && o.passed.length ? 1 : 0) : 0;
    var vids = F && fioReady() ? fioVideos(o) : [], dest = fioDest();
    if (cfg.fioOn && F && !fioReady()) { status('dstatus', !F.isConnected() ? 'Frame.io is on but not connected: press Connect (or untick it).' : 'Frame.io: choose a project first.', 'warn'); $('fiocard').open = true; return; }
    if (!armed) {
      armed = setTimeout(function () { armed = 0; renderDeliver(); status('dstatus', 'Not confirmed: nothing was copied.'); }, 8000);
      $('handoff').textContent = 'Confirm hand off';
      status('dstatus', 'Will ' + [n && state.driveDir ? 'copy ' + n + ' files to ' + driveLabel(state.driveDir) : '', vids.length ? 'upload ' + vids.length + ' video(s) to Frame.io › ' + dest.projectName + (dest.folderName ? ' › ' + dest.folderName : '') + ' (same name = new version on top) and copy the share links' : '', cfg.asanaOn || cfg.slackOn ? 'copy a hand-off prompt for Claude (Asana' + (cfg.slackOn ? ' + Slack draft' : '') + ', you confirm there)' : ''].filter(Boolean).join(', then ') + '. ' + o.held.length + ' held file(s) stay. Press Confirm.', 'warn');
      return;
    }
    clearTimeout(armed); armed = 0; state.handing = true; renderDeliver();
    try {
      var report = qcReport(o), reportFile = '';
      if (cfg.upReport && o.passed.length) {
        var rdir = path.join(state.outDir, 'Review'); fs.mkdirSync(rdir, { recursive: true });
        reportFile = path.join(rdir, 'QC_Report_' + N.camel(projName()) + '_' + N.date() + '.md'); fs.writeFileSync(reportFile, report, 'utf8');
      }
      var copied = [];
      if (cfg.driveOn && n && state.driveDir) {
        fs.mkdirSync(state.driveDir, { recursive: true });
        var all = o.files.slice(); if (reportFile) all.push({ f: reportFile, sub: '' });
        for (var i = 0; i < all.length; i++) {
          var dest = path.join(state.driveDir, all[i].sub || '', path.basename(all[i].f));
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          status('dstatus', 'Copying ' + (i + 1) + ' of ' + all.length + ' — ' + path.basename(all[i].f));
          await copyFile(all[i].f, dest); copied.push(dest);
        }
      }
      var msg = copied.length ? copied.length + ' files copied to ' + driveLabel(state.driveDir) : '', links = '';
      if (vids.length) {
        var folderId = await fioFolderId(dest), fails = 0;
        fio.results = vids.map(function (x) { return { file: x.f, name: path.basename(x.f), pct: 0 }; }); renderDeliver();
        F.api.onWait = function (sec) { status('dstatus', 'Frame.io asks to slow down: waiting ' + sec + ' s…', 'warn'); };
        for (var v = 0; v < vids.length; v++) {
          var slot = fio.results[v];
          status('dstatus', 'Frame.io ' + (v + 1) + ' of ' + vids.length + ' — uploading ' + slot.name);
          try {
            var res = await F.deliver({ accountId: dest.accountId, projectId: dest.projectId, folderId: folderId }, vids[v].f, function (pc) { slot.pct = pc; renderDeliver(); });
            Object.assign(slot, res); renderDeliver();
          } catch (e) { fails++; slot.err = e.message; console.error(e); renderDeliver(); }
        }
        F.api.onWait = null;
        links = fioLinksText(fio.results);
        if (links) await pbcopy(links);
        var ok = fio.results.filter(function (r) { return r.url; }).length, vers = fio.results.filter(function (r) { return r.replaced; }).length;
        msg += (msg ? '. ' : '') + ok + ' uploaded to Frame.io' + (vers ? ' (' + vers + ' as a new version on top)' : '') + (ok ? ', share links copied' : '') + (fails ? '; ' + fails + ' failed: ' + fio.results.filter(function (r) { return r.err; })[0].err : '');
      }
      if (cfg.asanaOn || cfg.slackOn) {
        var task = $('asana-task').value.trim() || projName();
        var rel = state.driveDir && drive && state.driveDir.indexOf(drive.root) === 0 ? 'My Drive' + state.driveDir.slice(drive.root.length) : state.driveDir;
        var prompt = ['UAI Smart Export hand-off — ' + projName(), '',
          'QC passed: ' + o.passed.length + ' video(s). Held for fixes: ' + (o.held.map(function (x) { return x.stem; }).join(', ') || 'none') + '.',
          (!copied.length ? 'Nothing was copied to Drive.' : state.driveDir && drive && state.driveDir.indexOf(drive.root) === 0 ? 'Files are in Google Drive (' + drive.account + '): ' + rel : 'Files were copied to this folder (not a Google Drive folder): ' + rel)].concat(
          links ? ['Frame.io share links:', links] : []).concat(['']).concat(
          cfg.asanaOn ? ['1. Asana, project "' + (cfg.asanaProj || 'Creative Requests') + '": find (or create) the task "' + task + '", move it to QC 1 (QC chain Hitesh → Khusi → Johnson → ANIK) and add a comment with the ' + (links ? 'Frame.io links, ' : '') + 'Drive folder link and the QC report below.'] : []).concat(
          cfg.slackOn ? [(cfg.asanaOn ? '2' : '1') + '. Draft a short Slack note for ' + (cfg.slackCh || '[channel not chosen — ask me]') + ' with the Drive link and the QC result. Show me the text and wait for my OK before posting.'] : []).concat(
          ['', 'Show me what you will change and wait for my confirmation before you change anything in Asana or Slack.', '', report]).join('\n');
        await pbcopy(prompt);
        msg += (msg ? '. ' : '') + 'Hand-off prompt copied (with the Frame.io links): paste it into the Claude app';
        cp.execFile('/usr/bin/open', ['-a', 'Claude'], function () {});
      }
      status('dstatus', (msg || 'Done') + '.', 'ok');
    } catch (e) { status('dstatus', 'Stopped: ' + e.message, 'bad'); }
    state.handing = false; renderDeliver();
  }

  // ---------- gamma guard ----------
  function readGamma(file) {
    var buf = fs.readFileSync(file), gz = buf[0] === 0x1f && buf[1] === 0x8b, xml = (gz ? zlib.gunzipSync(buf) : buf).toString('utf8');
    var m, re = /<ColorManagementSettings>([^<]*)<\/ColorManagementSettings>/g, vals = [];
    while ((m = re.exec(xml))) { try { var j = JSON.parse(m[1].replace(/&quot;/g, '"')); vals.push(j.sdrGamma === undefined ? 240 : Number(j.sdrGamma)); } catch (e) {} }
    return { vals: vals, xml: xml, gz: gz };
  }
  function checkGamma() {
    var bar = $('gamma');
    if (!cfg.guard || !state.info || state.gammaHidden[state.info.projectPath]) { bar.hidden = true; return; }
    try {
      var g = readGamma(state.info.projectPath), bad = g.vals.filter(function (v) { return v !== 196; });
      if (!bad.length) { bar.hidden = true; return; }
      $('gammatext').innerHTML = '<b>Preview gamma ' + (bad[0] / 100).toFixed(2) + '</b> in the saved project: exports will look lighter in QuickTime and on phones.';
      bar.hidden = false; $('gammafix').className = ''; $('gammafix').textContent = 'Set 1.96'; $('gammafix').disabled = false;
    } catch (e) { bar.hidden = true; }
  }
  // Auto 1.96: only right after a project opens and only if it has no unsaved edits, so nothing is lost and no
  // undo history exists yet. Tried once per project per session (a project without a colour block stays on the banner).
  state.gammaTried = {};
  async function autoGamma() {
    if (!cfg.guard || !cfg.autoGamma || !state.info || state.busy) return;
    var file = state.info.projectPath;
    if (state.gammaTried[file]) return;
    state.gammaTried[file] = true;
    if (Date.now() - (parseInt(store('gammaTry:' + file), 10) || 0) < 10 * 60000) return;   // tried in the last 10 min: banner only (no loop)
    try { if (!readGamma(file).vals.some(function (v) { return v !== 196; })) return; } catch (e) { return; }
    if ((await evalJsx('ugIsDirty()')) !== '0') return;   // edited or unknown: leave it to the banner
    $('gammatext').innerHTML = '<b>Auto 1.96:</b> setting Viewer Gamma to 1.96 (save, close, reopen)…';
    fixGamma(true);
  }
  var gammaArm = 0;
  async function fixGamma(force) {
    var btn = $('gammafix');
    if (!state.info) return;
    if (force === true) { if (gammaArm) { clearTimeout(gammaArm); } gammaArm = 1; }
    if (!gammaArm) { btn.className = 'armed'; btn.textContent = 'Save + reopen?'; gammaArm = setTimeout(function () { gammaArm = 0; btn.className = ''; btn.textContent = 'Set 1.96'; }, 6000); return; }
    clearTimeout(gammaArm); gammaArm = 0; btn.disabled = true; btn.textContent = 'Reopening…';
    var file = state.info.projectPath;
    store('gammaTry:' + file, String(Date.now()));
    // Premiere 27 unloads panels when the last project closes: gamma-fix.sh (detached) backs up, rewrites, reopens.
    var marker = path.join(os.tmpdir(), 'uai_gamma_' + Date.now() + '.closed'), appPath = '';
    try { var mm = String(nodeReq('process').execPath).match(/^(.*?Premiere[^/]*\.app)\//); appPath = mm ? mm[1] : ''; } catch (e) {}
    try {
      cp.spawn('/bin/sh', [path.join(EXT_DIR, 'gamma-fix.sh'), file, marker, appPath, path.join(APP_DIR, 'backups')], { detached: true, stdio: 'ignore' }).unref();
    } catch (e) { btn.disabled = false; btn.textContent = 'Set 1.96'; $('gammatext').textContent = 'Could not start the gamma helper: ' + e.message; return; }
    var r = await evalJsx('ugSaveClose(' + q(marker) + ')');
    if (!/^OK:/.test(r)) {
      try { fs.writeFileSync(marker + '.cancel', '1'); } catch (e) {}
      btn.disabled = false; btn.className = ''; btn.textContent = 'Set 1.96';
      $('gammatext').textContent = 'Could not save/close: ' + String(r).replace(/^ERR:/, '') + ' (nothing changed).';
      return;
    }
    // still here (another project open): the helper reopens it in a few seconds
    $('gammatext').textContent = 'Viewer Gamma set to 1.96 · reopening ' + path.basename(file) + '…';
    setTimeout(function () { btn.disabled = false; state.info = null; refresh(); }, 6000);
  }

  // ---------- self-update (GitHub) ----------
  function localVersion() { try { return JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'version.json'), 'utf8')).version; } catch (e) { return '0.0.0'; } }
  function newer(a, b) { var x = String(a).split('.'), y = String(b).split('.'); for (var i = 0; i < 3; i++) { var d = (parseInt(x[i], 10) || 0) - (parseInt(y[i], 10) || 0); if (d) return d > 0; } return false; }
  function download(url, cb, hops) {
    https.get(url, { headers: { 'User-Agent': 'uai-smart-export', 'Cache-Control': 'no-cache' } }, function (res) {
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
  function applyUpdate() {
    if (state.busy) return;
    var btn = $('updatebtn'); btn.disabled = true; btn.textContent = 'Updating…';
    var fail = function (msg) { btn.disabled = false; btn.textContent = 'Try again'; $('updatetext').textContent = 'Update failed: ' + msg; };
    download(ZIP_URL, function (err, buf) {
      if (err) return fail(err.message);
      try {
        var tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'uai-smart-export-'));
        var zip = path.join(tmp, 'update.zip'); fs.writeFileSync(zip, buf);
        cp.execFileSync('/usr/bin/unzip', ['-q', '-o', zip, '-d', tmp]);
        var root = fs.readdirSync(tmp).filter(function (n) { return fs.existsSync(path.join(tmp, n, 'panel', 'CSXS', 'manifest.xml')); })[0];
        if (!root) throw new Error('package is incomplete');
        var src = path.join(tmp, root, 'panel');
        if (fs.readFileSync(path.join(src, 'CSXS', 'manifest.xml'), 'utf8').indexOf('com.uai.smartexport') < 0) throw new Error('wrong package');
        cp.execFileSync('/bin/cp', ['-R', src + '/.', EXT_DIR]);
        $('update').className = 'update done'; btn.style.display = 'none';
        $('updatetext').textContent = 'Updated to v' + localVersion() + '. Restart Premiere to use it.';
      } catch (e) { fail(e.message); }
    });
  }

  // ---------- tabs ----------
  function showTab(name) {
    state.tab = name;
    var settings = name === 'settings';
    $('tabs').hidden = settings;
    each($('tabs').children, function (b) { b.className = b.getAttribute('data-tab') === name ? 'on' : ''; });
    ['export', 'qc', 'deliver', 'about', 'settings'].forEach(function (t) { $('tab-' + t).hidden = t !== name; });
    if (settings) fillSettings();
    if (name === 'deliver') renderDeliver();
  }
  each($('tabs').children, function (b) { b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); }); });

  // ---------- settings panel ----------
  var BIND = { capgb: 'capGb', capmbps: 'capMbps', autostart: 'autostart', autoqc: 'autoqc', chkFrames: 'chkFrames',
    chkLoud: 'chkLoud', lufs: 'lufs', chkDur: 'chkDur', chkCodec: 'chkCodec', notify: 'notify', pack720: 'pack720', packMB: 'packMB', packSheet: 'packSheet',
    packCover: 'packCover', guard: 'guard', autoGamma: 'autoGamma', 'up-master': 'upMaster', 'up-report': 'upReport',
    'asana-on': 'asanaOn', 'asana-proj': 'asanaProj', 'slack-on': 'slackOn', 'slack-ch': 'slackCh', 'up-speed': 'upSpeed', 'drive-on': 'driveOn', 'fio-on': 'fioOn' };
  function readEl(el) { return el.type === 'checkbox' ? el.checked : el.type === 'number' ? (isFinite(parseFloat(el.value)) ? parseFloat(el.value) : null) : el.value; }
  function writeEl(el, v) { if (el.type === 'checkbox') el.checked = !!v; else el.value = v; }
  Object.keys(BIND).forEach(function (id) {
    var el = $(id); if (!el) return;
    writeEl(el, cfg[BIND[id]]);
    el.addEventListener(el.type === 'text' ? 'input' : 'change', function () {
      var v = readEl(el); if (v === null) { writeEl(el, cfg[BIND[id]]); return; }
      if (id === 'capgb') v = Math.max(0.2, v); if (id === 'capmbps') v = Math.max(5, v); if (id === 'packMB') v = Math.max(2, v);
      cfg[BIND[id]] = v; saveCfg();
      if (id === 'guard') checkGamma();
      if (state.tab === 'deliver') renderDeliver(); else if (!state.busy) render();
      if (state.tab === 'settings') fillSettings();
    });
  });
  function fillSettings() {
    var normal = state.mode === 'normal', t = state.etype;
    if (document.activeElement !== $('tpl')) $('tpl').value = tpl();
    $('exists').value = existsMode();
    $('tpllabel').textContent = 'File name template · ' + (normal ? 'Normal' : 'Clone + Agency Client');
    var first = selected()[0];
    $('tplprev').textContent = (first ? first.stem : N.pick(tpl(), { project: projName() || 'Project', sequence: 'Sequence', clip: normal ? 'Clip01' : 'CAM1-0001', raw: normal ? 'AI#083_raw.mov' : 'C0020.MP4', ratio: '9x16' }, dirFiles(state.outDir), {}, { never: never() }).stem) + '.mp4';
    $('rules-normal').hidden = t !== 'normal'; $('rules-clone').hidden = t !== 'clone'; $('rules-agency').hidden = t !== 'agency';
    $('spdrule').textContent = cfg.speedMode === 'auto' ? 'on (' + fastLabel() + ', pitch kept)' : 'off (Normal only on Export)';
    $('sum-size').textContent = TYPE_LABEL[t] + (state.pick === 'auto' ? ' (auto)' : '') + (t === 'agency' ? ' · ' + cfg.capGb + ' GB' : '');
    $('detnote').textContent = state.info ? 'Auto picks ' + TYPE_LABEL[state.detected.type] + ': ' + state.detected.why + '. Order: AC#N → Agency · AI#/AS# → Normal + 1.2x · #NNN folder on a Studio drive → Clone · else Normal.' : '';
    $('sum-name').textContent = (tpl().length > 22 ? tpl().slice(0, 21) + '…' : tpl()) + ' · ' + ({ version: 'new version', replace: 'replace', skip: 'skip' })[existsMode()];
    $('sum-qc').textContent = (cfg.autostart ? 'queue starts · ' : '') + (cfg.autoqc ? [cfg.chkFrames, cfg.chkLoud, cfg.chkDur, cfg.chkCodec].filter(Boolean).length + ' QC checks' : 'QC off');
    $('sum-guard').textContent = cfg.guard ? (cfg.autoGamma ? 'auto 1.96' : 'warn only') : 'off';
  }
  $('exists').addEventListener('change', function () { if (state.mode === 'normal') cfg.existsNormal = $('exists').value; else cfg.existsGrade = $('exists').value; saveCfg(); render(); fillSettings(); });
  $('setreset').addEventListener('click', function () {
    var b = $('setreset');
    if (!b.dataset.armed) { b.dataset.armed = '1'; b.textContent = 'Press again to reset every setting'; setTimeout(function () { delete b.dataset.armed; b.textContent = 'Reset all settings to defaults'; }, 5000); return; }
    var keep = { driveAcct: cfg.driveAcct };
    Object.keys(DEF).forEach(function (k) { cfg[k] = DEF[k]; }); cfg.existsNormal = 'version'; cfg.existsGrade = 'skip'; cfg.driveAcct = keep.driveAcct; saveCfg();
    Object.keys(BIND).forEach(function (id) { var el = $(id); if (el) writeEl(el, cfg[BIND[id]]); });
    delete b.dataset.armed; b.textContent = 'Settings reset'; render(); fillSettings();
  });
  $('autostart2').addEventListener('change', function () { cfg.autostart = $('autostart2').checked; saveCfg(); writeEl($('autostart'), cfg.autostart); });
  $('tpl').addEventListener('input', function () { var v = $('tpl').value; if (state.mode === 'normal') cfg.tplNormal = v; else cfg.tplGrade = v; saveCfg(); render(); fillSettings(); });
  each($('tokens').querySelectorAll('[data-t]'), function (b) {
    b.addEventListener('click', function () {
      var el = $('tpl'), s = typeof el.selectionStart === 'number' ? el.selectionStart : el.value.length, e = typeof el.selectionEnd === 'number' ? el.selectionEnd : s;
      if (document.activeElement !== el && !el.dataset.touched) { s = e = el.value.length; }
      var t = b.getAttribute('data-t'), before = el.value.slice(0, s);
      if (before && !/[_\- ]$/.test(before) && t.charAt(0) === '{') t = '_' + t;
      el.value = before + t + el.value.slice(e); el.dataset.touched = '1';
      el.dispatchEvent(new Event('input')); el.focus(); el.setSelectionRange(before.length + t.length, before.length + t.length);
    });
  });
  $('tpl').addEventListener('click', function () { $('tpl').dataset.touched = '1'; });
  $('tplreset').addEventListener('click', function () { if (state.mode === 'normal') cfg.tplNormal = DEF.tplNormal; else cfg.tplGrade = DEF.tplGrade; $('tpl').value = tpl(); saveCfg(); render(); fillSettings(); });
  // one accordion section open at a time
  each($('acc').children, function (d) { d.addEventListener('toggle', function () { if (d.open) each($('acc').children, function (o) { if (o !== d) o.open = false; }); }); });
  $('gear').addEventListener('click', function () { showTab(state.tab === 'settings' ? 'export' : 'settings'); });
  $('outline').addEventListener('click', function () { showTab('settings'); });
  $('setback').addEventListener('click', function () { showTab('export'); });
  $('setdone').addEventListener('click', function () { showTab('export'); });

  // ---------- wiring ----------
  $('mode').addEventListener('change', function () {
    if (state.busy) { $('mode').value = state.pick; return; }
    state.pick = $('mode').value; if (state.info) store('etype:' + state.info.projectPath, state.pick === 'auto' ? null : state.pick);
    applyType(); status('status', '');
    if (state.info) { loadOutDir(); showOutDir(); }
    refresh();
  });
  $('scope').addEventListener('change', function () { if (state.busy) { $('scope').value = state.scope; return; } state.scope = $('scope').value; refresh(); });
  $('nscope').addEventListener('change', function () { if (state.busy) { $('nscope').value = state.nscope; return; } state.nscope = $('nscope').value; store('opt:nscope', state.nscope); refresh(); });
  $('speed').addEventListener('change', function () { if (state.busy) { $('speed').value = cfg.speedMode; return; } cfg.speedMode = $('speed').value; saveCfg(); render(); });
  $('selall').addEventListener('click', function () { if (state.busy) return; var allOn = state.plan.every(function (p) { return p.on; }); state.plan.forEach(function (p) { state.off[p.key] = allOn; }); render(); });
  $('selactive').addEventListener('click', function () { if (state.busy || !state.info) return; state.plan.forEach(function (p) { state.off[p.key] = p.seqId !== state.info.activeId; }); render(); });
  $('refresh').addEventListener('click', function () { refresh().then(checkGamma); });
  $('browse').addEventListener('click', async function () {
    if (!state.info || state.busy) return;
    var picked = await evalJsx('ugPickFolder(' + q(fs.existsSync(state.outDir) ? state.outDir : path.dirname(state.outDir)) + ')');
    if (picked && picked !== 'EvalScript error.') { state.outDir = picked; store('out:' + state.info.projectPath, picked); showOutDir(); render(); }
  });
  $('resetdir').addEventListener('click', function () { if (!state.info || state.busy) return; store('out:' + state.info.projectPath, null); loadOutDir(); showOutDir(); render(); });
  $('reveal').addEventListener('click', function () { openPath(state.outDir); });
  $('go').addEventListener('click', run);
  $('toqc').addEventListener('click', checkAll);
  $('qrun').addEventListener('click', function () { state.qcItems.forEach(function (it) { if (it.state === 'missing' && fs.existsSync(it.file)) it.state = 'rendered'; }); checkAll(); });
  $('qdeliver').addEventListener('click', function () { showTab('deliver'); });
  $('driveacctsel').addEventListener('change', function () {
    cfg.driveAcct = $('driveacctsel').value; saveCfg();
    if (state.info) store('drive:' + state.info.projectPath, null);
    loadDeliver();
  });
  $('drivebrowse').addEventListener('click', async function () {
    if (!state.info) return;
    var start = state.driveDir && fs.existsSync(state.driveDir) ? state.driveDir : drive ? drive.root : os.homedir();
    var picked = await evalJsx('ugPickFolder(' + q(start) + ',' + q('Choose the delivery folder (inside Google Drive)') + ')');
    if (picked && picked !== 'EvalScript error.') { state.driveDir = picked; store('drive:' + state.info.projectPath, picked); renderDeliver(); }
  });
  $('asana-task').addEventListener('input', function () { if (state.info) store('task:' + state.info.projectPath, $('asana-task').value); });
  $('handoff').addEventListener('click', handoff);
  if (F) {
    $('fio-connect').addEventListener('click', fioConnect);
    $('fio-out').addEventListener('click', function () { F.disconnect(); fio.projects = null; fioNote('Disconnected.'); renderDeliver(); });
    $('fio-keys').addEventListener('click', function () { fio.keys = !fio.keys; renderFio(); });
    $('fio-proj').addEventListener('change', fioPick);
    $('fio-folder').addEventListener('change', fioPick);
    ['fio-id', 'fio-secret'].forEach(function (id) { $(id).addEventListener('change', function () { F.set(id === 'fio-id' ? { clientId: $(id).value.trim() } : { clientSecret: $(id).value.trim() }); renderFio(); }); });
  }
  $('gammafix').addEventListener('click', fixGamma);
  $('gammax').addEventListener('click', function () { if (state.info) state.gammaHidden[state.info.projectPath] = true; $('gamma').hidden = true; });
  $('updatebtn').addEventListener('click', applyUpdate);
  $('probestate').textContent = Q.FFPROBE && Q.FFMPEG ? 'ffmpeg found: QC, Social and Review pack work' : 'ffmpeg missing: QC, Social and Review pack need it (brew install ffmpeg)';
  $('probestate').className = 'chip ' + (Q.FFPROBE && Q.FFMPEG ? 'ok' : 'warn');

  // notice a project switch within ~3 s even when the panel is not focused (Auto 1.96 runs before any edit)
  setInterval(async function () {
    if (state.busy || document.hidden === undefined) return;
    var p = await evalJsx('ugProjectPath()');
    if (p && (!state.info || state.info.projectPath !== p)) refresh();
  }, 3000);
  var lastFocus = 0;
  window.addEventListener('focus', function () { var t = Date.now(); if (state.busy || t - lastFocus < 1500) return; lastFocus = t; refresh(); });

  // ---------- Undo / Redo (Premiere's own history) ----------
  var histTimer = 0;
  async function history(dir) {
    var r = await evalJsx('uaiHistory(' + JSON.stringify(dir) + ')'), el = $('hmsg');
    var ok = /^OK:/.test(r), moved = ok ? r.slice(3) : '0';
    el.textContent = !ok ? 'Undo not available' : moved === '0' ? 'Nothing to ' + dir : (dir === 'undo' ? 'Undone' : 'Redone');
    el.className = 'hmsg' + (ok && moved !== '0' ? ' on' : '');
    clearTimeout(histTimer); histTimer = setTimeout(function () { el.textContent = ''; el.className = 'hmsg'; }, 2200);
    if (ok && moved !== '0') refresh();
  }
  $('hundo').addEventListener('click', function () { history('undo'); });
  $('hredo').addEventListener('click', function () { history('redo'); });
  document.addEventListener('keydown', function (ev) {
    if (!(ev.metaKey || ev.ctrlKey) || String(ev.key).toLowerCase() !== 'z') return;
    var t = ev.target && ev.target.tagName;
    if (t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
    ev.preventDefault(); history(ev.shiftKey ? 'redo' : 'undo');
  });

  // ---------- About: New updates (latest open, older ones fold) ----------
  (function renderUpdates() {
    var box = $('updates'); if (!box) return;
    var log; try { log = JSON.parse(fs.readFileSync(path.join(EXT_DIR, 'changelog.json'), 'utf8')); } catch (e) { box.textContent = 'No update history in this install.'; return; }
    box.innerHTML = '';
    (log.entries || []).forEach(function (e, i) {
      var d = new Date(e.date), card = document.createElement(i === 0 ? 'div' : 'details');
      card.className = 'upd' + (i === 0 ? ' latest' : '');
      var head = document.createElement(i === 0 ? 'div' : 'summary'); head.className = 'uh'; head.innerHTML = '<b></b><span></span>';
      head.querySelector('b').textContent = 'v' + e.version + (i === 0 ? ' · installed' : '');
      head.querySelector('span').textContent = isNaN(d) ? e.date : d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ', ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      card.appendChild(head);
      (e.changes || []).forEach(function (c) {
        var row = document.createElement('div'); row.className = 'uc';
        row.innerHTML = '<span class="w"></span><span class="b"></span><span class="n"></span>';
        row.children[0].textContent = c.what; row.children[1].textContent = c.before; row.children[2].textContent = c.now;
        card.appendChild(row);
      });
      box.appendChild(card);
    });
  })();

  checkUpdate();
  syncMode();
  refresh();
})();
