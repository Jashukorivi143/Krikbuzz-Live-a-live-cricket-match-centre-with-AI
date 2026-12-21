import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { getDb, hashPassword, verifyPassword } from "./db";
import type { PublicUser, Role } from "../lib/types";

const globalAuth = globalThis as unknown as { __krikbuzzSecret?: Uint8Array };

function authSecret(): Uint8Array {
  if (globalAuth.__krikbuzzSecret) return globalAuth.__krikbuzzSecret;
  const envSecret = process.env.AUTH_SECRET;
  if (envSecret && envSecret.length >= 16) {
    globalAuth.__krikbuzzSecret = new TextEncoder().encode(envSecret);
    return globalAuth.__krikbuzzSecret;
  }
  const secretPath = path.join(path.dirname(process.env.DATABASE_PATH || process.env.KRIKBUZZ_DB_PATH || path.join(process.cwd(), "data", "krikbuzz.db")), ".auth-secret");
  try {
    fs.mkdirSync(path.dirname(secretPath), { recursive: true });
    if (!fs.existsSync(secretPath)) {
      fs.writeFileSync(secretPath, crypto.randomBytes(48).toString("hex"), { mode: 0o600 });
    }
    globalAuth.__krikbuzzSecret = new TextEncoder().encode(fs.readFileSync(secretPath, "utf8").trim());
  } catch {
    console.warn("[auth] AUTH_SECRET is not set and a secret file could not be created; sessions will not survive a restart.");
    globalAuth.__krikbuzzSecret = crypto.randomBytes(48);
  }
  return globalAuth.__krikbuzzSecret;
}

export interface UserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: string;
}

export function toPublicUser(row: UserRow): PublicUser {
  return { id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at };
}

export async function signToken(user: PublicUser): Promise<string> {
  return new SignJWT({ role: user.role, name: user.name, email: user.email })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(authSecret());
}

export async function getAuthUser(req: Request): Promise<PublicUser | null> {
  const header = req.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) return null;
  try {
    const { payload } = await jwtVerify(match[1], authSecret(), { algorithms: ["HS256"] });
    if (!payload.sub) return null;
    const row = getDb().prepare("SELECT * FROM users WHERE id = ?").get(payload.sub) as UserRow | undefined;
    return row ? toPublicUser(row) : null;
  } catch {
    return null;
  }
}

export interface SignupInput {
  email: string;
  password: string;
  name: string;
}

export function createUser(input: SignupInput): { user: PublicUser } | { conflict: true } {
  const db = getDb();
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim().replace(/\s+/g, " ");
  if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) return { conflict: true };
  const id = crypto.randomUUID();
  const createdAt = new Date().toISOString();
  db.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'fan', ?)").run(
    id,
    email,
    name,
    hashPassword(input.password),
    createdAt,
  );
  return { user: { id, email, name, role: "fan", createdAt } };
}

export function authenticate(email: string, password: string): PublicUser | null {
  const row = getDb().prepare("SELECT * FROM users WHERE email = ?").get(email.trim().toLowerCase()) as UserRow | undefined;
  if (!row) {
    // Equalise timing with the normal verify path.
    verifyPassword(password, "scrypt$00$00");
    return null;
  }
  return verifyPassword(password, row.password_hash) ? toPublicUser(row) : null;
}
