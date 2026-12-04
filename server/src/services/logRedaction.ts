const SECRET_KEY_PATTERN = /\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential|kubeconfig)\w*/i;
// A secret-looking name followed by a separator: the rest of the line is taken
// for its value, because a value such as "Bearer <token>" has a space in it.
const SECRET_VALUE_PATTERN = /\b\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential)\w*\s*[=:]\s*.*/gi;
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
    .replace(SECRET_VALUE_PATTERN, (match) => `${match.split('=')[0] || match.split(':')[0] || 'value'}=[REDACTED]`)
    .replace(URL_CREDENTIAL_PATTERN, '$1[REDACTED]@')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]'));
}

/**
 * Keeps the end of a log, which is what explains a failure: the last lines
 * that fit, never more than `maxLines` of them and about `maxBytes` in total.
 */
export function limitLogLines(lines: string[], maxLines: number, maxBytes: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (let index = lines.length - 1; index >= 0 && kept.length < maxLines; index -= 1) {
    const line = lines[index].slice(-maxBytes);
    if (kept.length > 0 && bytes + line.length > maxBytes) break;
    kept.unshift(line);
    bytes += line.length;
  }
  return kept;
}
