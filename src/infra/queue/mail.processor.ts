import type { MailService } from '@/infra/mail/mail.service';
import type { MailMessage } from '@/infra/mail/mail.types';

import type { Job } from 'bullmq';

export function createMailProcessor(mail: MailService): (job: Job<MailMessage>) => Promise<void> {
  return async (job) => {
    await mail.send(job.data);
  };
}
