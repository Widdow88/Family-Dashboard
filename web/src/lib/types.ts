// Spiegelbild der API-Antworten des Servers (server/modules/*).

export type Role = 'admin' | 'member';

export interface User {
  id: number;
  name: string;
  color: string;
  avatar: string | null;
  role: Role;
  /** Darf die Seite „Zuhause“ sehen und bedienen (Eltern immer) */
  home: boolean;
}

export interface PersonRef {
  id: number;
  name: string;
  color: string;
}

export interface RecordMeta {
  createdAt: string;
  createdBy: PersonRef | null;
  updatedAt: string;
  updatedBy: PersonRef | null;
}

export type ModuleStatus = 'ok' | 'stale' | 'error' | 'loading' | 'unconfigured';

export interface ModuleState<T = unknown> {
  id: string;
  title: string;
  status: ModuleStatus;
  data: T | null;
  updatedAt: string | null;
  message: string | null;
}

export type WeatherIcon = 'clear' | 'partly' | 'cloudy' | 'fog' | 'drizzle' | 'rain' | 'showers' | 'snow' | 'thunder';

export interface WeatherData {
  location: string;
  current: {
    time: string;
    temperature: number;
    apparentTemperature: number;
    humidity: number;
    windSpeed: number;
    text: string;
    icon: WeatherIcon;
    isDay: boolean;
  };
  hourly: { time: string; temperature: number; precipitationProbability: number; icon: WeatherIcon; isDay: boolean }[];
  daily: { date: string; min: number; max: number; precipitationProbability: number; text: string; icon: WeatherIcon }[];
}

export interface Countdown {
  id: number;
  title: string;
  date: string;
  emoji: string | null;
  daysLeft: number;
  meta: RecordMeta;
}

export interface CountdownsData {
  today: string;
  upcoming: Countdown[];
  past: Countdown[];
}

export interface Birthday {
  id: number;
  name: string;
  month: number;
  day: number;
  year: number | null;
  note: string | null;
  nextDate: string;
  daysUntil: number;
  turns: number | null;
  meta: RecordMeta;
}

export interface BirthdaysData {
  today: string;
  birthdays: Birthday[];
}

export interface QuoteData {
  date: string;
  quote: { type: 'witz' | 'spruch' | 'motto'; text: string };
}

export interface AuditEntry {
  id: number;
  at: string;
  userId: number | null;
  userName: string | null;
  module: string;
  action: 'create' | 'update' | 'delete' | 'login' | 'logout';
  summary: string;
}

export interface Todo {
  id: number;
  title: string;
  note: string | null;
  assignee: PersonRef | null;
  dueDate: string | null;
  /** Uhrzeit „HH:MM“, null = ganztägig */
  dueTime: string | null;
  /** Erinnerungen in Minuten vorher (ganztägig: vor 9 Uhr am Fälligkeitstag; 0 = am Tag) */
  reminders: number[];
  dueInDays: number | null;
  doneAt: string | null;
  doneBy: PersonRef | null;
  meta: RecordMeta;
}

export interface TodosData {
  today: string;
  open: Todo[];
  done: Todo[];
}

export type NoteColor = 'yellow' | 'green' | 'blue' | 'pink' | 'purple';

export interface Note {
  id: number;
  text: string;
  color: NoteColor;
  expiresOn: string | null;
  meta: RecordMeta;
}

export interface NotesData {
  today: string;
  notes: Note[];
}

export interface EnergyData {
  now: { pv: number; load: number; grid: number; battery: number; soc: number | null; hasBattery: boolean };
  today: { pvKwh: number; loadKwh: number; exportKwh: number; importKwh: number; autarky: number | null };
  hint: { icon: string; text: string } | null;
}

export interface SchoolData {
  children: {
    name: string;
    homework: { date: string; days: number; subject: string; text: string }[];
    exams: { date: string; daysUntil: number; subject: string; type: string }[] | null;
  }[];
}

export interface CalendarData {
  days: {
    date: string;
    days: number;
    events: {
      id: string;
      title: string;
      allDay: boolean;
      start: string | null;
      end: string | null;
      untilDate: string | null;
      location: string;
      color: string | null;
      calendar: string;
    }[];
  }[];
  calendars: string[];
}

export interface ShoppingItem {
  uuid: string;
  name: string;
  spec: string;
  addedBy: PersonRef | null;
  addedAt: string | null;
}

