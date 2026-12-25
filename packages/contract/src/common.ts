import { z } from 'zod';

/** The error body most routes answer with. Some add a `code`. */
export const apiErrorSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
});

export type ApiError = z.infer<typeof apiErrorSchema>;
