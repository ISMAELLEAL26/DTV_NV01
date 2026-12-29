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

  const hasPermission = useCallback((permission: string) => {
    const rawPermissions = profile?.role?.permissions;
    const permissions = Array.isArray(rawPermissions) ? rawPermissions : [];
    const acceptedPermissions = PERMISSION_ALIASES[permission] ?? [permission];
    return permissions.includes('all') || acceptedPermissions.some((candidate) => permissions.includes(candidate));
  }, [profile]);
```[cite: 16]

### Dónde está casi seguro el culpable real
Como `CategoryScopePicker.tsx` y `LocationStageHub.tsx` están limpios[cite: 14, 15], el error sigue viniendo de **otro archivo que se monta en esa ruta o en `AuditInventoryPage.tsx`** (por ejemplo `CategoryInventoryGrid.tsx`, `BarcodeScanner.tsx`, `App.tsx`, el layout o un hook de notificaciones/operaciones).

Para ubicarlo sin adivinar:
1. En `DTV_NV01`, busca en los archivos de `src/components/inventory/` y `src/pages/` cualquier `new Set(`, `new Map(`, `Array.from(`, `Object.entries(` o `[...` aplicado a algo que pueda ser `true`.
2. Si quieres, pásame **`CategoryInventoryGrid.tsx`** y **`App.tsx`** (o el archivo de rutas) y revisamos esos también.
