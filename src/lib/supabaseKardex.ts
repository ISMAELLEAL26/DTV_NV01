import { createClient } from '@supabase/supabase-js';

const kardexUrl = import.meta.env.VITE_KARDEX_SUPABASE_URL?.trim();
const kardexAnonKey = import.meta.env.VITE_KARDEX_SUPABASE_ANON_KEY?.trim();

export const supabaseKardex =
  kardexUrl && kardexAnonKey
    ? createClient(kardexUrl, kardexAnonKey, {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      })
    : null;

export interface KardexLogInput {
  product_id: string;
  product_name?: string;
  action: 'CREACION' | 'EDICION' | 'AJUSTE_STOCK' | 'ELIMINACION';
  field_name?: string;
  old_value?: string | number | null;
  new_value?: string | number | null;
  user_id?: string;
  user_name?: string;
  notes?: string;
}

export async function logProductKardex(entry: KardexLogInput) {
  if (!supabaseKardex) return;

  const { error } = await supabaseKardex.from('product_kardex').insert({
    product_id: entry.product_id,
    product_name: entry.product_name ?? null,
    action: entry.action,
    field_name: entry.field_name ?? null,
    old_value: entry.old_value != null ? String(entry.old_value) : null,
    new_value: entry.new_value != null ? String(entry.new_value) : null,
    user_id: entry.user_id ?? null,
    user_name: entry.user_name ?? null,
    notes: entry.notes ?? null,
  });

  if (error) {
    console.error('Error guardando en Kárdex:', error.message);
  }
}
