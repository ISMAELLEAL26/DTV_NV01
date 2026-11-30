import { createClient } from "npm:@supabase/supabase-js@2.57.4";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Client-Info, Apikey",
};

const DEFAULT_RECIPIENT = "dtb.igerencia@gmail.com";

type Body = {
  action?:
    | "start"
    | "get"
    | "save_count"
    | "request_code"
    | "check_affected"
    | "verify"
    | "verify_master_pin"
    | "cancel_authorization"
    | "reset_selection"
    | "test_email"
    | "apply_authorized"
    | "history"
    | "history_detail"
    | "save_observations"
    | "close_all_sessions"
    | "auto_count_all";
  branchId?: string;
  sessionId?: string;
  productId?: string;
  physical?: number | null;
  code?: string;
  pin?: string;
  department?: string;
  categoryId?: string;
  locationId?: string;
  authorizationId?: string;
  observations?: string;
  productIds?: string[];
  mode?: string;
  skipPending?: boolean;
};

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 200, headers: corsHeaders });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!supabaseUrl || !serviceKey) {
      return json({ error: "Faltan variables SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY en la función." }, 200);
    }

    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return json({ error: "Sesión no enviada (falta encabezado Authorization)." }, 200);

    const admin = createClient(supabaseUrl, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    const actor = authData?.user;
    if (authError || !actor) {
      return json({ error: `Sesión inválida o expirada: ${authError?.message ?? "usuario no encontrado"}` }, 200);
    }

    const body = (await req.json().catch(() => ({}))) as Body;
    const action = body.action ?? "get";

    if (action === "start") return await startSession(admin, actor.id, body.branchId);
    if (action === "get") return await getSession(admin, actor.id, body.sessionId, body.branchId);
    if (action === "save_count") return await saveCount(admin, actor.id, body);
    if (action === "request_code") return await requestCode(admin, actor.id, body.sessionId, body.department, body.categoryId, body.locationId);
    if (action === "check_affected") return await checkAffected(admin, actor.id, body);
    if (action === "verify") return await verifyCode(admin, actor.id, body.sessionId, body.code, body.department, body.categoryId, body.locationId);
    if (action === "verify_master_pin") return await verifyMasterPin(admin, actor.id, body.sessionId, body.pin, body.department, body.categoryId, body.locationId);
    if (action === "apply_authorized") return await applyAuthorized(admin, actor.id, body);
    if (action === "cancel_authorization") return await cancelAuthorization(admin, actor.id, body.sessionId);
    if (action === "reset_selection") return await resetSelection(admin, actor.id, body);
    if (action === "test_email") return await testEmail(admin);
    if (action === "history") return await getHistory(admin, actor.id, body.branchId);
    if (action === "history_detail") return await getHistoryDetail(admin, actor.id, body.sessionId);
    if (action === "save_observations") return await saveObservations(admin, actor.id, body);
    if (action === "close_all_sessions") return await closeAllSessions(admin, actor.id);
    if (action === "auto_count_all") return await autoCountAll(admin, actor.id, body);

    return json({ error: `Solicitud inválida (${action}).` }, 200);
  } catch (error) {
    console.error("authorize-inventory failed", error);
    const detail = error instanceof Error ? error.message : String(error);
    return json({ error: `Error interno en authorize-inventory: ${detail}` }, 200);
  }
});

async function getEmailConfig(admin: ReturnType<typeof createClient>): Promise<{ sender: string; password: string; recipient: string }> {
  const { data: settings } = await admin
    .from("settings")
    .select("key, value")
    .in("key", ["email_sender", "email_password", "email_recipient"]);
  const config: Record<string, string> = {};
  (settings ?? []).forEach((row: { key: string; value: string }) => {
    config[row.key] = row.value;
  });
  return {
    sender: config.email_sender ?? "",
    password: config.email_password ?? "",
    recipient: config.email_recipient || DEFAULT_RECIPIENT,
  };
}

