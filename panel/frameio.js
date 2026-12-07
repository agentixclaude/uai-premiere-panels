/* UAI Smart Export — Frame.io V4 delivery (1.12.0)
   Auth:    Adobe IMS OAuth Web App (Adobe Developer Console project with the Frame.io API). Redirect URI
            http://localhost:47321/frameio/callback: the panel listens there only while you connect.
            Client ID/secret + tokens live in ~/Library/Application Support/UAI Smart Export/frameio.json (600), never in GitHub.
   Deliver: upload into the chosen project folder. A file or version stack with the same name already there = the new
            upload goes on top of it as the next version (comments stay). Then a public share link (reused when the
            asset already has one, so a replaced video keeps its link). */
(function (root) {
  var nodeReq = (typeof cep_node !== 'undefined' && cep_node.require) ? cep_node.require : (typeof require !== 'undefined' ? require : null);
  var fs = nodeReq('fs'), path = nodeReq('path'), os = nodeReq('os'), https = nodeReq('https'), http = nodeReq('http'), crypto = nodeReq('crypto'), cp = nodeReq('child_process');
  var API = 'https://api.frame.io', IMS = 'https://ims-na1.adobelogin.com';
  var PORT = 47321, REDIRECT = 'http://localhost:' + PORT + '/frameio/callback';
  var SCOPES = 'openid email profile offline_access additional_info.roles';
  var FILE = path.join(os.homedir(), 'Library', 'Application Support', 'UAI Smart Export', 'frameio.json');
  var CHUNK_PARALLEL = 3;

  // ---------- config ----------
  var cfg = null;
  function load() { if (cfg) return cfg; try { cfg = JSON.parse(fs.readFileSync(FILE, 'utf8')) || {}; } catch (e) { cfg = {}; } cfg.shares = cfg.shares || {}; return cfg; }
  function save() { fs.mkdirSync(path.dirname(FILE), { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(cfg, null, 1), { mode: 384 }); try { fs.chmodSync(FILE, 384); } catch (e) {} }
  function get() { return load(); }
  function set(patch) { load(); Object.keys(patch).forEach(function (k) { cfg[k] = patch[k]; }); save(); return cfg; }
  function isSetUp() { load(); return !!(cfg.clientId && cfg.clientSecret); }
  function isConnected() { load(); return !!(cfg.tokens && cfg.tokens.refresh_token); }
  function disconnect() { load(); delete cfg.tokens; delete cfg.user; save(); }

  // ---------- http ----------
  function request(method, url, headers, body, timeout) {
    return new Promise(function (resolve, reject) {
      var u = new URL(url), data = body === undefined || body === null ? null : (Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
      var h = Object.assign({}, headers || {}); if (data) h['Content-Length'] = data.length;
      var req = (u.protocol === 'http:' ? http : https).request({ method: method, hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: h }, function (res) {
        var chunks = []; res.on('data', function (d) { chunks.push(d); });
        res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }); });
      });
      req.setTimeout(timeout || 60000, function () { req.destroy(new Error('timed out')); });
      req.on('error', reject);
      if (data) req.write(data);
      req.end();
    });
  }
  function form(o) { return Object.keys(o).filter(function (k) { return o[k] !== undefined; }).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&'); }
  async function tokenCall(params) {
    load();
    var r = await request('POST', IMS + '/ims/token/v3', { 'Content-Type': 'application/x-www-form-urlencoded' }, form(Object.assign({ client_id: cfg.clientId, client_secret: cfg.clientSecret }, params)), 30000);
    var j = {}; try { j = JSON.parse(r.text); } catch (e) {}
    if (r.status !== 200 || !j.access_token) throw new Error('Adobe sign-in failed: ' + (j.error_description || j.error || ('HTTP ' + r.status)));
    cfg.tokens = { access_token: j.access_token, refresh_token: j.refresh_token || (cfg.tokens && cfg.tokens.refresh_token), expires_at: Date.now() + (Number(j.expires_in) || 86400) * 1000 };
    save();
    return cfg.tokens.access_token;
  }
  async function token(force) {
    load();
    if (!isConnected()) throw new Error('Frame.io is not connected: press Connect.');
    if (!force && cfg.tokens.access_token && cfg.tokens.expires_at - Date.now() > 120000) return cfg.tokens.access_token;
    try { return await tokenCall({ grant_type: 'refresh_token', refresh_token: cfg.tokens.refresh_token }); }
    catch (e) { throw new Error('Frame.io sign-in expired: press Connect again. (' + e.message + ')'); }
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // JSON API call with refresh on 401 and wait on 429 (shares and version stacks allow 10 calls a minute)
  async function api(method, p, body) {
    var url = /^https?:/.test(p) ? p : API + (p.charAt(0) === '/' ? '' : '/') + p;
    for (var attempt = 0; attempt < 6; attempt++) {
      var t = await token(attempt > 0 && api.last === 401);
      var r = await request(method, url, Object.assign({ Authorization: 'Bearer ' + t, Accept: 'application/json' }, body ? { 'Content-Type': 'application/json' } : {}), body, 60000);
      api.last = r.status;
      if (r.status === 401 && attempt === 0) continue;
      if (r.status === 429 || r.status >= 500) {
        var wait = Math.min(65, Number(r.headers['retry-after']) || [5, 15, 30, 60, 60][attempt] || 60);
        if (api.onWait) api.onWait(wait, r.status);
        await sleep(wait * 1000); continue;
      }
      var j = null; try { j = r.text ? JSON.parse(r.text) : {}; } catch (e) { j = { raw: r.text }; }
      if (r.status >= 300) {
        var msg = j && j.errors ? j.errors.map(function (x) { return x.detail || x.title || JSON.stringify(x); }).join('; ') : j && (j.message || j.error) || r.text.slice(0, 200);
        var err = new Error(method + ' ' + url.replace(API, '') + ' → ' + r.status + (msg ? ': ' + msg : '')); err.status = r.status; throw err;
      }
      return j;
    }
    throw new Error('Frame.io kept refusing (' + api.last + '): try again in a minute.');
  }
  async function all(p) {     // follow links.next
    var out = [], next = p + (p.indexOf('?') < 0 ? '?' : '&') + 'page_size=100', guard = 0;
    while (next && guard++ < 50) { var j = await api('GET', next); out = out.concat(j.data || []); next = j.links && j.links.next ? j.links.next : null; }
    return out;
  }

  // ---------- connect (OAuth Web App, loopback redirect) ----------
  var server = null;
  function connect(onStatus) {
    load();
    if (!isSetUp()) return Promise.reject(new Error('Paste the Client ID and Client secret first.'));
    if (server) { try { server.close(); } catch (e) {} server = null; }
    var state = crypto.randomBytes(16).toString('hex');
    return new Promise(function (resolve, reject) {
      var done = false, timer = null;
      var finish = function (err, val) { if (done) return; done = true; clearTimeout(timer); setTimeout(function () { try { server.close(); } catch (e) {} server = null; }, 500); if (err) reject(err); else resolve(val); };
      server = http.createServer(async function (req, res) {
        var u = new URL(req.url, 'http://localhost:' + PORT);
        if (u.pathname !== '/frameio/callback') { res.writeHead(404); res.end(); return; }
        var page = function (ok, text) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><meta charset="utf-8"><title>Frame.io</title><body style="font:15px -apple-system,sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:90vh"><div><h2 style="color:' + (ok ? '#7ad67a' : '#ff8a80') + '">' + (ok ? 'Frame.io connected' : 'Frame.io not connected') + '</h2><p>' + text + '</p></div>'); };
        if (u.searchParams.get('state') !== state) { page(false, 'This sign-in link is old. Press Connect in the panel again.'); return; }
        if (u.searchParams.get('error')) { page(false, u.searchParams.get('error_description') || u.searchParams.get('error')); finish(new Error(u.searchParams.get('error_description') || u.searchParams.get('error'))); return; }
        try {
          await tokenCall({ grant_type: 'authorization_code', code: u.searchParams.get('code'), redirect_uri: REDIRECT });
          var me = await api('GET', '/v4/me'); cfg.user = { name: (me.data || {}).name || '', email: (me.data || {}).email || '' }; save();
          page(true, 'Signed in as ' + (cfg.user.name || cfg.user.email) + '. You can close this tab and go back to Premiere.');
          finish(null, cfg.user);
        } catch (e) { page(false, String(e.message).replace(/</g, '&lt;')); finish(e); }
      });
      server.on('error', function (e) { finish(new Error(e.code === 'EADDRINUSE' ? 'Port ' + PORT + ' is busy: close other Smart Export panels and try again.' : e.message)); });
      server.listen(PORT, function () {
        var url = IMS + '/ims/authorize/v2?' + form({ client_id: cfg.clientId, redirect_uri: REDIRECT, scope: SCOPES, response_type: 'code', state: state });
        cp.execFile('/usr/bin/open', [url]);
        if (onStatus) onStatus('Sign in with Adobe in the browser…');
      });
      timer = setTimeout(function () { finish(new Error('No sign-in within 5 minutes. Press Connect again.')); }, 300000);
    });
  }

  // ---------- browse ----------
  async function accounts() { return (await api('GET', '/v4/accounts')).data || []; }
  async function workspaces(acc) { return all('/v4/accounts/' + acc + '/workspaces'); }
  async function projects(acc, ws) { return all('/v4/accounts/' + acc + '/workspaces/' + ws + '/projects'); }
  async function projectsAll(acc) {    // every project the user can see, with its workspace name
    var out = [], wss = await workspaces(acc);
    for (var i = 0; i < wss.length; i++) { var ps = await projects(acc, wss[i].id); ps.forEach(function (p) { p.workspace_name = wss[i].name; out.push(p); }); }
    return out;
  }
  async function project(acc, id) { return (await api('GET', '/v4/accounts/' + acc + '/projects/' + id)).data; }
  async function subfolders(acc, folder) { return all('/v4/accounts/' + acc + '/folders/' + folder + '/folders'); }
  async function children(acc, folder) { return all('/v4/accounts/' + acc + '/folders/' + folder + '/children'); }
  async function createFolder(acc, parent, name) { return (await api('POST', '/v4/accounts/' + acc + '/folders/' + parent + '/folders', { data: { name: name } })).data; }
  async function folderPath(acc, folder, parts) {     // find or create a/b/c under a folder
    var cur = folder;
    for (var i = 0; i < parts.length; i++) {
      var name = parts[i], hit = (await subfolders(acc, cur)).filter(function (f) { return f.name.toLowerCase() === name.toLowerCase(); })[0];
      cur = hit ? hit.id : (await createFolder(acc, cur, name)).id;
    }
    return cur;
  }

  // ---------- upload ----------
  function putChunk(url, file, start, size, type) {
    return new Promise(function (resolve, reject) {
      var u = new URL(url);
      var req = (u.protocol === 'http:' ? http : https).request({ method: 'PUT', hostname: u.hostname, port: u.port || undefined, path: u.pathname + u.search, headers: { 'Content-Type': type, 'Content-Length': size, 'x-amz-acl': 'private' } }, function (res) {
        var t = ''; res.on('data', function (d) { t += d; }); res.on('end', function () { if (res.statusCode >= 200 && res.statusCode < 300) resolve(); else reject(new Error('upload part HTTP ' + res.statusCode + ' ' + t.slice(0, 120))); });
      });
      req.setTimeout(600000, function () { req.destroy(new Error('upload part timed out')); });
      req.on('error', reject);
      fs.createReadStream(file, { start: start, end: start + size - 1 }).on('error', reject).pipe(req);
    });
  }
  async function uploadFile(acc, folder, file, onProgress) {
    var size = fs.statSync(file).size, name = path.basename(file);
    var f = (await api('POST', '/v4/accounts/' + acc + '/folders/' + folder + '/files/local_upload', { data: { name: name, file_size: size } })).data;
    var urls = f.upload_urls || [], type = f.media_type || 'video/mp4', jobs = [], off = 0, sent = 0;
    urls.forEach(function (u, i) { var s = Number(u.size) || Math.ceil(size / urls.length); s = Math.min(s, size - off); jobs.push({ url: u.url, start: off, size: s, i: i }); off += s; });
    if (off !== size) throw new Error('upload parts cover ' + off + ' of ' + size + ' bytes');
    var next = 0;
    var worker = async function () {
      while (next < jobs.length) {
        var j = jobs[next++], tries = 0;
        for (;;) { try { await putChunk(j.url, file, j.start, j.size, type); break; } catch (e) { if (++tries >= 3) throw e; await sleep(3000 * tries); } }
        sent += j.size; if (onProgress) onProgress(sent / size);
      }
    };
    var ws = []; for (var k = 0; k < Math.min(CHUNK_PARALLEL, jobs.length); k++) ws.push(worker());
    await Promise.all(ws);
    for (var w = 0; w < 60; w++) {     // up to ~3 min for Frame.io to see the whole file
      var st = (await api('GET', '/v4/accounts/' + acc + '/files/' + f.id + '/status')).data || {};
      if (st.upload_complete) break;
      if (st.upload_failed) throw new Error('Frame.io marked the upload of ' + name + ' as failed');
      await sleep(3000);
    }
    return f;
  }

  // ---------- version + share ----------
  async function stackOnTop(acc, folder, existing, fileId) {
    var vsId;
    if (existing.type === 'version_stack') {
      await api('PATCH', '/v4/accounts/' + acc + '/files/' + fileId + '/move', { data: { parent_id: existing.id } });
      vsId = existing.id;
    } else {
      vsId = (await api('POST', '/v4/accounts/' + acc + '/folders/' + folder + '/version_stacks', { data: { file_ids: [existing.id, fileId] } })).data.id;
    }
    try { await api('PATCH', '/v4/accounts/' + acc + '/version_stacks/' + vsId + '/versions', { data: { move_to: 'top', target_file_id: fileId } }); } catch (e) { if (e.status !== 422) console.warn('reorder', e.message); }
    var n = 0; try { n = (await all('/v4/accounts/' + acc + '/version_stacks/' + vsId + '/children')).length; } catch (e) {}
    return { id: vsId, versions: n };
  }
  async function liveShare(acc, sh) {
    if (!sh || !sh.id) return null;
    try { var s = (await api('GET', '/v4/accounts/' + acc + '/shares/' + sh.id)).data; return s && s.enabled !== false && s.short_url ? s : null; } catch (e) { return null; }
  }
  async function shareFor(acc, projectId, assetId, name, oldAssetId) {
    load();
    var s = await liveShare(acc, cfg.shares[assetId]);
    if (s) return s.short_url;
    var old = oldAssetId ? await liveShare(acc, cfg.shares[oldAssetId]) : null;
    if (old) {     // the old file had a link: point that same link at the version stack
      try {
        await api('POST', '/v4/accounts/' + acc + '/shares/' + old.id + '/assets', { data: { asset_id: assetId } });
        try { await api('DELETE', '/v4/accounts/' + acc + '/shares/' + old.id + '/assets/' + oldAssetId); } catch (e) {}
        cfg.shares[assetId] = { id: old.id, url: old.short_url }; save();
        return old.short_url;
      } catch (e) { console.warn('reuse share', e.message); }
    }
    var created = (await api('POST', '/v4/accounts/' + acc + '/projects/' + projectId + '/shares', { data: {
      type: 'asset', name: name, access: 'public', asset_ids: [assetId], enabled: true, commenting_enabled: true,
      downloading_enabled: true, show_all_asset_versions: false } })).data;
    cfg.shares[assetId] = { id: created.id, url: created.short_url }; save();
    return created.short_url;
  }
  // one file: upload, put on top of a same-named file/stack, share link
  async function deliver(opts, file, onProgress) {
    var acc = opts.accountId, folder = opts.folderId, name = path.basename(file);
    var existing = (await children(acc, folder)).filter(function (x) { return (x.type === 'file' || x.type === 'version_stack') && String(x.name).toLowerCase() === name.toLowerCase(); })[0] || null;
    var f = await uploadFile(acc, folder, file, onProgress);
    var assetId = f.id, versions = 1, viewUrl = f.view_url;
    if (existing) { var vs = await stackOnTop(acc, folder, existing, f.id); assetId = vs.id; versions = vs.versions || 2; }
    var url = opts.share === false ? '' : await shareFor(acc, opts.projectId, assetId, name, existing ? existing.id : null);
    return { name: name, fileId: f.id, assetId: assetId, replaced: !!existing, versions: versions, url: url, viewUrl: viewUrl };
  }

  var apiOut = { FILE: FILE, REDIRECT: REDIRECT, PORT: PORT, get: get, set: set, isSetUp: isSetUp, isConnected: isConnected, connect: connect, disconnect: disconnect,
    api: api, accounts: accounts, workspaces: workspaces, projects: projects, projectsAll: projectsAll, project: project, subfolders: subfolders,
    children: children, createFolder: createFolder, folderPath: folderPath, uploadFile: uploadFile, deliver: deliver, _request: request, _set: function (o) { if (o.API) API = o.API; if (o.IMS) IMS = o.IMS; if (o.FILE) { FILE = o.FILE; cfg = null; } } };
  if (typeof module !== 'undefined' && module.exports) module.exports = apiOut;
  if (typeof window !== 'undefined') window.UAIFrameio = apiOut; else if (root) root.UAIFrameio = apiOut;
})(this);
