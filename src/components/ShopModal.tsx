/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useRef, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, ShoppingBag, ShoppingCart, Sparkles, Check, Award, Shield, CircleDollarSign, Shirt, Dices, LoaderCircle } from 'lucide-react';
import { UserProfile, ShopItem, NinjaCard } from '../types';
import { getShopItems, fetchShopItemsFromServer, isShopItemNew, sortShopItemsByAddedAt } from '../lib/shopStorage';
import { getCharacters } from '../lib/characterStorage';
import { getTitleThemeClass, isTitleUnlocked } from '../lib/titleThemes';
import { playGlobalSound } from '../lib/soundUtils';
import { fetchCardsFromServer, getCards, CARD_RARITY_META } from '../lib/cardStorage';
import {
  CARD_ROULETTE_CHANCES,
  CARD_ROULETTE_COST,
  CARD_ROULETTE_RARITY_ORDER,
  getCardRouletteChances,
} from '../lib/cardRoulette';
import {
  fetchCardRouletteChances,
  fetchCardRouletteCost,
  type CardRouletteChances,
} from '../lib/cardRouletteSettings';
import { matchFetch } from '../lib/matchFetch';
import { DEFAULT_SHOP_TAB_ORDER, fetchShopTabOrder, ShopTabId } from '../lib/shopTabOrder';
import { SKIN_FRAGMENT_PACK_COST } from '../lib/skinFragments';
import { localizeContentText, useLanguage } from '../lib/i18n';
import { fetchShopTheme, getShopTheme, type ShopThemeId } from '../lib/shopTheme';

type ShopTab = 'all' | ShopTabId;

const ROULETTE_ITEM_ID = 'ninja-card-roulette';
const SKIN_FRAGMENT_PACK_ID = 'skin-fragment-pack';
const SKIN_FRAGMENT_PACK: ShopItem = {
  id: SKIN_FRAGMENT_PACK_ID,
  name: 'Pacote de Fragmentos de Skin',
  nameEn: 'Skin Fragment Pack',
  category: 'bundle',
  description: 'Receba de 1 a 10 fragmentos de uma skin aleatória.',
  descriptionEn: 'Receive 1 to 10 fragments of a random skin.',
  currency: 'ryos',
  price: SKIN_FRAGMENT_PACK_COST,
  icon: '/static/img/pacote.webp',
  badge: 'RARO',
};
const cardImage = (card: NinjaCard) => card.imageUrl ||
  `https://raw.githubusercontent.com/naruto-unison/naruto-unison/master/static/img/ninja/${card.slug}/icon.jpg`;

interface ShopModalProps {
  user: UserProfile;
  onClose: () => void;
  onUpdateUser: (updatedUser: UserProfile) => void;
  playClickSound: () => void;
  playScrollSound: () => void;
  playWinSound: () => void;
  initialTab?: ShopTab;
}

