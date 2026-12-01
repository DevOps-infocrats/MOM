import { z } from 'zod'

export const loginSchema = z.object({ email: z.email('Enter a valid email address.'), password: z.string().min(1, 'Enter your password.'), remember: z.boolean() })
export const registerSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter your name.').max(180),
  email: z.email('Enter a valid email address.'),
  password: z.string().min(10, 'Use at least 10 characters.').regex(/[A-Za-z]/, 'Include at least one letter.').regex(/[0-9]/, 'Include at least one number.'),
  password_confirm: z.string(),
}).refine((value) => value.password === value.password_confirm, { path: ['password_confirm'], message: 'The passwords do not match.' })
export const emailSchema = z.object({ email: z.email('Enter a valid email address.') })
export const resetSchema = z.object({ password: z.string().min(10, 'Use at least 10 characters.').regex(/[A-Za-z]/, 'Include at least one letter.').regex(/[0-9]/, 'Include at least one number.'), password_confirm: z.string() }).refine((value) => value.password === value.password_confirm, { path: ['password_confirm'], message: 'The passwords do not match.' })
