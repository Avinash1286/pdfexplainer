import { LessonPlayer } from "@/components/lesson/LessonPlayer";

// Next.js 16: params are async.
export default async function LessonPage(props: {
  params: Promise<{ documentId: string }>;
}) {
  const { documentId } = await props.params;
  return <LessonPlayer documentId={documentId} />;
}
