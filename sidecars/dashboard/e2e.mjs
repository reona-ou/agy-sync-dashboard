import crypto from 'node:crypto';

export const E2E_VERSION = 2;
export const E2E_ALG = 'x25519-aes-256-gcm';
const CONTENT_AAD_PREFIX = 'agy-sync-snapshot-v1';
const WRAP_AAD_PREFIX = 'agy-sync-wrap-v1';

function b64(buf) {
  return Buffer.from(buf).toString('base64');
}

function unb64(str) {
  return Buffer.from(String(str || ''), 'base64');
}

function importPublicKey(publicKeyBase64) {
  return crypto.createPublicKey({
    key: unb64(publicKeyBase64),
    format: 'der',
    type: 'spki',
  });
}

function importPrivateKey(privateKeyBase64) {
  return crypto.createPrivateKey({
    key: unb64(privateKeyBase64),
    format: 'der',
    type: 'pkcs8',
  });
}

export function generateDeviceKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    publicKey: b64(publicKey.export({ type: 'spki', format: 'der' })),
    privateKey: b64(privateKey.export({ type: 'pkcs8', format: 'der' })),
  };
}

export function validatePublicKey(publicKeyBase64) {
  try {
    const key = importPublicKey(publicKeyBase64);
    return key.asymmetricKeyType === 'x25519' ? publicKeyBase64 : null;
  } catch {
    return null;
  }
}

export function publicKeyFingerprint(publicKeyBase64) {
  return crypto.createHash('sha256').update(String(publicKeyBase64 || ''), 'utf8').digest('hex').slice(0, 16);
}

export function isEncryptedEnvelope(value) {
  return Boolean(value) && typeof value === 'object' && Number(value.v) === E2E_VERSION && value.alg === E2E_ALG;
}

function deriveWrapKey(ephemeralShared, staticShared, epkBase64, senderId, recipientId, mode = 'x25519-dh') {
  const ikm = staticShared ? Buffer.concat([ephemeralShared, staticShared]) : ephemeralShared;
  const info = Buffer.from(
    mode === 'x25519-dh'
      ? `${WRAP_AAD_PREFIX}|${mode}|${senderId}|${recipientId}`
      : `${WRAP_AAD_PREFIX}|${senderId}|${recipientId}`,
    'utf8'
  );
  return Buffer.from(crypto.hkdfSync('sha256', ikm, unb64(epkBase64), info, 32));
}

function encryptAesGcm(key, plaintext, aad, iv = crypto.randomBytes(12)) {
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: b64(iv), tag: b64(cipher.getAuthTag()), data };
}

function decryptAesGcm(key, ivBase64, tagBase64, dataBase64, aad) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, unb64(ivBase64));
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(unb64(tagBase64));
  return Buffer.concat([decipher.update(unb64(dataBase64)), decipher.final()]);
}

/**
 * Encrypt a snapshot for a set of device public keys.
 *
 * The snapshot content key is random per upload and wrapped once per recipient
 * using dual X25519 DH (ephemeral + sender static key) so recipients can
 * cryptographically authenticate the pinned sender public key. Always includes
 * the sender as a recipient so a single-device setup remains decryptable after
 * a restart.
 */
