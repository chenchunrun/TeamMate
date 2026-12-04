import { redactLogLines as redactOnServer } from '../services/logRedaction';

// Loaded by path, not imported: the page's file lies outside the server's own source root,
// which its build stops at.
const redactOnPage = jest
  .requireActual<{ redactLogLines: (lines: string[]) => string[] }>('../../../src/lib/redaction')
  .redactLogLines;

// Lines that carry a secret in each shape the rules know, beside lines that must stay as they are.
// A name that merely contains a secret word ("author" holds "auth") is hidden too: the rules err
// towards hiding, and the page must not be more permissive than the server.
const LINES = [
  'starting app',
  'Authorization: Bearer raw-token-canary',
  'DB_PASSWORD=raw-password-canary',
  'kubeconfig: /home/dev/.kube/config-canary',
  'upstream rejected Bearer raw-bearer-canary with 401',
  'clone https://git:raw-url-canary@git.example.com/team/app.git',
  'listening on 8080',
  'author: raw-author-canary',
];

describe('log redaction on the page', () => {
  test('the page hides exactly what the server hides in a log line', () => {
    // The server redacts before it answers; the page redacts again before it shows a line.
    const expected = redactOnServer(LINES);
    expect(expected.join('\n')).not.toContain('raw-');
    expect(redactOnPage(LINES)).toEqual(expected);
  });

  test('a line without a secret is shown as it was', () => {
    expect(redactOnPage(['listening on 8080', 'step 3 of 12 done'])).toEqual(['listening on 8080', 'step 3 of 12 done']);
  });
});
