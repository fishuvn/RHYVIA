import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getMaintenanceState } from '@/lib/maintenance/server';
import { MaintenanceNotice } from '@/components/layout/MaintenanceNotice';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Maintenance',
  description: 'RHYVIA is temporarily unavailable while maintenance is in progress.',
  robots: {
    index: false,
    follow: false,
  },
};

export default async function MaintenancePage() {
  const maintenance = await getMaintenanceState();

  if (!maintenance.active) {
    redirect('/');
  }

  return <MaintenanceNotice message={maintenance.message} />;
}
