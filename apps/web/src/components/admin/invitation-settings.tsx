'use client';

/**
 * The Invited tab's settings: how long the link in an invitation works (1–168 hours, for partners
 * and staff; a password-reset link keeps its hour), whether and how long before it stops working an
 * invited partner gets a reminder, and the country code phone fields start with. Needs
 * settings.manage to change; everyone who sees partners sees them.
 */
import { callingCode, countryNameIn } from '@fb/shared/countries';
import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { PhoneCountryPicker } from '@/components/phone-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

export function InvitationSettings({ canManage }: { canManage: boolean }) {
  const [hours, setHours] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [country, setCountry] = useState<string | null>(null);
  const [reminder, setReminder] = useState(0);
  const [reminderDraft, setReminderDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    fetch('/api/admin/partner-settings')
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => {
        if (!b) return;
        setHours(b.inviteHours);
        setDraft(String(b.inviteHours));
        setCountry(b.phoneCountry);
        setReminder(b.reminderHours);
        setReminderDraft(String(b.reminderHours || 24));
      })
      .catch(() => {});
  }, []);

  async function put(body: Record<string, unknown>, done: string) {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/partner-settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const b = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(b.error ?? 'Could not save');
      setHours(b.inviteHours);
      setDraft(String(b.inviteHours));
      setCountry(b.phoneCountry);
      setReminder(b.reminderHours);
      if (b.reminderHours) setReminderDraft(String(b.reminderHours));
      toast.success(done);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (hours === null) return null;
  const n = Number(draft);
  const valid = Number.isInteger(n) && n >= 1 && n <= 168;
  const r = Number(reminderDraft);
  const reminderValid = Number.isInteger(r) && r >= 1 && r <= 168;
  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
        <div className="min-w-0 flex-[1_1_18rem]">
          <div className="font-medium">How long an invitation link works</div>
          <div className="text-muted-foreground">
            The link in every invitation email, 1 to 168 hours: a partner you add (or send it again), a new
            staff member, a partner's team member and an advertiser's login. Links sent before keep the time
            they had. A password-reset link always works for 1 hour.
          </div>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (valid && n !== hours) void put({ inviteHours: n }, 'Invitation links changed');
          }}
        >
          <Input
            type="number"
            min={1}
            max={168}
            step={1}
            className="w-24"
            aria-label="Hours an invitation link works"
            aria-invalid={!valid || undefined}
            value={draft}
            disabled={!canManage || busy}
            onChange={(e) => setDraft(e.target.value)}
          />
          <span className="text-muted-foreground">hours</span>
          {canManage && (
            <Button type="submit" size="sm" disabled={busy || !valid || n === hours}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save
            </Button>
          )}
        </form>
      </CardContent>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
        <div className="min-w-0 flex-[1_1_18rem]">
          <div className="font-medium">Reminder before the link stops working</div>
          <div className="text-muted-foreground">
            {reminder
              ? `A partner who has not chosen a password gets one reminder email ${reminder} ${reminder === 1 ? 'hour' : 'hours'} before their link stops working (halfway, for links shorter than that), with the same link. Links that have already stopped working get none.`
              : 'Off: invited partners get no reminder. Turn it on to send one email before their link stops working.'}
          </div>
        </div>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (reminderValid && r !== reminder) void put({ reminderHours: r }, 'Reminder changed');
          }}
        >
          <Switch
            aria-label="Send a reminder"
            checked={reminder > 0}
            disabled={!canManage || busy}
            onCheckedChange={(on) =>
              void put(
                { reminderHours: on ? (reminderValid ? r : 24) : 0 },
                on ? 'Reminders on' : 'Reminders off',
              )
            }
          />
          {reminder > 0 && (
            <>
              <Input
                type="number"
                min={1}
                max={168}
                step={1}
                className="w-24"
                aria-label="Hours before the link stops working"
                aria-invalid={!reminderValid || undefined}
                value={reminderDraft}
                disabled={!canManage || busy}
                onChange={(e) => setReminderDraft(e.target.value)}
              />
              <span className="text-muted-foreground">hours before</span>
              {canManage && (
                <Button type="submit" size="sm" disabled={busy || !reminderValid || r === reminder}>
                  Save
                </Button>
              )}
            </>
          )}
        </form>
      </CardContent>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 border-t p-4 text-sm">
        <div className="min-w-0 flex-[1_1_18rem]">
          <div className="font-medium">Phone numbers start with</div>
          <div className="text-muted-foreground">
            The country code the phone fields show first when you add a partner
            {country && callingCode(country)
              ? ` (now ${countryNameIn(country)}, +${callingCode(country)})`
              : ''}
            . Partners see it on their settings page too, until they choose their own.
          </div>
        </div>
        <PhoneCountryPicker
          country={country}
          label="Country code phone numbers start with"
          disabled={!canManage || busy}
          onChange={(c) => {
            if (c !== country) void put({ phoneCountry: c }, 'Phone code changed');
          }}
        />
      </CardContent>
    </Card>
  );
}
