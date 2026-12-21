import { closeDb, databasePath, getDb, seed } from "../src/server/db";
import { getMatchSummary } from "../src/server/state";

const db = getDb();
const result = seed(db);
const match = getMatchSummary("demo");

console.log(`Database: ${databasePath()}`);
console.log(`Seeded users: admin=${result.adminEmail}, fan=${result.fanEmail}`);
console.log(`Demo match: ${match ? `${match.team1} vs ${match.team2} (${match.status}, seq ${match.lastSeq}, loop ${match.loop})` : "missing"}`);
console.log("Demo passwords: admin Admin@12345, fan Fan@12345 (override with SEED_ADMIN_PASSWORD / SEED_FAN_PASSWORD on a fresh database).");
closeDb();
