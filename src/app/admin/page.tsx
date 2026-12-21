import type { Metadata } from "next";
import { AdminRoom } from "@/components/AdminRoom";

export const metadata: Metadata = {
  title: "Control room",
  description: "Admin controls for the Krikbuzz Live demo match simulator.",
};

export default function AdminPage() {
  return <AdminRoom matchId="demo" />;
}
