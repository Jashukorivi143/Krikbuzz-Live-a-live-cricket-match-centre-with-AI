import Link from "next/link";
import { Compass } from "lucide-react";

export default function NotFound() {
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 py-16 text-center sm:px-6">
      <div className="card card-pad w-full">
        <span className="empty-icon mx-auto" aria-hidden="true">
          <Compass size={26} />
        </span>
        <p className="eyebrow mt-4 justify-center">404 · Off the field</p>
        <h1 className="section-title mt-2">That page is outside the boundary rope.</h1>
        <p className="section-subtitle mx-auto mt-2 max-w-[46ch]">
          The link may be old or mistyped. The live match centre is still running — head back and catch the next ball.
        </p>
        <Link href="/" className="btn btn-primary mt-6">
          Back to the match centre
        </Link>
      </div>
    </div>
  );
}
