import { useEffect, useState } from 'preact/hooks';
import { useStore } from './lib/store.tsx';
import { Header } from './components/Header.tsx';
import { LoginSheet } from './components/LoginSheet.tsx';
import { SetupSheet } from './components/SetupSheet.tsx';
import { WeatherTile } from './tiles/WeatherTile.tsx';
import { CountdownsTile } from './tiles/CountdownsTile.tsx';
import { BirthdaysTile } from './tiles/BirthdaysTile.tsx';
import { QuoteTile } from './tiles/QuoteTile.tsx';
import { CalendarTile } from './tiles/CalendarTile.tsx';
import { ShoppingTile } from './tiles/ShoppingTile.tsx';
import { WasteTile } from './tiles/WasteTile.tsx';
import { SchoolTile } from './tiles/SchoolTile.tsx';
import { TodosTile } from './tiles/TodosTile.tsx';
import { NotesTile } from './tiles/NotesTile.tsx';
import { EnergyTile } from './tiles/EnergyTile.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { FamilyPage } from './pages/FamilyPage.tsx';

/** Modul-ID → Kachel. Neue Module hier eintragen. */
const TILES: Record<string, () => preact.JSX.Element> = {
  weather: WeatherTile,
  calendar: CalendarTile,
  bring: ShoppingTile,
  waste: WasteTile,
  energy: EnergyTile,
  todos: TodosTile,
  school: SchoolTile,
  notes: NotesTile,
  countdowns: CountdownsTile,
  birthdays: BirthdaysTile,
  quote: QuoteTile,
};

function useHashRoute(): string {
  const [route, setRoute] = useState(location.hash.replace(/^#/, '') || '/');
  useEffect(() => {
    const onChange = () => {
      setRoute(location.hash.replace(/^#/, '') || '/');
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}

export function App() {
  const { ready, order, auth, loginRequested } = useStore();
  const route = useHashRoute();

  if (!ready) return <div class="splash">🏡</div>;

  let content;
  if (route === '/verlauf') {
    content = (
      <>
        <Header title="Verlauf" back />
        <HistoryPage />
      </>
    );
  } else if (route === '/familie') {
    content = (
      <>
        <Header title={auth.user?.role === 'admin' ? 'Familie' : 'Mein Profil'} back />
        <FamilyPage />
      </>
    );
  } else {
    content = (
      <>
        <Header />
        <main class="grid">
          {order.map((id) => {
            const TileComponent = TILES[id];
            return TileComponent ? <TileComponent key={id} /> : null;
          })}
        </main>
      </>
    );
  }

  return (
    <>
      {content}
      {auth.needsSetup ? <SetupSheet /> : loginRequested && <LoginSheet />}
    </>
  );
}