export function encryptSnapshot(snapshot, options = {}) {
  const senderId = String(options.senderId || '').trim();
  if (!senderId) throw new Error('E2E senderId is required');
  const privateKeyBase64 = String(options.privateKey || '');
  const publicKeyBase64 = validatePublicKey(options.publicKey);
  if (!publicKeyBase64) throw new Error('E2E sender public key is invalid');
  const senderPrivateKey = importPrivateKey(privateKeyBase64);

  const recipients = new Map();
  const addRecipient = (deviceId, publicKey) => {
    if (recipients.size >= 64) return;
    const cleanId = String(deviceId || '').trim();
    const cleanKey = validatePublicKey(publicKey);
    if (!cleanId || !/^[A-Za-z0-9._-]{1,64}$/.test(cleanId) || !cleanKey) return;
    recipients.set(cleanId, cleanKey);
  };
  addRecipient(senderId, publicKeyBase64);
  for (const recipient of Array.isArray(options.recipients) ? options.recipients : []) {
    addRecipient(recipient?.deviceId, recipient?.publicKey);
  }

  const plaintext = Buffer.from(JSON.stringify(snapshot), 'utf8');
  const contentKey = crypto.randomBytes(32);
  const contentAad = `${CONTENT_AAD_PREFIX}|${senderId}|${E2E_VERSION}`;
  const content = encryptAesGcm(contentKey, plaintext, contentAad);

  const ephemeral = crypto.generateKeyPairSync('x25519');
  const epk = b64(ephemeral.publicKey.export({ type: 'spki', format: 'der' }));

  const wrappedRecipients = Object.create(null);
  for (const [recipientId, recipientPublicKey] of recipients) {
    const recipientKeyObj = importPublicKey(recipientPublicKey);
    const ephemeralShared = crypto.diffieHellman({
      privateKey: ephemeral.privateKey,
      publicKey: recipientKeyObj,
    });
    const staticShared = crypto.diffieHellman({
      privateKey: senderPrivateKey,
      publicKey: recipientKeyObj,
    });
    const wrapKey = deriveWrapKey(ephemeralShared, staticShared, epk, senderId, recipientId, 'x25519-dh');
    const wrapAad = `${WRAP_AAD_PREFIX}|x25519-dh|${senderId}|${recipientId}`;
    const wrapped = encryptAesGcm(wrapKey, contentKey, wrapAad);
    wrappedRecipients[recipientId] = {
      iv: wrapped.iv,
      tag: wrapped.tag,
      key: b64(wrapped.data),
    };
  }

  return {
    v: E2E_VERSION,
    alg: E2E_ALG,
    senderAuth: 'x25519-dh',
    sender: {
      deviceId: senderId,
      publicKey: publicKeyBase64,
      ...(options.instanceId ? { instanceId: String(options.instanceId).slice(0, 64) } : {}),
    },
    epk,
    iv: content.iv,
    tag: content.tag,
    data: b64(content.data),
    recipients: wrappedRecipients,
  };
}

/**
 * Decrypt an envelope addressed to this device. `knownSenderPublicKey`, when
 * supplied, pins the sender's identity and rejects a replaced key. Dual DH
 * (`senderAuth: 'x25519-dh'`) is enforced by default so an attacker cannot
 * forge an envelope carrying a pinned `sender.publicKey` without possessing
 * the sender's private key.
 */
export function decryptSnapshot(envelope, options = {}) {
  if (!isEncryptedEnvelope(envelope)) throw new Error('Not an E2E snapshot envelope');
  const recipientId = String(options.recipientId || '').trim();
  if (!recipientId) throw new Error('E2E recipientId is required');
  const privateKeyBase64 = String(options.privateKey || '');
  const senderId = String(envelope.sender?.deviceId || '').trim();
  if (!senderId) throw new Error('E2E sender is missing');

  const senderPublicKey = validatePublicKey(envelope.sender?.publicKey);
  if (!senderPublicKey) throw new Error('E2E sender key is invalid');
  if (options.knownSenderPublicKey && senderPublicKey !== options.knownSenderPublicKey) {
    const err = new Error('E2E sender public key changed');
    err.code = 'sender-key-changed';
    throw err;
  }

  const recipient = envelope.recipients?.[recipientId];
  if (!recipient || typeof recipient.key !== 'string') {
    const err = new Error('Snapshot is not addressed to this device yet');
    err.code = 'not-recipient';
    throw err;
  }

  const recipientPrivateKey = importPrivateKey(privateKeyBase64);
  const ephemeralShared = crypto.diffieHellman({
    privateKey: recipientPrivateKey,
    publicKey: importPublicKey(envelope.epk),
  });

  const useLegacy = envelope.senderAuth !== 'x25519-dh' && options.allowLegacyUnauthenticated === true;
  if (envelope.senderAuth !== 'x25519-dh' && !useLegacy) {
    const err = new Error('E2E envelope lacks sender authentication');
    err.code = 'unauthenticated-sender';
    throw err;
  }

  const staticShared = useLegacy
    ? null
    : crypto.diffieHellman({
        privateKey: recipientPrivateKey,
        publicKey: importPublicKey(senderPublicKey),
      });
  const mode = useLegacy ? 'legacy' : 'x25519-dh';
  const wrapKey = deriveWrapKey(ephemeralShared, staticShared, envelope.epk, senderId, recipientId, mode);
  const wrapAad = useLegacy
    ? `${WRAP_AAD_PREFIX}|${senderId}|${recipientId}`
    : `${WRAP_AAD_PREFIX}|x25519-dh|${senderId}|${recipientId}`;
  const contentKey = decryptAesGcm(wrapKey, recipient.iv, recipient.tag, recipient.key, wrapAad);

  const contentAad = `${CONTENT_AAD_PREFIX}|${senderId}|${E2E_VERSION}`;
  const plaintext = decryptAesGcm(contentKey, envelope.iv, envelope.tag, envelope.data, contentAad);
  return JSON.parse(plaintext.toString('utf8'));
}
