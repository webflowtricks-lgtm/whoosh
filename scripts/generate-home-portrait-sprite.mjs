import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import sharp from 'sharp';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const sourcePath = path.join(root, 'src', 'data', 'custom_characters.json');
const spritePath = path.join(root, 'public', 'static', 'img', 'ui', 'home-character-portraits.webp');
const mapPath = path.join(root, 'src', 'generated', 'homePortraitSprites.ts');
const publicPath = path.join(root, 'public');
const tileWidth = 34;
const tileHeight = 43;
const columns = 16;
const characters = JSON.parse(await readFile(sourcePath, 'utf8')).slice(0, 200);
const entries = characters
  .filter(character =>
    typeof character.id === 'string' &&
    typeof character.portrait === 'string' &&
    (character.portrait.startsWith('/static/img/ninja/') || character.portrait.startsWith('https://')),
  )
  .map(character => [character.id, character.portrait]);

if (entries.length !== characters.length) {
  throw new Error(`Expected a valid local or HTTPS portrait for all first ${characters.length} characters; found ${entries.length}.`);
}

const tiles = new Array(entries.length);
const errors = [];
let nextIndex = 0;

const downloadWorker = async () => {
  while (true) {
    const index = nextIndex++;
    if (index >= entries.length) return;

    const [characterId, source] = entries[index];
    try {
      let image;
      if (source.startsWith('/static/img/ninja/')) {
        const imagePath = path.resolve(publicPath, source.slice(1));
        if (!imagePath.startsWith(`${publicPath}${path.sep}`)) {
          throw new Error('Portrait path escapes the public asset directory.');
        }
        image = await readFile(imagePath);
      } else {
        const url = new URL(source);
        if (url.protocol !== 'https:') {
          throw new Error('Portrait URL must use HTTPS.');
        }
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        image = Buffer.from(await response.arrayBuffer());
      }
      tiles[index] = await sharp(image)
        .resize(tileWidth, tileHeight, { fit: 'cover', position: 'centre' })
        .png()
        .toBuffer();
    } catch (error) {
      errors.push(`${characterId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
};

await Promise.all(
  Array.from({ length: Math.min(8, entries.length) }, () => downloadWorker()),
);

if (errors.length > 0) {
  throw new Error(`Failed to generate portrait tiles:\n${errors.join('\n')}`);
}

const rows = Math.ceil(entries.length / columns);
const coordinates = Object.fromEntries(
  entries.map(([characterId, source], index) => [
    characterId,
    {
      x: (index % columns) * tileWidth,
      y: Math.floor(index / columns) * tileHeight,
      source,
    },
  ]),
);

const sprite = await sharp({
  create: {
    width: columns * tileWidth,
    height: rows * tileHeight,
    channels: 4,
    background: { r: 0, g: 0, b: 0, alpha: 0 },
  },
})
  .composite(
    tiles.map((input, index) => ({
      input,
      left: (index % columns) * tileWidth,
      top: Math.floor(index / columns) * tileHeight,
    })),
  )
  .webp({ quality: 72, effort: 5 })
  .toBuffer();

await mkdir(path.dirname(spritePath), { recursive: true });
await mkdir(path.dirname(mapPath), { recursive: true });
await writeFile(spritePath, sprite);
await writeFile(
  mapPath,
  [
    `export const HOME_PORTRAIT_SPRITE_COLUMNS = ${columns};`,
    `export const HOME_PORTRAIT_SPRITE_ROWS = ${rows};`,
    `export const HOME_PORTRAIT_SPRITES: Record<string, { x: number; y: number; source: string }> = ${JSON.stringify(coordinates, null, 2)};`,
    '',
  ].join('\n'),
);

console.log(`Generated ${entries.length} portraits in a ${sprite.length}-byte sprite.`);
