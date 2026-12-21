import type { Metadata } from "next";
import Link from "next/link";
import { WifiOff } from "lucide-react";

export const metadata: Metadata = {
  title: "Offline",
  description: "Krikbuzz Live is offline. Your cached scorecard is on the match centre.",
};

export default function OfflinePage() {
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 py-16 text-center sm:px-6">
      <div className="card card-pad w-full">
        <span className="empty-icon mx-auto" aria-hidden="true">
          <WifiOff size={26} />
        </span>
        <p className="eyebrow mt-4 justify-center">No connection</p>
        <h1 className="section-title mt-2">You are offline.</h1>
        <p className="section-subtitle mx-auto mt-2 max-w-[46ch]">
          Live balls will resume as soon as your connection returns. Open the match centre to see the last scorecard saved on this device.
        </p>
        <Link href="/" className="btn btn-primary mt-6">
          Open the cached match centre
        </Link>
      </div>
    </div>
  );
}
