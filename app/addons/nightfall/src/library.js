import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, readdirSync } from 'node:fs';
import { readdir, stat, realpath, unlink } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { setImmediate as yieldLoop } from 'node:timers/promises';
import { JobQueue, project } from './jobs.js';

export const DEFAULT_ROOT = null;
export const types = new Map(Object.entries({
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4',
}));
const VERSION = 'graph2';
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const keyPath = p => process.platform === 'win32' ? normalize(p).toLowerCase() : normalize(p);
export function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
export function issue(message, status = 400) { return Object.assign(new Error(message), {status}); }
export function cacheKey(item) { return hash(`${item.id}:${item.bytes}:${item.mtime}:v1`); }

// FileDrop is a list of original file paths. Keep filenames out of the command
// line, of error responses, and of any intermediate files on disk.
export async function copyFilesToClipboard(paths) {
  if (process.platform !== 'win32') throw issue('复制原件需要 Windows 系统剪贴板', 501);
  const script = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
[void][System.Reflection.Assembly]::Load('System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089')
[string[]]$paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$files = [System.Collections.Specialized.StringCollection]::new()
foreach ($path in $paths) {
  if (-not [System.IO.File]::Exists($path)) { exit 4 }
  [void]$files.Add($path)
}
[System.Windows.Forms.Clipboard]::SetFileDropList($files)
[Console]::Out.Write($files.Count)
`.trim();
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await new Promise((resolveCopy, reject) => {
    const unavailable = () => reject(issue('无法写入 Windows 剪贴板，请稍后重试', 503));
    const child = execFile(exe, ['-NoLogo','-NoProfile','-NonInteractive','-STA','-Command',script],
      {windowsHide:true, encoding:'utf8', timeout:15000, maxBuffer:65536}, (err, out) => {
        if (err?.code === 4) return reject(issue('原件已离线，请重新扫描', 404));
        if (err || out.trim() !== String(paths.length)) return unavailable();
        resolveCopy();
      });
    child.stdin.on('error', unavailable);
    child.stdin.end(JSON.stringify(paths), 'utf8');
  });
}

export async function recycleFiles(paths) {
  if (!paths.length) return { deleted: [], failed: [] };
  if (process.platform !== 'win32') throw issue('本分享版只支持 Windows 回收站，未删除任何原件',501);
  const psScript = `
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName Microsoft.VisualBasic
$raw = [Console]::In.ReadToEnd()
# Windows PowerShell 5.1 emits an entire JSON array as one pipeline object.
# Assign directly so each iteration receives one path, including singletons.
[string[]]$items = ConvertFrom-Json -InputObject $raw -ErrorAction Stop
$deleted = @()
$failed = @()
foreach ($p in $items) {
  if (-not (Test-Path -LiteralPath $p)) { $deleted += [string]$p; continue }
  $ok = $false; $err = ''
  for ($try = 0; $try -lt 4 -and -not $ok; $try++) {
    try {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin')
      $ok = $true
    } catch {
      $err = $_.Exception.Message
      Start-Sleep -Milliseconds 180
    }
  }
  if ($ok) { $deleted += [string]$p } else { $failed += [PSCustomObject]@{ path = [string]$p; error = [string]$err } }
}
[PSCustomObject]@{ deleted = @($deleted); failed = @($failed) } | ConvertTo-Json -Depth 4 -Compress
`.trim();
  return await new Promise((ok, fail) => {
    const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', psScript], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '', err = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.once('error', fail);
    child.once('close', code => {
      if (code !== 0) return fail(issue(err.trim() || '调用 Windows 回收站失败', 500));
      try {
        const parsed = JSON.parse(out.trim() || '{}');
        ok({
          deleted: Array.isArray(parsed.deleted) ? parsed.deleted : parsed.deleted ? [parsed.deleted] : [],
          failed: Array.isArray(parsed.failed) ? parsed.failed : parsed.failed ? [parsed.failed] : [],
        });
      } catch {
        fail(issue('解析回收站删除结果失败', 500));
      }
    });
    child.stdin.end(JSON.stringify(paths), 'utf8');
  });
}

async function walk(root, skip) {
  const files = [];
  const pending = [root];
  let unreadable = 0;
  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try { entries = await readdir(dir, {withFileTypes: true}); }
    catch (err) { if (dir === root) throw err; unreadable++; continue; }
    for (let i = 0; i < entries.length; i += 64) {
      await Promise.all(entries.slice(i, i + 64).map(async entry => {
        if (entry.isSymbolicLink()) return;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skip(path) && entry.name !== '90_待清理回收篮') pending.push(path);
          return;
        }
        const mime = types.get(extname(path).toLowerCase());
        if (!entry.isFile() || !mime) return;
        try {
          const s = await stat(path);
          if (!s.size) return;
          const item = {id: hash(keyPath(path)), root, path, name: entry.name,
            bytes: s.size, mtime: Math.trunc(s.mtimeMs), kind: mime.split('/')[0]};
          item.key = cacheKey(item);
          files.push(item);
        } catch { unreadable++; }
      }));
    }
  }
  return {files, unreadable};
}

export class Library {
  constructor({data, root = DEFAULT_ROOT, fixture = false, mediaSupport = { images: true, videos: true } } = {}) {
    if (!data) throw new Error('独立影院数据目录尚未配置');
    this.data = resolve(data);
    this.cache = join(this.data, 'thumbs');
    if (!fixture && (inside(project, this.data) || inside(this.data, project))) throw new Error('数据目录必须独立于应用目录');
    mkdirSync(this.cache, {recursive: true});
    if (keyPath(realpathSync(this.data)) !== keyPath(this.data) || keyPath(realpathSync(this.cache)) !== keyPath(this.cache)) throw new Error('数据目录不能是链接');
    this.mediaSupport = mediaSupport;
    this.fixture = fixture;
    this.cached = new Set(readdirSync(this.cache).filter(s => s.endsWith('.webp')).map(s => s.slice(0, -5)));
    this.failed = new Set();
    this.waiters = new Map();
    this.db = new DatabaseSync(join(this.data, 'cinema.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=4000;
      CREATE TABLE IF NOT EXISTS sources(path TEXT PRIMARY KEY COLLATE NOCASE);
      CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY, root TEXT, path TEXT, name TEXT, bytes INTEGER,
        mtime INTEGER, kind TEXT, key TEXT, visible INTEGER DEFAULT 1, favorite INTEGER DEFAULT 0, basket INTEGER DEFAULT 0,
        width INTEGER DEFAULT 0, height INTEGER DEFAULT 0, duration REAL DEFAULT 0, family TEXT DEFAULT '其他',
        info TEXT DEFAULT '{}', terms TEXT DEFAULT '', parsed TEXT DEFAULT '', problem TEXT DEFAULT '');
      CREATE INDEX IF NOT EXISTS recency ON media(visible,mtime DESC);
      CREATE INDEX IF NOT EXISTS cleanup ON media(visible,basket);`);
    const stmt = q => this.db.prepare(q);
    this.s = {
      roots: stmt('SELECT path FROM sources ORDER BY rowid'),
      add: stmt('INSERT OR IGNORE INTO sources(path) VALUES(?)'),
      known: stmt('SELECT id,key,visible,parsed,problem FROM media WHERE root=?'),
      hide: stmt('UPDATE media SET visible=0 WHERE id=?'),
      show: stmt('UPDATE media SET visible=1 WHERE id=?'),
      upsert: stmt(`INSERT INTO media(id,root,path,name,bytes,mtime,kind,key,terms) VALUES(?,?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET root=excluded.root,path=excluded.path,name=excluded.name,bytes=excluded.bytes,
        mtime=excluded.mtime,kind=excluded.kind,key=excluded.key,terms=excluded.terms,visible=1,parsed='',problem='',
        width=0,height=0,duration=0,family='其他',info='{}'`),
      update: stmt(`UPDATE media SET width=?,height=?,duration=?,family=?,info=?,terms=?,parsed=?,problem=? WHERE id=? AND key=?`),
      list: stmt(`SELECT id,name,bytes,mtime,kind,key,width,height,duration,family,favorite,basket,problem FROM media
                  WHERE visible=1 ORDER BY mtime DESC, id`),
      source: stmt('SELECT id,path,root,kind,key FROM media WHERE id=? AND visible=1'),
      info: stmt('SELECT id,path,root,name,mtime,bytes,kind,key,width,height,duration,family,favorite,basket,info,problem FROM media WHERE id=? AND visible=1'),
      favorite: stmt('UPDATE media SET favorite=? WHERE id=? AND visible=1'),
      basket: stmt('UPDATE media SET basket=? WHERE id=? AND visible=1'),
      remove: stmt('DELETE FROM media WHERE id=?'),
      basketIds: stmt('SELECT id FROM media WHERE visible=1 AND basket=1 ORDER BY mtime DESC, id'),
      export: stmt('SELECT path,bytes,mtime FROM media WHERE visible=1 AND basket=1 ORDER BY path'),
      totals: stmt(`SELECT count(*) total,coalesce(sum(kind='video'),0) videos,coalesce(sum(favorite),0) favorites,
        coalesce(sum(basket),0) basket,coalesce(sum(problem!=''),0) errors FROM media WHERE visible=1`),
    };
    if (root) {
      if (!isAbsolute(root)) throw issue('素材目录需要完整路径');
      const canonical = realpathSync(root);
      if ((!fixture && inside(project, canonical)) || inside(this.data, canonical)) throw issue('不能将应用及其缓存添加为素材库');
      if (!this.roots().some(p => inside(p, canonical) || inside(canonical, p))) this.s.add.run(canonical);
    }
    this.warnings = [];
    this.revision = Date.now();
    this.processed = 0;
    this.scanning = false;
    this.readers = new JobQueue(2, this.cache, (job, answer) => this.indexed(job, answer));
    this.covers = new JobQueue(3, this.cache, (job, answer) => this.covered(job, answer));
  }
  roots() { return this.s.roots.all().map(r => r.path); }
  async addRoot(input) {
    if (typeof input !== 'string') throw issue('请填写本机目录路径');
    const path = input.trim().replace(/^"(.*)"$/, '$1');
    if (!isAbsolute(path) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(path)) || path.includes('\0')) {
      throw issue('请填写本机完整目录路径，例如 D:\\作品');
    }
    const canonical = await realpath(path).catch(() => null);
    if (!canonical || !(await stat(canonical)).isDirectory()) throw issue('未找到目录，请检查路径和访问权限');
    if (inside(project, canonical) && !this.fixture || inside(this.data, canonical)) throw issue('不能将应用及其缓存添加为素材库');
    if (this.roots().some(p => inside(p, canonical) || inside(canonical, p))) throw issue('此目录或其子目录已在素材库中');
    this.s.add.run(canonical);
    this.revision++;
    this.scan();
    return canonical;
  }
  scan() {
    if (this.scanning) { this.rescan = true; return this.scanning; }
    this.scanning = this.performScan().catch(e => {
      console.error('Scan:', e.message);
      this.warnings.push('索引更新失败，请检查本地磁盘');
    }).finally(() => {
      this.scanning = false;
      this.revision++;
      if (this.rescan && !this.closed) { this.rescan = false; this.scan(); }
    });
    return this.scanning;
  }
  async performScan() {
    this.warnings = [];
    if (!this.mediaSupport.images) this.warnings.push('未安装 Python/Pillow WebP：图片使用原图预览，仅支持文件名搜索；视频封面不可用。安装可选依赖后重新启动即恢复完整索引。');
    else if (!this.mediaSupport.videos) this.warnings.push('未安装 PyAV：视频封面和视频元数据暂不可用，图片功能正常。');
    const candidates = [];
    const begin = performance.now();
    for (const root of this.roots()) {
      let result;
      try {
        const physical = await realpath(root);
        if (keyPath(physical) !== keyPath(root)) throw issue('目录指向已变化');
        result = await walk(root, p => inside(this.data, p) || (!this.fixture && inside(project, p)));
      } catch {
        this.warnings.push(`目录不可用，保留上次索引 · ${root}`);
        continue;
      }
      if (this.closed) return;
      if (result.unreadable) this.warnings.push(`${result.unreadable} 项无法读取 · ${root}`);
      const known = new Map(this.s.known.all(root).map(row => [row.id, row]));
      const files = result.files.sort((a,b) => b.mtime - a.mtime);
      for (let i = 0; i < files.length; i += 400) {
        if (this.closed) return;
        this.db.exec('BEGIN');
        try {
          for (const item of files.slice(i, i + 400)) {
            const prior = known.get(item.id);
            known.delete(item.id);
            if (prior?.key !== item.key) {
              this.s.upsert.run(item.id, root, item.path, item.name, item.bytes, item.mtime, item.kind, item.key, item.name.toLowerCase());
            } else if (!prior.visible) this.s.show.run(item.id);
            item.parse = prior?.key !== item.key || prior?.parsed !== VERSION || !!prior?.problem;
            if ((item.kind === 'video' ? this.mediaSupport.videos : this.mediaSupport.images) && (item.parse || !this.cached.has(item.key))) candidates.push(item);
          }
          this.db.exec('COMMIT');
        } catch (e) { this.db.exec('ROLLBACK'); throw e; }
        this.revision++;
        await yieldLoop();
      }
      if (this.closed) return;
      if (!result.unreadable) for (const row of known.values()) if (row.visible) this.s.hide.run(row.id);
    }
    this.scanMs = Math.round(performance.now() - begin);
    for (const item of candidates.sort((a,b) => b.mtime - a.mtime)) {
      if (item.parse) this.readers.add({...item, op: 'metadata'});
      if (!this.cached.has(item.key)) {
        this.failed.delete(item.key);
        this.covers.add({...item, op: 'thumb'});
      }
    }
    this.readers.dispatch();
    this.covers.dispatch();
  }
  indexed(job, answer) {
    const {width = 0, height = 0, duration = 0, meta = {}, codec = '', fps = 0, error = ''} = answer;
    const terms = [job.name, meta.model, meta.family, meta.positive, meta.negative,
      ...(meta.loras || []).map(l => l.name)].join('\n').toLowerCase();
    const info = JSON.stringify({...meta, codec, fps});
    this.s.update.run(width, height, duration, meta.family || '其他', info, terms,
      VERSION, error, job.id, job.key);
    this.revision++;
    this.processed++;
    if (error === 'WorkerExit') this.warnWorker();
  }
  warnWorker() {
    const message = '无法启动媒体读取器，请检查 Python、Pillow 和 PyAV';
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }
  covered(job, answer) {
    if (!answer.cached) this.failed.add(job.key);
    else this.cached.add(job.key);
    if (answer.error === 'WorkerExit') this.warnWorker();
    this.waiters.get(job.key)?.resolve(!!answer.cached);
  }
  async ensureCover(item) {
    if (this.cached.has(item.key)) return true;
    if (!(item.kind === 'video' ? this.mediaSupport.videos : this.mediaSupport.images)) return false;
    if (this.failed.has(item.key)) return false;
    if (!this.waiters.has(item.key)) {
      const waiter = Promise.withResolvers();
      this.waiters.set(item.key, waiter);
      const timeout = setTimeout(() => waiter.resolve(false), 30_000);
      waiter.promise.finally(() => { clearTimeout(timeout); this.waiters.delete(item.key); });
      this.covers.add({op: 'thumb', path: item.path, kind: item.kind, key: item.key});
      this.covers.prioritize(item.key);
      this.covers.dispatch();
    }
    return this.waiters.get(item.key).promise;
  }
  status() {
    return {app: 'krea2-share-nightfall', edition: 'nightfall-share', mediaSupport: this.mediaSupport, revision: this.revision, scanning: !!this.scanning,
      pending: this.readers.size, covers: this.covers.size, coverErrors: this.failed.size,
      scanMs: this.scanMs, roots: this.roots(), warnings: this.warnings, ...this.s.totals.get()};
  }
  list() {
    const items = this.s.list.all();
    for (const item of items) item.mime = types.get(extname(item.name).toLowerCase());
    return {items, status: this.status()};
  }
  matches(q) {
    const words = q.trim().toLowerCase().slice(0, 500).split(/\s+/).slice(0, 12);
    const query = 'SELECT id FROM media WHERE visible=1 AND ' + words.map(() => 'instr(terms,?)>0').join(' AND ');
    return this.db.prepare(query).all(...words).map(r => r.id);
  }
  get(id) {
    const row = this.s.info.get(id);
    if (!row) throw issue('没有找到作品，请刷新素材库', 404);
    row.info = JSON.parse(row.info);
    return row;
  }
  mark(id, field, value) {
    if (!['basket', 'favorite'].includes(field) || typeof value !== 'boolean') throw issue('标记参数有误');
    if (!this.s[field].run(Number(value), id).changes) throw issue('找不到作品', 404);
    this.revision++;
    return this.status();
  }
  async copyItems(input, writeFiles = copyFilesToClipboard) {
    const fields = Object.keys(input);
    const ids = fields.length !== 1 ? null : fields[0] === 'id' ? [input.id] : fields[0] === 'ids' ? input.ids : null;
    if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id))) {
      throw issue('请选择有效的作品');
    }
    if (this.copying) throw issue('正在复制，请稍后重试', 409);
    this.copying = true;
    try {
      const roots = new Set(this.roots().map(keyPath));
      const unique = [...new Set(ids)], paths = [];
      // Bound disk work for Ctrl+A. No clipboard write until the full set passes.
      for (let i = 0; i < unique.length; i += 32) {
        const batch = unique.slice(i, i+32).map(id => this.s.source.get(id));
        paths.push(...await Promise.all(batch.map(item => this.shareSource(item, roots))));
      }
      await writeFiles(paths);
      return {ok:true, count:paths.length};
    } finally { this.copying = false; }
  }
  async shareSource(item, roots = new Set(this.roots().map(keyPath))) {
    if (!item || !roots.has(keyPath(item.root)) || !isAbsolute(item.path) ||
        !inside(item.root, item.path) || hash(keyPath(item.path)) !== item.id) {
      throw issue('未找到素材目录中的原件，请重新扫描', 404);
    }
    const path = await this.source(item);
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw issue('原件已离线，请重新扫描', 404);
    return path;
  }
  async deleteItems(rawIds, { recycleFn = recycleFiles } = {}) {
    const ids = [...new Set((Array.isArray(rawIds) ? rawIds : [rawIds]).filter(id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id)))];
    if (!ids.length) throw issue('请选择要删除的作品');
    const targets = [];
    const missingFromDisk = [];
    const failed = [];
    for (const id of ids) {
      const item = this.s.source.get(id);
      if (!item) continue;
      if (!inside(item.root, item.path) || !types.has(extname(item.path).toLowerCase())) {
        failed.push({ id, error: '路径不在素材目录内，已拒绝删除' });
        continue;
      }
      const physical = await realpath(item.path).catch(() => null);
      if (!physical) {
        missingFromDisk.push(item);
        continue;
      }
      if (!inside(item.root, physical) || keyPath(physical) !== keyPath(item.path)) {
        failed.push({ id, error: '源文件路径异常，已拒绝删除' });
        continue;
      }
      targets.push({ item, physical });
    }
    const deletedItems = [...missingFromDisk];
    if (targets.length) {
      const res = await recycleFn(targets.map(t => t.physical));
      const deletedSet = new Set((res.deleted || []).map(keyPath));
      const failByPath = new Map((res.failed || []).map(f => [keyPath(f.path), f.error || '删除失败']));
      for (const t of targets) {
        const k = keyPath(t.physical);
        if (deletedSet.has(k)) deletedItems.push(t.item);
        else failed.push({ id: t.item.id, error: failByPath.get(k) || '无法移入回收站（文件可能正被占用）' });
      }
    }
    const deletedIds = [];
    if (deletedItems.length) {
      this.db.exec('BEGIN');
      try {
        for (const item of deletedItems) {
          this.s.remove.run(item.id);
          deletedIds.push(item.id);
        }
        this.db.exec('COMMIT');
      } catch (e) { this.db.exec('ROLLBACK'); throw e; }
      this.revision++;
      await Promise.all(deletedItems.map(async item => {
        this.cached.delete(item.key);
        this.failed.delete(item.key);
        await unlink(join(this.cache, item.key + '.webp')).catch(() => {});
      }));
    }
    return { deletedIds, failed, status: this.status() };
  }
  async deleteBasket(opts) {
    const ids = this.s.basketIds.all().map(r => r.id);
    if (!ids.length) return { deletedIds: [], failed: [], status: this.status() };
    return this.deleteItems(ids, opts);
  }
  async source(item) {
    const path = await realpath(item.path).catch(() => null);
    if (!path || !inside(item.root, path) || keyPath(path) !== keyPath(item.path) || !types.has(extname(path).toLowerCase())) {
      throw issue('源文件已离线或路径变化，请重新扫描', 404);
    }
    return path;
  }
  close() {
    this.closed = true;
    this.readers.close();
    this.covers.close();
    for (const w of this.waiters.values()) w.resolve(false);
    this.db.close();
  }
}
