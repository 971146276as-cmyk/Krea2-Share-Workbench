import http from 'node:http';
import { open, readFile, stat, lstat, realpath } from 'node:fs/promises';
import { basename, resolve, extname, join } from 'node:path';
import { spawn } from 'node:child_process';
import { project } from './jobs.js';
import { Library, issue, types } from './library.js';
import { EDITION, localStudioUrl } from './config.js';

const assets = new Map([
  ['/', ['index.html','text/html']], ['/app.css', ['app.css','text/css']],
  ['/app.js',['app.js','text/javascript']], ['/icons.js',['icons.js','text/javascript']],
  ['/layout.js',['layout.js','text/javascript']], ['/cinema.js',['cinema.js','text/javascript']], ['/mark.svg',['mark.svg','image/svg+xml']],
]);
function attachment(path) {
  const name = basename(path);
  const fallback = name.replace(/[^a-zA-Z0-9 ._()-]+/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => '%'+c.charCodeAt(0).toString(16).toUpperCase());
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}
export function rangeOf(text, length) {
  if (!text) return null;
  const m = /^bytes=(\d*)-(\d*)$/i.exec(text);
  if (!m || (!m[1] && !m[2])) return false;
  const start = m[1] ? Number(m[1]) : Math.max(0, length - Number(m[2]));
  const end = !m[1] || !m[2] ? length - 1 : Math.min(length-1, Number(m[2]));
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= length) return false;
  return {start, end};
}
async function stream(req, res, path, mime, immutable = false, ranged = false) {
  const handle = await open(path, 'r').catch(() => { throw issue('文件不可用，请刷新素材库', 404); });
  try {
    const {size} = await handle.stat();
    const range = ranged && req.headers.range ? rangeOf(req.headers.range, size) : null;
    if (ranged) res.setHeader('Accept-Ranges', 'bytes');
    if (range === false) {
      res.writeHead(416, {'Content-Range': `bytes */${size}`});
      res.end();
      return;
    }
    if (range) res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    if (immutable) res.setHeader('Cache-Control', 'private,max-age=31536000,immutable');
    res.writeHead(range ? 206 : 200, {'Content-Type': mime, 'Content-Length': range ? range.end - range.start + 1 : size});
    if (req.method === 'HEAD' || res.destroyed) { res.end(); return; }
    const file = handle.createReadStream({...range, autoClose: false});
    await new Promise(finish => {
      file.once('error', () => { res.destroy(); finish(); });
      res.once('close', () => { file.destroy(); finish(); });
      file.pipe(res);
    });
  } finally { await handle.close(); }
}
function json(res, data, code = 200) {
  res.writeHead(code, {'Content-Type':'application/json; charset=utf-8'});
  res.end(JSON.stringify(data));
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json') || req.headers['x-cinema'] !== '1') throw issue('需要从本机应用发起', 403);
  let text = '';
  req.setEncoding('utf8');
  for await (const part of req) {
    text += part;
    if (text.length > 262144) throw issue('请求过长', 413);
  }
  try { return JSON.parse(text || '{}') || {}; } catch { throw issue('无效的请求内容'); }
}
async function reveal(path) {
  if (process.platform !== 'win32') throw issue('此功能需要 Windows 资源管理器');
  const explorer = resolve(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
  await stat(explorer);
  await new Promise((ok, fail) => {
    const child = spawn(explorer, ['/select,', path], {stdio:'ignore', detached:true, windowsHide:false});
    child.once('error', fail);
    child.once('spawn', () => { child.unref(); ok(); });
  });
}

export function createCinema(options = {}) {
  const studioUrl=localStudioUrl(options.studioUrl || 'http://127.0.0.1:3819');
  let lib, listing, revision;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'");
    try {
      const host = req.headers.host;
      const port = req.socket.localPort;
      if (![ `127.0.0.1:${port}`, `localhost:${port}` ].includes(host) ||
          (req.headers.origin && req.headers.origin !== `http://${host}`) || req.headers['sec-fetch-site'] === 'cross-site') {
        throw issue('仅允许来自本机影院的请求', 403);
      }
      const url = new URL(req.url, `http://${host}`);
      const route = url.pathname;
      if (route === '/health' && req.method === 'GET') return json(res, {ok:true, edition:EDITION, app:'krea2-share-nightfall', pid:process.pid, port, studioUrl, stateId:options.stateId || null});
      if (!lib) throw issue('本机夜幕服务正在启动',503);
      if (req.method === 'POST') {
        if (route === '/api/clipboard' && req.headers.origin !== `http://${host}`) {
          throw issue('请从本机影院复制原件', 403);
        }
        const input = await body(req);
        if (route === '/api/clipboard') return json(res, await lib.copyItems(input, options.clipboardFn));
        if (route === '/api/scan') { lib.scan(); return json(res, lib.status()); }
        if (route === '/api/roots') { await lib.addRoot(input.path); return json(res, lib.status(), 201); }
        if (route === '/api/delete') {
          const ids = Array.isArray(input.ids) ? input.ids : input.id ? [input.id] : [];
          return json(res, await lib.deleteItems(ids, options.recycleFn ? { recycleFn: options.recycleFn } : undefined));
        }
        if (route === '/api/basket/delete') {
          return json(res, await lib.deleteBasket(options.recycleFn ? { recycleFn: options.recycleFn } : undefined));
        }
        if (!/^[a-f0-9]{32}$/.test(input.id)) throw issue('无效的作品编号');
        if (route === '/api/mark') return json(res, lib.mark(input.id, input.field, input.value));
        if (route === '/api/reveal') {
          await reveal(await lib.source(lib.get(input.id)));
          return json(res, {ok:true});
        }
        if (route === '/api/send-to-studio') {
          const item = lib.get(input.id);
          const filePath = await lib.source(item);
          if (!/\.(png|jpe?g|webp)$/i.test(filePath)) throw issue('目前仅支持将 PNG / JPG / WebP 图片发送到创作工作台', 400);
          const info=await stat(filePath);
          if (!info.isFile() || info.size>20*1024*1024) throw issue('只支持将 20 MiB 以内的图片发送到工作台',413);
          const bytes = await readFile(filePath);
          if (bytes.length>20*1024*1024) throw issue('图片过大',413);
          const mode = input.mode === 'bgcard' ? 'bgcard' : 'import';
          let reply;
          try {
            reply = await (options.studioFetch || fetch)(studioUrl + '/comfy-workbench/photo-cards/handoff', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ filename: basename(filePath), mode, pngBase64: bytes.toString('base64') }),
              signal: AbortSignal.timeout(15000), redirect:'error',
            });
          } catch {
            throw issue('无法连接已配置的创作工作台，请先启动分享版工作台', 503);
          }
          const payload = await reply.json().catch(() => null);
          if (!reply.ok || !payload?.ok) throw issue(payload?.error || `创作工作台返回错误 (HTTP ${reply.status})`, 502);
          // Never trust an upstream navigation URL; reconstruct a local handoff link.
          const token=typeof payload.token==='string' && /^[a-f0-9]{16,64}$/i.test(payload.token) ? payload.token : '';
          const openUrl=token ? studioUrl+'/?handoff='+encodeURIComponent(token) : null;
          return json(res, {...payload, openUrl});
        }
        throw issue('此操作不可用',404);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') throw issue('此操作不可用',405);
      if (assets.has(route)) {
        const [name, mime] = assets.get(route);
        return await stream(req, res, join(project, 'public', name), mime + '; charset=utf-8');
      }
      if (route === '/api/status') return json(res, lib.status());
      if (route === '/api/library') {
        if (revision !== lib.revision) {
          listing = JSON.stringify(lib.list());
          revision = lib.revision;
        }
        res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'});
        return res.end(listing);
      }
      if (route === '/api/search') return json(res, lib.matches(url.searchParams.get('q') || ''));
      if (route === '/api/basket.txt') {
        const rows = lib.s.export.all();
        res.setHeader('Content-Type','text/plain; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="cinema-review.txt"; filename*=UTF-8''${encodeURIComponent('待清理清单')}.txt`);
        return res.end('\ufeff' + rows.map(row => row.path + '\r\n').join(''));
      }
      const match = /^\/(api\/item|thumb|media)\/([a-f0-9]{32})$/.exec(route);
      if (!match) throw issue('没有此内容',404);
      if (match[1] === 'api/item') {
        const item = lib.get(match[2]);
        lib.readers.prioritize(item.key);
        return json(res, item);
      }
      const item = lib.s.source.get(match[2]);
      if (!item) throw issue('没有找到作品，请刷新素材库', 404);
      const versioned = url.searchParams.get('v') === item.key;
      if (match[1] === 'thumb') {
        if (!lib.cached.has(item.key)) {
          const source=await lib.source(item);
          if (item.kind==='image' && !lib.mediaSupport.images) return await stream(req,res,source,types.get(extname(source).toLowerCase()),versioned);
        }
        if (!await lib.ensureCover(item)) throw issue('无法读取封面；可安装可选媒体依赖', 422);
        const cover=join(lib.cache,item.key+'.webp');
        const info=await lstat(cover).catch(()=>null);
        if(!info?.isFile() || info.isSymbolicLink() || info.nlink!==1 || resolve(await realpath(cover))!==resolve(cover)) throw issue('封面缓存不可用',422);
        return await stream(req, res, cover, 'image/webp', versioned);
      }
      const download = url.searchParams.get('download') === '1';
      const path = download ? await lib.shareSource(item) : await lib.source(item);
      if (download) res.setHeader('Content-Disposition', attachment(path));
      return await stream(req, res, path, types.get(extname(path).toLowerCase()), false, true);
    } catch (e) {
      if (res.headersSent || res.destroyed) return res.destroy();
      if (!e.status) console.error(e.message);
      json(res, {error:e.status ? e.message : '本机服务暂时无法读取数据'}, e.status || 500);
    }
  });
  return {
    server,
    get library() { return lib; },
    async start(port = 7880) {
      await new Promise((ok, fail) => {
        server.once('error', fail);
        server.listen(port, '127.0.0.1', ok);
      });
      try {
        lib = new Library(options);
        lib.scan();
        return `http://127.0.0.1:${server.address().port}`;
      } catch (err) { server.close(); throw err; }
    },
    async close() {
      server.closeAllConnections();
      await new Promise(done => server.close(done));
      lib?.close();
    },
  };
}
