/** The question box of AI reports (SPEC AI-2), for staff and partners. */
import { z } from 'zod';

export const askInput = z.object({
  question: z.string().trim().min(3, 'Ask a question').max(500, 'Keep the question under 500 characters'),
  // The portal language the answer is written in
  language: z
    .string()
    .regex(/^[a-z]{2}$/)
    .optional(),
});
