import { DocumentList } from "@/components/dashboard/DocumentList";

export default function CoursesPage() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Courses
        </h1>
        <p className="mt-1 text-sm text-slate-500">
          Every lesson you&rsquo;ve generated, plus jobs still processing.
        </p>
      </div>
      <DocumentList />
    </div>
  );
}
