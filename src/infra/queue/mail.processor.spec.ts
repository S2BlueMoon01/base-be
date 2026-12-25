import { describe, expect, it, vi } from 'vitest';

import type { MailService } from '@/infra/mail/mail.service';
import type { MailMessage } from '@/infra/mail/mail.types';

import { createMailProcessor } from './mail.processor';

import type { Job } from 'bullmq';

describe('createMailProcessor', () => {
  it('delegates job data to the mail service', async () => {
    const send = vi.fn(() => Promise.resolve());
    const processor = createMailProcessor({ send } as unknown as MailService);
    const data: MailMessage = { to: 'user@example.com', subject: 'Hi', text: 'Body' };

    await processor({ data } as unknown as Job<MailMessage>);

    expect(send).toHaveBeenCalledWith(data);
  });

  it('propagates mail errors so BullMQ can retry the job', async () => {
    const send = vi.fn(() => Promise.reject(new Error('smtp down')));
    const processor = createMailProcessor({ send } as unknown as MailService);
    const data: MailMessage = { to: 'user@example.com', subject: 'Hi', text: 'Body' };

    await expect(processor({ data } as unknown as Job<MailMessage>)).rejects.toThrow('smtp down');
  });
});
