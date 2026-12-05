import crypto from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';

const SERVICE = 'agy-sync-dashboard';
const STORE_FILE = 'secrets.json';

const PS_PROTECT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$v = [Console]::In.ReadToEnd()
$b = [Text.Encoding]::UTF8.GetBytes($v)
$p = [Security.Cryptography.ProtectedData]::Protect($b, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Convert]::ToBase64String($p))
`;

const PS_UNPROTECT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$v = [Console]::In.ReadToEnd()
$b = [Convert]::FromBase64String($v)
$p = [Security.Cryptography.ProtectedData]::Unprotect($b, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Console]::Out.Write([Text.Encoding]::UTF8.GetString($p))
`;

let cachedKind = null;

function runProcess(command, args, input, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      finish(new Error(`${command} timed out`));
    }, timeoutMs);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.stdin.on('error', () => {});
    child.on('error', (err) => finish(err));
    child.on('close', (code) => {
      if (code === 0) finish(null, stdout);
      else finish(new Error(stderr.trim() || `${command} exited with code ${code}`));
    });
    try {
      child.stdin.end(input == null ? '' : String(input));
    } catch {}
  });
}

export function getSecretStoreKind() {
  if (cachedKind) return cachedKind;
  const forced = String(process.env.AG_SYNC_SECRET_STORE || '').toLowerCase();
  if (forced === 'file') {
    cachedKind = 'file';
    return cachedKind;
  }
  // Keep the test suite hermetic and fast; production always prefers the OS store.
  if (process.env.NODE_TEST_CONTEXT) {
    cachedKind = 'file';
    return cachedKind;
  }
  if (process.platform === 'win32') {
    cachedKind = 'dpapi';
    return cachedKind;
  }
  if (process.platform === 'darwin') {
    cachedKind = 'keychain';
    return cachedKind;
  }
  if (process.platform === 'linux') {
    const probe = spawnSync('secret-tool', ['--version'], { stdio: 'ignore' });
    cachedKind = probe.status === 0 ? 'secret-service' : 'file';
    return cachedKind;
  }
  cachedKind = 'file';
  return cachedKind;
}

export function describeSecretStore(kind = getSecretStoreKind()) {
  if (kind === 'dpapi') return { kind, secure: true, label: 'Windows DPAPI' };
  if (kind === 'keychain') return { kind, secure: true, label: 'macOS Keychain' };
  if (kind === 'secret-service') return { kind, secure: true, label: 'Secret Service' };
  return {
    kind: 'file',
    secure: false,
    label: 'Local file (0600)',
    warning: 'OS keychain unavailable; the WebDAV credential is stored in a 0600 local file.',
  };
}

async function readSecretFile(file) {
  try {
    const raw = await fsp.readFile(file, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') {
      return { version: 1, entries: {} };
    }
    return { version: 1, entries: parsed.entries };
  } catch {
    return { version: 1, entries: {} };
  }
}

async function writeSecretFile(file, doc) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, JSON.stringify(doc, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
  if (process.platform !== 'win32') {
    await fsp.chmod(file, 0o600).catch(() => {});
  }
}

/**
 * Small credential store abstraction.
 *
 * Prefers the platform keychain/DPAPI and falls back to a 0600 JSON file so
 * headless Linux and CI keep working without a desktop session.
 */
export class SecretStore {
  constructor(options = {}) {
    this.dir = options.dir || process.cwd();
    this.file = path.join(this.dir, STORE_FILE);
    this.kind = options.kind || getSecretStoreKind();
    this.cache = new Map();
  }

  describe() {
    return describeSecretStore(this.kind);
  }

  async _readDoc() {
    return readSecretFile(this.file);
  }

  async _writeDoc(doc) {
    await writeSecretFile(this.file, doc);
  }

