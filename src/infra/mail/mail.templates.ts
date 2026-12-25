import { escapeHtml } from '@/common/helpers/sanitize.helper';

import type { MailMessage } from './mail.types';

export interface WelcomeEmailInput {
  to: string;
  name: string;
}

export function buildWelcomeEmail(input: WelcomeEmailInput): MailMessage {
  const trimmed = input.name.trim();
  const displayName = trimmed === '' ? 'there' : trimmed;
  return {
    to: input.to,
    subject: 'Welcome to Base BE',
    text: `Hi ${displayName},\n\nYour account has been created successfully. You can now sign in with your email address.\n\nIf you did not expect this email, you can ignore it.`,
    html: `<p>Hi ${escapeHtml(displayName)},</p><p>Your account has been created successfully. You can now sign in with your email address.</p><p>If you did not expect this email, you can ignore it.</p>`,
  };
}
