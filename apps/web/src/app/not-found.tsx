'use client';

/** An address that does not exist, in the visitor's language */
import Link from 'next/link';
import { AuthShell } from '@/components/auth/auth-shell';
import { useT } from '@/components/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export default function NotFound() {
  const tr = useT();
  return (
    <AuthShell>
      <Card className="text-center">
        <CardHeader>
          <CardTitle>{tr('This page does not exist')}</CardTitle>
          <CardDescription>{tr('The link may be old or mistyped.')}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/">{tr('Go to the start page')}</Link>
          </Button>
        </CardContent>
      </Card>
    </AuthShell>
  );
}
