import { createZodDto } from 'nestjs-zod';
import { z } from 'zod';

const fileIdParamSchema = z.object({
  id: z.uuid(),
});

export class FileIdParamDto extends createZodDto(fileIdParamSchema) {}