export default function ShopModal({ user, onClose, onUpdateUser, playClickSound, playScrollSound, playWinSound, initialTab = 'all' }: ShopModalProps) {
  const { t, language } = useLanguage();
  const displayText = (portugueseText: string | undefined, englishText?: string) =>
    localizeContentText(portugueseText, englishText, language);
  const displayItemName = (item: ShopItem) => displayText(item.name, item.nameEn);
  const displayCardCharacterName = (card: NinjaCard) => {
    const character = getCharacters().find(candidate => candidate.id === card.characterId);
    return displayText(card.characterName, character?.nameEn || character?.name);
  };
  const displayRarity = (rarity: NinjaCard['rarity']) => {
    const englishLabels: Record<NinjaCard['rarity'], string> = {
      comum: 'Common',
      raro: 'Rare',
      epico: 'Epic',
      lendario: 'Legendary',
      secreto: 'Mythic',
    };
    return t(CARD_RARITY_META[rarity].label, englishLabels[rarity]);
  };
  const getShopItemRarity = (item: ShopItem): NinjaCard['rarity'] => {
    const badge = `${item.badge || ''} ${item.badgeEn || ''}`
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
    if (badge.includes('lendario') || badge.includes('legendary') || badge.includes('mitico') || badge.includes('mythic')) {
      return 'lendario';
    }
    if (badge.includes('epico') || badge.includes('epic')) return 'epico';
    return 'raro';
  };
  const [items, setItems] = useState<ShopItem[]>(() => getShopItems());
  const [activeTab, setActiveTab] = useState<ShopTab>(initialTab);
  const [shopTabOrder, setShopTabOrder] = useState<ShopTabId[]>(DEFAULT_SHOP_TAB_ORDER);
  const [purchaseToast, setPurchaseToast] = useState<string | null>(null);
  const [pendingPurchase, setPendingPurchase] = useState<ShopItem | null>(null);
  const [cards, setCards] = useState<NinjaCard[]>(() => getCards());
  const [rouletteSettings, setRouletteSettings] = useState<CardRouletteChances>({
    ...CARD_ROULETTE_CHANCES,
  });
  const [rouletteCost, setRouletteCost] = useState(CARD_ROULETTE_COST);
  const [shopTheme, setShopTheme] = useState<ShopThemeId>(getShopTheme);
  const [rouletteInfoOpen, setRouletteInfoOpen] = useState(false);
  const [roulettePhase, setRoulettePhase] = useState<'spinning' | 'result' | null>(null);
  const [rouletteSequence, setRouletteSequence] = useState<NinjaCard[]>([]);
  const [rouletteWinner, setRouletteWinner] = useState<NinjaCard | null>(null);
  const [rouletteIsDuplicate, setRouletteIsDuplicate] = useState(false);
  const [rouletteOffset, setRouletteOffset] = useState<number | null>(null);
  const [rouletteSpinDuration, setRouletteSpinDuration] = useState(3.2);
  const [rouletteError, setRouletteError] = useState('');
  const [isOpeningSkinFragmentPack, setIsOpeningSkinFragmentPack] = useState(false);
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const rouletteTrackRef = useRef<HTMLDivElement>(null);
  const rouletteRevealSoundPlayedRef = useRef(false);

  const selectTab = (tab: ShopTab, button?: HTMLButtonElement) => {
    playScrollSound();
    setActiveTab(tab);
    const tabsContainer = tabsContainerRef.current;
    if (!tabsContainer) return;
    const targetButton = button ?? tabsContainer.querySelector<HTMLButtonElement>(`[data-shop-tab="${tab}"]`);
    if (!targetButton) return;
    const containerRect = tabsContainer.getBoundingClientRect();
    const buttonRect = targetButton.getBoundingClientRect();
    const centeredScrollLeft = tabsContainer.scrollLeft +
      buttonRect.left - containerRect.left - (containerRect.width - buttonRect.width) / 2;
    tabsContainer.scrollTo({ left: centeredScrollLeft, behavior: 'smooth' });
  };

  useEffect(() => {
    fetchShopItemsFromServer().then(setItems);
    fetchShopTabOrder().then(setShopTabOrder);
    fetchCardsFromServer().then(setCards);
    fetchCardRouletteChances().then(setRouletteSettings);
    fetchCardRouletteCost().then(setRouletteCost);
    fetchShopTheme().then(setShopTheme).catch(error => {
      console.error('Não foi possível carregar o tema da loja:', error);
    });
  }, []);

  useEffect(() => {
    if (roulettePhase !== 'spinning' || rouletteSequence.length === 0 || !rouletteTrackRef.current) return;
    const frame = window.requestAnimationFrame(() => {
      const winningIndex = rouletteSequence.length - 1;
      const cardStep = 108;
      const cardCenter = winningIndex * cardStep + 48;
      setRouletteOffset(-((cardCenter + 12) - rouletteTrackRef.current!.clientWidth / 2));
    });
    return () => window.cancelAnimationFrame(frame);
  }, [roulettePhase, rouletteSequence]);

  useEffect(() => {
    if (roulettePhase !== 'spinning' || rouletteSequence.length === 0 || rouletteOffset === null) return;
    const spinAudio = new Audio('/static/audio/roleta.mp3');
    spinAudio.loop = true;
    spinAudio.volume = 0.45;
    void spinAudio.play().catch(error => {
      console.warn('Não foi possível reproduzir o áudio da roleta:', error);
    });
    return () => {
      spinAudio.pause();
      spinAudio.currentTime = 0;
    };
  }, [roulettePhase, rouletteSequence.length, rouletteOffset]);

  const ryos = user.ryos ?? 1500;
  const gems = user.gems ?? 120;
  const unlockedFrames = user.unlockedFrames || ['Padrão'];
  const unlockedTitles = user.unlockedTitles || ['Estudante'];
  const unlockedSkins = user.unlockedSkins || [];
  const unlockedSkillSkins = user.unlockedSkillSkins || [];
  const equippedFrame = user.equippedFrame || 'Padrão';
  const currentTitle = user.title || unlockedTitles[0] || 'Estudante';
  const rouletteChances = getCardRouletteChances(cards, rouletteSettings);
  const rouletteCostLabel = `${rouletteCost.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')} ${rouletteCost === 1 ? t('moeda', 'coin') : t('moedas', 'coins')} ${t('por giro', 'per spin')}`;

  const filteredItems = activeTab === 'roulette'
    ? []
    : items.filter(item =>
      !item.hiddenFromShop &&
      (activeTab === 'all' || (activeTab === 'skin'
        ? item.category === 'skin' || item.category === 'skill_skin'
        : item.category === activeTab)),
    );
  const visibleItems = activeTab === 'all' ? sortShopItemsByAddedAt(filteredItems) : filteredItems;

  const revealRoulettePrize = () => {
    if (rouletteRevealSoundPlayedRef.current) return;
    rouletteRevealSoundPlayedRef.current = true;
    if (rouletteWinner?.rarity === 'lendario' || rouletteWinner?.rarity === 'secreto') {
      playWinSound();
    } else {
      playGlobalSound('correct-sound');
    }
    setRoulettePhase('result');
  };

  const openSkinFragmentPack = async () => {
    if (isOpeningSkinFragmentPack) return;
    setIsOpeningSkinFragmentPack(true);
    try {
      const response = await matchFetch('/api/skins/fragments/pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: user.username }),
      });
      const result = await response.json().catch(() => ({})) as {
        success?: boolean;
        error?: string;
        skin?: { id: string; name: string; characterName: string };
        fragmentsAdded?: number;
        fragmentCount?: number;
        unlocked?: boolean;
        user?: UserProfile;
      };
      if (!response.ok || !result.success || !result.skin || !result.user ||
          !Number.isSafeInteger(result.fragmentsAdded) || !Number.isSafeInteger(result.fragmentCount)) {
        throw new Error(language === 'en' ? t('Não foi possível abrir o pacote.', 'Unable to open the pack.') : result.error || `Não foi possível abrir o pacote (HTTP ${response.status}).`);
      }

      onUpdateUser({ ...user, ...result.user });
      const rewardMessage = result.unlocked
        ? t(`Skin ${result.skin.name} desbloqueada!`, `${displayText(result.skin.name)} skin unlocked!`)
        : t(
          `+${result.fragmentsAdded} fragmento(s) de ${result.skin.name} — ${result.fragmentCount}/50`,
          `+${result.fragmentsAdded} ${displayText(result.skin.name)} fragment(s) — ${result.fragmentCount}/50`,
        );
      setPurchaseToast(rewardMessage);
      if (result.unlocked) playWinSound();
      window.setTimeout(() => setPurchaseToast(null), 4500);
    } catch (error) {
      console.error('Falha ao abrir pacote de fragmentos de skin:', error);
      setPurchaseToast(language === 'en' ? t('Não foi possível abrir o pacote.', 'Unable to open the pack.') : error instanceof Error ? error.message : 'Não foi possível abrir o pacote.');
      window.setTimeout(() => setPurchaseToast(null), 4500);
    } finally {
      setIsOpeningSkinFragmentPack(false);
    }
  };

  const startRouletteDraw = async () => {
    if (ryos < rouletteCost) {
      playGlobalSound('denied');
      setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
      setTimeout(() => setPurchaseToast(null), 3000);
      return;
    }
    setRouletteError('');
    setRouletteInfoOpen(false);
    setRoulettePhase('spinning');
    rouletteRevealSoundPlayedRef.current = false;
    setRouletteSequence([]);
    setRouletteWinner(null);
    setRouletteOffset(null);
    try {
      const response = await matchFetch('/api/cards/roulette/draw', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: user.username }),
      });
      const result = await response.json().catch(() => ({})) as {
        success?: boolean;
        error?: string;
        card?: NinjaCard;
        user?: UserProfile;
        isDuplicate?: boolean;
      };

      if (!response.ok || !result.success || !result.card || !result.user) {
        throw new Error(language === 'en' ? t('Não foi possível girar a roleta.', 'Unable to spin the roulette.') : result.error || `Não foi possível girar a roleta (HTTP ${response.status}).`);
      }
      onUpdateUser({ ...user, ...result.user });
      setRouletteWinner(result.card);
      setRouletteIsDuplicate(result.isDuplicate ??
        (result.user.collectedCardIds?.filter(id => id === result.card!.id).length ?? 0) > 1);
      const fillerCount = 80 + Math.floor(Math.random() * 41);
      setRouletteSpinDuration(2.8 + Math.random() * 0.4);
      const fillers = Array.from({ length: fillerCount }, () =>
        cards[Math.floor(Math.random() * cards.length)] || result.card!,
      );
      setRouletteSequence([...fillers, result.card]);
    } catch (error) {
      console.error('Falha ao girar a roleta de Ninja Cards:', error);
      setRouletteError(language === 'en' ? t('Não foi possível girar a roleta.', 'Unable to spin the roulette.') : error instanceof Error ? error.message : 'Não foi possível girar a roleta.');
      setRoulettePhase(null);
      setRouletteInfoOpen(true);
    }
  };

  const confirmPendingPurchase = () => {
    if (!pendingPurchase) return;
    playGlobalSound('cash');
    if (pendingPurchase.id === SKIN_FRAGMENT_PACK_ID) {
      setPendingPurchase(null);
      void openSkinFragmentPack();
      return;
    }
    if (pendingPurchase.id === ROULETTE_ITEM_ID) {
      setPendingPurchase(null);
      void startRouletteDraw();
      return;
    }
    handleBuyOrEquip(pendingPurchase, false);
    setPendingPurchase(null);
  };

  const handleBuyOrEquip = (item: ShopItem, playSound = true) => {
    if (playSound) playClickSound();

    if (item.category === 'skin') {
      const isUnlocked = unlockedSkins.includes(item.name) || unlockedSkins.includes(item.id);
      if (isUnlocked) {
        setPurchaseToast(t(`Skin "${item.name}" já está desbloqueada!`, `${displayItemName(item)} skin is already unlocked!`));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      if (item.currency === 'ryos' && ryos < item.price) {
        setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      if (item.currency === 'gems' && gems < item.price) {
        setPurchaseToast(t('Ryos insuficientes!', 'Not enough Ryos!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      const newRyos = item.currency === 'ryos' ? ryos - item.price : ryos;
      const newGems = item.currency === 'gems' ? gems - item.price : gems;
      const newSkins = [...new Set([...unlockedSkins, item.name, item.id])];
      const shopCharacter = item.characterName
        ? getCharacters().find(character =>
          character.name.trim().toLowerCase() === item.characterName?.trim().toLowerCase(),
        )
        : undefined;
      const equippedShopSkins = { ...user.equippedShopSkins };
      const equippedCharacterSkins = { ...user.equippedCharacterSkins };
      if (shopCharacter && item.skinImageUrl) {
        equippedShopSkins[shopCharacter.id] = item.id;
        delete equippedCharacterSkins[shopCharacter.id];
      }

      onUpdateUser({
        ...user,
        ryos: newRyos,
        gems: newGems,
        unlockedSkins: newSkins,
        equippedShopSkins,
        equippedCharacterSkins,
      });

      setPurchaseToast(t(`Skin "${item.name}" adquirida com sucesso!`, `${displayItemName(item)} skin purchased successfully!`));
      setTimeout(() => setPurchaseToast(null), 3000);
      return;
    }

    if (item.category === 'skill_skin') {
      if (unlockedSkillSkins.includes(item.id)) {
        setPurchaseToast(t(`Skin de habilidade "${item.name}" já está desbloqueada!`, `${displayItemName(item)} skill skin is already unlocked!`));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      if (item.currency === 'ryos' && ryos < item.price) {
        setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      if (item.currency === 'gems' && gems < item.price) {
        setPurchaseToast(t('Ryos insuficientes!', 'Not enough Ryos!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      onUpdateUser({
        ...user,
        ryos: item.currency === 'ryos' ? ryos - item.price : ryos,
        gems: item.currency === 'gems' ? gems - item.price : gems,
        unlockedSkillSkins: [...unlockedSkillSkins, item.id],
      });
      setPurchaseToast(t(`Skin de habilidade "${item.name}" adquirida com sucesso!`, `${displayItemName(item)} skill skin purchased successfully!`));
      setTimeout(() => setPurchaseToast(null), 3000);
      return;
    }

    if (item.category === 'frame') {
      const isUnlocked = unlockedFrames.includes(item.name);
      if (isUnlocked) {
        onUpdateUser({
          ...user,
          equippedFrame: item.name
        });
        setPurchaseToast(t(`Moldura "${item.name}" equipada!`, `Frame "${displayItemName(item)}" equipped!`));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      if (item.currency === 'ryos' && ryos < item.price) {
        setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      if (item.currency === 'gems' && gems < item.price) {
        setPurchaseToast(t('Ryos insuficientes!', 'Not enough Ryos!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      const newRyos = item.currency === 'ryos' ? ryos - item.price : ryos;
      const newGems = item.currency === 'gems' ? gems - item.price : gems;
      const newFrames = [...unlockedFrames, item.name];

      onUpdateUser({
        ...user,
        ryos: newRyos,
        gems: newGems,
        unlockedFrames: newFrames,
        equippedFrame: item.name
      });

      setPurchaseToast(t(`Moldura "${item.name}" adquirida e equipada!`, `Frame "${displayItemName(item)}" purchased and equipped!`));
      setTimeout(() => setPurchaseToast(null), 3000);
    } else if (item.category === 'title') {
      const isUnlocked = isTitleUnlocked(unlockedTitles, item);
      if (isUnlocked) {
        onUpdateUser({
          ...user,
          unlockedTitles: Array.from(new Set(unlockedTitles.map(title =>
            item.titleAliases?.includes(title) ? item.name : title,
          ))),
          title: item.name
        });
        setPurchaseToast(t(`Título "${item.name}" equipado!`, `Title "${displayItemName(item)}" equipped!`));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      if (item.currency === 'ryos' && ryos < item.price) {
        setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }
      if (item.currency === 'gems' && gems < item.price) {
        setPurchaseToast(t('Ryos insuficientes!', 'Not enough Ryos!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      const newRyos = item.currency === 'ryos' ? ryos - item.price : ryos;
      const newGems = item.currency === 'gems' ? gems - item.price : gems;
      const newTitles = [...unlockedTitles, item.name];

      onUpdateUser({
        ...user,
        ryos: newRyos,
        gems: newGems,
        unlockedTitles: newTitles,
        title: item.name
      });

      setPurchaseToast(t(`Título "${item.name}" adquirido e equipado!`, `Title "${displayItemName(item)}" purchased and equipped!`));
      setTimeout(() => setPurchaseToast(null), 3000);
    } else if (item.category === 'bundle' && item.bundleGrant) {
      if (item.currency === 'gems' && gems < item.price) {
        setPurchaseToast(t('Ryos insuficientes!', 'Not enough Ryos!'));
        setTimeout(() => setPurchaseToast(null), 3000);
        return;
      }

      const newGems = gems - item.price;
      const newRyos = ryos + item.bundleGrant.amount;

      onUpdateUser({
        ...user,
        ryos: newRyos,
        gems: newGems
      });

      setPurchaseToast(t(`Comprado com sucesso: +${item.bundleGrant.amount} moedas!`, `Purchased: +${item.bundleGrant.amount} coins!`));
      setTimeout(() => setPurchaseToast(null), 3000);
    }
  };

  return (
    <div className="shop-overlay fixed inset-0 bg-slate-950/85 z-50 flex items-center justify-center backdrop-blur-md p-3 sm:p-6 select-none gpu-accelerated" data-shop-theme={shopTheme}>
      <motion.div
        initial={false}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.95, y: 10 }}
        data-shop-theme={shopTheme}
        className="shop-shell shop-window relative flex h-[88vh] max-h-[800px] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border text-slate-100 shadow-2xl"
      >
        <span aria-hidden="true" className="shop-corner shop-corner-bl" />
        <span aria-hidden="true" className="shop-corner shop-corner-br" />
        {/* Top Header Bar with Currencies */}
        <div className="shop-header z-10 flex flex-wrap items-center justify-between gap-4 border-b p-4 sm:flex-nowrap sm:p-5">
          <div className="shop-brand flex items-center gap-3">
            <div className="shop-header-mark rounded-xl border p-2">
              <svg className="shop-leaf-emblem" viewBox="0 0 64 64" fill="none" aria-hidden="true">
                <path d="M36 8C20 12 10 26 14 40C18 52 34 56 46 48C56 41 56 26 45 20C36 15 26 20 25 30C24 38 31 43 37 40C41 38 42 32 38 29C35 27 32 29 32 32" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M12 46L6 54L18 51" stroke="currentColor" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M36 8L49 4L42 15" fill="currentColor" />
              </svg>
            </div>
            <div className="shop-brand-copy">
              <h2 className="shop-title flex items-center gap-2 text-lg font-extrabold uppercase tracking-wider sm:text-xl">
                <span className="shop-title-label">{t('Loja Shinobi', 'Shinobi Shop')}</span>
                <span className="shop-title-stamp rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold">
                  KONOHA
                </span>
              </h2>
              <p className="shop-subtitle mt-1 text-xs">{t('Adquira molduras de perfil, títulos honrosos e pacotes de moedas!', 'Get profile frames, prestigious titles, and coin packs!')}</p>
            </div>
          </div>

          {/* User Balance Pills & Close */}
          <div className="shop-header-actions flex items-center gap-2 sm:gap-3">
            <div className="shop-wallet" aria-label={t('Saldo da conta', 'Account balance')}>
              <div className="shop-wallet-entry shop-wallet-coins">
                <img src="/static/img/icon/gold.webp" alt="" />
                <span className="shop-wallet-copy">
                  <span className="shop-wallet-value">{ryos.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')}</span>
                  <span className="shop-wallet-label">{t('Moedas', 'Coins')}</span>
                </span>
                <button type="button" className="shop-plus-button" onClick={() => selectTab('bundle')} aria-label={t('Comprar moedas', 'Buy coins')}>+</button>
              </div>
              <div className="shop-wallet-entry shop-wallet-ryos">
                <img src="/static/img/icon/ryo.webp" alt="" />
                <span className="shop-wallet-copy">
                  <span className="shop-wallet-value">{gems.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')}</span>
                  <span className="shop-wallet-label">Ryos</span>
                </span>
                <button type="button" className="shop-plus-button" onClick={() => selectTab('bundle')} aria-label={t('Obter Ryos', 'Get Ryos')}>+</button>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                playClickSound();
                onClose();
              }}
              className="shop-close-button shop-close-seal rounded-xl border p-2.5 transition"
              aria-label={t('Fechar loja', 'Close shop')}
              title={t('Fechar', 'Close')}
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Purchase Toast */}
        <AnimatePresence>
          {purchaseToast && (
            <motion.div
              initial={{ opacity: 0, y: -20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="shop-purchase-toast absolute left-1/2 top-16 z-50 flex -translate-x-1/2 items-center gap-2 rounded-xl border px-4 py-2.5 text-xs font-bold text-white shadow-xl"
            >
              <Sparkles className="w-4 h-4 text-white" />
              <span>{purchaseToast}</span>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Categories Tab Navigation */}
        <nav className="shop-categories flex items-center gap-2 border-b p-3" aria-label={t('Categorias da loja', 'Shop categories')}>
          <div ref={tabsContainerRef} className="shop-modal-tabs flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
            {[
              { id: 'all' as const, label: t('TODOS', 'ALL'), icon: ShoppingBag },
              ...shopTabOrder.map(id => {
                const tabs: Record<ShopTabId, { label: string; icon: typeof Award }> = {
                  title: { label: t('Títulos', 'Titles'), icon: Award },
                  skin: { label: 'Skins', icon: Shirt },
                  frame: { label: t('Molduras de Perfil', 'Profile Frames'), icon: Shield },
                  bundle: { label: t('Pacotes & Moedas', 'Packs & Coins'), icon: CircleDollarSign },
                  roulette: { label: t('Figurinhas', 'Cards'), icon: Dices },
                };
                return { id, ...tabs[id] };
              }),
            ].map(tab => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <div key={tab.id} className="flex flex-shrink-0 items-center">
                <button
                  onClick={event => selectTab(tab.id as typeof activeTab, event.currentTarget)}
                  data-shop-tab={tab.id}
                  data-sound="Scroll"
                  className={`shop-tab flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-xl border px-3 py-2 font-mono text-xs font-bold uppercase tracking-wider transition sm:px-4 ${
                    isActive
                      ? 'is-active'
                      : ''
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              </div>
            );
          })}
          </div>
        </nav>

        {/* Shop Items Grid */}
        {activeTab === 'roulette' ? (
          <div className="shop-roulette-page flex flex-1 items-center justify-center overflow-y-auto p-4 sm:p-8">
            <button
              type="button"
              onClick={() => { playClickSound(); setRouletteInfoOpen(true); }}
              data-sound="Click"
              className="group w-full max-w-xl text-left transition hover:-translate-y-1"
              aria-label={t('Abrir detalhes da roleta', 'Open roulette details')}
            >
              <div className="relative flex flex-col items-center text-center">
                <div className="relative w-full">
                  <img src="/static/img/pacote.webp" alt="" className="h-[min(60dvh,460px)] w-full object-contain transition duration-500 group-hover:scale-[1.03]" />
                  <div className="absolute inset-x-0 bottom-0 flex flex-col items-center gap-2 px-4 pb-4 sm:pb-6">
                    <span className="flex items-center gap-2 rounded-full border border-sky-100/90 bg-gradient-to-r from-sky-400 via-blue-500 to-indigo-600 px-5 py-2.5 text-base font-black uppercase tracking-wide text-white shadow-[0_0_28px_rgba(37,99,235,0.65)] ring-1 ring-white/40 transition duration-300 group-hover:scale-105 group-hover:shadow-[0_0_38px_rgba(37,99,235,0.85)] sm:text-lg">
                      <img src="/static/img/icon/gold.webp" alt="" className="h-7 w-7 object-contain drop-shadow-md" />
                      {rouletteCostLabel}
                    </span>
                  </div>
                </div>
                <p className="mt-2 max-w-sm text-xs font-semibold leading-relaxed text-slate-600">
                  {t('Toque para ver as figurinhas disponíveis e as chances de cada raridade.', 'Tap to see the available cards and the odds for each rarity.')}
                </p>
              </div>
            </button>
          </div>
        ) : (
        <div className="shop-catalog shop-body flex-1 overflow-y-auto p-2.5 sm:p-4">
          <div className="shop-collection-grid grid grid-cols-3 gap-2 sm:gap-4">
            {(activeTab === 'all' || activeTab === 'skin') && (
              <div className="shop-product-card shop-rarity-card shop-fragment-card shop-rarity-epico relative min-w-0 rounded-xl border p-1.5 shadow-sm transition-all hover:-translate-y-0.5 sm:rounded-2xl sm:p-3">
                <div className="shop-product-media shop-preview-stage relative overflow-hidden rounded-lg border sm:rounded-xl">
                  <span className="shop-rarity-tag shop-rarity-tag-epico">
                    {displayRarity('epico')}
                  </span>
                  <img
                    src="/static/img/pacote.webp"
                    alt=""
                    className="shop-fragment-art h-full w-full object-contain p-3"
                  />
                </div>
                <div className="mt-1 min-w-0">
                  <h3 className="shop-product-name truncate text-[9px] font-extrabold tracking-tight sm:text-sm">
                    {displayItemName(SKIN_FRAGMENT_PACK)}
                  </h3>
                  <p className="shop-product-description mt-1 line-clamp-2 min-h-8 text-[8px] leading-tight sm:text-[10px]">
                    {displayText(SKIN_FRAGMENT_PACK.description, SKIN_FRAGMENT_PACK.descriptionEn)}
                  </p>
                </div>
                <div className="shop-product-footer mt-1.5 flex items-center justify-between gap-1 border-t pt-1.5 sm:mt-2 sm:pt-2">
                  <span className={`shop-product-price flex min-w-0 items-center gap-1 whitespace-nowrap font-mono text-xs font-extrabold sm:gap-1.5 sm:text-sm ${ryos >= SKIN_FRAGMENT_PACK_COST ? '' : 'is-unaffordable'}`}>
                    <img src="/static/img/icon/gold.webp" alt="" className="h-[18px] w-[18px] shrink-0 object-contain sm:h-5 sm:w-5" />
                    <span className="truncate">{SKIN_FRAGMENT_PACK_COST.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')}</span>
                  </span>
                  <button
                    type="button"
                    disabled={isOpeningSkinFragmentPack}
                    onClick={() => {
                      if (ryos < SKIN_FRAGMENT_PACK_COST) {
                        setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
                        window.setTimeout(() => setPurchaseToast(null), 3000);
                        return;
                      }
                      setPendingPurchase(SKIN_FRAGMENT_PACK);
                    }}
                    data-sound="cash"
                    aria-label={t('Comprar pacote de fragmentos de skin', 'Buy skin fragment pack')}
                    title={t('Comprar pacote', 'Buy pack')}
                    className="shop-buy-button rounded-lg border p-1 text-white shadow-md transition active:scale-95 disabled:cursor-wait disabled:opacity-50"
                  >
                    <ShoppingCart className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                  </button>
                </div>
              </div>
            )}
            {visibleItems.map(item => {
              const isUnlockedFrame = item.category === 'frame' && unlockedFrames.includes(item.name);
              const isUnlockedTitle = item.category === 'title' && isTitleUnlocked(unlockedTitles, item);
              const isUnlockedSkin = item.category === 'skin' && (unlockedSkins.includes(item.name) || unlockedSkins.includes(item.id));
              const isUnlockedSkillSkin = item.category === 'skill_skin' && unlockedSkillSkins.includes(item.id);
              const isEquippedFrame = item.category === 'frame' && equippedFrame === item.name;
              const isEquippedTitle = item.category === 'title' &&
                (currentTitle === item.name || item.titleAliases?.includes(currentTitle));
              const isOwned = isUnlockedFrame || isUnlockedTitle || isUnlockedSkin || isUnlockedSkillSkin;
              const isEquipped = isEquippedFrame || isEquippedTitle;
              const hasEnoughCurrency = (item.currency === 'ryos' ? ryos : gems) >= item.price;
              const itemRarity = getShopItemRarity(item);
              const hasTitleArtwork = item.category === 'title';
              const hasBlueSkillGlow = item.category === 'skill_skin' &&
                (item.skillName === 'Rasengan' || item.skillName === 'Air Bullets');

              return (
                <div
                  key={item.id}
                  className={`shop-product-card shop-rarity-card shop-rarity-${itemRarity} relative min-w-0 rounded-xl border p-1.5 shadow-sm transition-all hover:-translate-y-0.5 sm:rounded-2xl sm:p-3`}
                >
                  <div className="shop-product-media shop-preview-stage relative overflow-hidden rounded-lg border sm:rounded-xl">
                    <span className={`shop-rarity-tag shop-rarity-tag-${itemRarity}`}>
                      {displayRarity(itemRarity)}
                    </span>
                    {isShopItemNew(item) && (
                      <span className="shop-new-badge absolute right-1 top-1 z-10 max-w-[80%] truncate rounded border border-orange-300 bg-gradient-to-r from-amber-300 via-orange-400 to-orange-500 px-1.5 py-0.5 text-[7px] font-mono font-black uppercase tracking-wider text-orange-950 shadow-[0_0_12px_rgba(249,115,22,0.75)] ring-1 ring-amber-200/80 sm:text-[9px]">
                        {t('NOVO', 'NEW')}
                      </span>
                    )}
                    {itemRarity === 'lendario' && <div aria-hidden="true" className="shop-light-rays" />}
                    <div className="flex h-full items-center justify-center p-1.5 sm:p-3">
                      {item.category === 'skin' && (
                        <div className="relative flex h-full w-full items-center justify-center">
                          {item.skinImageUrl ? (
                            <img
                              src={item.skinImageUrl || null}
                              alt={displayItemName(item)}
                              className="h-full w-full rounded-lg object-cover"
                            />
                          ) : (
                            <Shirt className="h-8 w-8 text-blue-500 sm:h-10 sm:w-10" />
                          )}
                          {item.characterName && (
                            <span className="absolute bottom-0.5 left-0.5 max-w-full truncate rounded border border-blue-200 bg-white/95 px-1 py-0.5 font-mono text-[7px] font-bold text-blue-700 sm:bottom-1 sm:left-1 sm:px-1.5 sm:text-[9px]">
                              {displayText(item.characterName, item.characterNameEn)}
                            </span>
                          )}
                        </div>
                      )}

                      {item.category === 'skill_skin' && (
                        <div className="shop-skill-skin-art flex h-full w-full flex-col items-center justify-center gap-2 rounded-lg p-2 text-center">
                          {item.icon ? (
                            <img
                              src={item.icon}
                              alt=""
                              className={`h-10 w-10 object-contain sm:h-14 sm:w-14 ${hasBlueSkillGlow ? 'shop-skill-icon-blue-glow' : ''}`}
                            />
                          ) : (
                            <Sparkles className={`h-9 w-9 sm:h-12 sm:w-12 ${hasBlueSkillGlow ? 'shop-skill-icon-blue-glow text-sky-300' : 'text-blue-600'}`} />
                          )}
                          <span className="line-clamp-2 text-[8px] font-black uppercase text-blue-800 sm:text-[10px]">
                            {displayText(item.skillName || 'Habilidade', item.skillNameEn)}
                          </span>
                          <span className="max-w-full truncate text-[7px] font-mono font-bold text-blue-600 sm:text-[9px]">
                            {displayText(
                              getCharacters().find(character => character.id === item.skillCharacterId)?.name || item.skillCharacterId || 'Personagem',
                              getCharacters().find(character => character.id === item.skillCharacterId)?.nameEn,
                            )}
                          </span>
                        </div>
                      )}

                      {item.category === 'frame' && (
                        <div className={`relative h-12 w-12 rounded-full p-1 sm:h-16 sm:w-16 ${item.frameStyle || 'border-2 border-blue-500'}`}>
                          {item.frameImageUrl ? (
                            <img
                              src={item.frameImageUrl}
                              alt={displayItemName(item)}
                              className="w-full h-full rounded-full object-cover"
                            />
                          ) : (
                            <img
                              src={user.photoUrl || null}
                              alt={user.name}
                              className="h-full w-full rounded-full object-cover"
                              referrerPolicy="no-referrer"
                            />
                          )}
                        </div>
                      )}

                      {item.category === 'title' && (
                        <div className="shop-title-art space-y-1 text-center">
                          {item.icon && (
                            <img src={item.icon} alt="" className="mx-auto h-10 w-10 object-contain sm:h-12 sm:w-12" />
                          )}
                          <p className={`title-theme-preview shop-title-ribbon line-clamp-2 px-1 py-0.5 text-[8px] font-mono font-black uppercase tracking-wider sm:px-2 sm:py-1 sm:text-xs ${getTitleThemeClass(item.titleTheme)}`}>
                            {displayItemName(item)}
                          </p>
                        </div>
                      )}

                      {item.category === 'bundle' && (
                        <div className="shop-bundle-art space-y-1 text-center">
                          {item.icon ? (
                            <img src={item.icon} alt="" className="mx-auto h-10 w-10 object-contain sm:h-12 sm:w-12" />
                          ) : (
                            <CircleDollarSign className="mx-auto h-8 w-8 text-blue-500 sm:h-10 sm:w-10" />
                          )}
                          <p className="text-[8px] font-mono font-bold text-blue-700 sm:text-xs">
                            +{item.bundleGrant?.amount} {t('moedas', 'coins')}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-1 min-w-0">
                    {!hasTitleArtwork && (
                      <h3 className="shop-product-name truncate text-[9px] font-extrabold tracking-tight sm:text-sm" title={displayItemName(item)}>
                        {displayItemName(item)}
                      </h3>
                    )}
                    <p className="shop-product-description mt-1 line-clamp-2 min-h-8 text-[8px] leading-tight sm:text-[10px]" title={displayText(item.description, item.descriptionEn)}>
                      {displayText(item.description, item.descriptionEn)}
                    </p>
                  </div>

                  <div className="shop-product-footer mt-1.5 flex items-center justify-between gap-1 border-t pt-1.5 sm:mt-2 sm:pt-2">
                    <span className={`shop-product-price flex min-w-0 items-center gap-1 whitespace-nowrap font-mono text-xs font-extrabold sm:gap-1.5 sm:text-sm ${hasEnoughCurrency ? '' : 'is-unaffordable'}`}>
                      <img
                        src={item.currency === 'ryos' ? '/static/img/icon/gold.webp' : '/static/img/icon/ryo.webp'}
                        alt=""
                        className="h-[18px] w-[18px] shrink-0 object-contain sm:h-5 sm:w-5"
                      />
                      <span className="truncate">{item.price.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')}</span>
                    </span>
                    {isEquipped ? (
                      <span className="shop-equipped-badge" title={t('Equipado', 'Equipped')} aria-label={t('Equipado', 'Equipped')}>
                        <Check className="h-3 w-3" />
                        {t('EQUIPADO', 'EQUIPPED')}
                      </span>
                    ) : isUnlockedSkillSkin ? (
                      <span className="rounded-md border border-blue-200 bg-blue-50 px-1.5 py-1 text-[8px] font-black uppercase text-blue-700 sm:text-[9px]">
                        {t('Desbloqueada', 'Unlocked')}
                      </span>
                    ) : isOwned ? (
                      <button
                        onClick={() => handleBuyOrEquip(item)}
                        aria-label={t(`Equipar ${item.name}`, `Equip ${displayItemName(item)}`)}
                        title={t('Equipar', 'Equip')}
                        className="shop-equip-button rounded-lg border p-1 transition"
                      >
                        {t('EQUIPAR', 'EQUIP')}
                      </button>
                    ) : (
                      <button
                        onClick={() => {
                          if (!hasEnoughCurrency) {
                            return;
                          }
                          setPendingPurchase(item);
                        }}
                        disabled={!hasEnoughCurrency}
                        data-sound="cash"
                        aria-label={t(`Comprar ${item.name}`, `Buy ${displayItemName(item)}`)}
                        title={t('Comprar', 'Buy')}
                        className={`shop-buy-button rounded-lg border p-1 text-white shadow-md transition active:scale-95 ${hasEnoughCurrency ? '' : 'shop-buy-locked'}`}
                      >
                        <ShoppingCart className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        )}
      </motion.div>

      <AnimatePresence>
        {rouletteInfoOpen && (
          <motion.div
            initial={false}
            animate={{ opacity: 1 }}
            exit={{ opacity: 1 }}
            className="fixed inset-0 z-[55] flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-md sm:p-6"
            onClick={() => setRouletteInfoOpen(false)}
          >
          <motion.section
            initial={false}
            role="dialog"
              aria-modal="true"
              aria-labelledby="roulette-odds-title"
              onClick={event => event.stopPropagation()}
              className="flex max-h-[90dvh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-blue-200 bg-white text-slate-800 shadow-2xl"
            >
              <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-gradient-to-r from-blue-50 to-orange-50 p-4 sm:p-5">
                <div>
                  <h2 id="roulette-odds-title" className="flex items-center gap-2 text-lg font-black uppercase tracking-wide text-blue-950 sm:text-xl">
                    <Dices className="h-5 w-5 text-orange-600" />
                    {t('Chances da Roleta', 'Roulette Odds')}
                  </h2>
                  <p className="mt-1 text-xs text-slate-600">{t(
                    'As chances das raridades sem figuras no catálogo são redistribuídas entre as demais.',
                    'Odds for rarities with no cards in the catalog are redistributed among the remaining rarities.',
                  )}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setRouletteInfoOpen(false)}
                  className="rounded-lg p-2 text-slate-500 transition hover:bg-white hover:text-slate-900"
                  aria-label={t('Fechar chances', 'Close odds')}
                >
                  <X className="h-5 w-5" />
                </button>
              </header>
              {rouletteError && (
                <p role="alert" className="mx-3 mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 sm:mx-4">
                  {rouletteError}
                </p>
              )}

              <div className="grid flex-1 grid-cols-2 gap-2 overflow-y-auto p-3 sm:grid-cols-3 lg:grid-cols-5 sm:gap-3 sm:p-4">
                {CARD_ROULETTE_RARITY_ORDER.map(rarity => {
                  const rarityCards = cards.filter(card => card.rarity === rarity);
                  const meta = CARD_RARITY_META[rarity];
                  const chance = rouletteChances[rarity];
                  const chanceBadgeColors: Record<NinjaCard['rarity'], string> = {
                    comum: 'border-slate-500 bg-slate-600 text-white',
                    raro: 'border-sky-500 bg-sky-600 text-white',
                    epico: 'border-fuchsia-500 bg-fuchsia-600 text-white',
                    lendario: 'border-amber-500 bg-amber-400 text-amber-950',
                    secreto: 'border-red-500 bg-red-600 text-white',
                  };
                  return (
                    <section key={rarity} className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
                      <header className="sticky top-0 z-10 flex items-center justify-between gap-1 border-b border-slate-200 bg-white px-2 py-2">
                        <span className={`truncate text-[10px] font-black uppercase tracking-wide sm:text-xs ${meta.text}`}>
                          {displayRarity(rarity)}
                        </span>
                        <span className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-mono font-black ${chanceBadgeColors[rarity]}`}>
                          {chance.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR', { maximumFractionDigits: 1 })}%
                        </span>
                      </header>
                      <div className="grid grid-cols-3 content-start gap-1.5 overflow-y-auto p-2">
                        {rarityCards.length > 0 ? rarityCards.map(card => (
                          <div key={card.id} className={`relative aspect-[3/4] overflow-hidden rounded-md border ${meta.border} bg-slate-900`} title={`${displayCardCharacterName(card)}${card.variant ? ` — ${displayText(card.variant)}` : ''}`}>
                            <img src={cardImage(card)} alt={displayCardCharacterName(card)} loading="lazy" className="h-full w-full object-cover" />
                            <span className="absolute inset-x-0 bottom-0 truncate bg-slate-950/80 px-1 py-0.5 text-center text-[7px] font-bold text-white">
                              {displayCardCharacterName(card)}
                            </span>
                          </div>
                        )) : (
                          <p className="col-span-3 py-4 text-center text-[10px] font-semibold text-slate-400">{t('Nenhuma figurinha', 'No cards available')}</p>
                        )}
                      </div>
                    </section>
                  );
                })}
              </div>

              <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 p-3 sm:p-4">
                <span className="text-xs font-semibold text-slate-600">{t(
                  `${cards.length} figurinhas disponíveis no catálogo`,
                  `${cards.length} cards available in the catalog`,
                )}</span>
                <button
                  type="button"
                  onClick={() => {
                    if (ryos < rouletteCost) {
                      playGlobalSound('denied');
                      setPurchaseToast(t('Moedas insuficientes!', 'Not enough coins!'));
                      setTimeout(() => setPurchaseToast(null), 3000);
                      return;
                    }
                    setRouletteError('');
                    playGlobalSound('cash');
                    setPendingPurchase({
                      id: ROULETTE_ITEM_ID,
                      name: 'Giro da roleta',
                      nameEn: 'Roulette Spin',
                      category: 'bundle',
                      description: 'Gire a roleta e ganhe uma figurinha aleatória.',
                      descriptionEn: 'Spin the roulette to win a random card.',
                      currency: 'ryos',
                      price: rouletteCost,
                    });
                  }}
                  data-sound="cash"
                  className={`inline-flex items-center gap-2 rounded-xl border px-5 py-3 text-xs font-black uppercase tracking-wide text-white shadow-lg ring-1 ring-white/40 transition duration-200 hover:-translate-y-0.5 active:scale-95 ${
                    ryos >= rouletteCost
                      ? 'border-sky-300 bg-gradient-to-r from-sky-500 via-blue-600 to-indigo-600 shadow-[0_8px_24px_rgba(37,99,235,0.4)] hover:from-sky-400 hover:via-blue-500 hover:to-indigo-500 hover:shadow-[0_10px_30px_rgba(37,99,235,0.55)]'
                      : 'cursor-not-allowed border-red-700 bg-red-600'
                  }`}
                >
                  <img src="/static/img/icon/gold.webp" alt="" className="h-5 w-5 object-contain" />
                  {rouletteCostLabel}
                </button>
              </footer>
            </motion.section>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {roulettePhase === 'spinning' && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-5 bg-blue-950/95 p-4 text-white backdrop-blur-md"
          >
            <div className="text-center">
              <h2 className="mt-2 text-xl font-black sm:text-2xl">{t('Sua figurinha está chegando...', 'Your card is on its way...')}</h2>
            </div>
            <div ref={rouletteTrackRef} className="relative w-full max-w-4xl overflow-hidden rounded-2xl border-2 border-sky-300/70 bg-slate-950/80 py-4 shadow-[0_0_40px_rgba(56,189,248,0.3)]">
              <div className="pointer-events-none absolute bottom-0 left-1/2 top-0 z-20 w-1 -translate-x-1/2 bg-orange-300 shadow-[0_0_18px_rgba(253,186,116,0.9)]" />
              {rouletteSequence.length > 0 ? (
                <motion.div
                  initial={{ x: 0 }}
                  animate={{ x: rouletteOffset ?? 0 }}
                  transition={rouletteOffset === null
                    ? { duration: 0 }
                    : { duration: rouletteSpinDuration, ease: [0.12, 0.76, 0.12, 1] }}
                  onAnimationComplete={() => {
                    if (rouletteOffset !== null && roulettePhase === 'spinning') {
                      revealRoulettePrize();
                    }
                  }}
                  className="flex w-max gap-3 px-3"
                >
                  {rouletteSequence.map((card, index) => (
                    <div key={`${card.id}-${index}`} className={`relative h-32 w-24 shrink-0 overflow-hidden rounded-lg border-2 ${CARD_RARITY_META[card.rarity].border}`}>
                      <img src={cardImage(card)} alt={displayCardCharacterName(card)} className="h-full w-full object-cover" />
                      <span className={`absolute inset-x-0 bottom-0 truncate bg-slate-950/85 px-1 py-1 text-center text-[8px] font-black ${CARD_RARITY_META[card.rarity].text}`}>
                        {displayCardCharacterName(card)}
                      </span>
                    </div>
                  ))}
                </motion.div>
              ) : (
                <div className="flex h-40 items-center justify-center gap-3 text-sm font-bold text-sky-100">
                  <LoaderCircle className="h-6 w-6 animate-spin" />
                  {t('Preparando o sorteio...', 'Preparing the draw...')}
                </div>
              )}
            </div>
            {rouletteError && <p role="alert" className="max-w-lg rounded-xl border border-red-300/40 bg-red-950/70 px-4 py-3 text-center text-sm font-bold text-red-100">{rouletteError}</p>}
            {rouletteSequence.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (roulettePhase !== 'spinning' || !rouletteWinner) return;
                  revealRoulettePrize();
                }}
                className="rounded-full px-3 py-1.5 text-xs font-semibold text-sky-100/80 underline decoration-sky-300/50 underline-offset-4 transition hover:text-white"
              >
                {t('Pular animação e ir direto para o prêmio', 'Skip animation and go straight to the prize')}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {roulettePhase === 'result' && rouletteWinner && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-[80] flex flex-col items-center justify-center overflow-hidden bg-blue-950/75 px-4 pb-24 pt-6 backdrop-blur-xl"
          >
            {(() => {
              const particleColors: Record<NinjaCard['rarity'], string> = {
                comum: 'bg-slate-300 shadow-[0_0_10px_rgba(203,213,225,0.8)]',
                raro: 'bg-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.9)]',
                epico: 'bg-purple-400 shadow-[0_0_14px_rgba(192,132,252,0.95)]',
                lendario: 'bg-amber-300 shadow-[0_0_16px_rgba(252,211,77,1)]',
                secreto: 'bg-red-400 shadow-[0_0_20px_rgba(248,113,113,1)]',
              };
              return (
                <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-0 overflow-hidden">
                  {Array.from({ length: 32 }, (_, index) => (
                    <motion.span
                      key={`${rouletteWinner.id}-${index}`}
                      className={`absolute bottom-[-12px] rounded-full ${particleColors[rouletteWinner.rarity]}`}
                      style={{
                        left: `${(index * 37 + 11) % 100}%`,
                        width: index % 5 === 0 ? 7 : index % 3 === 0 ? 5 : 3,
                        height: index % 5 === 0 ? 7 : index % 3 === 0 ? 5 : 3,
                      }}
                      initial={{ y: 0, opacity: 0, scale: 0.5 }}
                      animate={{ y: `-${55 + (index % 5) * 12}vh`, opacity: [0, 0.9, 0.75, 0], scale: [0.5, 1.15, 0.85] }}
                      transition={{
                        duration: 3 + (index % 5) * 0.55,
                        delay: (index % 10) * 0.3,
                        repeat: Infinity,
                        ease: 'easeOut',
                      }}
                    />
                  ))}
                </div>
              );
            })()}
            <motion.section
              initial={{ scale: 0.8, y: 24 }}
              animate={{ scale: 1, y: 0 }}
              className="relative z-10 flex h-[min(76dvh,680px)] w-[min(360px,calc(100vw-2rem))] flex-col items-center"
              role="dialog"
              aria-modal="true"
              aria-labelledby="roulette-result-title"
            >
              <p className={`mb-3 text-center font-black uppercase tracking-[.12em] drop-shadow-[0_0_18px_currentColor] ${
                rouletteWinner.rarity === 'lendario'
                  ? 'text-2xl text-amber-300 sm:text-4xl'
                  : rouletteWinner.rarity === 'secreto'
                    ? 'text-2xl text-red-400 sm:text-4xl'
                    : `rounded-full border px-4 py-1.5 text-[10px] tracking-[.2em] shadow-lg ${
                      rouletteIsDuplicate
                        ? 'border-sky-200 bg-white/95 text-blue-800'
                        : 'border-sky-200 bg-sky-500 text-white'
                    }`
              }`}>
                {rouletteWinner.rarity === 'lendario'
                  ? t('LENDÁRIO!!!', 'LEGENDARY!!!')
                  : rouletteWinner.rarity === 'secreto'
                    ? t('MÍTICO!!!', 'MYTHIC!!!')
                    : rouletteIsDuplicate ? t('FIGURINHA OBTIDA', 'CARD OBTAINED') : t('NOVA FIGURINHA', 'NEW CARD')}
              </p>
              <div
                id="roulette-result-title"
                className={`relative min-h-0 w-full flex-1 overflow-hidden rounded-xl border-2 bg-slate-950 shadow-[0_0_70px_rgba(36, 91, 56,0.3)] ${CARD_RARITY_META[rouletteWinner.rarity].border}`}
              >
                <img src={cardImage(rouletteWinner)} alt={displayCardCharacterName(rouletteWinner)} className="h-full w-full object-contain" />
                {rouletteWinner.rarity === 'secreto' && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                    {Array.from({ length: 10 }, (_, index) => (
                      <motion.span
                        key={index}
                        className="absolute bottom-0 rounded-full bg-red-400 shadow-[0_0_8px_rgba(248,113,113,0.9)]"
                        style={{ left: `${8 + ((index * 37) % 84)}%`, width: index % 3 === 0 ? 4 : 3, height: index % 3 === 0 ? 4 : 3 }}
                        initial={{ y: 0, opacity: 0, scale: 0.6 }}
                        animate={{ y: -260, opacity: [0, 0.9, 0.75, 0], scale: [0.6, 1.1, 0.8] }}
                        transition={{ duration: 2.8 + (index % 4) * 0.35, delay: index * 0.32, ease: 'easeOut', repeat: Infinity }}
                      />
                    ))}
                  </div>
                )}
                {(rouletteWinner.rarity === 'lendario' || rouletteWinner.rarity === 'secreto') && (
                  <motion.div
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-y-1/4 left-0 z-30 w-3/4"
                    initial={{ x: '-140%', rotate: -18 }}
                    animate={{ x: '200%', rotate: -18 }}
                    transition={{ duration: 2.4, ease: 'easeInOut', repeat: Infinity }}
                    style={{
                      background: 'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.06) 25%, rgba(255,255,255,0.26) 42%, rgba(255,255,255,0.68) 50%, rgba(255,255,255,0.26) 58%, rgba(255,255,255,0.06) 75%, transparent 100%)',
                      filter: 'blur(3px) drop-shadow(0 0 12px rgba(255,255,255,0.65))',
                      mixBlendMode: 'screen',
                    }}
                  />
                )}
                <div className="absolute inset-x-0 bottom-0 z-20 h-20 bg-gradient-to-t from-slate-950/90 via-slate-950/45 to-transparent" />
                <span className={`absolute left-2 top-2 z-50 rounded-md border px-2.5 py-1 text-[11px] font-mono font-black uppercase tracking-wider shadow-lg ${CARD_RARITY_META[rouletteWinner.rarity].chip}`}>
                  ◆ {displayRarity(rouletteWinner.rarity)}
                </span>
                <div className="absolute bottom-2 left-2 right-2 z-50 text-center">
                  <p className={`text-sm font-mono font-black uppercase tracking-wider ${CARD_RARITY_META[rouletteWinner.rarity].text}`}>
                    #{String(Math.max(1, cards.findIndex(card => card.id === rouletteWinner.id) + 1)).padStart(3, '0')}
                  </p>
                </div>
              </div>
            </motion.section>
            <button
              type="button"
              onClick={() => {
                playClickSound();
                setRoulettePhase(null);
                setRouletteWinner(null);
                setRouletteSequence([]);
                setRouletteOffset(null);
              }}
              className="fixed bottom-[max(3.5rem,env(safe-area-inset-bottom))] left-1/2 z-[81] flex w-[min(280px,calc(100vw-2rem))] -translate-x-1/2 items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-blue-700 via-sky-600 to-blue-700 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-xl shadow-blue-500/25 transition hover:brightness-110 active:scale-95"
            >
              <img src="/static/img/icon/confirm-cloud.svg" alt="" className="h-6 w-6 object-contain" />
              <span>{t('RESGATAR', 'CLAIM')}</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {pendingPurchase && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
          role="presentation"
          onClick={() => setPendingPurchase(null)}
        >
          <div
            className="relative aspect-[865/1060] w-[min(92vw,465px,67vh)]"
            role="dialog"
            aria-modal="true"
            aria-labelledby="shop-purchase-title"
            onClick={event => event.stopPropagation()}
          >
            <img
              src="/static/img/ui/shop_confirm.webp"
              alt=""
              className="absolute inset-0 h-full w-full object-contain"
            />
            <div className="absolute inset-x-[12%] bottom-[9%] top-[42%] flex flex-col items-center justify-center gap-3 text-center sm:gap-4">
              <p className="text-base font-bold leading-snug text-amber-950 sm:text-lg">
                {t('Você tem certeza que', 'Are you sure you')}
                <br />
                {t('deseja gastar', 'want to spend')}{' '}
                <span className="inline-flex items-center gap-1 whitespace-nowrap font-black text-orange-700">
                  <img
                    src={pendingPurchase.currency === 'ryos' ? '/static/img/icon/gold.webp' : '/static/img/icon/ryo.webp'}
                    alt=""
                    className="h-5 w-5 object-contain"
                  />
                  {pendingPurchase.price.toLocaleString(language === 'en' ? 'en-US' : 'pt-BR')}
                </span>
                {' '}{t('em', 'on')}
              </p>
              <h3 id="shop-purchase-title" className="max-w-full break-words text-2xl font-black leading-tight text-orange-700 sm:text-3xl">
                {displayItemName(pendingPurchase)}?
              </h3>
              <div className="mt-1 flex w-full justify-center gap-3">
                <button
                  type="button"
                  onClick={() => {
                    playClickSound();
                    setPendingPurchase(null);
                  }}
                  className="rounded-lg border border-orange-600 bg-white px-4 py-2 text-xs font-black uppercase tracking-wide text-orange-700 transition hover:bg-orange-50 sm:text-sm"
                >
                  {t('Cancelar', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    confirmPendingPurchase();
                  }}
                  data-sound="cash"
                  className="inline-flex items-center justify-center gap-2 rounded-lg border border-emerald-200 bg-gradient-to-b from-lime-400 via-emerald-500 to-green-600 px-4 py-2 text-xs font-black uppercase tracking-wide text-white shadow-lg shadow-emerald-500/40 transition hover:brightness-110 active:scale-95 sm:text-sm"
                >
                  <img src="/static/img/icon/confirm-cloud.svg" alt="" className="h-4 w-4 object-contain" />
                  {t('Confirmar', 'Confirm')}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
