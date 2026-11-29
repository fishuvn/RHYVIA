import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ChevronLeft } from 'lucide-react';
import { ThreadDetailClient } from '@/components/forum/ThreadDetailClient';
import { getForumThreadDetail } from '@/lib/data/forum';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';

interface ThreadPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: ThreadPageProps): Promise<Metadata> {
  const { id } = await params;
  const detail = await getForumThreadDetail(id, null);
  if (!detail) {
    return {
      title: 'Discussion Not Found',
    };
  }
  return {
    title: detail.thread.title,
    description: detail.thread.body.slice(0, 155),
  };
}

export default async function ForumThreadPage({ params }: ThreadPageProps) {
  const { id } = await params;
  const { profile } = await getCurrentUserWithProfile();
  const detail = await getForumThreadDetail(id, profile);

  if (!detail) {
    notFound();
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-5">
        <Link
          href="/forum"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-ink-secondary transition-colors hover:text-ink"
        >
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          Back to Community Forum
        </Link>
      </div>

      <ThreadDetailClient detail={detail} />
    </div>
  );
}
