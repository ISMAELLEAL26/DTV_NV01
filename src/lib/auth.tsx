import { createContext, useContext, useEffect, useState, useCallback, type ReactNode } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from './supabase';
import type { Profile, Branch } from './types';

interface AuthContextValue {
  session: Session | null;
  user: User | null;
  profile: Profile | null;
  branches: Branch[];
  currentBranch: Branch | null;
  setCurrentBranchId: (id: string) => void;
  canSwitchBranch: boolean;
  loading: boolean;
  signIn: (username: string, pin: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  hasPermission: (permission: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

const BRANCH_KEY = 'pos_current_branch';

const PERMISSION_ALIASES: Record<string, string[]> = {
  sales: ['sales', 'sales_create'],
  products: ['products', 'products_view', 'products_create', 'products_edit', 'products_import', 'products_price'],
  customers: ['customers'],
  purchases: ['purchases', 'purchases_view', 'purchases_create', 'purchases_edit', 'supplier_view', 'supplier_edit', 'supplier_orders'],
  cash_balance: ['cash_balance', 'cash'],
  attendance: ['attendance'],
  reports: ['reports', 'inventory_history'],
  queries: ['queries', 'advanced_stats'],
  settings: ['settings', 'users_view', 'users_create', 'users_edit', 'roles_manage'],
};

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [currentBranch, setCurrentBranch] = useState<Branch | null>(null);
  const [loading, setLoading] = useState(true);

  const loadProfile = useCallback(async (uid: string) => {
    const { data, error } = await supabase
      .from('profiles')
      .select('*, role:roles(*), branch:branches!profiles_branch_id_fkey(*)')
      .eq('id', uid)
      .maybeSingle();
    if (error) {
      console.error('Error loading profile', error);
      return null;
    }
    setProfile(data as Profile | null);
    return data as Profile | null;
  }, []);

  const loadBranches = useCallback(async () => {
    const { data, error } = await supabase.rpc('get_accessible_branches');
    if (error) {
      console.error('Error loading accessible branches', error);
      setBranches([]);
      setCurrentBranch(null);
      return;
    }
    const list = Array.isArray(data) ? (data as Branch[]) : [];
    setBranches(list);
    let savedBranchId: string | null = null;
    try {
      savedBranchId = localStorage.getItem(BRANCH_KEY);
    } catch {
      savedBranchId = null;
    }
    const savedBranch = savedBranchId ? list.find((b) => b.id === savedBranchId) : null;
    if (savedBranch) {
      setCurrentBranch(savedBranch);
    } else if (list.length === 1) {
      setCurrentBranch(list[0]);
      try {
        localStorage.setItem(BRANCH_KEY, list[0].id);
      } catch {
        // ignore
      }
    } else {
      setCurrentBranch(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setUser(data.session?.user ?? null);
      if (data.session?.user) {
        Promise.all([loadProfile(data.session.user.id), loadBranches()]).finally(() => {
          if (active) setLoading(false);
        });
      } else {
        setLoading(false);
      }
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, sess) => {
      if (event === 'TOKEN_REFRESHED' && sess?.user) {
        setSession(sess);
        setUser(sess.user);
        return;
      }
      setSession(sess);
      setUser(sess?.user ?? null);
      if (sess?.user) {
        (async () => {
          await loadProfile(sess.user.id);
          await loadBranches();
        })();
      } else {
        setProfile(null);
        setBranches([]);
        setCurrentBranch(null);
        setUser(null);
        try {
          localStorage.removeItem(BRANCH_KEY);
        } catch {
          // ignore
        }
      }
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile, loadBranches]);

  const setCurrentBranchId = useCallback((id: string) => {
    const found = branches.find((b) => b.id === id) ?? null;
    if (found) {
      setCurrentBranch(found);
      try {
        localStorage.setItem(BRANCH_KEY, found.id);
      } catch {
        // ignore
      }
    }
  }, [branches]);

  const hasPermission = useCallback((permission: string) => {
    const rawPermissions = profile?.role?.permissions;
    const permissions = Array.isArray(rawPermissions) ? rawPermissions : [];
    const acceptedPermissions = PERMISSION_ALIASES[permission] ?? [permission];
    return permissions.includes('all') || acceptedPermissions.some((candidate) => permissions.includes(candidate));
  }, [profile]);

  const canSwitchBranch = hasPermission('branch_switch');

  const refreshProfile = useCallback(async () => {
    if (user) await loadProfile(user.id);
  }, [user, loadProfile]);

  const signIn = useCallback(async (username: string, pin: string) => {
    const normalizedUsername = username.trim().toLowerCase();
    const { error } = await supabase.auth.signInWithPassword({
      email: `${normalizedUsername}@pos.local`,
      password: pin,
    });
    return { error: error?.message ?? null };
  }, []);

  const signOut = useCallback(async () => {
    try {
      localStorage.removeItem(BRANCH_KEY);
    } catch {
      // ignore
    }
    await supabase.auth.signOut();
    setProfile(null);
    setBranches([]);
    setCurrentBranch(null);
    setUser(null);
    setSession(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        profile,
        branches,
        currentBranch,
        setCurrentBranchId,
        canSwitchBranch,
        loading,
        signIn,
        signOut,
        refreshProfile,
        hasPermission,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
