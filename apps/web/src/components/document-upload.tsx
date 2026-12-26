'use client';

import { Loader2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
/**
 * Upload a document for one compliance item (ONB-4): a file (PDF, JPEG, PNG or WebP, 10 MB at
 * most) and an optional note. Used by partners on their Compliance page and by staff on the
 * partner's Compliance tab (who can also approve it at once, with an expiry date).
 */
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { errorOf } from './compliance-types';

const MAX = 10 * 1024 * 1024;

export function DocumentUpload({
  url,
  requirementId,
  label,
  buttonLabel,
  staff = false,
  onDone,
}: {
  url: string;
  requirementId: string;
  label: string;
  buttonLabel?: string;
  /** Staff can approve on upload */
  staff?: boolean;
  onDone: () => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState('');
  const [approve, setApprove] = useState(false);
  const [expiresAt, setExpiresAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const reset = () => {
    setFile(null);
    setNote('');
    setApprove(false);
    setExpiresAt('');
    setError('');
  };

  async function send() {
    if (!file) return setError(tr('Choose a file'));
    if (file.size > MAX) return setError(tr('The file is larger than 10 MB'));
    setBusy(true);
    setError('');
    const form = new FormData();
    form.set('file', file);
    form.set('requirementId', requirementId);
    if (note.trim()) form.set('note', note.trim());
    if (staff && approve) {
      form.set('approve', '1');
      if (expiresAt) form.set('expiresAt', expiresAt);
    }
    const res = await fetch(url, { method: 'POST', body: form });
    setBusy(false);
    if (!res.ok) return setError(await errorOf(res, tr('The upload failed')));
    toast.success(
      staff && approve ? tr('Uploaded and approved') : tr('Uploaded. We will review it shortly.'),
    );
    setOpen(false);
    reset();
    onDone();
  }

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Upload className="mr-2 h-4 w-4" />
        {buttonLabel ?? tr('Upload')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) reset();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{tr('Upload: {label}', { label })}</DialogTitle>
            <DialogDescription>{tr('A PDF, JPEG, PNG or WebP file, 10 MB at most.')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor={`file-${requirementId}`}>{tr('File')}</Label>
              <Input
                ref={input}
                id={`file-${requirementId}`}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`note-${requirementId}`}>{tr('Note (optional)')}</Label>
              <Textarea
                id={`note-${requirementId}`}
                maxLength={500}
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
            {staff && (
              <div className="space-y-2 rounded-md border p-3">
                <div className="flex items-center gap-2">
                  <Checkbox
                    id={`approve-${requirementId}`}
                    checked={approve}
                    onCheckedChange={(v) => setApprove(v === true)}
                  />
                  <Label htmlFor={`approve-${requirementId}`}>{tr('Approve it now')}</Label>
                </div>
                {approve && (
                  <div className="space-y-1">
                    <Label htmlFor={`expires-${requirementId}`}>{tr('Valid until (optional)')}</Label>
                    <Input
                      id={`expires-${requirementId}`}
                      type="date"
                      value={expiresAt}
                      onChange={(e) => setExpiresAt(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {tr('Left empty: the usual validity for this item.')}
                    </p>
                  </div>
                )}
              </div>
            )}
            {error && (
              <p className="text-sm text-destructive" role="alert">
                {tr(error)}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button onClick={send} disabled={busy || !file}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              {tr('Upload')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
