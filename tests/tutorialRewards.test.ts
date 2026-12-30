import assert from 'node:assert/strict';
import test from 'node:test';
import type { NinjaCard } from '../src/types';
import { selectTutorialRewardCardIds } from '../src/lib/tutorialRewards';

const cards: NinjaCard[] = [
  {
    id: 'mythic-one',
    characterId: 'naruto',
    characterName: 'Naruto',
    slug: 'naruto',
    rarity: 'secreto',
    title: 'Modo Sábio',
    description: '',
    points: 50,
  },
  {
    id: 'mythic-two',
    characterId: 'sasuke',
    characterName: 'Sasuke',
    slug: 'sasuke',
    rarity: 'secreto',
    title: 'Marca Amaldiçoada',
    description: '',
    points: 50,
  },
  {
    id: 'legendary-one',
    characterId: 'itachi',
    characterName: 'Itachi',
    slug: 'itachi',
    rarity: 'lendario',
    title: 'Gênio da Akatsuki',
    description: '',
    points: 20,
  },
  {
    id: 'legendary-two',
    characterId: 'kakashi',
    characterName: 'Kakashi',
    slug: 'kakashi',
    rarity: 'lendario',
    title: 'Ninja Copiador',
    description: '',
    points: 20,
  },
];

test('selects one random Mythic and one random Legendary card', () => {
  assert.deepEqual(selectTutorialRewardCardIds(cards, [0.75, 0.25]), [
    'mythic-two',
    'legendary-one',
  ]);
});

test('rejects invalid random values and catalogs missing either reward rarity', () => {
  assert.throws(() => selectTutorialRewardCardIds(cards, [1, 0]), RangeError);
  assert.throws(
    () => selectTutorialRewardCardIds(cards.filter(card => card.rarity !== 'lendario'), [0, 0]),
    /Míticos e Lendários/,
  );
});
