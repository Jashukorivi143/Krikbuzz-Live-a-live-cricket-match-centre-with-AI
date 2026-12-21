import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";

export const metadata: Metadata = {
  title: "Create a fan account",
  description: "Join Krikbuzz Live to call the next over, climb the fan leaderboard and follow every ball live.",
};

export default function SignupPage() {
  return <AuthForm mode="signup" />;
}
