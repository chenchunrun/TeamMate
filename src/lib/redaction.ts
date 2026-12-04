// The same rules the server applies before it returns a log
// (server/src/services/logRedaction.ts); the page applies them again before showing a line.
const SECRET_VALUE_PATTERN = /\b(\w*(?:password|passwd|pwd|token|secret|apikey|api_key|access_key|private_key|auth|credential|kubeconfig)\w*)(\s*[=:]\s*).*/gi;
const URL_CREDENTIAL_PATTERN = /(https?:\/\/)[^:]+:[^@]+@/gi;
const BEARER_PATTERN = /\bBearer\s+\S+/gi;

/** Hides credential-looking values inside log lines before they are shown. */
export function redactLogLines(lines: string[]): string[] {
  return lines.map((line) => line
    .replace(SECRET_VALUE_PATTERN, '$1$2[REDACTED]')
    .replace(URL_CREDENTIAL_PATTERN, '$1[REDACTED]@')
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]'));
}
