import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';

/* Métricas das ofertas: visualizações, cliques no WhatsApp e compartilhamentos.
   O "visitante" é um código aleatório guardado no aparelho: não identifica a
   pessoa, só evita contar o mesmo clique várias vezes. */

export type EventType = 'visualizacao' | 'whatsapp' | 'compartilhamento';

export type ShopMetrics = {
  dias: number;
  totais: { visualizacoes: number; visitantes: number; whatsapp: number; compartilhamentos: number };
  anterior: { visualizacoes: number; whatsapp: number };
  diario: { dia: string; visualizacoes: number; whatsapp: number }[];
  ofertas: { id: string; titulo: string; visualizacoes: number; whatsapp: number; compartilhamentos: number }[];
};

const KEY = 'tp_visitante';
let cached: string | null = null;

const randomId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

async function visitorId(): Promise<string> {
  if (cached) return cached;
  try {
    const saved = await AsyncStorage.getItem(KEY);
    if (saved) return (cached = saved);
    cached = randomId();
    await AsyncStorage.setItem(KEY, cached);
  } catch {
    cached = cached ?? randomId();
  }
  return cached;
}

/** Registra o evento sem travar a tela. Falhas são ignoradas. */
export function track(promoId: string | undefined, tipo: EventType) {
  if (!promoId || promoId === 'previa') return;
  visitorId()
    .then((v) => supabase.rpc('registrar_evento', { p_promocao: promoId, p_tipo: tipo, p_origem: 'app', p_visitante: v }))
    .catch(() => undefined);
}

export async function loadShopMetrics(dias = 30): Promise<ShopMetrics | null> {
  const { data, error } = await supabase.rpc('minhas_metricas', { p_dias: dias });
  return error ? null : (data as ShopMetrics);
}
