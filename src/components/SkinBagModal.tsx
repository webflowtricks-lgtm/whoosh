import React, { useEffect, useState } from 'react';
import { Backpack } from 'lucide-react';
import type { Character, UserProfile } from '../types';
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

export default function SkinBagModal({ user, characters, onClose, playClickSound }: SkinBagModalProps) {
  const { t } = useLanguage();
  const fragments = user.skinFragments || {};
  const [selectedSkinId, setSelectedSkinId] = useState<string | null>(null);
  const skins = getSkinFragmentCatalog(characters)
    .map(skin => ({
      ...skin,
      count: getSkinFragmentCount(fragments, skin.id),
    }))
    .sort((left, right) =>
      SKIN_RARITY_ORDER.indexOf(right.rarity) - SKIN_RARITY_ORDER.indexOf(left.rarity) ||
      right.count - left.count ||
      left.characterName.localeCompare(right.characterName) ||
      left.name.localeCompare(right.name),
    );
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

          <main className="skin-bag-grid-wrapper">
            <div className="skin-bag-grid" aria-label={t('Skins e progresso de fragmentos', 'Skins and fragment progress')}>
              {skins.map(skin => {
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
              {skins.length === 0 && (
                <p className="skin-bag-empty">
                  {t('Ainda não há skins disponíveis para coletar.', 'There are no skins available to collect yet.')}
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
