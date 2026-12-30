'use client';

/** A staff member's own notification choices, email language and push devices (COMM-3, BEY-16). */
import { StaffDigestCard } from '@/components/admin/staff-digest-card';
import { NotificationSettings } from '@/components/notification-settings';

export default function StaffNotificationsPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">Notifications</h1>
        <p className="text-sm text-muted-foreground">
          What you are told about, in the back office and on your devices. You only hear about partners you
          can see.
        </p>
      </div>
      <StaffDigestCard />
      <NotificationSettings />
    </div>
  );
}
