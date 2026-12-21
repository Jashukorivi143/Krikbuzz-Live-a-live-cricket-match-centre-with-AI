export type Role = "fan" | "admin";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface FirstInnings {
  runs: number;
  wickets: number;
  overs: string;
}

export interface Score {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  innings: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRunRate: number | null;
  firstInnings: FirstInnings | null;
}

export interface BatterLine {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  onStrike: boolean;
  dismissed: boolean;
}

export interface BowlerLine {
  name: string;
  balls: number;
  runs: number;
  wickets: number;
  economy: number;
}

export interface Ball {
  id: number;
  matchId: string;
  seq: number;
  cycle: number;
  innings: number;
  over: number;
  ball: number;
  display: string;
  legal: boolean;
  runs: number;
  batterRuns: number;
  extraRuns: number;
  extraType: string | null;
  wicket: boolean;
  wicketType: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  score: Score;
  inningsEnd: boolean;
  matchComplete: boolean;
  commentary: string;
  commentarySource: string;
  createdAt: string;
}

export interface MatchSummary {
  id: string;
  title: string;
  venue: string;
  team1: string;
  team2: string;
  format: string;
  totalOvers: number;
  status: "live" | "completed";
  cycle: number;
  loop: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  score: Score;
  striker: BatterLine;
  nonStriker: BatterLine;
  bowler: BowlerLine;
  lastSeq: number;
  recentBalls: Ball[];
  updatedAt: string;
}

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface Prediction {
  id: string;
  matchId: string;
  userId: string;
  userName?: string;
  cycle: number;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  runs: number | null;
  points: number | null;
  scoredAt: string | null;
  createdAt: string;
}

export interface LeaderboardRow {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  hits: number;
  scored: number;
  predictions: number;
}

export interface ChatMessage {
  id: number;
  matchId: string;
  cycle: number;
  user: { id: string; name: string };
  text: string;
  createdAt: string;
}

export interface BallEvent extends Ball {
  type: "ball";
}

export interface CommentaryEvent {
  type: "commentary";
  matchId: string;
  seq: number;
  commentary: string;
  commentarySource: string;
}

export interface ChatEvent {
  type: "chat";
  message: ChatMessage;
}

export interface PredictionsScoredEvent {
  type: "predictions_scored";
  matchId: string;
  cycle: number;
  innings: number;
  over: number;
  overRuns: number;
  bucket: PredictionBucket;
  scored: number;
}

export interface InningsSummary {
  matchId: string;
  cycle: number;
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string;
  summary: string;
  highlights: [string, string, string];
  source: "rules" | "llm";
  createdAt: string;
}

export interface InningsSummaryEvent {
  type: "innings_summary";
  matchId: string;
  summary: InningsSummary;
}

export interface AskResponse {
  answer: string;
  source: "rules" | "llm";
  grounded: true;
}

export const PREDICTION_BUCKETS: PredictionBucket[] = ["0-5", "6-10", "11+"];

export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

export interface PredictionWindow {
  cycle: number;
  innings: number;
  over: number;
  open: boolean;
  lastSeq: number;
  myPrediction: Prediction | null;
  lastScored: Prediction | null;
  standing: LeaderboardRow | null;
}

export interface AskResult extends AskResponse {
  suggestions: string[];
}
