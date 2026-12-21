import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import Database from "better-sqlite3";

export type Db = Database.Database;

const globalStore = globalThis as unknown as { __krikbuzzDb?: Db; __krikbuzzDbPath?: string };

export function databasePath(): string {
  return process.env.DATABASE_PATH || process.env.KRIKBUZZ_DB_PATH || path.join(process.cwd(), "data", "krikbuzz.db");
}

export function getDb(): Db {
  const target = databasePath();
  if (globalStore.__krikbuzzDb && globalStore.__krikbuzzDbPath === target) return globalStore.__krikbuzzDb;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const db = new Database(target);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  migrate(db);
  seed(db);
  globalStore.__krikbuzzDb = db;
  globalStore.__krikbuzzDbPath = target;
  return db;
}

export function closeDb(): void {
  if (globalStore.__krikbuzzDb) {
    globalStore.__krikbuzzDb.close();
    globalStore.__krikbuzzDb = undefined;
    globalStore.__krikbuzzDbPath = undefined;
  }
}

function migrate(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      venue TEXT NOT NULL,
      team1 TEXT NOT NULL,
      team2 TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'T20',
      total_overs INTEGER NOT NULL DEFAULT 20,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS match_state (
      match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
      cycle INTEGER NOT NULL DEFAULT 1,
      loop INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'completed')),
      innings INTEGER NOT NULL DEFAULT 1,
      target INTEGER,
      runs INTEGER NOT NULL DEFAULT 0,
      wickets INTEGER NOT NULL DEFAULT 0,
      legal_balls INTEGER NOT NULL DEFAULT 0,
      first_innings_runs INTEGER,
      first_innings_wickets INTEGER,
      first_innings_balls INTEGER,
      striker TEXT,
      non_striker TEXT,
      bowler TEXT,
      next_seq INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      legal INTEGER NOT NULL,
      runs INTEGER NOT NULL,
      batter_runs INTEGER NOT NULL,
      extra_runs INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,
      wicket INTEGER NOT NULL DEFAULT 0,
      wicket_type TEXT,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      score_runs INTEGER NOT NULL,
      score_wickets INTEGER NOT NULL,
      score_legal_balls INTEGER NOT NULL,
      score_json TEXT NOT NULL,
      innings_end INTEGER NOT NULL DEFAULT 0,
      match_complete INTEGER NOT NULL DEFAULT 0,
      commentary TEXT NOT NULL,
      commentary_source TEXT NOT NULL DEFAULT 'rules',
      created_at TEXT NOT NULL,
      UNIQUE (match_id, seq)
    );
    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq ON balls(match_id, cycle, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_over ON balls(match_id, cycle, innings, over_number);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cycle INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      runs INTEGER,
      points INTEGER,
      scored_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE (match_id, cycle, innings, over_number, user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_predictions_match_cycle ON predictions(match_id, cycle, user_id);
    CREATE INDEX IF NOT EXISTS idx_predictions_over ON predictions(match_id, cycle, innings, over_number);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_match_cycle_id ON chat_messages(match_id, cycle, id);
    CREATE INDEX IF NOT EXISTS idx_chat_user_time ON chat_messages(user_id, match_id, created_at);

    CREATE TABLE IF NOT EXISTS moderation_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      text TEXT NOT NULL,
      category TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      cycle INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      bowling_team TEXT NOT NULL,
      runs INTEGER NOT NULL,
      wickets INTEGER NOT NULL,
      legal_balls INTEGER NOT NULL,
      summary TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'rules',
      created_at TEXT NOT NULL,
      UNIQUE (match_id, cycle, innings)
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      user_id TEXT,
      match_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
}

export interface SeedResult {
  adminEmail: string;
  fanEmail: string;
  demoCreated: boolean;
}

export function seed(db: Db = getDb()): SeedResult {
  const now = new Date().toISOString();
  const adminEmail = (process.env.SEED_ADMIN_EMAIL || "admin@krikbuzz.test").toLowerCase();
  const adminPassword = process.env.SEED_ADMIN_PASSWORD || "Admin@12345";
  const fanEmail = (process.env.SEED_FAN_EMAIL || "fan@krikbuzz.test").toLowerCase();
  const fanPassword = process.env.SEED_FAN_PASSWORD || "Fan@12345";

  const insertUser = db.prepare(
    "INSERT OR IGNORE INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  if (!db.prepare("SELECT 1 FROM users WHERE email = ?").get(adminEmail)) {
    insertUser.run(crypto.randomUUID(), adminEmail, "Krikbuzz Admin", hashPassword(adminPassword), "admin", now);
  }
  if (!db.prepare("SELECT 1 FROM users WHERE email = ?").get(fanEmail)) {
    insertUser.run(crypto.randomUUID(), fanEmail, "Demo Fan", hashPassword(fanPassword), "fan", now);
  }

  const existingMatch = db.prepare("SELECT id FROM matches WHERE id = 'demo'").get();
  if (!existingMatch) {
    db.prepare(
      "INSERT INTO matches (id, title, venue, team1, team2, format, total_overs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    ).run("demo", "India vs Australia · T20 Showdown", "Krikbuzz Arena, Bengaluru", "India", "Australia", "T20", 20, now);
    db.prepare(
      `INSERT INTO match_state
        (match_id, cycle, loop, status, innings, target, runs, wickets, legal_balls,
         first_innings_runs, first_innings_wickets, first_innings_balls,
         striker, non_striker, bowler, next_seq, updated_at)
       VALUES ('demo', 1, 1, 'live', 1, NULL, 0, 0, 0, NULL, NULL, NULL, ?, ?, ?, 1, ?)`,
    ).run(LINEUPS.India.batters[0], LINEUPS.India.batters[1], LINEUPS.Australia.bowlers[0], now);
  }

  return { adminEmail, fanEmail, demoCreated: !existingMatch };
}

export const LINEUPS: Record<string, { batters: string[]; bowlers: string[] }> = {
  India: {
    batters: [
      "Rohit Sharma",
      "Shubman Gill",
      "Virat Kohli",
      "Suryakumar Yadav",
      "Rishabh Pant",
      "Hardik Pandya",
      "Ravindra Jadeja",
      "Axar Patel",
      "Kuldeep Yadav",
      "Arshdeep Singh",
      "Jasprit Bumrah",
    ],
    bowlers: ["Jasprit Bumrah", "Arshdeep Singh", "Kuldeep Yadav", "Ravindra Jadeja", "Hardik Pandya", "Axar Patel"],
  },
  Australia: {
    batters: [
      "Travis Head",
      "Mitchell Marsh",
      "Steve Smith",
      "Marnus Labuschagne",
      "Glenn Maxwell",
      "Marcus Stoinis",
      "Tim David",
      "Pat Cummins",
      "Mitchell Starc",
      "Adam Zampa",
      "Josh Hazlewood",
    ],
    bowlers: ["Mitchell Starc", "Josh Hazlewood", "Pat Cummins", "Adam Zampa", "Glenn Maxwell", "Marcus Stoinis"],
  },
};

// Kept here so seeding never imports auth.ts (which imports the database).
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}
