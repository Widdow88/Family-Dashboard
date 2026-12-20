import type { DashboardModule } from '../core/module.ts';
import { birthdaysModule } from './birthdays/index.ts';
import { countdownsModule } from './countdowns/index.ts';
import { quoteModule } from './quote/index.ts';
import { weatherModule } from './weather/index.ts';

/** Alle verfügbaren Module. Reihenfolge = Standard-Reihenfolge der Kacheln. */
export const allModules: DashboardModule<any>[] = [weatherModule, countdownsModule, birthdaysModule, quoteModule];
