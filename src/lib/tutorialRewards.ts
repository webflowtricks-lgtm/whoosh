import type { NinjaCard } from '../types';

export function selectTutorialRewardCardIds(
  cards: readonly Pick<NinjaCard, 'id' | 'rarity'>[],
  randomValues: readonly [number, number],
): [string, string] {
  if (randomValues.some(value => !Number.isFinite(value) || value < 0 || value >= 1)) {
    throw new RangeError('Valores aleatórios inválidos para a recompensa do tutorial.');
  }

  const mythicCards = cards.filter(card => card.rarity === 'secreto' && typeof card.id === 'string' && card.id.length > 0);
  const legendaryCards = cards.filter(card => card.rarity === 'lendario' && typeof card.id === 'string' && card.id.length > 0);
  if (mythicCards.length === 0 || legendaryCards.length === 0) {
    throw new Error('O catálogo precisa conter cards Míticos e Lendários para a recompensa do tutorial.');
  }

  const mythicId = mythicCards[Math.floor(randomValues[0] * mythicCards.length)].id;
  const availableLegendaryCards = legendaryCards.filter(card => card.id !== mythicId);
  if (availableLegendaryCards.length === 0) {
    throw new Error('O catálogo precisa conter dois cards distintos para a recompensa do tutorial.');
  }

  const legendaryId = availableLegendaryCards[
    Math.floor(randomValues[1] * availableLegendaryCards.length)
  ].id;
  return [mythicId, legendaryId];
}
