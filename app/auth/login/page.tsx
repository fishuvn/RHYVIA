import type { Metadata } from 'next';
import { Card } from '@/components/ui/Card';
import { LoginForm } from '@/components/auth/AuthForms';
import { sanitizeNextPath } from '@/lib/auth/safe-next';

export const metadata: Metadata = {
  title: 'Sign In',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string; mode?: string }>;
}) {
  const params = await searchParams;
  const nextPath = params.next ? sanitizeNextPath(params.next, '/map') : undefined;
  const initialMode = params.mode === 'forgot' ? 'forgot' : 'signin';

  return (
    <div className="mx-auto flex max-w-md flex-col justify-center px-4 py-14 sm:px-6">
      <div className="mb-6">
        <h1 className="text-3xl font-extrabold tracking-tight text-ink">Sign in to RHYVIA</h1>
        <p className="mt-2 text-sm text-ink-secondary">
          Report cabinet issues, suggest arcade updates, and join community forum threads.
        </p>
      </div>
      <Card className="p-6">
        <LoginForm nextPath={nextPath} initialError={params.error} initialMode={initialMode} />
      </Card>
    </div>
  );
}
