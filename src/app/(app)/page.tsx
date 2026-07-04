import Link from "next/link";
import { DocumentList } from "@/components/dashboard/DocumentList";
import { PdfUploadDropzone } from "@/components/upload/PdfUploadDropzone";
import { ArrowRight, Clock3 } from "lucide-react";

export default function HomePage() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      {/* Upload — always visible; in explore-only demos it toasts instead of
          uploading (see PdfUploadDropzone). */}
      <PdfUploadDropzone />

      {/* Recent documents, stacked below */}
      <section className="space-y-4">
        <div className="flex items-end justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Clock3 className="h-4 w-4 text-slate-400" />
            Recent
          </h2>
          <Link
            href="/courses"
            className="inline-flex items-center gap-1 text-[13px] font-semibold text-brand-700 hover:text-brand-800"
          >
            View all courses
            <ArrowRight className="h-3.5 w-3.5" />
          </Link>
        </div>
        <DocumentList limit={4} showSearch={false} />
      </section>
    </div>
  );
}
