import { z } from 'zod';

export const PASSWORD_POLICY_MESSAGE = 'Password must be 12-128 characters and include uppercase, lowercase, digit and special characters';

export const passwordSchema = z
  .string()
  .min(12, PASSWORD_POLICY_MESSAGE)
  .max(128, PASSWORD_POLICY_MESSAGE)
  .regex(/[A-Z]/, PASSWORD_POLICY_MESSAGE)
  .regex(/[a-z]/, PASSWORD_POLICY_MESSAGE)
  .regex(/[0-9]/, PASSWORD_POLICY_MESSAGE)
  .regex(/[^A-Za-z0-9]/, PASSWORD_POLICY_MESSAGE)
  .refine((value) => !['change-me', 'demo123'].includes(value.toLowerCase()), PASSWORD_POLICY_MESSAGE);

export function validatePassword(value: unknown): string {
  const result = passwordSchema.safeParse(value);
  if (!result.success) {
    throw new Error(result.error.issues[0]?.message || PASSWORD_POLICY_MESSAGE);
  }
  return result.data;
}
