import type { Metadata } from "next";
import { AuthForm } from "@/components/AuthForm";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to Krikbuzz Live to predict the next over, chat with the stands and track your points.",
};

export default function LoginPage() {
  return <AuthForm mode="login" />;
}
