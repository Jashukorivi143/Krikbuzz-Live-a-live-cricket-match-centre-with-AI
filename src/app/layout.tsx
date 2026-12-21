import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/inter";
import "./globals.css";
import { AuthProvider } from "@/components/AuthProvider";
import { SiteFooter, SiteHeader } from "@/components/SiteHeader";
import { PwaRegister } from "@/components/PwaRegister";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000"),
  title: {
    default: "Krikbuzz Live — Every ball. Every fan. One pulse.",
    template: "%s · Krikbuzz Live",
  },
  description:
    "A live cricket match centre with ball-by-ball commentary, next-over predictions, a fan leaderboard, moderated chat and grounded AI answers from the live scorecard.",
  applicationName: "Krikbuzz Live",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icon-192.png", sizes: "192x192", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    title: "Krikbuzz Live",
    statusBarStyle: "black-translucent",
  },
  openGraph: {
    title: "Krikbuzz Live — Every ball. Every fan. One pulse.",
    description: "Live cricket, grounded AI and predictions that lock before the next over.",
    type: "website",
    images: [{ url: "/stock/stadium-night.jpg", width: 1280, height: 720, alt: "A floodlit cricket stadium at night." }],
  },
  twitter: {
    card: "summary_large_image",
    title: "Krikbuzz Live — Every ball. Every fan. One pulse.",
    description: "Live cricket, grounded AI and predictions that lock before the next over.",
    images: ["/stock/stadium-night.jpg"],
  },
};

export const viewport: Viewport = {
  themeColor: "#06100c",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <AuthProvider>
          <a href="#main" className="skip-link">
            Skip to content
          </a>
          <SiteHeader />
          <main id="main">{children}</main>
          <SiteFooter />
        </AuthProvider>
        <PwaRegister />
      </body>
    </html>
  );
}
