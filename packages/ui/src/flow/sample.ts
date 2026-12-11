// Invented values for the screens that have no engine behind them yet.
// Nothing here comes from the person's files.
import type { Item } from './files';

const GB = 1024 ** 3;

const sampleItem = (id: number, name: string, size: number, inside: string[] = []): Item => ({
  id,
  name,
  folder: inside.length > 0,
  size,
  contents: inside.length
    ? inside.map((path) => ({ path, size: size / inside.length }))
    : [{ path: name, size }],
});

export const SAMPLE_ITEMS: Item[] = [
  sampleItem(-1, 'Ceremony master.mov', 118.4 * GB),
  sampleItem(-2, 'Reception master.mov', 96 * GB),
  sampleItem(-3, 'Color graded timeline', 61.7 * GB, [
    'Reel 1/shot 001.dpx',
    'Reel 1/shot 002.dpx',
    'Reel 2/shot 001.dpx',
  ]),
  sampleItem(-4, 'Audio stems', 21.3 * GB, ['Vocals.wav', 'Room.wav', 'Music.wav']),
  sampleItem(-5, 'Stills.zip', 1.8 * GB),
  sampleItem(-6, 'Delivery notes.pdf', 2.1 * 1024 ** 2),
];

export const SAMPLE_TOTAL = SAMPLE_ITEMS.reduce((sum, item) => sum + item.size, 0);
export const SAMPLE_DONE = 184.6 * GB;
export const SAMPLE_CODE = '482 913';
// A reserved address that cannot work, so a copied sample link leads nowhere.
export const SAMPLE_LINK = 'https://example.invalid/r#1.sample-room.sample-secret';
