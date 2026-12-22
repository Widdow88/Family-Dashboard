import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { basename, dirname, extname, join, relative, sep } from 'node:path';
import { ModuleError, type DashboardModule, type ModuleContext } from '../../core/module.ts';
import { notFound } from '../../core/http.ts';
import { todayIn } from '../../core/dates.ts';

/**
 * Familienfotos aus einem Ordner (auf Unraid z. B. ein Share, nur lesend eingebunden).
 * Der Browser bekommt nie Pfade, nur Kennungen; ausgeliefert wird nur, was beim Einlesen gefunden wurde.
 */

export interface Photo {
  id: string;
  /** Ordnername als Bildunterschrift, z. B. „Urlaub Gardasee 2025“ */
  album: string;
  /** Aufnahmetag (EXIF), sonst Dateidatum (YYYY-MM-DD) */
  date: string;
}

export interface Slide extends Photo {
  /** Vor wie vielen Jahren (0 = Zufallsbild, weil es heute keinen Jahrestag gibt) */
  yearsAgo: number;
}

export interface PhotosData {
  count: number;
  /** „An diesem Tag“ (Fotos vom heutigen Kalendertag aus den Vorjahren) oder Zufallsauswahl */
  mode: 'this-day' | 'random';
  slides: Slide[];
}

const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};
/** iPhone-Fotos (HEIC) können Browser meist nicht zeigen: dann die JPEG-Vorschau, die die Synology anlegt */
const HEIC = new Set(['.heic', '.heif']);
const SYNO_THUMBS = ['SYNOPHOTO_THUMB_XL.jpg', 'SYNOPHOTO_THUMB_L.jpg'];

async function synologyPreview(dir: string, name: string): Promise<string | null> {
  for (const thumb of SYNO_THUMBS) {
    const p = join(dir, '@eaDir', name, thumb);
    const info = await stat(p).catch(() => null);
    if (info?.isFile() && info.size > 0) return p;
  }
  return null;
}

const MAX_FILES = 50_000;
const MAX_DEPTH = 8;
const SLIDES = 120;

/**
 * Aufnahmetag aus den EXIF-Daten (JPEG): Datumsangaben stehen dort als „JJJJ:MM:TT hh:mm:ss“.
 * Kein vollständiger EXIF-Leser – es genügt der erste plausible Zeitstempel im Kopf der Datei.
 */
export function exifDate(head: Buffer): string | null {
  const text = head.toString('latin1');
  if (!text.includes('Exif')) return null;
  const re = /((?:19|20)\d\d):(0[1-9]|1[0-2]):(0[1-9]|[12]\d|3[01]) [0-2]\d:[0-5]\d:[0-5]\d/g;
  for (const m of text.matchAll(re)) return `${m[1]}-${m[2]}-${m[3]}`;
  return null;
}

/** Aufnahmetage merken (Pfad + Größe + Änderungszeit), damit nicht jede Datei bei jedem Einlesen gelesen wird. */
const dateCache = new Map<string, string>();

async function photoDate(path: string, size: number, mtime: Date, type: string, timeZone: string): Promise<string> {
  const key = `${path}|${size}|${mtime.getTime()}`;
  const cached = dateCache.get(key);
  if (cached) return cached;
  let date = todayIn(timeZone, mtime);
  if (type === 'image/jpeg' || type === 'image/heic') {
    const file = await open(path, 'r').catch(() => null);
    if (file) {
      try {
        const buf = Buffer.alloc(Math.min(size, 128 * 1024));
        await file.read(buf, 0, buf.length, 0);
        date = exifDate(buf) ?? date;
      } finally {
        await file.close();
      }
    }
  }
  dateCache.set(key, date);
  return date;
}

interface Indexed extends Photo {
  path: string;
  type: string;
}

