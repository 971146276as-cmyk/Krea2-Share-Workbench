import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = fileURLToPath(new URL('../', import.meta.url));
export const python = process.env.CINEMA_PYTHON || 'python';
const program = resolve(project, 'worker/media.py');

// A small fixed set of processes, never one process per file. Each process has
// just one pending request so corrupt files cannot starve the other jobs.
class Reader {
  constructor(cache) { this.cache = cache; }
  start() {
    const child = spawn(python, ['-B', '-X', 'utf8', program, this.cache], {
      cwd: project, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    this.child = child;
    child.stdin.on('error', () => {});
    let diagnostic = '';
    child.stderr.setEncoding('utf8').on('data', s => { diagnostic = (diagnostic + s).slice(-1024); });
    const closed = () => {
      if (this.child !== child) return;
      this.child = null;
      this.finish({error: 'WorkerExit', diagnostic});
    };
    child.once('error', closed);
    child.once('close', closed);
    createInterface({input: child.stdout, crlfDelay: Infinity}).on('line', line => {
      if (this.child !== child) return;
      try { this.finish(JSON.parse(line)); } catch { this.finish({error: 'BadReply'}); }
    });
  }
  run(job) {
    return new Promise(done => {
      clearTimeout(this.timer);
      if (!this.child) this.start();
      this.done = done;
      this.timer = setTimeout(() => this.stop('Timeout'), 25_000);
      this.child.stdin.write(JSON.stringify(job) + '\n');
    });
  }
  finish(answer) {
    clearTimeout(this.timer);
    this.done?.(answer);
    this.done = null;
    // Do not keep Python runtimes or their decoder buffers resident after a scan.
    if (this.child) this.timer = setTimeout(() => this.stop(), 15_000).unref();
  }
  stop(error = 'Stopped') {
    const child = this.child;
    this.child = null;
    child?.kill();
    this.finish({error});
  }
}

export class JobQueue {
  constructor(count, cache, onFinish) {
    this.readers = Array.from({length: count}, () => new Reader(cache));
    this.todo = new Map();
    this.active = new Set();
    this.rush = new Set();
    this.onFinish = onFinish;
  }
  get size() { return this.todo.size + this.active.size; }
  add(job) {
    if (!this.active.has(job.key)) this.todo.set(job.key, job);
  }
  prioritize(key) {
    if (this.todo.has(key)) this.rush.add(key);
  }
  dispatch() {
    if (this.stopped) return;
    for (const reader of this.readers) {
      if (reader.done || !this.todo.size) continue;
      const key = this.rush.values().next().value ?? this.todo.keys().next().value;
      this.rush.delete(key);
      const job = this.todo.get(key);
      this.todo.delete(key);
      this.active.add(key);
      reader.run(job).then(answer => {
        this.active.delete(key);
        if (this.stopped) return;
        try { this.onFinish(job, answer); }
        catch (error) { console.error('Index update:', error.message); }
        this.dispatch();
      });
    }
  }
  close() {
    this.stopped = true;
    this.todo.clear();
    this.rush.clear();
    for (const reader of this.readers) reader.stop();
  }
}
