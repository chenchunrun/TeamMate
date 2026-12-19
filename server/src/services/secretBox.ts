import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';

/**
 * Sealing for secrets the server must be able to read back (an HMAC secret has
 * to be available for verification, unlike a password that can live as a
 * hash). AES-256-GCM with a master key from the environment, or in
 * non-production from a generated 0600 key file — the same stance JWT_SECRET
 * takes.
 */

const MASTER_KEY_FILE = join(process.cwd(), '.runtime', 'agent-key-master.key');

function loadOrGenerateMasterKeyFile(): Buffer {
  const dir = dirname(MASTER_KEY_FILE);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
  if (existsSync(MASTER_KEY_FILE)) {
    const key = Buffer.from(readFileSync(MASTER_KEY_FILE, 'utf-8').trim(), 'base64');
    if (key.length === 32) {
      return key;
    }
  }
  const key = randomBytes(32);
  writeFileSync(MASTER_KEY_FILE, key.toString('base64'), { mode: 0o600 });
  return key;
}

function resolveMasterKey(): Buffer {
  const fromEnv = process.env.AGENT_KEY_MASTER_KEY;
  if (fromEnv) {
    const key = Buffer.from(fromEnv, 'base64');
    if (key.length !== 32) {
      throw new Error('AGENT_KEY_MASTER_KEY must be 32 bytes, base64-encoded');
    }
    return key;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('AGENT_KEY_MASTER_KEY must be configured in production');
  }
  return loadOrGenerateMasterKeyFile();
}

let cachedMasterKey: Buffer | undefined;

function masterKey(): Buffer {
  if (!cachedMasterKey) {
    cachedMasterKey = resolveMasterKey();
  }
  return cachedMasterKey;
}

/** Test seam: forget a previously resolved master key. */
export function resetSecretBoxMasterKeyCache(): void {
  cachedMasterKey = undefined;
}

export function sealSecret(plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString('base64'), tag.toString('base64'), ciphertext.toString('base64')].join(':');
}

export function openSecret(sealed: string): string {
  const [ivPart, tagPart, dataPart] = sealed.split(':');
  if (!ivPart || !tagPart || !dataPart) {
    throw new Error('malformed ciphertext');
  }
  const decipher = createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(ivPart, 'base64'));
  decipher.setAuthTag(Buffer.from(tagPart, 'base64'));
  const plaintext = Buffer.concat([decipher.update(Buffer.from(dataPart, 'base64')), decipher.final()]);
  return plaintext.toString('utf8');
}
