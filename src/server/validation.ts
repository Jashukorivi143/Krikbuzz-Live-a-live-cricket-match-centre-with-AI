import { z } from "zod";

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address.").max(254),
  password: z.string().min(8, "Password must be at least 8 characters.").max(72, "Password must be 72 characters or fewer."),
  name: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(50, "Name must be 50 characters or fewer.")
    .regex(/^[\p{L}\p{N} ._'’-]+$/u, "Name contains unsupported characters."),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password.").max(72),
});

export const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0).max(49),
  bucket: z.enum(["0-5", "6-10", "11+"]),
});

export const chatSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message cannot be empty.")
    .max(500, "Message must be 500 characters or fewer.")
    .refine((value) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value), "Message contains control characters."),
});

export const askSchema = z.object({
  question: z.string().trim().min(2, "Ask a slightly longer question.").max(500, "Question must be 500 characters or fewer."),
});

const outcomeSchema = z.object({
  runs: z.number().int().min(0).max(12).optional(),
  batterRuns: z.number().int().min(0).max(12).optional(),
  legal: z.boolean().optional(),
  extraType: z.enum(["wide", "noball", "bye", "legbye"]).nullable().optional(),
  wicket: z.boolean().optional(),
  wicketType: z.string().trim().max(30).nullable().optional(),
});

export const pushSubscribeSchema = z.object({
  endpoint: z.string().trim().url("Push endpoint must be a valid URL.").max(1000).refine((v) => v.startsWith("https://"), "Push endpoint must use HTTPS."),
  keys: z.object({
    p256dh: z.string().trim().min(20, "Invalid p256dh key.").max(200),
    auth: z.string().trim().min(8, "Invalid auth secret.").max(100),
  }),
  matchId: z.string().trim().max(64).nullable().optional(),
});

export const pushUnsubscribeSchema = z.object({
  endpoint: z.string().trim().url("Push endpoint must be a valid URL.").max(1000),
});

export const simulateSchema = z.object({
  count: z.number().int().min(1).max(40).optional(),
  outcomes: z.array(outcomeSchema).max(40).optional(),
});
