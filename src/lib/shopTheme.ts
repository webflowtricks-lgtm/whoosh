import { safeFetchJson, saveGlobalConfig } from './api';

export const SHOP_THEMES = [
  {
    id: 'parchment',
    name: 'Pergaminho de Konoha',
    nameEn: 'Konoha Parchment',
    description: 'Marfim, cobre e detalhes de pergaminho.',
    descriptionEn: 'Ivory, copper, and parchment details.',
    swatches: ['#fbf8f1', '#d97843', '#e7d8c3'],
  },
  {
    id: 'sakura',
    name: 'Festival das Cerejeiras',
    nameEn: 'Cherry Blossom Festival',
    description: 'Rosa suave com acabamento floral.',
    descriptionEn: 'Soft pink with a floral finish.',
    swatches: ['#fff7fa', '#cc6384', '#f0d7df'],
  },
  {
    id: 'forest',
    name: 'Mokuton: Madeira Viva',
    nameEn: 'Wood Release: Living Timber',
    description: 'Madeira escura, pergaminho e verde de Konoha com detalhes dourados.',
    descriptionEn: 'Dark timber, parchment, and Konoha green with gold details.',
    swatches: ['#1a1009', '#1e6b43', '#d9a438'],
  },
  {
    id: 'lightning',
    name: 'Trovão Azul',
    nameEn: 'Blue Thunder',
    description: 'Azul cristalino com energia elétrica.',
    descriptionEn: 'Crystal blue with an electric spark.',
    swatches: ['#f3f8fc', '#4785ba', '#d5e4f0'],
  },
  {
    id: 'suna',
    name: 'Dunas de Suna',
    nameEn: 'Suna Dunes',
    description: 'Areia dourada e terracota do deserto.',
    descriptionEn: 'Golden sand and desert terracotta.',
    swatches: ['#fbf6ec', '#b9763e', '#e8d9bd'],
  },
  {
    id: 'lanterns',
    name: 'Festival das Lanternas',
    nameEn: 'Lantern Festival',
    description: 'Ameixa e coral em uma noite festiva.',
    descriptionEn: 'Plum and coral for a festive night.',
    swatches: ['#faf5fa', '#a65368', '#e8d7e4'],
  },
  {
    id: 'shinobi-forge',
    name: 'Forja Shinobi',
    nameEn: 'Shinobi Forge',
    description: 'O visual original: carvão, cobre e luz de chakra.',
    descriptionEn: 'The original look: charcoal, copper, and chakra light.',
    swatches: ['#171b22', '#d87834', '#d7af7e'],
  },
] as const;

export type ShopThemeId = typeof SHOP_THEMES[number]['id'];

export const DEFAULT_SHOP_THEME: ShopThemeId = 'parchment';

const STORAGE_KEY = 'naruto_shop_theme';

export function isShopThemeId(value: unknown): value is ShopThemeId {
  return typeof value === 'string' && SHOP_THEMES.some(theme => theme.id === value);
}

export function getShopTheme(): ShopThemeId {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isShopThemeId(stored) ? stored : DEFAULT_SHOP_THEME;
  } catch (error) {
    console.warn('Não foi possível carregar o tema local da loja:', error);
    return DEFAULT_SHOP_THEME;
  }
}

export async function fetchShopTheme(): Promise<ShopThemeId> {
  const data = await safeFetchJson<{ success?: boolean; theme?: unknown }>('/api/shop/theme');
  if (data?.success && isShopThemeId(data.theme)) {
    try {
      localStorage.setItem(STORAGE_KEY, data.theme);
    } catch (error) {
      console.warn('Não foi possível salvar o tema da loja localmente:', error);
    }
    return data.theme;
  }
  return getShopTheme();
}

export async function saveShopTheme(theme: ShopThemeId): Promise<void> {
  if (!isShopThemeId(theme)) {
    throw new Error('O tema selecionado para a loja é inválido.');
  }
  await saveGlobalConfig('/api/shop/theme', { theme });
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch (error) {
    console.warn('Não foi possível salvar o tema da loja localmente:', error);
  }
}
