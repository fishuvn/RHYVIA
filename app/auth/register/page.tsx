import type { Metadata } from 'next';
import { Card } from '@/components/ui/Card';
import { RegisterForm } from '@/components/auth/AuthForms';
import { sanitizeNextPath } from '@/lib/auth/safe-next';

export const metadata: Metadata = {
  title: 'Join RHYVIA',
};

export default async function RegisterPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const nextPath = params.next ? sanitizeNextPath(params.next, '/map') : undefined;

  return (
    <div className="mx-auto flex max-w-md flex-col justify-center px-4 py-14 sm:px-6">
      <div className="mb-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-ink">Join RHYVIA</h1>
        <p className="mt-2 text-sm text-ink-secondary">
          One rhythm. Many worlds. Help keep worldwide arcade status and player discussions accurate.
        </p>
      </div>
      <Card className="p-6">
        <RegisterForm nextPath={nextPath} />
      </Card>
    </div>
  );
}