  async _dpapiProtect(value) {
    return runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_PROTECT],
      value
    );
  }

  async _dpapiUnprotect(blob) {
    return runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_UNPROTECT],
      blob
    );
  }

  async _keychainGet(ref) {
    try {
      const out = await runProcess('security', ['find-generic-password', '-a', ref, '-s', SERVICE, '-w']);
      return out.replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }

  async _keychainSet(ref, value) {
    await runProcess('security', ['add-generic-password', '-a', ref, '-s', SERVICE, '-w', value, '-U']);
  }

  async _keychainDelete(ref) {
    await runProcess('security', ['delete-generic-password', '-a', ref, '-s', SERVICE]).catch(() => {});
  }

  async _secretServiceGet(ref) {
    try {
      const out = await runProcess('secret-tool', ['lookup', 'service', SERVICE, 'account', ref]);
      return out.replace(/\r?\n$/, '');
    } catch {
      return null;
    }
  }

  async _secretServiceSet(ref, value) {
    await runProcess(
      'secret-tool',
      ['store', '--label=AGY Sync Dashboard', 'service', SERVICE, 'account', ref],
      value
    );
  }

  async _secretServiceDelete(ref) {
    await runProcess('secret-tool', ['clear', 'service', SERVICE, 'account', ref]).catch(() => {});
  }

  async _getFromFile(ref) {
    const doc = await this._readDoc();
    const entry = doc.entries[ref];
    if (!entry || typeof entry.data !== 'string') return null;
    if (entry.store === 'dpapi') {
      try {
        return await this._dpapiUnprotect(entry.data);
      } catch {
        return null;
      }
    }
    try {
      return Buffer.from(entry.data, 'base64').toString('utf8');
    } catch {
      return null;
    }
  }

  async _setFileEntry(ref, value, store) {
    const doc = await this._readDoc();
    doc.entries[ref] = { store, data: value, updatedAt: Date.now() };
    await this._writeDoc(doc);
  }

  async _deleteFileEntry(ref) {
    const doc = await this._readDoc();
    if (!Object.hasOwn(doc.entries, ref)) return;
    delete doc.entries[ref];
    await this._writeDoc(doc);
  }

  async get(ref) {
    if (!ref) return null;
    if (this.cache.has(ref)) return this.cache.get(ref);

    let value = null;
    if (this.kind === 'dpapi') {
      value = await this._getFromFile(ref);
      if (value == null) {
        const doc = await this._readDoc();
        const entry = doc.entries[ref];
        if (entry?.store === 'file' && typeof entry.data === 'string') {
          try {
            value = Buffer.from(entry.data, 'base64').toString('utf8');
          } catch {}
        }
      }
    } else if (this.kind === 'keychain') {
      value = await this._keychainGet(ref);
      if (value == null) value = await this._getFromFile(ref);
    } else if (this.kind === 'secret-service') {
      value = await this._secretServiceGet(ref);
      if (value == null) value = await this._getFromFile(ref);
    } else {
      value = await this._getFromFile(ref);
    }

    if (typeof value === 'string') this.cache.set(ref, value);
    return value;
  }

  async set(ref, value) {
    if (!ref || typeof value !== 'string' || value.length === 0) return { ok: false, store: this.kind };
    const secret = value;
    try {
      if (this.kind === 'dpapi') {
        const blob = (await this._dpapiProtect(secret)).trim();
        if (!blob) throw new Error('DPAPI returned an empty blob');
        await this._setFileEntry(ref, blob, 'dpapi');
      } else if (this.kind === 'keychain') {
        await this._keychainSet(ref, secret);
        await this._deleteFileEntry(ref);
      } else if (this.kind === 'secret-service') {
        await this._secretServiceSet(ref, secret);
        await this._deleteFileEntry(ref);
      } else {
        await this._setFileEntry(ref, Buffer.from(secret, 'utf8').toString('base64'), 'file');
      }
      this.cache.set(ref, secret);
      return { ok: true, store: this.kind };
    } catch {
      // Last-resort fallback keeps the user's credential instead of failing the save.
      try {
        await this._setFileEntry(ref, Buffer.from(secret, 'utf8').toString('base64'), 'file');
        this.cache.set(ref, secret);
        this.kind = 'file';
        return { ok: true, store: 'file' };
      } catch {
        return { ok: false, store: this.kind };
      }
    }
  }

  async delete(ref) {
    if (!ref) return;
    this.cache.delete(ref);
    try {
      if (this.kind === 'keychain') await this._keychainDelete(ref);
      else if (this.kind === 'secret-service') await this._secretServiceDelete(ref);
    } catch {}
    await this._deleteFileEntry(ref).catch(() => {});
  }
}

export function buildWebDavSecretRef(config = {}) {
  const material = `${config.url || ''}|${config.remotePath || ''}|${config.username || ''}`;
  const digest = crypto.createHash('sha256').update(material, 'utf8').digest('hex').slice(0, 20);
  return `webdav:${digest}`;
}

export { SERVICE as SECRET_SERVICE };
