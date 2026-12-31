'use client';

import { Download, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { call, endOfDay, startOfDay } from '@/components/admin/coupon-shared';
import { PartnerPicker, type PickedPartner, partnerLabel } from '@/components/admin/partner-picker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
/**
 * Bulk create promo codes (6.70): one code per partner from a pattern, for partners picked by
 * name or email, a partner group or a tag; or one line per code from a CSV file. A preview shows
 * each code and what is wrong with it before anything is made; only the codes that are fine are.
 */
import { csvRecords } from '@/lib/csv';

interface Line {
  affiliateId: string | null;
  partner: string;
  name: string | null;
  code: string;
  discountType: string;
  discountValue: number;
  problem: string | null;
}

const NONE = '__none';
const TEMPLATE =
  'partner,code,discount_type,discount,max_uses,ends\nALEX-1A2B,ALEX20,PERCENTAGE,20,,2027-03-31\n';

export function CouponBulkDialog({
  open,
  onOpenChange,
  onMade,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMade: () => void;
}) {
  const [mode, setMode] = useState<'pattern' | 'rows'>('pattern');
  const [options, setOptions] = useState<{ groups: { id: string; name: string }[]; tags: string[] } | null>(
    null,
  );
  const [pattern, setPattern] = useState('{FIRST}20');
  const [partners, setPartners] = useState<PickedPartner[]>([]);
  const [groupId, setGroupId] = useState(NONE);
  const [tag, setTag] = useState(NONE);
  const [rows, setRows] = useState<Record<string, string>[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [type, setType] = useState('PERCENTAGE');
  const [value, setValue] = useState('20');
  const [maxUses, setMaxUses] = useState('');
  const [startsAt, setStartsAt] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [lines, setLines] = useState<Line[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || options) return;
    call<{ groups: { id: string; name: string }[]; tags: string[] }>('/api/admin/coupons/bulk')
      .then(setOptions)
      .catch(() => setOptions({ groups: [], tags: [] }));
  }, [open, options]);
  // Any change makes the preview stale
  useEffect(() => {
    setLines(null);
  }, [mode, pattern, partners, groupId, tag, rows, type, value, maxUses, startsAt, expiresAt]);

  const body = (preview: boolean) => ({
    mode,
    preview,
    discountType: type,
    discountValue: Number(value),
    maxUses: maxUses ? Number(maxUses) : null,
    startsAt: startOfDay(startsAt),
    expiresAt: endOfDay(expiresAt),
    ...(mode === 'pattern'
      ? {
          pattern,
          ...(partners.length && { partnerIds: partners.map((p) => p.id) }),
          ...(groupId !== NONE && { groupId }),
          ...(tag !== NONE && { tag }),
        }
      : {
          rows: (rows ?? []).map((r) => ({
            partner: r.partner ?? r.email ?? r.referral_code ?? '',
            code: r.code ?? '',
            ...(r.discount_type && { discountType: r.discount_type.toUpperCase() }),
            ...(r.discount && { discountValue: Number(r.discount) }),
            ...(r.max_uses && { maxUses: Number(r.max_uses) }),
            ...(r.ends && { expiresAt: endOfDay(r.ends) }),
          })),
        }),
  });

  const run = async (preview: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const out = await call<{ lines: Line[]; ready: number; made?: number }>('/api/admin/coupons/bulk', {
        method: 'POST',
        json: body(preview),
      });
      setLines(out.lines);
      if (!preview) {
        toast.success(`${out.made ?? 0} ${out.made === 1 ? 'code' : 'codes'} made`);
        onMade();
        onOpenChange(false);
        reset();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setPartners([]);
    setGroupId(NONE);
    setTag(NONE);
    setRows(null);
    setFileName('');
    setLines(null);
    setError(null);
  };
  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setFileName(file.name);
    const records = csvRecords(await file.text()).filter((r) => Object.values(r).some(Boolean));
    setRows(records);
  };
  const template = () => {
    const url = URL.createObjectURL(new Blob([TEMPLATE], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'promo-codes.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  const ready = lines?.filter((l) => !l.problem).length ?? 0;
  const chosen =
    mode === 'pattern' ? partners.length > 0 || groupId !== NONE || tag !== NONE : (rows?.length ?? 0) > 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Bulk create promo codes</DialogTitle>
          <DialogDescription>
            One code per partner. Check the preview, then make the codes that are fine; the others are left
            out.
          </DialogDescription>
        </DialogHeader>
        <Tabs value={mode} onValueChange={(v) => setMode(v as 'pattern' | 'rows')}>
          <TabsList>
            <TabsTrigger value="pattern">From a pattern</TabsTrigger>
            <TabsTrigger value="rows">From a CSV file</TabsTrigger>
          </TabsList>
          <TabsContent value="pattern" className="mt-4 space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="bulk-pattern">Pattern</Label>
              <Input
                id="bulk-pattern"
                className="font-mono"
                value={pattern}
                onChange={(e) => setPattern(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                {'{FIRST}'} first name, {'{NAME}'} whole name, {'{CODE}'} referral code. “{'{FIRST}'}20” makes
                MARA20.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bulk-partner">Partners</Label>
              <PartnerPicker
                id="bulk-partner"
                value={null}
                placeholder="Add a partner by name, email or code"
                onChange={(p) =>
                  setPartners((list) => (list.some((x) => x.id === p.id) ? list : [...list, p]))
                }
                className="w-full"
              />
              {partners.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {partners.map((p) => (
                    <Badge key={p.id} variant="secondary" className="gap-1">
                      {partnerLabel(p)}
                      <button
                        type="button"
                        aria-label={`Remove ${p.name || p.email}`}
                        onClick={() => setPartners((list) => list.filter((x) => x.id !== p.id))}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="bulk-group">And everyone in a group</Label>
                <Select value={groupId} onValueChange={setGroupId}>
                  <SelectTrigger id="bulk-group">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>No group</SelectItem>
                    {options?.groups.map((g) => (
                      <SelectItem key={g.id} value={g.id}>
                        {g.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="bulk-tag">And everyone with a tag</Label>
                <Select value={tag} onValueChange={setTag}>
                  <SelectTrigger id="bulk-tag">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>No tag</SelectItem>
                    {options?.tags.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          </TabsContent>
          <TabsContent value="rows" className="mt-4 space-y-3">
            <p className="text-sm text-muted-foreground">
              Columns: <span className="font-mono">partner</span> (referral code or email),{' '}
              <span className="font-mono">code</span>, and if a line differs from the discount below,{' '}
              <span className="font-mono">discount_type</span>, <span className="font-mono">discount</span>,{' '}
              <span className="font-mono">max_uses</span>, <span className="font-mono">ends</span>{' '}
              (yyyy-mm-dd).
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Label htmlFor="bulk-file" className="sr-only">
                CSV file
              </Label>
              <Input
                id="bulk-file"
                type="file"
                accept=".csv,text/csv"
                className="max-w-xs"
                onChange={(e) => readFile(e.target.files?.[0])}
              />
              <Button type="button" variant="ghost" size="sm" onClick={template}>
                <Download className="mr-1.5 h-4 w-4" />
                Example file
              </Button>
            </div>
            {rows && (
              <p className="text-sm">
                {fileName}: {rows.length} lines
              </p>
            )}
          </TabsContent>
        </Tabs>

        <fieldset className="grid gap-3 rounded-md border p-3 sm:grid-cols-3">
          <legend className="px-1 text-sm font-medium">
            {mode === 'rows' ? 'For lines without their own' : 'Every code'}
          </legend>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-type">Discount</Label>
            <Select value={type} onValueChange={setType}>
              <SelectTrigger id="bulk-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="PERCENTAGE">Percentage</SelectItem>
                <SelectItem value="FIXED">Fixed (USD)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-value">{type === 'FIXED' ? 'Amount ($)' : 'Percent (%)'}</Label>
            <Input
              id="bulk-value"
              type="number"
              min="0"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-max">Most uses</Label>
            <Input
              id="bulk-max"
              type="number"
              min="1"
              placeholder="No limit"
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-starts">Starts</Label>
            <Input
              id="bulk-starts"
              type="date"
              value={startsAt}
              onChange={(e) => setStartsAt(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-ends">Ends</Label>
            <Input
              id="bulk-ends"
              type="date"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
            />
          </div>
        </fieldset>

        {lines && (
          <div className="space-y-2" data-testid="bulk-preview">
            <p className="text-sm font-medium">
              {ready} of {lines.length} {lines.length === 1 ? 'code' : 'codes'} can be made
            </p>
            <div className="max-h-64 overflow-auto rounded-md border">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Partner</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead>Check</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {lines.map((l, i) => (
                    <TableRow key={`${l.partner}-${i}`}>
                      <TableCell className="text-sm">
                        {l.name ?? l.partner}
                        {l.name && <span className="block text-xs text-muted-foreground">{l.partner}</span>}
                      </TableCell>
                      <TableCell className="font-mono text-sm">{l.code || '—'}</TableCell>
                      <TableCell className="text-sm">
                        {l.problem ? (
                          <span className="text-destructive">{l.problem}</span>
                        ) : (
                          <span className="text-emerald-700 dark:text-emerald-400">Ready</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {lines && ready > 0 ? (
            <Button onClick={() => run(false)} disabled={busy}>
              Make {ready} {ready === 1 ? 'code' : 'codes'}
            </Button>
          ) : (
            <Button onClick={() => run(true)} disabled={busy || !chosen || !(Number(value) > 0)}>
              Preview
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
