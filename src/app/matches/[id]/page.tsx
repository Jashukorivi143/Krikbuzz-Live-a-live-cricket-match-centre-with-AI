import type { Metadata } from "next";
import { MatchCentre } from "@/components/MatchCentre";
import { getMatchRow } from "@/server/state";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const match = getMatchRow(id);
  if (!match) return { title: "Match not found" };
  return { title: `${match.team1} vs ${match.team2} — live score` };
}

export default async function MatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <MatchCentre matchId={id} />;
}
