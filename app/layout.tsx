import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import { headers } from 'next/headers';
import './globals.css';
import { isSupabaseConfigured } from '@/lib/env';
import { getMaintenanceState } from '@/lib/maintenance/server';
import {
  INACTIVE_MAINTENANCE_STATE,
  MAINTENANCE_PAGE_HEADER,
} from '@/lib/maintenance/status';
import { getCurrentUserWithProfile } from '@/lib/supabase/server';
import { THEME_INIT_SCRIPT } from '@/lib/theme';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import { NavigationIntentProvider } from '@/components/layout/NavigationIntentProvider';
import { Navbar } from '@/components/layout/Navbar';
import { Footer } from '@/components/layout/Footer';
import { RouteTransition } from '@/components/layout/RouteTransition';
import { SystemBanners } from '@/components/layout/SystemBanners';

const bricolage = localFont({
  src: './fonts/bricolage-grotesque-latin-wght-normal.woff2',
  weight: '200 800',
  style: 'normal',
  variable: '--font-bricolage',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

const publicSans = localFont({
  src: './fonts/public-sans-latin-wght-normal.woff2',
  weight: '100 900',
  style: 'normal',
  variable: '--font-public-sans',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'sans-serif'],
});

const jetbrainsMono = localFont({
  src: './fonts/jetbrains-mono-latin-wght-normal.woff2',
  weight: '100 800',
  style: 'normal',
  variable: '--font-jetbrains-mono',
  display: 'swap',
  fallback: ['ui-monospace', 'SFMono-Regular', 'monospace'],
});

export const metadata: Metadata = {
  title: {
    default: 'RHYVIA — One rhythm. Many worlds.',
    template: '%s · RHYVIA',
  },
  description:
    'The community platform for rhythm-game enthusiasts worldwide. Find arcades nearby, check live cabinet status, browse song charts, and join the community forum.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  interactiveWidget: 'resizes-content',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f6f4ef' },
    { media: '(prefers-color-scheme: dark)', color: '#0e1117' },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const supabaseReady = isSupabaseConfigured();
  const [{ profile }, maintenance] = supabaseReady
    ? await Promise.all([getCurrentUserWithProfile(), getMaintenanceState()])
    : [{ profile: null }, INACTIVE_MAINTENANCE_STATE];
  const suppressMaintenanceBanner =
    maintenance.active && (await headers()).get(MAINTENANCE_PAGE_HEADER) === '1';

  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${bricolage.variable} ${publicSans.variable} ${jetbrainsMono.variable}`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-dvh flex flex-col bg-ground text-ink antialiased overflow-x-clip">
        <ThemeProvider>
          <a
            href="#main-content"
            className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-cobalt focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-white"
          >
            Skip to main content
          </a>
          <NavigationIntentProvider>
            <SystemBanners
              supabaseConfigured={supabaseReady}
              isBanned={Boolean(profile?.is_banned)}
              maintenance={suppressMaintenanceBanner ? INACTIVE_MAINTENANCE_STATE : maintenance}
            />
            <Navbar profile={profile} />
            <main id="main-content" tabIndex={-1} className="flex-1 focus:outline-none">
              <RouteTransition>{children}</RouteTransition>
            </main>
            <Footer />
          </NavigationIntentProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