async function canAccessBranch(admin: ReturnType<typeof createClient>, userId: string, branchId: string): Promise<{ allowed: boolean; reason?: string }> {
  const [{ data: direct, error: directErr }, { data: profile, error: profErr }] = await Promise.all([
    admin.from("user_branch_access").select("branch_id").eq("user_id", userId).eq("branch_id", branchId).maybeSingle(),
    admin.from("profiles").select("branch_id, active, role:roles(permissions)").eq("id", userId).maybeSingle(),
  ]);

  if (directErr && directErr.code !== "PGRST116") {
    return { allowed: false, reason: `Error leyendo user_branch_access: ${directErr.message}` };
  }
  if (profErr) {
    return { allowed: false, reason: `Error leyendo perfil de usuario: ${profErr.message}` };
  }
  if (!profile) {
    return { allowed: false, reason: "No se encontró tu perfil en la tabla profiles." };
  }
  if (!profile.active) {
    return { allowed: false, reason: "Tu perfil de usuario está inactivo." };
  }

  const permissions = Array.isArray((profile.role as { permissions?: unknown } | null)?.permissions)
    ? (profile.role as { permissions: unknown[] }).permissions
    : [];
  const allowed = !!direct || profile.branch_id === branchId || permissions.includes("all");
  if (!allowed) {
    return { allowed: false, reason: "Tu usuario no tiene asignada esta sucursal." };
  }
  return { allowed: true };
}

type ProductIdRow = { id: string };

async function getActiveProducts(admin: ReturnType<typeof createClient>): Promise<{ data: ProductIdRow[] | null; error?: string }> {
  const products: ProductIdRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin
      .from("products")
      .select("id")
      .is("deleted_at", null)
      .eq("active", true)
      .range(from, from + 999);
    if (error) return { data: null, error: `Error al leer productos: ${error.message}` };
    products.push(...((data ?? []) as ProductIdRow[]));
    if ((data ?? []).length < 1000) return { data: products };
  }
}

async function startSession(admin: ReturnType<typeof createClient>, userId: string, branchId?: string): Promise<Response> {
  if (!branchId) return json({ error: "Selecciona una sucursal primero." }, 200);
  const access = await canAccessBranch(admin, userId, branchId);
  if (!access.allowed) return json({ error: access.reason ?? "No tienes acceso a esa sucursal." }, 200);

  const { data: existing, error: existingErr } = await admin
    .from("inventory_sessions")
    .select("id, branch_id, status, started_at, authorization_requested_at, completed_at")
    .eq("branch_id", branchId)
    .in("status", ["open", "authorization_requested"])
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (existingErr) {
    return json({ error: `Error buscando sesión abierta: ${existingErr.message}` }, 200);
  }
  if (existing) return getSession(admin, userId, existing.id, branchId);

  const { data: session, error: sessionError } = await admin
    .from("inventory_sessions")
    .insert({ branch_id: branchId, started_by: userId })
    .select("id, branch_id, status, started_at, authorization_requested_at, completed_at")
    .single();

  if (sessionError || !session) {
    return json({ error: `No se pudo crear la sesión de inventario: ${sessionError?.message ?? "sin detalle"}` }, 200);
  }

  const productsRes = await getActiveProducts(admin);
  if (!productsRes.data) {
    return json({ error: productsRes.error ?? "No se pudieron cargar los productos activos." }, 200);
  }

  const stockRows: Array<{ product_id: string; quantity: number }> = [];
  for (let from = 0; ; from += 1000) {
    const { data: stockPage, error: stockError } = await admin
      .from("product_stock")
      .select("product_id, quantity")
      .eq("branch_id", branchId)
      .range(from, from + 999);
    if (stockError) {
      return json({ error: `No se pudo leer product_stock: ${stockError.message}` }, 200);
    }
    stockRows.push(...((stockPage ?? []) as Array<{ product_id: string; quantity: number }>));
    if ((stockPage ?? []).length < 1000) break;
  }

  const stockMap = new Map(stockRows.map((row) => [row.product_id, Number(row.quantity)]));
  const rows = productsRes.data.map((product) => ({
    session_id: session.id,
    product_id: product.id,
    branch_id: branchId,
    theoretical: stockMap.get(product.id) ?? 0,
  }));

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await admin.from("inventory_counts").insert(rows.slice(i, i + 500));
    if (error) {
      return json({ error: `No se pudieron preparar los conteos: ${error.message}` }, 200);
    }
  }

  return getSession(admin, userId, session.id, branchId);
}

async function getInventoryCountProductIds(admin: ReturnType<typeof createClient>, sessionId: string): Promise<string[] | null> {
  const productIds: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("inventory_counts").select("product_id").eq("session_id", sessionId).range(from, from + 999);
    if (error) return null;
    productIds.push(...((data ?? []) as Array<{ product_id: string }>).map((row) => row.product_id));
    if ((data ?? []).length < 1000) return productIds;
  }
}

