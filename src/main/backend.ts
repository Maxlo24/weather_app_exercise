import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { ConversationProgress } from '../shared/types';

interface BackendOptions {
  command: string;
  args: string[];
  crypto: (operation: string, value?: string) => unknown | Promise<unknown>;
  onProgress?: (value: ConversationProgress) => void;
}

/** Owns only the Python process and its private protocol, not application policy. */
export class PythonBackend {
  private child: ChildProcessWithoutNullStreams;
  private sequence = 0;
  private pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private ready: Promise<void>;
  private stopped = false;
  private closing?: Promise<void>;
  private failure?: Error;

  constructor(private options: BackendOptions) {
    this.child = spawn(options.command, options.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.ready = new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => this.fail(new Error('The Python backend did not start. Run npm run setup:python and retry.')), 20000);
      const lines = createInterface({ input: this.child.stdout });
      lines.on('line', line => {
        try {
          const value = JSON.parse(line);
          if (value.event === 'ready') { clearTimeout(timeout); resolve(); }
          else if (value.event === 'progress') options.onProgress?.(value.value);
          else if (typeof value.cryptoId === 'number') {
            void Promise.resolve().then(() => options.crypto(value.operation, value.value)).then(
              result => this.write({ cryptoId: value.cryptoId, result }),
              () => this.write({ cryptoId: value.cryptoId, error: 'Native credential storage is unavailable.' })
            );
          } else if (typeof value.id === 'number') {
            const pending = this.pending.get(value.id);
            this.pending.delete(value.id);
            if (typeof value.error === 'string') pending?.reject(new Error(value.error)); else pending?.resolve(value.result);
          } else throw new Error('Invalid backend message');
        } catch { this.fail(new Error('The Python backend returned an invalid response. Please restart the app.')); }
      });
      lines.on('close', () => this.fail(new Error('The Python backend disconnected. Please restart the app.'), !this.closing));
      this.child.on('error', () => { clearTimeout(timeout); const error = new Error('Could not start the Python backend. Run npm run setup:python and retry.'); reject(error); this.fail(error); });
      this.child.on('exit', () => { clearTimeout(timeout); const error = new Error('The Python backend stopped. Please restart the app.'); reject(error); this.fail(error); });
      this.child.stdin.on('error', () => this.fail(new Error('The Python backend disconnected. Please restart the app.')));
      // Drain diagnostics; never forward arbitrary worker output or credentials to the UI.
      this.child.stderr.resume();
      const failReady = (error: Error) => { clearTimeout(timeout); reject(error); };
      this.rejectReady = failReady;
    });
    void this.ready.catch(() => {});
  }

  private rejectReady?: (error: Error) => void;

  private fail(error: Error, terminate = true) {
    this.failure ??= error;
    this.rejectReady?.(error);
    for (const pending of this.pending.values()) pending.reject(error);
    this.pending.clear();
    if (!this.stopped) { this.stopped = true; if (terminate) this.child.kill(); }
  }

  private write(value: unknown) {
    if (!this.stopped && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(value) + '\n');
  }

  async request(method: string, params: unknown[] = []): Promise<any> {
    await this.ready;
    if (this.failure || this.stopped) throw this.failure ?? new Error('The Python backend is closed.');
    const id = ++this.sequence;
    return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.write({ id, method, params }); });
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closing = new Promise(resolve => {
      if (this.child.exitCode !== null || this.child.signalCode !== null) { resolve(); return; }
      const timeout = setTimeout(() => this.child.kill('SIGKILL'), 3000);
      this.child.once('exit', () => { clearTimeout(timeout); resolve(); });
      this.write({ method: '__shutdown__' });
      this.child.stdin.end();
    });
    return this.closing;
  }
}
