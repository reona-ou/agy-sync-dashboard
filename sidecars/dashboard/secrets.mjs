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

/**
 * DPAPI round-trips through powershell.exe. A cold start costs ~1.3 s on an idle
 * box, but a machine that is busy booting, indexing or accepting an SSH session
 * can blow through a short budget — and a timeout must never be mistaken for
 * "the user never saved a password".
 */
const DPAPI_TIMEOUT_MS = 12_000;
const STORE_TIMEOUT_MS = 8_000;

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
      value,
      DPAPI_TIMEOUT_MS
    );
  }

  async _dpapiUnprotect(blob) {
    return runProcess(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS_UNPROTECT],
      blob,
      DPAPI_TIMEOUT_MS
    );
  }

  /**
   * Return `{ status, value, error }` where status is one of:
   * - `ok`      the secret was read
   * - `missing` the store definitively has no entry for this reference
   * - `error`   the store could not be read right now (locked, busy, no session)
   *
   * Callers must not treat `error` as `missing`: dropping a credential reference
   * because the keychain was momentarily unavailable forces the user to retype a
   * password that is still safely stored.
   */
  async _keychainLookup(ref) {
    try {
      const out = await runProcess(
        'security',
        ['find-generic-password', '-a', ref, '-s', SERVICE, '-w'],
        undefined,
        STORE_TIMEOUT_MS
      );
      const value = out.replace(/\r?\n$/, '');
      return value ? { status: 'ok', value } : { status: 'missing', value: null };
    } catch (err) {
      const message = String(err?.message || err);
      if (/could not be found|specified item|errSecItemNotFound|-25300/i.test(message)) {
        return { status: 'missing', value: null };
      }
      return { status: 'error', value: null, error: message };
    }
  }

  async _keychainSet(ref, value) {
    await runProcess('security', ['add-generic-password', '-a', ref, '-s', SERVICE, '-w', value, '-U']);
  }

  async _keychainDelete(ref) {
    await runProcess('security', ['delete-generic-password', '-a', ref, '-s', SERVICE]).catch(() => {});
  }

  async _secretServiceLookup(ref) {
    try {
      const out = await runProcess(
        'secret-tool',
        ['lookup', 'service', SERVICE, 'account', ref],
        undefined,
        STORE_TIMEOUT_MS
      );
      const value = out.replace(/\r?\n$/, '');
      return value ? { status: 'ok', value } : { status: 'missing', value: null };
    } catch (err) {
      const message = String(err?.message || err).trim();
      // `secret-tool lookup` exits 1 with no output when the key is absent.
      if (!message) return { status: 'missing', value: null };
      return { status: 'error', value: null, error: message };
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

  async _fileLookup(ref) {
    const doc = await this._readDoc();
    const entry = doc.entries[ref];
    if (!entry || typeof entry.data !== 'string') return { status: 'missing', value: null };
    if (entry.store === 'dpapi') {
      // A Windows blob cannot be unwrapped on another OS. That is a permanent
      // mismatch (config copied between machines), not a transient failure.
      if (process.platform !== 'win32') return { status: 'missing', value: null };
      try {
        return { status: 'ok', value: await this._dpapiUnprotect(entry.data) };
      } catch (err) {
        return { status: 'error', value: null, error: `DPAPI unprotect failed: ${err?.message || err}` };
      }
    }
    try {
      const value = Buffer.from(entry.data, 'base64').toString('utf8');
      return value ? { status: 'ok', value } : { status: 'missing', value: null };
    } catch (err) {
      return { status: 'error', value: null, error: `Secret decode failed: ${err?.message || err}` };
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

  async getDetailed(ref) {
    if (!ref) return { status: 'missing', value: null };
    if (this.cache.has(ref)) return { status: 'ok', value: this.cache.get(ref) };

    let primary;
    if (this.kind === 'keychain') primary = await this._keychainLookup(ref);
    else if (this.kind === 'secret-service') primary = await this._secretServiceLookup(ref);
    else primary = await this._fileLookup(ref);

    if (primary.status === 'ok') {
      this.cache.set(ref, primary.value);
      return primary;
    }

    // The OS vault is authoritative, but a previously migrated entry may still
    // live in secrets.json (store downgraded mid-flight). Try it as a fallback.
    let fallback = null;
    if (this.kind === 'keychain' || this.kind === 'secret-service') {
      fallback = await this._fileLookup(ref);
      if (fallback.status === 'ok') {
        this.cache.set(ref, fallback.value);
        return fallback;
      }
    }

    if (primary.status === 'error') return primary;
    if (fallback?.status === 'error') return fallback;
    return { status: 'missing', value: null };
  }

  async get(ref) {
    const result = await this.getDetailed(ref);
    return result.status === 'ok' ? result.value : null;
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
    } catch (err) {
      // Last-resort fallback keeps the user's credential instead of failing the save,
      // but explicitly flags the downgrade so callers/UI can surface a warning.
      const previousStore = this.kind;
      try {
        await this._setFileEntry(ref, Buffer.from(secret, 'utf8').toString('base64'), 'file');
        this.cache.set(ref, secret);
        this.kind = 'file';
        return {
          ok: true,
          store: 'file',
          downgraded: previousStore !== 'file',
          previousStore,
          warning: err?.message || String(err),
        };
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