async function ensureInventoryCounts(admin: ReturnType<typeof createClient>, sessionId: string, branchId: string): Promise<string | null> {
  const [productsRes, existing] = await Promise.all([
    getActiveProducts(admin),
    getInventoryCountProductIds(admin, sessionId),
  ]);
  if (!productsRes.data || !existing) return null;

  const stockRows: Array<{ product_id: string; quantity: number }> = [];
  for (let from = 0; ; from += 1000) {
    const { data: stockPage, error: stockError } = await admin
      .from("product_stock")
      .select("product_id, quantity")
      .eq("branch_id", branchId)
      .range(from, from + 999);
    if (stockError) return `No se pudieron sincronizar existencias: ${stockError.message}`;
    stockRows.push(...((stockPage ?? []) as Array<{ product_id: string; quantity: number }>));
    if ((stockPage ?? []).length < 1000) break;
  }

  const existingIds = new Set(existing);
  const stockMap = new Map(stockRows.map((row) => [row.product_id, Number(row.quantity)]));
  const missingRows = productsRes.data
    .filter((product) => !existingIds.has(product.id))
    .map((product) => ({
      session_id: sessionId,
      product_id: product.id,
      branch_id: branchId,
      theoretical: stockMap.get(product.id) ?? 0,
    }));

  for (let i = 0; i < missingRows.length; i += 500) {
    const { error } = await admin.from("inventory_counts").insert(missingRows.slice(i, i + 500));
    if (error) return `No se pudieron sincronizar productos: ${error.message}`;
  }
  return null;
}

async function getSession(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string, branchId?: string): Promise<Response> {
  let query = admin
    .from("inventory_sessions")
    .select("id, branch_id, status, started_at, authorization_requested_at, completed_at")
    .in("status", ["open", "authorization_requested"])
    .order("started_at", { ascending: false })
    .limit(1);

  if (sessionId) query = query.eq("id", sessionId);
  if (branchId) query = query.eq("branch_id", branchId);

  const { data: session, error } = await query.maybeSingle();
  if (error) return json({ error: `Error consultando sesión: ${error.message}` }, 200);
  if (!session) return json({ session: null, counts: [] }, 200);

  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso a la sucursal." }, 200);

  const syncError = await ensureInventoryCounts(admin, session.id, session.branch_id);
  if (syncError) return json({ error: syncError }, 200);

  const counts: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const { data: countPage, error: countError } = await admin
      .from("inventory_counts")
      .select("id, session_id, product_id, branch_id, theoretical, physical, difference, affected_by_operation, affected_quantity, last_operation_at, counted_at")
      .eq("session_id", session.id)
      .order("product_id")
      .range(from, from + 999);
    if (countError) return json({ error: `Error cargando conteos: ${countError.message}` }, 200);
    counts.push(...((countPage ?? []) as unknown[]));
    if ((countPage ?? []).length < 1000) break;
  }

  return json({ session, counts }, 200);
}

async function saveCount(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  if (!body.sessionId || !body.productId || body.physical == null || !Number.isFinite(body.physical) || body.physical < 0) {
    return json({ error: "Cantidad inválida." }, 200);
  }
  const { data: session } = await admin.from("inventory_sessions").select("id, branch_id, status").eq("id", body.sessionId).maybeSingle();
  if (!session || session.status === "closed" || session.status === "cancelled") {
    return json({ error: "El inventario ya no está disponible." }, 200);
  }
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  const { data: currentStock } = await admin.from("product_stock").select("quantity").eq("product_id", body.productId).eq("branch_id", session.branch_id).maybeSingle();
  const theoretical = Number(currentStock?.quantity ?? 0);

  const { data: updated, error } = await admin
    .from("inventory_counts")
    .update({
      physical: body.physical,
      theoretical,
      difference: Number(body.physical) - theoretical,
      counted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      affected_by_operation: false,
      affected_quantity: 0,
      last_operation_at: null,
    })
    .eq("session_id", body.sessionId)
    .eq("product_id", body.productId)
    .select("id")
    .maybeSingle();

  if (error || !updated) {
    return json({ error: `No se pudo guardar el conteo: ${error?.message ?? "producto no encontrado"}` }, 200);
  }
  return json({ success: true }, 200);
}

