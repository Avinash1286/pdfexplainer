import { DocumentDetailClient } from "@/components/dashboard/DocumentDetailClient";

// Next.js 16: params is async.
export default async function DocumentDetailPage(props: {
  params: Promise<{ documentId: string }>;
}) {
  const { documentId } = await props.params;
  return <DocumentDetailClient documentId={documentId} />;
}
