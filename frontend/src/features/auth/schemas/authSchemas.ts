import { z } from 'zod'

const loginIdentifier = z.string().trim().max(254).refine(value =>
  z.email().safeParse(value).success ||
  (/^[+0-9 ()-]{10,24}$/.test(value) && /^(?:\+?91)?[6-9][0-9]{9}$/.test(value.replace(/[ ()-]/g, ''))),
  'Enter a valid email address or mobile number.',
)
export const loginSchema = z.object({ identifier: loginIdentifier, password: z.string().min(1, 'Enter your password.'), remember: z.boolean() })
export const registerSchema = z.object({
  full_name: z.string().trim().min(2, 'Enter your name.').max(180),
  email: z.email('Enter a valid email address.'),
  password: z.string().min(10, 'Use at least 10 characters.').regex(/[A-Za-z]/, 'Include at least one letter.').regex(/[0-9]/, 'Include at least one number.'),
  password_confirm: z.string(),
}).refine((value) => value.password === value.password_confirm, { path: ['password_confirm'], message: 'The passwords do not match.' })
export const emailSchema = z.object({ email: z.email('Enter a valid email address.') })
export const resetSchema = z.object({ password: z.string().min(10, 'Use at least 10 characters.').regex(/[A-Za-z]/, 'Include at least one letter.').regex(/[0-9]/, 'Include at least one number.'), password_confirm: z.string() }).refine((value) => value.password === value.password_confirm, { path: ['password_confirm'], message: 'The passwords do not match.' })
export const accountSetupSchema = z.object({
  email: z.email('Enter a valid email address.'),
  temporary_password: z.string().min(1, 'Enter the temporary password from your email.'),
  first_name: z.string().trim().min(1, 'Enter your first name.').max(150),
  last_name: z.string().trim().min(1, 'Enter your last name.').max(150),
  phone_number: z.string().trim().min(5, 'Enter your phone number.').max(32, 'Use 32 characters or fewer.'),
  password: z.string().min(10, 'Use at least 10 characters.').regex(/[A-Za-z]/, 'Include at least one letter.').regex(/[0-9]/, 'Include at least one number.'),
  password_confirm: z.string(),
}).refine((value) => value.password === value.password_confirm, { path: ['password_confirm'], message: 'The passwords do not match.' })
