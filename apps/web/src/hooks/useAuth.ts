'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { rememberReportZone } from '@/lib/report-zone';

interface User {
  id: string;
  email: string;
  name: string;
  role: string;
  /** The zone reports count days in (SET-1) */
  timeZone?: string;
  hasAffiliate: boolean;
  profilePicture?: string;
  staffRole?: string | null;
  staffRoleLabel?: string;
  permissions?: string[];
  twoFactorEnabled?: boolean;
  passkeys?: number;
  /** Partner portal permissions: every one for the owner, the granted ones for a team member */
  portalPermissions?: string[];
  /** The partner account's name when this person is a team member */
  teamMemberOf?: string | null;
  /** The brand being looked at (ROL-4); the first brand keeps the installation's look */
  brand?: {
    id: string;
    name: string;
    theme: { primaryColor?: string; logoUrl?: string };
    first: boolean;
  } | null;
  /** The person's partner account in this brand: null when they have not joined it */
  brandStatus?: string | null;
  /** A partner (or team member) in some brand */
  isPartner?: boolean;
  /** Set while staff are signed in as this partner */
  impersonation?: { staffName: string; readOnly: boolean } | null;
  /** An advertiser login's advertiser (NET-1) */
  advertiser?: { id: string; name: string } | null;
}

interface AuthState {
  user: User | null;
  loading: boolean;
  error: string | null;
}

export function useAuth() {
  const [authState, setAuthState] = useState<AuthState>({
    user: null,
    loading: true,
    error: null,
  });
  const router = useRouter();

  useEffect(() => {
    checkAuth();
  }, []);

  const checkAuth = async () => {
    try {
      const response = await fetch('/api/auth/me', {
        method: 'GET',
        credentials: 'include', // Include cookies
      });

      if (response.ok) {
        const userData = await response.json();
        rememberReportZone(userData.user?.timeZone);
        setAuthState({
          user: userData.user,
          loading: false,
          error: null,
        });
      } else {
        // Not authenticated
        setAuthState({
          user: null,
          loading: false,
          error: null,
        });
        router.push('/login');
      }
    } catch (_error) {
      setAuthState({
        user: null,
        loading: false,
        error: 'Failed to check authentication',
      });
      router.push('/login');
    }
  };

  const logout = async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      });
    } catch (error) {
      console.error('Logout error:', error);
    } finally {
      setAuthState({
        user: null,
        loading: false,
        error: null,
      });
      router.push('/login');
      // The sign-in page may be in another language than the portal
      router.refresh();
    }
  };

  return {
    ...authState,
    logout,
    checkAuth,
  };
}
