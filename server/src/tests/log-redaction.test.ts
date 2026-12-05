import { Buffer } from 'buffer';
import { limitLogLines, redactLogLines, redactSecretFields } from '../services/logRedaction';

describe('log redaction', () => {
  it('hides secret-looking values in the formats logs actually use', () => {
    expect(redactLogLines([
      'DB_PASSWORD=hunter2',
      'password: hunter2',
      'Authorization: Basic dXNlcjpwYXNz',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9',
      'kubeconfig: LS0tLS1CRUdJTiBwaXA',
      'token=abc.def.ghi',
      'clone https://builder:ghp_secret123@github.com/team/app.git',
      'step 1/3: ok',
      'PUBLIC_NAME=demo',
      'the token count is 5',
    ])).toEqual([
      'DB_PASSWORD=[REDACTED]',
      'password: [REDACTED]',
      'Authorization: [REDACTED]',
      'Authorization: [REDACTED]',
      'kubeconfig: [REDACTED]',
      'token=[REDACTED]',
      'clone https://[REDACTED]@github.com/team/app.git',
      'step 1/3: ok',
      'PUBLIC_NAME=demo',
      'the token count is 5',
    ]);
  });

  it('hides the value of every field whose name looks like a secret', () => {
    expect(redactSecretFields({
      kubeconfig: 'yaml',
      nested: { password: 'x', token: 'y', safe: 'kept', list: [{ apiKey: 'z', name: 'n' }] },
    })).toEqual({
      kubeconfig: '[REDACTED]',
      nested: { password: '[REDACTED]', token: '[REDACTED]', safe: 'kept', list: [{ apiKey: '[REDACTED]', name: 'n' }] },
    });
  });

  it('keeps the end of a log within a line count and a byte budget', () => {
    const lines = Array.from({ length: 500 }, (_, index) => `line ${index}`);
    expect(limitLogLines(lines, 3, 10_000)).toEqual(['line 497', 'line 498', 'line 499']);

    // The budget is bytes, not characters: three bytes per CJK character.
    const cjk = Array.from({ length: 50 }, (_, index) => `${index}` + '日'.repeat(100));
    const kept = limitLogLines(cjk, 10_000, 2_000);
    expect(kept.length).toBeGreaterThan(1);
    expect(Buffer.byteLength(kept.join('\n'), 'utf8')).toBeLessThanOrEqual(2_000);
    expect(kept.at(-1)).toMatch(/^49日+$/);

    // A single line longer than the budget is cut to its end.
    const huge = ['x'.repeat(10_000)];
    expect(limitLogLines(huge, 10, 300)).toEqual(['x'.repeat(300)]);

    // A surrogate pair is never cut in half, whichever side of one the budget lands on.
    const emoji = `x${'😀'.repeat(200)}`;
    expect(limitLogLines([emoji], 5, 100)).toEqual(['😀'.repeat(25)]);
    expect(limitLogLines([emoji], 5, 99)).toEqual(['😀'.repeat(24)]);
  });
});
