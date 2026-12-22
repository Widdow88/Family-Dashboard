import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { exifDate, onThisDay, photosModule, pickSlides, scanPhotos } from '../server/modules/photos/index.ts';
import { isNightTime } from '../web/src/lib/night.ts';
import { testApp } from './helpers.ts';

const root = mkdtempSync(join(tmpdir(), 'fotos-'));
mkdirSync(join(root, 'Urlaub Gardasee 2025'));
mkdirSync(join(root, '.thumbnails'));
mkdirSync(join(root, '@eaDir'));
writeFileSync(join(root, 'Urlaub Gardasee 2025', 'IMG_0001.JPG'), 'jpeg-daten');
writeFileSync(join(root, 'Urlaub Gardasee 2025', 'clip.mov'), 'video');
writeFileSync(join(root, 'familie.png'), 'png-daten');
writeFileSync(join(root, 'leer.jpg'), '');
writeFileSync(join(root, '.thumbnails', 'x.jpg'), 'thumb');
writeFileSync(join(root, '@eaDir', 'y.jpg'), 'synology');
// iPhone-Foto (HEIC) mit JPEG-Vorschau der Synology; eins ohne Vorschau wird übersprungen
mkdirSync(join(root, 'iPhone'));
writeFileSync(join(root, 'iPhone', 'IMG_1234.HEIC'), 'heic-daten Exif 2024:12:22 10:00:00');
writeFileSync(join(root, 'iPhone', 'IMG_9999.HEIC'), 'heic-ohne-vorschau');
mkdirSync(join(root, 'iPhone', '@eaDir', 'IMG_1234.HEIC'), { recursive: true });
writeFileSync(join(root, 'iPhone', '@eaDir', 'IMG_1234.HEIC', 'SYNOPHOTO_THUMB_XL.jpg'), 'vorschau-jpeg');

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('Fotos', () => {
  it('findet Bilder, überspringt Videos, leere und versteckte Dateien', async () => {
    const photos = await scanPhotos(root);
    expect(photos.map((p) => p.album).sort()).toEqual(['', 'Urlaub Gardasee 2025', 'iPhone']);
    const heic = photos.find((p) => p.album === 'iPhone')!;
    expect(heic).toMatchObject({ type: 'image/jpeg', date: '2024-12-22' });
    expect(heic.path).toContain('SYNOPHOTO_THUMB_XL.jpg');
    expect(photos.every((p) => /^[0-9a-f]{20}$/.test(p.id))).toBe(true);
  });

  it('mischt ohne Doppelte', () => {
    const picked = pickSlides([1, 2, 3, 4, 5], 3, () => 0.5);
    expect(picked).toHaveLength(3);
    expect(new Set(picked).size).toBe(3);
    expect(pickSlides([1, 2], 10)).toHaveLength(2);
  });

  it('liefert nur eingelesene Fotos aus – ohne Pfade preiszugeben', async () => {
    const t = await testApp({ modules: [photosModule], env: { PHOTOS_DIR: root } });
    const state = (await t.app.inject({ url: '/api/modules/photos' })).json();
    expect(state.data.count).toBe(3);
    expect(JSON.stringify(state)).not.toContain(root);

    const slide = state.data.slides.find((s: { album: string }) => s.album === 'Urlaub Gardasee 2025');
    const img = await t.app.inject({ url: `/api/photos/${slide.id}` });
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.headers['cache-control']).toContain('max-age');
    expect(img.body).toBe('jpeg-daten');

    expect((await t.app.inject({ url: '/api/photos/..%2F..%2Fetc%2Fpasswd' })).statusCode).toBe(404);
    expect((await t.app.inject({ url: '/api/photos/0000000000000000000a' })).statusCode).toBe(404);
    await t.close();
  });

  it('zeigt einen Hinweis, wenn kein Fotoordner eingebunden ist', async () => {
    const t = await testApp({ modules: [photosModule], env: { PHOTOS_DIR: join(root, 'gibtsnicht') } });
    const state = (await t.app.inject({ url: '/api/modules/photos' })).json();
    expect(state.status).toBe('unconfigured');
    await t.close();
  });
});

describe('Nachtmodus', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 20, h, m);
  const s = { enabled: true, from: '22:00', to: '06:30' };

  it('gilt über Mitternacht', () => {
    expect(isNightTime(s, at(21, 59))).toBe(false);
    expect(isNightTime(s, at(22, 0))).toBe(true);
    expect(isNightTime(s, at(3, 0))).toBe(true);
    expect(isNightTime(s, at(6, 29))).toBe(true);
    expect(isNightTime(s, at(6, 30))).toBe(false);
  });

  it('auch tagsüber und nur, wenn eingeschaltet', () => {
    expect(isNightTime({ enabled: true, from: '13:00', to: '15:00' }, at(14))).toBe(true);
    expect(isNightTime({ ...s, enabled: false }, at(23))).toBe(false);
  });
});

describe('Aufnahmedatum', () => {
  it('liest den Aufnahmetag aus EXIF, sonst nichts', () => {
    const head = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), Buffer.from('\0\0Exif\0\0MM\0*Apple\0iPhone 15\0'), Buffer.from('2025:08:14 18:22:05\0')]);
    expect(exifDate(head)).toBe('2025-08-14');
    expect(exifDate(Buffer.from('kein exif 2025:08:14 18:22:05'))).toBeNull();
  });
});

describe('An diesem Tag', () => {
  const p = (id: string, date: string) => ({ id, album: 'A', date });
  const all = [p('a', '2023-12-20'), p('b', '2019-12-20'), p('c', '2026-12-20'), p('d', '2024-12-19'), p('e', '2022-06-01')];

  it('zeigt nur Fotos vom heutigen Kalendertag aus Vorjahren', () => {
    const { mode, slides } = onThisDay(all, '2026-12-20');
    expect(mode).toBe('this-day');
    expect(slides.map((s) => s.id).sort()).toEqual(['a', 'b']);
    expect(slides.find((s) => s.id === 'a')?.yearsAgo).toBe(3);
  });

  it('nimmt Zufallsbilder, wenn es heute keinen Jahrestag gibt', () => {
    const { mode, slides } = onThisDay(all, '2026-03-03');
    expect(mode).toBe('random');
    expect(slides).toHaveLength(all.length);
    expect(slides.every((s) => s.yearsAgo === 0)).toBe(true);
  });

  it('zeigt Fotos vom 29. Februar in Nicht-Schaltjahren am 28.', () => {
    expect(onThisDay([p('x', '2024-02-29')], '2027-02-28').mode).toBe('this-day');
    expect(onThisDay([p('x', '2024-02-29')], '2028-02-28').mode).toBe('random');
  });
});