async function getFilteredProductIds(admin: ReturnType<typeof createClient>, branchId: string, department?: string, categoryId?: string, locationId?: string): Promise<string[]> {
  let locationProductIds: Set<string> | null = null;
  if (locationId) {
    const stockIds: string[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await admin.from("product_stock").select("product_id").eq("branch_id", branchId).eq("location_id", locationId).range(from, from + 999);
      if (error) return [];
      stockIds.push(...((data ?? []) as { product_id: string }[]).map((row) => row.product_id));
      if ((data ?? []).length < 1000) break;
    }
    locationProductIds = new Set(stockIds);
  }
  const productIds: string[] = [];
  for (let from = 0; ; from += 1000) {
    let query = admin.from("products").select("id").is("deleted_at", null).eq("active", true).range(from, from + 999);
    if (department) query = query.eq("department", department);
    if (categoryId) query = query.eq("category_id", categoryId);
    const { data, error } = await query;
    if (error) return [];
    const rows = (data ?? []) as ProductIdRow[];
    for (const row of rows) if (!locationProductIds || locationProductIds.has(row.id)) productIds.push(row.id);
    if (rows.length < 1000) return productIds;
  }
}

function chunkIds(ids: string[]): string[][] {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
  return chunks;
}

async function markAffectedProducts(admin: ReturnType<typeof createClient>, session: { id: string; branch_id: string; started_at: string }, productIds: string[]): Promise<{ error: string | null; staleAffected: string[] }> {
  const sessionId = session.id;
  const allCounts: Array<{ product_id: string; counted_at: string | null; physical: number | null; recount_flagged_at: string | null }> = [];
  for (const chunk of chunkIds(productIds)) {
    const { data: countRows, error: countError } = await admin
      .from("inventory_counts")
      .select("product_id, counted_at, physical, recount_flagged_at")
      .eq("session_id", sessionId)
      .in("product_id", chunk);
    if (countError) return { error: "No se pudo validar el inventario.", staleAffected: [] };
    allCounts.push(...((countRows ?? []) as typeof allCounts));
  }
  if (allCounts.some((row) => row.physical === null)) return { error: "Faltan productos por contar en el filtro seleccionado.", staleAffected: [] };
  if (allCounts.length !== productIds.length) return { error: "Hay productos del filtro que aún no están preparados.", staleAffected: [] };
  const countById = new Map(allCounts.map((row) => [row.product_id, row]));

  const { data: operations } = await admin
    .from("sales")
    .select("created_at, status, sale_items(product_id, quantity)")
    .eq("branch_id", session.branch_id)
    .gt("created_at", session.started_at);

  const operationTotals = new Map<string, { quantity: number; lastAt: string }>();
  for (const sale of operations ?? []) {
    if (["cancelada", "cancelled"].includes(String((sale as { status?: string }).status ?? "").toLowerCase())) continue;
    for (const item of ((sale as { sale_items?: Array<{ product_id: string | null; quantity: number }> }).sale_items ?? [])) {
      if (!item.product_id) continue;
      const previous = operationTotals.get(item.product_id);
      const saleAt = String(sale.created_at);
      const lastAt = previous && new Date(previous.lastAt) >= new Date(saleAt) ? previous.lastAt : saleAt;
      operationTotals.set(item.product_id, { quantity: (previous?.quantity ?? 0) + Number(item.quantity), lastAt });
    }
  }

  for (const chunk of chunkIds(productIds)) {
    const { error: clearError } = await admin
      .from("inventory_counts")
      .update({ affected_by_operation: false, affected_quantity: 0, last_operation_at: null, updated_at: new Date().toISOString() })
      .eq("session_id", sessionId)
      .in("product_id", chunk);
    if (clearError) return { error: "No se pudo validar el inventario.", staleAffected: [] };
  }

  const staleAffected: string[] = [];
  for (const productId of productIds) {
    const operation = operationTotals.get(productId);
    if (!operation) continue;
    const row = countById.get(productId);
    const flaggedAt = row?.recount_flagged_at ?? null;
    const countedAt = row?.counted_at ?? null;
    const recounted = flaggedAt !== null && countedAt !== null && new Date(countedAt) > new Date(flaggedAt) && new Date(countedAt) >= new Date(operation.lastAt);
    if (recounted) continue;
    staleAffected.push(productId);
    const nowIso = new Date().toISOString();
    await admin
      .from("inventory_counts")
      .update({ affected_by_operation: true, affected_quantity: operation.quantity, last_operation_at: operation.lastAt, recount_flagged_at: flaggedAt ?? nowIso, updated_at: nowIso })
      .eq("session_id", sessionId)
      .eq("product_id", productId);
  }
  return { error: null, staleAffected };
}

