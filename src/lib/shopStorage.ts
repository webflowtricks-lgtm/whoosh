/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { ShopItem } from '../types';
import { safeFetchJson, saveGlobalConfig } from './api';

const STORAGE_KEY = 'naruto_shop_items';
export const SHOP_NEW_ITEM_DURATION_MS = 5 * 24 * 60 * 60 * 1000;

export function isShopItemNew(item: Pick<ShopItem, 'addedAt'>, now = Date.now()): boolean {
  if (!item.addedAt) return false;
  const addedAt = Date.parse(item.addedAt);
  const age = now - addedAt;
  return Number.isFinite(addedAt) && age >= 0 && age < SHOP_NEW_ITEM_DURATION_MS;
}

export function sortShopItemsByAddedAt(items: ShopItem[]): ShopItem[] {
  return items
    .map((item, index) => ({
      item,
      index,
      addedAt: item.addedAt ? Date.parse(item.addedAt) : Number.NaN,
    }))
    .sort((left, right) => {
      const leftHasDate = Number.isFinite(left.addedAt);
      const rightHasDate = Number.isFinite(right.addedAt);
      if (leftHasDate && rightHasDate) return right.addedAt - left.addedAt || left.index - right.index;
      if (leftHasDate) return -1;
      if (rightHasDate) return 1;
      return left.index - right.index;
    })
    .map(({ item }) => item);
}

export const DEFAULT_SHOP_ITEMS: ShopItem[] = [
  // Títulos Shinobi (Titles)
  {
    id: 'title-sabio-sannin',
    name: 'Lenda dos Sannin',
    category: 'title',
    description: 'Título exclusivo de prestígio reconhecido por todos os países ninjas.',
    currency: 'ryos',
    price: 142500,
    badge: 'TÍTULO',
    titleTheme: 'crimson-glow'
  },
  {
    id: 'title-akatsuki-renegado',
    name: 'Akatsuki Renegado',
    category: 'title',
    description: 'Título para aqueles que trilham o caminho da névoa e das sombras.',
    currency: 'gems',
    price: 3750,
    badge: 'TÍTULO',
    titleTheme: 'black-red'
  },
  {
    id: 'title-mestre-taijutsu',
    name: 'Mestre dos Oito Portões',
    category: 'title',
    description: 'Título honroso concedido a guerreiros que dominam a força do Taijutsu.',
    currency: 'ryos',
    price: 97500,
    badge: 'TÍTULO',
    titleTheme: 'blue'
  },
  {
    id: 'title-deus-shinobi',
    name: 'Deus dos Shinobis',
    category: 'title',
    description: 'O mais alto título do mundo ninja, gravado nos monumentos da arena.',
    currency: 'gems',
    price: 6750,
    badge: 'MÍTICO',
    titleTheme: 'gold-glow'
  },

  // Skins de Personagem (Skins)
  {
    id: 'skin-naruto-sage',
    name: 'Naruto Modo Sábio',
    category: 'skin',
    characterName: 'Naruto Uzumaki',
    description: 'Visual lendário de Naruto vestindo a capa vermelha do Modo Sábio de Senjutsu.',
    currency: 'gems',
    price: 8250,
    skinImageUrl: 'https://images.unsplash.com/photo-1578632767115-351597cf2477?w=800&auto=format&fit=crop&q=80',
    badge: 'LENDÁRIO'
  },
  {
    id: 'skin-sasuke-hebi',
    name: 'Sasuke Traje Hebi',
    category: 'skin',
    characterName: 'Sasuke Uchiha',
    description: 'Visual de Sasuke durante a formação do esquadrão Hebi na caça a Itachi.',
    currency: 'ryos',
    price: 330000,
    skinImageUrl: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=800&auto=format&fit=crop&q=80',
    badge: 'RARO'
  },
  {
    id: 'skin-kakashi-anbu',
    name: 'Kakashi Capitão ANBU',
    category: 'skin',
    characterName: 'Kakashi Hatake',
    description: 'Traje operacional sombrio das Forças Especiais ANBU de Konoha.',
    currency: 'gems',
    price: 6000,
    skinImageUrl: 'https://images.unsplash.com/photo-1563089145-599997674d42?w=800&auto=format&fit=crop&q=80',
    badge: 'ANBU'
  },
  {
    id: 'skill-skin-rasengan-perfeito',
    name: 'Rasengan Perfeito',
    category: 'skill_skin',
    description: 'Efeito visual especial de carga, lançamento e impacto para a habilidade Rasengan do Naruto.',
    currency: 'ryos',
    price: 1500,
    skillCharacterId: 'naruto',
    skillName: 'Rasengan',
    skillVisualEffect: 'rasengan',
    badge: 'HABILIDADE'
  },

  // Molduras de Perfil (Profile Frames)
  {
    id: 'frame-chama-vontade',
    name: 'Fogo da Vontade',
    category: 'frame',
    description: 'Moldura reluzente inspirada no fogo e determinação dos ninjas de Konoha.',
    currency: 'ryos',
    price: 67500,
    frameStyle: 'border-amber-500 shadow-[0_0_15px_rgba(245,158,11,0.5)] bg-gradient-to-tr from-amber-500 to-red-500',
    badge: 'POPULAR'
  },
  {
    id: 'frame-sharingan-crimson',
    name: 'Sharingan Carmesim',
    category: 'frame',
    description: 'Moldura com áurea rubra misteriosa inspirada no lendário Dōjutsu do Clã Uchiha.',
    currency: 'gems',
    price: 3300,
    frameStyle: 'border-red-600 shadow-[0_0_20px_rgba(220,38,38,0.7)] bg-gradient-to-tr from-red-600 to-rose-950',
    badge: 'LENDÁRIO'
  },
  {
    id: 'frame-anbu-operativo',
    name: 'Operativo ANBU',
    category: 'frame',
    description: 'Moldura prateada elegante reservada para ninjas das forças especiais de esquadrão.',
    currency: 'ryos',
    price: 105000,
    frameStyle: 'border-slate-300 shadow-[0_0_15px_rgba(203,213,225,0.5)] bg-gradient-to-tr from-slate-200 to-slate-500',
    badge: 'ANBU'
  },

  // Pacotes e Vouchers (Bundles)
  {
    id: 'bundle-ryos-p',
    name: 'Bolsa de Moedas',
    category: 'bundle',
    description: 'Bolsa contendo 1.000 moedas para desbloqueios e compras na loja.',
    currency: 'gems',
    price: 2700,
    bundleGrant: { type: 'ryos', amount: 1000 },
    badge: 'PACOTE'
  },
  {
    id: 'bundle-ryos-g',
    name: 'Baú do Tesouro Ninja',
    category: 'bundle',
    description: 'Grande baú com 3.000 moedas para expansão rápida do seu império ninja.',
    currency: 'gems',
    price: 7200,
    bundleGrant: { type: 'ryos', amount: 3000 },
    badge: 'OFERTA'
  },
  ...[
    'Estudante',
    'Genin de Konoha',
    'Herói da Aliança',
    'Novo Título',
    'The 4 Seals of the Sound',
    'The Prodigal Son Returns',
    'A Girl Grown Up',
    "Orochimaru's Spy",
  ].map((name, index): ShopItem => ({
    id: `title-core-${index + 1}`,
    name,
    category: 'title',
    description: 'Título existente concedido por padrão ou como recompensa.',
    currency: 'ryos',
    price: 0,
    badge: 'RECOMPENSA',
    titleTheme: 'classic',
    hiddenFromShop: true,
  })),
];

