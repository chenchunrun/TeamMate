import { Buffer } from 'buffer';

const SECRET_KEY_PATTERN = /\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential|kubeconfig)\w*/i;
// A secret-looking name, its separator, and the rest of the line as its value:
// a value such as "Basic <credentials>" has a space in it.
const SECRET_VALUE_PATTERN = /\b(\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential|kubeconfig)\w*)(\s*[=:]\s*).*/gi;
const URL_CREDENTIAL_PATTERN = /(https?:\/\/)[^:]+:[^@]+@/gi;
const BEARER_PATTERN = /\bBearer\s+\S+/gi;

/** Hides the value of every field whose name looks like a secret. */
export function redactSecretFields(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecretFields);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [
      key,
      SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactSecretFields(item),
    ]));
  }
  return value;
}

/** Hides credential-looking values inside free text such as build or push logs. */
export function redactLogLines(lines: string[]): string[] {
  return lines.map((line) => line
    .replace(SECRET_VALUE_PATTERN, '$1$2[REDACTED]')
    .replace(URL_CREDENTIAL_PATTERN, '$1[REDACTED]@')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]'));
}

/** The end of a line that fits in `maxBytes` of UTF-8. */
function lastBytes(line: string, maxBytes: number): string {
  if (Buffer.byteLength(line, 'utf8') <= maxBytes) return line;
  // Bytes of the suffix shrink as its start moves right, so the start can be bisected.
  let tooLong = 0;
  let shortEnough = line.length;
  while (shortEnough - tooLong > 1) {
    const middle = (tooLong + shortEnough) >> 1;
    if (Buffer.byteLength(line.slice(middle), 'utf8') <= maxBytes) shortEnough = middle;
    else tooLong = middle;
  }
  // Do not cut a surrogate pair in half.
  const code = line.charCodeAt(shortEnough);
  if (code >= 0xdc00 && code <= 0xdfff) shortEnough += 1;
  return line.slice(shortEnough);
}

/**
 * Keeps the end of a log, which is what explains a failure: the last lines
 * that fit, never more than `maxLines` of them and at most `maxBytes` in total.
 */
export function limitLogLines(lines: string[], maxLines: number, maxBytes: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (let index = lines.length - 1; index >= 0 && kept.length < maxLines; index -= 1) {
    const line = lastBytes(lines[index], maxBytes);
    const lineBytes = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0);
    if (kept.length > 0 && bytes + lineBytes > maxBytes) break;
    kept.unshift(line);
    bytes += lineBytes;
  }
  return kept;
}
