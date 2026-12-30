import type { DashboardModule } from '../core/module.ts';
import { birthdaysModule } from './birthdays/index.ts';
import { countdownsModule } from './countdowns/index.ts';
import { quoteModule } from './quote/index.ts';
import { weatherModule } from './weather/index.ts';
import { todosModule } from './todos/index.ts';
import { notesModule } from './notes/index.ts';
import { energyModule } from './energy/index.ts';
import { schoolModule } from './school/index.ts';
import { calendarModule } from './calendar/index.ts';
import { bringModule } from './bring/index.ts';
import { wasteModule } from './waste/index.ts';
import { photosModule } from './photos/index.ts';
import { doorbellModule } from './doorbell/index.ts';
import { homeModule } from './home/index.ts';
import { appliancesModule } from './appliances/index.ts';

/** Alle verfügbaren Module. Reihenfolge = Standard-Reihenfolge der Kacheln. */
export const allModules: DashboardModule<any>[] = [
  weatherModule,
  calendarModule,
  bringModule,
  wasteModule,
  doorbellModule,
  appliancesModule,
  energyModule,
  todosModule,
  schoolModule,
  notesModule,
  photosModule,
  countdownsModule,
  birthdaysModule,
  quoteModule,
  // Eigene Seite „Zuhause“, keine Kachel auf der Übersicht
  homeModule,
];