function mergeBuiltInTitles(items: ShopItem[]): ShopItem[] {
  const existingIds = new Set(items.map(item => item.id));
  const defaultsById = new Map(DEFAULT_SHOP_ITEMS.map(item => [item.id, item]));
  return [
    ...items.map(item => {
      const defaultItem = defaultsById.get(item.id);
      return item.category === 'title' && defaultItem?.category === 'title' && !item.titleTheme
        ? { ...item, titleTheme: defaultItem.titleTheme }
        : item;
    }),
    ...DEFAULT_SHOP_ITEMS.filter(item =>
      (item.id.startsWith('title-core-') || item.category === 'skill_skin') && !existingIds.has(item.id),
    ),
  ];
}

export function getShopItems(): ShopItem[] {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed)) {
        return mergeBuiltInTitles(parsed);
      }
    } catch (e) {
      console.error('Failed to parse shop items from localStorage:', e);
    }
  }
  return DEFAULT_SHOP_ITEMS;
}

export async function fetchShopItemsFromServer(): Promise<ShopItem[]> {
  try {
    const data = await safeFetchJson<{ success?: boolean; items?: ShopItem[] }>('/api/shop');
    if (data && data.success && Array.isArray(data.items)) {
      const items = mergeBuiltInTitles(data.items);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
      } catch (e) {
        console.warn("Failed to save merged shop items to localStorage:", e);
      }
      return items;
    }
  } catch (e) {
    console.error("Failed to fetch shop items from server:", e);
  }
  return getShopItems();
}

export async function saveShopItems(items: ShopItem[]): Promise<void> {
  await saveGlobalConfig('/api/shop', { items });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
  } catch (e) {
    console.warn("Failed to save shop items in localStorage:", e);
  }
}

export async function resetToDefaultShopItems(): Promise<ShopItem[]> {
  await saveGlobalConfig('/api/shop', { items: DEFAULT_SHOP_ITEMS });
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_SHOP_ITEMS));
  } catch (e) {
    console.warn("Failed to reset shop items in localStorage:", e);
  }
  return DEFAULT_SHOP_ITEMS;
}
