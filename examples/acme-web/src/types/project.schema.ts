import { z } from 'zod';

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1).max(60),
  description: z.string().max(500).optional(),
  owner: z.string().email(),
  status: z.enum(['draft', 'in review', 'shipped']),
  progress: z.number().int().min(0).max(100),
  tags: z.array(z.string().max(20)).max(8),
});