/** Alle Bilder unter `root`; versteckte Ordner/Dateien (z. B. .thumbnails, @eaDir) werden übersprungen. */
export async function scanPhotos(root: string, timeZone = 'Europe/Berlin'): Promise<Indexed[]> {
  const found: Indexed[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || found.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('@')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full, depth + 1);
      else if (entry.isFile()) {
        const ext = extname(entry.name).toLowerCase();
        const heic = HEIC.has(ext);
        const type = heic ? 'image/heic' : TYPES[ext];
        if (!type) continue;
        // HEIC nur mit JPEG-Vorschau der Synology (Synology Photos legt sie beim Einlesen an)
        const preview = heic ? await synologyPreview(dir, entry.name) : null;
        if (heic && !preview) continue;
        const rel = relative(root, full);
        const info = await stat(full).catch(() => null);
        if (!info || info.size === 0) continue;
        const folder = dirname(rel);
        found.push({
          id: createHash('sha1').update(rel).digest('hex').slice(0, 20),
          album: folder === '.' ? '' : basename(folder.split(sep).join('/')),
          // Aufnahmetag aus dem Original (HEIC enthält ebenfalls EXIF), ausgeliefert wird ggf. die Vorschau
          date: await photoDate(full, info.size, info.mtime, type, timeZone),
          path: preview ?? full,
          type: preview ? 'image/jpeg' : type,
        });
        if (found.length >= MAX_FILES) return;
      }
    }
  };
  await walk(root, 0);
  return found;
}

/** Zufällige Auswahl (Fisher-Yates auf einer Kopie). */
export function pickSlides<T>(all: T[], count: number, random: () => number = Math.random): T[] {
  const copy = all.slice();
  const n = Math.min(count, copy.length);
  for (let i = 0; i < n; i++) {
    const j = i + Math.floor(random() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy.slice(0, n);
}

/** Ist das Jahr ein Schaltjahr? */
function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/**
 * „An diesem Tag“: Fotos, die am heutigen Kalendertag in früheren Jahren aufgenommen wurden.
 * Gibt es keine, eine zufällige Auswahl aus dem ganzen Ordner (Entscheidung der Familie).
 * Fotos vom 29. Februar erscheinen in Nicht-Schaltjahren am 28. Februar.
 */
export function onThisDay<T extends Photo>(all: T[], today: string, random: () => number = Math.random): { mode: PhotosData['mode']; slides: (T & { yearsAgo: number })[] } {
  const year = Number(today.slice(0, 4));
  const md = today.slice(5);
  const matches = (p: T) => {
    const pmd = p.date.slice(5);
    return pmd === md || (md === '02-28' && pmd === '02-29' && !isLeap(year));
  };
  const exact = all.filter((p) => Number(p.date.slice(0, 4)) < year && matches(p));
  if (exact.length) {
    return { mode: 'this-day', slides: pickSlides(exact, SLIDES, random).map((p) => ({ ...p, yearsAgo: year - Number(p.date.slice(0, 4)) })) };
  }
  return { mode: 'random', slides: pickSlides(all, SLIDES, random).map((p) => ({ ...p, yearsAgo: 0 })) };
}

let index = new Map<string, Indexed>();

async function load(ctx: ModuleContext): Promise<PhotosData> {
  const dir = ctx.config.photos.dir;
  const exists = await stat(dir).then((s) => s.isDirectory()).catch(() => false);
  if (!exists) throw new ModuleError('Fotoordner nicht gefunden – in der Unraid-Vorlage den Pfad „Fotos“ einstellen.');
  const all = await scanPhotos(dir, ctx.config.timeZone);
  index = new Map(all.map((p) => [p.id, p]));
  const { mode, slides } = onThisDay(all, todayIn(ctx.config.timeZone, ctx.now()));
  return {
    count: all.length,
    mode,
    slides: slides.map(({ id, album, date, yearsAgo }) => ({ id, album, date, yearsAgo })),
  };
}

export const photosModule: DashboardModule<PhotosData> = {
  id: 'photos',
  title: 'Fotos',
  // Neu einlesen und auswählen alle 30 Minuten (nach Mitternacht kommen die Fotos des neuen Tages)
  intervalMs: 30 * 60_000,
  staleAfterMs: Number.POSITIVE_INFINITY,
  isConfigured: (ctx) => (existsSync(ctx.config.photos.dir) ? true : 'Noch kein Fotoordner: in der Unraid-Vorlage bei „Fotos“ einen Ordner einbinden.'),
  load,
  routes: (app) => {
    app.get('/api/photos/:id', async (req, reply) => {
      const photo = index.get(String((req.params as { id: string }).id));
      if (!photo) throw notFound('Foto');
      const info = await stat(photo.path).catch(() => null);
      if (!info) throw notFound('Foto');
      reply.header('Content-Type', photo.type);
      reply.header('Content-Length', info.size);
      // Fotos ändern sich praktisch nie – lange im Browser behalten
      reply.header('Cache-Control', 'private, max-age=604800, immutable');
      return reply.send(createReadStream(photo.path));
    });
  },
};
