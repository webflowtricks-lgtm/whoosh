import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Backpack, Shirt } from 'lucide-react';
import type { Character, SkinRarity, UserProfile } from '../types';
import {
  getSkinFragmentCount,
  getSkinFragmentCatalog,
  isSkinUnlocked,
  SKIN_FRAGMENT_UNLOCK_TARGET,
  SKIN_RARITY_META,
  SKIN_RARITY_ORDER,
} from '../lib/skinFragments';
import SkinMedia from './SkinMedia';
import { useLanguage } from '../lib/i18n';
import './SkinBagModal.css';

interface SkinBagModalProps {
  user: UserProfile;
  characters: Character[];
  onClose: () => void;
  playClickSound: () => void;
}

type RarityFilter = SkinRarity | 'all';

export default function SkinBagModal({ user, characters, onClose, playClickSound }: SkinBagModalProps) {
  const { t } = useLanguage();
  const fragments = user.skinFragments || {};
  const [selectedSkinId, setSelectedSkinId] = useState<string | null>(null);
  const [selectedRarity, setSelectedRarity] = useState<RarityFilter>('all');
  const tabsNavRef = useRef<HTMLElement>(null);
  const tabsScrollRef = useRef<HTMLDivElement>(null);
  const selectedRarityTabRef = useRef<HTMLButtonElement>(null);
  const tabsAuraRef = useRef<HTMLDivElement>(null);
  const skins = getSkinFragmentCatalog(characters)
    .map(skin => ({
      ...skin,
      count: getSkinFragmentCount(fragments, skin.id),
    }))
    .sort((left, right) => {
      const completionOrder =
        Number(left.count >= SKIN_FRAGMENT_UNLOCK_TARGET) -
        Number(right.count >= SKIN_FRAGMENT_UNLOCK_TARGET);
      return completionOrder ||
        SKIN_RARITY_ORDER.indexOf(right.rarity) - SKIN_RARITY_ORDER.indexOf(left.rarity) ||
        right.count - left.count ||
        left.characterName.localeCompare(right.characterName) ||
        left.name.localeCompare(right.name);
    });
  const visibleSkins = selectedRarity === 'all'
    ? skins
    : skins.filter(skin => skin.rarity === selectedRarity);
  const rarityTabs: { id: RarityFilter; label: string; count: number }[] = [
    { id: 'all', label: t('TODAS', 'ALL'), count: skins.length },
    ...SKIN_RARITY_ORDER.map(rarity => ({
      id: rarity,
      label: t(SKIN_RARITY_META[rarity].labelPt, SKIN_RARITY_META[rarity].labelEn),
      count: skins.filter(skin => skin.rarity === rarity).length,
    })),
  ];
  useLayoutEffect(() => {
    const nav = tabsNavRef.current;
    const scroll = tabsScrollRef.current;
    const selectedTab = selectedRarityTabRef.current;
    const aura = tabsAuraRef.current;
    if (!nav || !scroll || !selectedTab || !aura) return undefined;

    const updateAuraPosition = () => {
      const navBounds = nav.getBoundingClientRect();
      const tabBounds = selectedTab.getBoundingClientRect();
      aura.style.left = `${tabBounds.left - navBounds.left}px`;
      aura.style.top = `${tabBounds.top - navBounds.top}px`;
      aura.style.width = `${tabBounds.width}px`;
      aura.style.height = `${tabBounds.height}px`;
      aura.style.display = 'block';
    };

    updateAuraPosition();
    scroll.addEventListener('scroll', updateAuraPosition, { passive: true });
    window.addEventListener('resize', updateAuraPosition);
    return () => {
      scroll.removeEventListener('scroll', updateAuraPosition);
      window.removeEventListener('resize', updateAuraPosition);
    };
  }, [selectedRarity]);
  const selectedSkin = selectedSkinId
    ? skins.find(skin => skin.id === selectedSkinId) || null
    : null;
  const selectedSkinUnlocked = selectedSkin ? isSkinUnlocked(user, selectedSkin.id) : false;
  const selectedProgress = selectedSkin
    ? Math.min(100, selectedSkin.count / SKIN_FRAGMENT_UNLOCK_TARGET * 100)
    : 0;

  useEffect(() => {
    if (!selectedSkinId) return undefined;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelectedSkinId(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedSkinId]);

  const closeBag = () => {
    playClickSound();
    onClose();
  };

  return (
    <div
      className="skin-bag-overlay"
      role="presentation"
      onClick={closeBag}
    >
      <div className="skin-bag-embers" aria-hidden="true">
        {Array.from({ length: 20 }, (_, index) => (
          <span
            key={index}
            className="skin-bag-ember"
            style={{
              left: `${(index * 37) % 100}%`,
              width: `${2 + (index % 3)}px`,
              height: `${2 + (index % 3)}px`,
              animationDuration: `${6 + (index % 5) * 1.5}s`,
              animationDelay: `${-(index % 8) * 1.2}s`,
            }}
          />
        ))}
      </div>

      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="skin-bag-title"
        onClick={event => event.stopPropagation()}
        className="skin-bag-shell"
      >
        <div className="skin-bag-modal">
          <header className="skin-bag-header">
            <div className="skin-bag-badge" aria-hidden="true">
              <Backpack />
            </div>
            <div className="skin-bag-header-text">
              <div className="skin-bag-title-line">{t('MOCHILA DE', 'FRAGMENT')}</div>
              <div className="skin-bag-title-row">
                <div className="skin-bag-title-line">{t('FRAGMENTOS', 'BAG')}</div>
                <span className="skin-bag-inventory-pill">{t('INVENTÁRIO', 'INVENTORY')}</span>
              </div>
              <p className="skin-bag-header-subtitle">
                {t('50 fragmentos desbloqueiam cada skin.', 'Collect 50 fragments to unlock each skin.')}
              </p>
            </div>
          </header>

          <nav
            ref={tabsNavRef}
            className="skin-bag-tabs"
            aria-label={t('Filtrar skins por raridade', 'Filter skins by rarity')}
          >
            <div ref={tabsScrollRef} className="skin-bag-tabs-scroll">
              {rarityTabs.map(tab => {
                const isSelected = selectedRarity === tab.id;
                return (
                  <button
                    key={tab.id}
                    ref={isSelected ? selectedRarityTabRef : null}
                    type="button"
                    className={`skin-bag-rarity-tab${isSelected ? ' is-selected' : ''}`}
                    onClick={() => {
                      playClickSound();
                      setSelectedRarity(tab.id);
                    }}
                    aria-pressed={isSelected}
                  >
                    <svg
                      className="skin-bag-tab-frame skin-bag-tab-frame-normal"
                      viewBox="0 0 450 88"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <defs>
                        <linearGradient id={`skin-bag-tab-normal-${tab.id}`} x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="#353f54" />
                          <stop offset="50%" stopColor="#283042" />
                          <stop offset="100%" stopColor="#1f2635" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M 13,1.5 H 437 A 11.5,11.5 0 0 0 448.5,13 V 75 A 11.5,11.5 0 0 0 437,86.5 H 13 A 11.5,11.5 0 0 0 1.5,75 V 13 A 11.5,11.5 0 0 0 13,1.5 Z"
                        fill={`url(#skin-bag-tab-normal-${tab.id})`}
                        stroke="#6e7c96"
                        strokeWidth="2.6"
                      />
                      <path
                        d="M 18,7 H 432 A 14,14 0 0 0 443,18 V 70 A 14,14 0 0 0 432,81 H 18 A 14,14 0 0 0 7,70 V 18 A 14,14 0 0 0 18,7 Z"
                        fill="none"
                        stroke="#4e5a72"
                        strokeWidth="1.3"
                      />
                    </svg>
                    <svg
                      className="skin-bag-tab-frame skin-bag-tab-frame-checked"
                      viewBox="0 0 450 88"
                      preserveAspectRatio="none"
                      aria-hidden="true"
                    >
                      <defs>
                        <linearGradient id={`skin-bag-tab-checked-${tab.id}`} x1="0%" y1="0%" x2="0%" y2="100%">
                          <stop offset="0%" stopColor="#d6621c" />
                          <stop offset="48%" stopColor="#a64212" />
                          <stop offset="100%" stopColor="#6e270b" />
                        </linearGradient>
                        <radialGradient id={`skin-bag-tab-radial-${tab.id}`} cx="46%" cy="50%" r="58%">
                          <stop offset="0%" stopColor="#ff9933" stopOpacity=".45" />
                          <stop offset="65%" stopColor="#b84a10" stopOpacity=".1" />
                          <stop offset="100%" stopColor="#4d1804" stopOpacity=".35" />
                        </radialGradient>
                      </defs>
                      <path
                        d="M 13,1.5 H 437 A 11.5,11.5 0 0 0 448.5,13 V 75 A 11.5,11.5 0 0 0 437,86.5 H 13 A 11.5,11.5 0 0 0 1.5,75 V 13 A 11.5,11.5 0 0 0 13,1.5 Z"
                        fill={`url(#skin-bag-tab-checked-${tab.id})`}
                        stroke="#ffda82"
                        strokeWidth="2.8"
                      />
                      <path
                        d="M 13,1.5 H 437 A 11.5,11.5 0 0 0 448.5,13 V 75 A 11.5,11.5 0 0 0 437,86.5 H 13 A 11.5,11.5 0 0 0 1.5,75 V 13 A 11.5,11.5 0 0 0 13,1.5 Z"
                        fill={`url(#skin-bag-tab-radial-${tab.id})`}
                      />
                      <path
                        d="M 18,7 H 432 A 14,14 0 0 0 443,18 V 70 A 14,14 0 0 0 432,81 H 18 A 14,14 0 0 0 7,70 V 18 A 14,14 0 0 0 18,7 Z"
                        fill="none"
                        stroke="#e89c45"
                        strokeWidth="1.4"
                      />
                    </svg>
                    <Shirt className="skin-bag-tab-active-icon" aria-hidden="true" />
                    <span className="skin-bag-tab-label">{tab.label}</span>
                    <span className="skin-bag-tab-count" aria-hidden="true">{tab.count}</span>
                  </button>
                );
              })}
            </div>
            <div ref={tabsAuraRef} className="skin-bag-tabs-aura" aria-hidden="true">
                <svg className="skin-bag-tab-shadow" viewBox="0 0 450 88" preserveAspectRatio="none">
                  <path
                    d="M 13,1.5 H 437 A 11.5,11.5 0 0 0 448.5,13 V 75 A 11.5,11.5 0 0 0 437,86.5 H 13 A 11.5,11.5 0 0 0 1.5,75 V 13 A 11.5,11.5 0 0 0 13,1.5 Z"
                    fill="#ffda82"
                  />
                </svg>
              <div className="skin-bag-tab-aura is-selected">
                <div className="skin-bag-tab-glow-bg" />
                <svg className="skin-bag-tab-waves" viewBox="0 0 478 116" preserveAspectRatio="none">
                  <defs>
                    <linearGradient id={`skin-bag-tab-flame-${selectedRarity}`} x1="0%" y1="0%" x2="100%" y2="0%">
                      <stop offset="0%" stopColor="#ff4d00" stopOpacity="0" />
                      <stop offset="30%" stopColor="#ff8c1a" />
                      <stop offset="55%" stopColor="#ffda82" />
                      <stop offset="80%" stopColor="#ff5500" />
                      <stop offset="100%" stopColor="#ff4d00" stopOpacity="0" />
                    </linearGradient>
                  </defs>
                  <path
                    className="skin-bag-tab-wave"
                    d="M 30,15 Q 110,2 190,14 T 350,12 Q 410,4 452,16"
                    fill="none"
                    stroke={`url(#skin-bag-tab-flame-${selectedRarity})`}
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                  <path
                    className="skin-bag-tab-wave is-reversed"
                    d="M 448,101 Q 360,113 280,102 T 120,104 Q 60,112 24,100"
                    fill="none"
                    stroke={`url(#skin-bag-tab-flame-${selectedRarity})`}
                    strokeWidth="3"
                    strokeLinecap="round"
                  />
                  <path
                    className="skin-bag-tab-wave is-reversed"
                    d="M 14,88 Q 3,58 14,28"
                    fill="none"
                    stroke="#ff9d2e"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <path
                    className="skin-bag-tab-wave"
                    d="M 464,28 Q 475,58 464,88"
                    fill="none"
                    stroke="#ff9d2e"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                </svg>
                <span className="skin-bag-tab-ember skin-bag-tab-ember--1" />
                <span className="skin-bag-tab-ember skin-bag-tab-ember--2" />
                <span className="skin-bag-tab-ember skin-bag-tab-ember--3" />
                <span className="skin-bag-tab-ember skin-bag-tab-ember--4" />
                <span className="skin-bag-tab-ember skin-bag-tab-ember--5" />
                <span className="skin-bag-tab-ember skin-bag-tab-ember--6" />
              </div>
            </div>
          </nav>

          <main className="skin-bag-grid-wrapper">
            <div className="skin-bag-grid" aria-label={t('Skins e progresso de fragmentos', 'Skins and fragment progress')}>
              {visibleSkins.map(skin => {
                const isUnlocked = isSkinUnlocked(user, skin.id);
                const isComplete = skin.count >= SKIN_FRAGMENT_UNLOCK_TARGET;
                const rarity = SKIN_RARITY_META[skin.rarity];
                const progress = Math.min(100, skin.count / SKIN_FRAGMENT_UNLOCK_TARGET * 100);
                return (
                  <button
                    key={skin.id}
                    type="button"
                    className={`skin-bag-card${selectedSkinId === skin.id ? ' is-selected' : ''}`}
                    onClick={() => {
                      playClickSound();
                      setSelectedSkinId(skin.id);
                    }}
                    aria-haspopup="dialog"
                    aria-label={t(
                      `${skin.name}, ${skin.characterName}, ${rarity.labelPt}, ${skin.count}/${SKIN_FRAGMENT_UNLOCK_TARGET} fragmentos`,
                      `${skin.name}, ${skin.characterName}, ${rarity.labelEn}, ${skin.count}/${SKIN_FRAGMENT_UNLOCK_TARGET} fragments`,
                    )}
                  >
                    <span className="skin-bag-card-corner skin-bag-card-corner--tl" aria-hidden="true" />
                    <span className="skin-bag-card-corner skin-bag-card-corner--tr" aria-hidden="true" />
                    <span className="skin-bag-card-corner skin-bag-card-corner--bl" aria-hidden="true" />
                    <span className="skin-bag-card-corner skin-bag-card-corner--br" aria-hidden="true" />

                    <div className="skin-bag-portrait">
                      <svg className="skin-bag-watermark" viewBox="0 0 40 40" fill="none" stroke="#f2cf94" strokeWidth="2.2" aria-hidden="true">
                        <path d="M22 20c0-6-8-6-8 0 0 7 11 8 14 0 3-9-9-14-16-8-6 5-5 17 6 20l16-6" />
                        <path d="m29 10 6-4" />
                      </svg>
                      <SkinMedia
                        src={skin.image}
                        alt={`${skin.name} - ${skin.characterName}`}
                        className="skin-bag-portrait-image"
                      />
                    </div>

                    <div className="skin-bag-card-body">
                      <span className="skin-bag-card-title" title={skin.name}>{skin.name}</span>
                      <span className="skin-bag-card-subtitle" title={skin.characterName}>{skin.characterName}</span>
                      <span className="skin-bag-rarity-tag">{t(rarity.labelPt, rarity.labelEn)}</span>

                      <div className="skin-bag-progress-info">
                        <span className="skin-bag-progress-count">
                          {skin.count}<span className="skin-bag-progress-total">/{SKIN_FRAGMENT_UNLOCK_TARGET}</span>
                        </span>
                        <span className="skin-bag-progress-label">{t('fragmentos', 'fragments')}</span>
                      </div>
                      <div
                        className="skin-bag-progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={SKIN_FRAGMENT_UNLOCK_TARGET}
                        aria-valuenow={Math.min(SKIN_FRAGMENT_UNLOCK_TARGET, skin.count)}
                        aria-label={`${skin.name}: ${skin.count}/${SKIN_FRAGMENT_UNLOCK_TARGET}`}
                      >
                        <div
                          className={`skin-bag-progress-fill${isComplete ? '' : ' is-incomplete'}`}
                          style={{ width: `${progress}%` }}
                        />
                      </div>
                      <span className="sr-only">
                        {isUnlocked ? t('Skin desbloqueada', 'Skin unlocked') : t('Skin em coleta', 'Skin collecting')}
                      </span>
                    </div>
                  </button>
                );
              })}
              {visibleSkins.length === 0 && (
                <p className="skin-bag-empty">
                  {selectedRarity === 'all'
                    ? t('Ainda não há skins disponíveis para coletar.', 'There are no skins available to collect yet.')
                    : t('Não há skins disponíveis nesta raridade.', 'There are no skins available in this rarity.')}
                </p>
              )}
            </div>
          </main>
        </div>

        <button
          type="button"
          onClick={closeBag}
          className="skin-bag-close-shuriken"
          aria-label={t('Fechar mochila', 'Close bag')}
          title={t('Fechar', 'Close')}
        >
          <svg viewBox="0 0 64 64" aria-hidden="true">
            <defs>
              <linearGradient id="skin-bag-shuriken-metal" x1="0%" y1="0%" x2="100%" y2="100%">
                <stop offset="0%" stopColor="#a8b1c2" />
                <stop offset="50%" stopColor="#3c4454" />
                <stop offset="100%" stopColor="#191e29" />
              </linearGradient>
            </defs>
            <polygon
              points="32,2 39,14 53,11 49,25 62,32 49,39 53,53 39,50 32,62 25,50 11,53 15,39 2,32 15,25 11,11 25,14"
              fill="url(#skin-bag-shuriken-metal)"
              stroke="#0f131a"
              strokeWidth="2"
            />
            <circle cx="32" cy="32" r="20" fill="#2a3242" stroke="#c3cde0" strokeWidth="2" />
            <path d="m24 24 16 16m0-16L24 40" stroke="#f8fafc" strokeWidth="4.5" strokeLinecap="round" />
          </svg>
        </button>
      </section>

      {selectedSkin && (
        <div
          className="skin-bag-unlock-backdrop"
          role="presentation"
          onClick={event => {
            event.stopPropagation();
            setSelectedSkinId(null);
          }}
        >
          <section
            className="skin-bag-unlock-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="skin-bag-selected-title"
            onClick={event => event.stopPropagation()}
          >
            <div className="skin-bag-unlock-preview">
              <SkinMedia
                src={selectedSkin.image}
                alt={`${selectedSkin.name} - ${selectedSkin.characterName}`}
                className="skin-bag-unlock-image"
              />
            </div>
            <h2 id="skin-bag-selected-title" className="skin-bag-unlock-title">
              {selectedSkin.name}
            </h2>
            <p className="skin-bag-unlock-description">
              {selectedSkinUnlocked
                ? t(
                  `A skin ${selectedSkin.name} já está desbloqueada em sua coleção!`,
                  `The ${selectedSkin.name} skin is already unlocked in your collection!`,
                )
                : t(
                  `Faltam ${SKIN_FRAGMENT_UNLOCK_TARGET - selectedSkin.count} fragmentos para desbloquear esta skin.`,
                  `${SKIN_FRAGMENT_UNLOCK_TARGET - selectedSkin.count} more fragments are needed to unlock this skin.`,
                )}
            </p>
            <div className="skin-bag-unlock-progress">
              <div className="skin-bag-progress-info">
                <span className="skin-bag-progress-count">
                  {selectedSkin.count}<span className="skin-bag-progress-total">/{SKIN_FRAGMENT_UNLOCK_TARGET}</span>
                </span>
                <span className="skin-bag-progress-label">{t('fragmentos', 'fragments')}</span>
              </div>
              <div
                className="skin-bag-progress-track"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={SKIN_FRAGMENT_UNLOCK_TARGET}
                aria-valuenow={Math.min(SKIN_FRAGMENT_UNLOCK_TARGET, selectedSkin.count)}
                aria-label={`${selectedSkin.name}: ${selectedSkin.count}/${SKIN_FRAGMENT_UNLOCK_TARGET}`}
              >
                <div
                  className={`skin-bag-progress-fill${selectedSkin.count >= SKIN_FRAGMENT_UNLOCK_TARGET ? '' : ' is-incomplete'}`}
                  style={{ width: `${selectedProgress}%` }}
                />
              </div>
            </div>
            <div className="skin-bag-unlock-actions">
              <button
                type="button"
                className="skin-bag-dialog-button skin-bag-dialog-button--close"
                onClick={() => {
                  playClickSound();
                  setSelectedSkinId(null);
                }}
              >
                {t('Fechar', 'Close')}
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