async function checkAffected(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  if (!body.sessionId) return json({ error: "Inventario inválido." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("*").eq("id", body.sessionId).maybeSingle();
  if (!session || session.status === "closed") return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  const productIds = body.productIds ?? [];
  if (productIds.length === 0) return json({ error: "No hay productos en el filtro seleccionado." }, 200);
  const result = await markAffectedProducts(admin, session, productIds);
  if (result.error) return json({ error: result.error }, 200);
  return json({ success: true, affectedProductIds: result.staleAffected }, 200);
}

async function requestCode(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string, department?: string, categoryId?: string, locationId?: string): Promise<Response> {
  if (!sessionId) return json({ error: "Inventario inválido." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (!session || session.status === "closed") return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  const productIds = await getFilteredProductIds(admin, session.branch_id, department, categoryId, locationId);
  if (productIds.length === 0) return json({ error: "No hay productos en el filtro seleccionado." }, 200);

  const affected = await markAffectedProducts(admin, session, productIds);
  if (affected.error) return json({ error: affected.error }, 200);
  if (affected.staleAffected.length > 0) {
    return json({ error: `Hay ${affected.staleAffected.length} producto(s) con conteo desactualizado por ventas.`, affectedProducts: affected.staleAffected.length }, 200);
  }

  const { sender, password, recipient } = await getEmailConfig(admin);
  if (!sender || !password) return json({ error: "El correo emisor no está configurado." }, 200);

  const code = String(Math.floor(100000 + Math.random() * 900000));
  const hash = await sha256(code);
  const expires = new Date(Date.now() + 15 * 60 * 1000).toISOString();
  const { error: updateError } = await admin
    .from("inventory_sessions")
    .update({ status: "authorization_requested", authorization_requested_at: new Date().toISOString(), verification_code_hash: hash, code_expires_at: expires, code_attempts: 0 })
    .eq("id", sessionId)
    .in("status", ["open", "authorization_requested"]);
  if (updateError) return json({ error: "No se pudo solicitar la autorización." }, 200);

  const sent = await sendEmail(sender, password, recipient, `Autorización de Inventario - Código ${code}`, `<p>Código: <b>${code}</b></p>`);
  if (!sent) return json({ error: "No se pudo enviar el correo de autorización." }, 200);
  return json({ success: true, expiresAt: expires }, 200);
}

async function verifyCode(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string, code?: string, department?: string, categoryId?: string, locationId?: string): Promise<Response> {
  if (!sessionId || !code || !/^\d{6}$/.test(code)) return json({ error: "Ingresa el código de seis dígitos." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id").eq("id", sessionId).maybeSingle();
  if (!session) return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  let productIds: string[] | null = null;
  if (department || categoryId || locationId) {
    productIds = await getFilteredProductIds(admin, session.branch_id, department, categoryId, locationId);
  }
  const { data, error } = await admin.rpc("authorize_inventory_session", { p_session_id: sessionId, p_code: code, p_actor: userId, p_product_ids: productIds });
  if (error) return json({ error: error.message || "Código inválido o expirado." }, 200);
  return json(data, 200);
}

async function verifyMasterPin(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string, pin?: string, department?: string, categoryId?: string, locationId?: string): Promise<Response> {
  if (!sessionId || !pin || !/^\d{6}$/.test(pin)) return json({ error: "Ingresa la clave maestra de seis dígitos." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id").eq("id", sessionId).maybeSingle();
  if (!session) return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  const { data: setting } = await admin.from("app_settings").select("value").eq("key", "inventory_master_pin_hash").maybeSingle();
  const storedHash = (setting as { value?: string } | null)?.value ?? "";
  if (!storedHash) return json({ error: "La clave maestra no está configurada." }, 200);
  const pinHash = await sha256(pin);
  if (pinHash !== storedHash) return json({ error: "Clave maestra incorrecta." }, 200);

  const newHash = await sha256(pin + ":" + sessionId);
  await admin.from("inventory_sessions").update({ verification_code_hash: newHash, code_expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), code_attempts: 0 }).eq("id", sessionId);
  let productIds: string[] | null = null;
  if (department || categoryId || locationId) {
    productIds = await getFilteredProductIds(admin, session.branch_id, department, categoryId, locationId);
  }
  const { data, error } = await admin.rpc("authorize_inventory_session", { p_session_id: sessionId, p_code: pin + ":" + sessionId, p_actor: userId, p_product_ids: productIds });
  if (error) return json({ error: error.message || "No se pudo autorizar con clave maestra." }, 200);
  return json(data, 200);
}

async function applyAuthorized(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  if (!body.sessionId || !body.authorizationId) return json({ error: "Faltan datos de la autorización." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id, status, started_at").eq("id", body.sessionId).maybeSingle();
  if (!session) return json({ error: "Sesión no encontrada." }, 200);

  const { data: authRow } = await admin
    .from("authorization_requests")
    .select("id, status, operation_type")
    .eq("id", body.authorizationId)
    .eq("operation_type", "inventory")
    .maybeSingle();
  if (!authRow) return json({ error: "La autorización no existe." }, 200);
  if ((authRow as { status?: string }).status !== "consumed") return json({ error: "La autorización aún no ha sido validada." }, 200);

  let productIds: string[] | null = body.productIds && body.productIds.length > 0 ? body.productIds : null;
  if (!productIds && (body.department || body.categoryId || body.locationId)) {
    productIds = await getFilteredProductIds(admin, session.branch_id, body.department, body.categoryId, body.locationId);
  }
  if (body.skipPending) {
    const scopeIds = productIds ?? (await getFilteredProductIds(admin, session.branch_id));
    const fillError = await closeSkippedCounts(admin, body.sessionId, scopeIds);
    if (fillError) return json({ error: fillError }, 200);
    productIds = scopeIds;
  }

  const applyCode = `auth:${body.authorizationId}:${body.sessionId}`;
  const newHash = await sha256(applyCode);
  await admin
    .from("inventory_sessions")
    .update({ status: "authorization_requested", verification_code_hash: newHash, code_expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), code_attempts: 0, inventory_mode: body.mode ?? null, inventory_department: body.department ?? null, inventory_category_id: body.categoryId ?? null })
    .eq("id", body.sessionId);

  const { data, error } = await admin.rpc("apply_inventory_authorization", { p_session_id: body.sessionId, p_code: applyCode, p_actor: userId, p_product_ids: productIds });
  if (error) return json({ error: error.message || "No se pudo aplicar el inventario autorizado." }, 200);
  return json(data, 200);
}

async function closeSkippedCounts(admin: ReturnType<typeof createClient>, sessionId: string, productIds: string[]): Promise<string | null> {
  const rows: Array<{ product_id: string; theoretical: number; physical: number | null }> = [];
  for (const chunk of chunkIds(productIds)) {
    const { data, error } = await admin.from("inventory_counts").select("product_id, theoretical, physical").eq("session_id", sessionId).in("product_id", chunk);
    if (error) return "No se pudo preparar los productos del inventario.";
    rows.push(...((data ?? []) as typeof rows));
  }
  const now = new Date().toISOString();
  for (let i = 0; i < rows.length; i += 50) {
    const results = await Promise.all(rows.slice(i, i + 50).map((row) => {
      const physical = Number(row.physical ?? row.theoretical);
      return admin.from("inventory_counts").update({ physical, difference: physical - Number(row.theoretical), counted_at: now, updated_at: now }).eq("session_id", sessionId).eq("product_id", row.product_id);
    }));
    if (results.some((result) => result.error)) return "No se pudo preparar los productos del inventario.";
  }
  return null;
}

async function cancelAuthorization(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string): Promise<Response> {
  if (!sessionId) return json({ error: "Inventario inválido." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id").eq("id", sessionId).maybeSingle();
  if (!session) return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);
  const { error } = await admin.rpc("cancel_inventory_authorization", { p_session_id: sessionId, p_actor: userId });
  if (error) return json({ error: error.message || "No se pudo cancelar la autorización." }, 200);
  return json({ success: true }, 200);
}

async function resetSelection(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  if (!body.sessionId) return json({ error: "Inventario inválido." }, 200);
  const productIds = body.productIds ?? [];
  if (productIds.length === 0) return json({ error: "No hay productos en la selección." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id, status").eq("id", body.sessionId).maybeSingle();
  if (!session || session.status === "closed") return json({ error: "El inventario ya no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  for (const chunk of chunkIds(productIds)) {
    const { error } = await admin
      .from("inventory_counts")
      .update({ physical: null, difference: null, counted_at: null, affected_by_operation: false, affected_quantity: 0, last_operation_at: null, updated_at: new Date().toISOString() })
      .eq("session_id", body.sessionId)
      .in("product_id", chunk);
    if (error) return json({ error: `No se pudo abortar la selección: ${error.message}` }, 200);
  }
  return json({ success: true }, 200);
}

async function closeAllSessions(admin: ReturnType<typeof createClient>, userId: string): Promise<Response> {
  const { data: profile, error: profErr } = await admin.from("profiles").select("active, role:roles(permissions)").eq("id", userId).maybeSingle();
  if (profErr) return json({ error: `Error leyendo perfil: ${profErr.message}` }, 200);
  const permissions = Array.isArray((profile?.role as { permissions?: unknown } | null)?.permissions)
    ? (profile!.role as { permissions: unknown[] }).permissions
    : [];
  if (!profile?.active || !(permissions.includes("all") || permissions.includes("settings"))) {
    return json({ error: "Solo un administrador puede cerrar todas las sesiones." }, 200);
  }
  const { data, error } = await admin
    .from("inventory_sessions")
    .update({ status: "cancelled", verification_code_hash: null, code_expires_at: null, code_attempts: 0 })
    .in("status", ["open", "authorization_requested"])
    .select("id");
  if (error) return json({ error: `No se pudieron cerrar las sesiones: ${error.message}` }, 200);
  return json({ success: true, cancelled: (data ?? []).length }, 200);
}

async function autoCountAll(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  const { data: profile } = await admin.from("profiles").select("active, role:roles(permissions)").eq("id", userId).maybeSingle();
  const permissions = Array.isArray((profile?.role as { permissions?: unknown } | null)?.permissions)
    ? (profile!.role as { permissions: unknown[] }).permissions
    : [];
  if (!profile?.active || !(permissions.includes("all") || permissions.includes("settings"))) {
    return json({ error: "Solo un administrador puede realizar esta acción." }, 200);
  }
  if (!body.sessionId) return json({ error: "Inventario inválido." }, 200);
  const productIds = body.productIds ?? [];
  if (productIds.length === 0) return json({ error: "No hay productos en la selección." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("id, branch_id, status").eq("id", body.sessionId).maybeSingle();
  if (!session || session.status === "closed" || session.status === "cancelled") {
    return json({ error: "El inventario ya no está disponible." }, 200);
  }

  const stockMap = new Map<string, number>();
  for (const chunk of chunkIds(productIds)) {
    const { data, error } = await admin.from("product_stock").select("product_id, quantity").eq("branch_id", session.branch_id).in("product_id", chunk);
    if (error) return json({ error: "No se pudieron leer las existencias actuales." }, 200);
    for (const row of (data ?? []) as Array<{ product_id: string; quantity: number }>) stockMap.set(row.product_id, Number(row.quantity));
  }

  const now = new Date().toISOString();
  for (let i = 0; i < productIds.length; i += 50) {
    const results = await Promise.all(
      productIds.slice(i, i + 50).map((productId) => {
        const stock = stockMap.get(productId) ?? 0;
        return admin
          .from("inventory_counts")
          .update({ physical: stock, theoretical: stock, difference: 0, counted_at: now, updated_at: now, affected_by_operation: false, affected_quantity: 0, last_operation_at: null })
          .eq("session_id", session.id)
          .eq("product_id", productId);
      }),
    );
    if (results.some((result) => result.error)) return json({ error: "No se pudo contar la selección automáticamente." }, 200);
  }
  return json({ success: true, counted: productIds.length }, 200);
}

async function testEmail(admin: ReturnType<typeof createClient>): Promise<Response> {
  const { sender, password, recipient } = await getEmailConfig(admin);
  if (!sender) return json({ error: "Falta configurar el correo emisor." }, 200);
  if (!password) return json({ error: "Falta configurar la contraseña de aplicación." }, 200);
  if (!recipient) return json({ error: "Falta configurar el correo receptor." }, 200);

  const sent = await sendEmail(sender, password, recipient, "Prueba de Conexión - Sistema de Punto de Venta", "<p>Prueba exitosa.</p>");
  if (!sent) return json({ error: "No se pudo enviar el correo." }, 200);
  return json({ success: true, recipient }, 200);
}

async function sha256(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function sendEmail(user: string, pass: string, recipient: string, subject: string, html: string): Promise<boolean> {
  let conn: Deno.Conn = await Deno.connect({ hostname: "smtp.gmail.com", port: 587 });
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    const readResponse = async (): Promise<string> => {
      let response = "";
      while (true) {
        while (!buffer.includes("\r\n")) {
          const chunk = new Uint8Array(1024);
          const size = await conn.read(chunk);
          if (size === null) return response;
          buffer += decoder.decode(chunk.subarray(0, size));
        }
        const end = buffer.indexOf("\r\n");
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        response += `${line}\n`;
        if (line.length < 4 || line[3] !== "-") return response;
      }
    };
    const send = (command: string) => conn.write(encoder.encode(`${command}\r\n`));
    if (!(await readResponse()).startsWith("220")) return false;
    await send("EHLO localhost");
    if (!(await readResponse()).startsWith("250")) return false;
    await send("STARTTLS");
    if (!(await readResponse()).startsWith("220")) return false;
    conn = await Deno.startTls(conn, { hostname: "smtp.gmail.com" });
    await send("EHLO localhost");
    if (!(await readResponse()).startsWith("250")) return false;
    await send("AUTH LOGIN");
    if (!(await readResponse()).startsWith("334")) return false;
    await send(btoa(user));
    if (!(await readResponse()).startsWith("334")) return false;
    await send(btoa(pass));
    if (!(await readResponse()).startsWith("235")) return false;
    await send(`MAIL FROM:<${user}>`);
    if (!(await readResponse()).startsWith("250")) return false;
    await send(`RCPT TO:<${recipient}>`);
    if (!(await readResponse()).startsWith("250")) return false;
    await send("DATA");
    if (!(await readResponse()).startsWith("354")) return false;
    await send(`From: ${user}\r\nTo: ${recipient}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${html}\r\n.`);
    return (await readResponse()).startsWith("250");
  } catch (error) {
    console.error("inventory authorization email failed", error);
    return false;
  } finally {
    conn.close();
  }
}

async function getHistory(admin: ReturnType<typeof createClient>, userId: string, branchId?: string): Promise<Response> {
  const { data: profile } = await admin.from("profiles").select("branch_id, active, role:roles(permissions)").eq("id", userId).maybeSingle();
  if (!profile?.active) return json({ error: "No autorizado." }, 200);
  const permissions = Array.isArray((profile.role as { permissions?: unknown } | null)?.permissions)
    ? (profile.role as { permissions: unknown[] }).permissions
    : [];
  const isAdmin = permissions.includes("all") || permissions.includes("settings");

  let sessionQuery = admin
    .from("inventory_sessions")
    .select("id, folio, branch_id, status, started_at, completed_at, authorized_at, authorized_by, authorized_by_name, started_by, observations, inventory_mode, inventory_department, inventory_category_id")
    .eq("status", "closed")
    .order("started_at", { ascending: false })
    .limit(200);

  if (branchId) {
    const access = await canAccessBranch(admin, userId, branchId);
    if (!access.allowed) return json({ error: access.reason ?? "No tienes acceso a esa sucursal." }, 200);
    sessionQuery = sessionQuery.eq("branch_id", branchId);
  } else if (!isAdmin) {
    sessionQuery = sessionQuery.eq("branch_id", profile.branch_id ?? "");
  }

  const { data: sessions, error } = await sessionQuery;
  if (error) return json({ error: `No se pudo cargar el historial: ${error.message}` }, 200);
  return json({ sessions: sessions ?? [] }, 200);
}

async function getHistoryDetail(admin: ReturnType<typeof createClient>, userId: string, sessionId?: string): Promise<Response> {
  if (!sessionId) return json({ error: "Inventario inválido." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (!session) return json({ error: "El inventario no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);

  const { data: counts, error } = await admin.from("inventory_counts").select("*").eq("session_id", sessionId).not("physical", "is", null);
  if (error) return json({ error: error.message }, 200);
  return json({ session, counts: counts ?? [] }, 200);
}

async function saveObservations(admin: ReturnType<typeof createClient>, userId: string, body: Body): Promise<Response> {
  if (!body.sessionId) return json({ error: "Inventario inválido." }, 200);
  const { data: session } = await admin.from("inventory_sessions").select("branch_id").eq("id", body.sessionId).maybeSingle();
  if (!session) return json({ error: "El inventario no está disponible." }, 200);
  const access = await canAccessBranch(admin, userId, session.branch_id);
  if (!access.allowed) return json({ error: access.reason ?? "Sin acceso." }, 200);
  const { error } = await admin.from("inventory_sessions").update({ observations: body.observations ?? null }).eq("id", body.sessionId);
  if (error) return json({ error: error.message }, 200);
  return json({ success: true }, 200);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
