import type { DashboardModule } from '../core/module.ts';
import { birthdaysModule } from './birthdays/index.ts';
import { countdownsModule } from './countdowns/index.ts';
import { quoteModule } from './quote/index.ts';
import { weatherModule } from './weather/index.ts';
import { todosModule } from './todos/index.ts';
import { notesModule } from './notes/index.ts';
import { energyModule } from './energy/index.ts';
import { schoolModule } from './school/index.ts';

/** Alle verfügbaren Module. Reihenfolge = Standard-Reihenfolge der Kacheln. */
export const allModules: DashboardModule<any>[] = [
  weatherModule,
  energyModule,
  todosModule,
  schoolModule,
  notesModule,
  countdownsModule,
  birthdaysModule,
  quoteModule,
];