export interface ShoppingData {
  listName: string;
  items: ShoppingItem[];
  recently: { name: string; spec: string }[];
}

export type BinType = 'rest' | 'bio' | 'paper' | 'yellow' | 'glass' | 'green' | 'hazard' | 'bulky' | 'other';

export interface WasteData {
  next: { date: string; days: number; type: BinType; label: string }[];
  reminder: { text: string; pickups: { date: string; days: number; type: BinType; label: string }[] } | null;
}

export interface PhotosData {
  count: number;
  /** this-day = „An diesem Tag“, random = heute kein Jahrestag → Zufallsauswahl */
  mode: 'this-day' | 'random';
  /** date = Aufnahmetag (YYYY-MM-DD), yearsAgo 0 bei Zufallsbildern */
  slides: { id: string; album: string; date: string; yearsAgo: number }[];
}

export interface DoorbellData {
  /** Neueste zuerst; at = Zeitpunkt (ISO), photo = Bild unter /api/doorbell/<id>.jpg */
  rings: { id: number; at: string; photo: boolean }[];
}

/** Seite „Zuhause“ (Shellys im Heimnetz) */
export interface HomeDevice {
  id: number;
  name: string;
  kind: 'switch' | 'cover' | 'garage';
  /** Shelly oder Tuya (nur Schalter/Steckdosen) */
  driver: 'shelly' | 'tuya';
  tuyaId: string | null;
  host: string;
  channel: number;
  sensorHost: string | null;
  sensorInput: number | null;
  sensorInvert: boolean;
  /** Leinwand: Lieblingsposition in % (100 = ganz oben), „Runter“ fährt nur bis dorthin */
  coverPosition: number | null;
  /** Schalter: Bereich (eigene Karte), null = „Schalter“ */
  area: string | null;
  /** Schalter: Symbol, leuchtet wenn an */
  icon: 'lamp' | 'plug';
  /** Garagentor: um diese Uhrzeit prüfen und schließen („HH:MM“), sonst null */
  autoClose: string | null;
  online: boolean;
  error: string | null;
  on: boolean | null;
  power: number | null;
  cover: { state: 'open' | 'closed' | 'opening' | 'closing' | 'stopped'; position: number | null } | null;
  garage: 'open' | 'closed' | null;
}

export interface HomeData {
  devices: HomeDevice[];
}

/** Tuya-Gerät aus dem Konto (ohne Schlüssel) */
export interface TuyaCloudDevice {
  id: string;
  name: string;
  product: string | null;
  category: string | null;
  online: boolean | null;
  /** schon im Dashboard eingerichtet */
  used: boolean;
}

/** Antwort von /api/home/tuya/probe */
export interface TuyaProbe {
  version: string;
  switches: { id: number; on: boolean }[];
  power: number | null;
}

/** Antwort von /api/home/probe: was der Shelly kann */
export interface ShellyProbe {
  gen: number;
  model: string;
  name: string | null;
  status: {
    switches: { id: number; on: boolean; power: number | null }[];
    covers: { id: number; state: string; position: number | null }[];
    inputs: { id: number; on: boolean }[];
  };
}

/** Hausgerät über Home Connect (nur lesen) */
export interface Appliance {
  id: string;
  name: string;
  kind: 'washer' | 'dryer' | 'washerdryer' | 'dishwasher' | 'oven' | 'hob' | 'other';
  brand: string;
  state: 'off' | 'ready' | 'delayed' | 'run' | 'pause' | 'finished' | 'error' | 'action';
  program: string | null;
  /** Voraussichtlich fertig (ISO) */
  finishAt: string | null;
  progress: number | null;
  /** Backofen: eingestellte und aktuelle Temperatur (°C) */
  temperature: number | null;
  cavity: number | null;
  finishedAt: string | null;
  /** Läuft seit (ISO) */
  startedAt: string | null;
  /** Kurzzeitwecker läuft ab um (ISO) */
  alarmAt: string | null;
  door: 'open' | 'closed' | null;
}

export interface AppliancesData {
  linked: boolean;
  appliances: Appliance[];
}

export type ApplianceLink =
  | { state: 'linked' }
  | { state: 'none'; error: string | null }
  | { state: 'failed'; error: string }
  | { state: 'pending'; userCode: string; url: string; expiresAt: string };
