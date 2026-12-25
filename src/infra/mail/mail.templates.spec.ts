import { describe, expect, it } from 'vitest';

import { buildWelcomeEmail } from './mail.templates';

describe('buildWelcomeEmail', () => {
  it('renders a welcome message for the new user', () => {
    const mail = buildWelcomeEmail({ to: 'new@example.com', name: 'Alice' });

    expect(mail.to).toBe('new@example.com');
    expect(mail.subject).toBe('Welcome to Base BE');
    expect(mail.text).toContain('Hi Alice,');
    expect(mail.html).toContain('<p>Hi Alice,</p>');
  });

  it('falls back to a neutral greeting for blank names', () => {
    const mail = buildWelcomeEmail({ to: 'new@example.com', name: '   ' });

    expect(mail.text).toContain('Hi there,');
  });

  it('escapes html in the display name', () => {
    const mail = buildWelcomeEmail({ to: 'new@example.com', name: '<script>alert(1)</script>' });

    expect(mail.html).not.toContain('<script>');
    expect(mail.html).toContain('&lt;script&gt;');
    expect(mail.text).toContain('<script>alert(1)</script>');
  });
});
