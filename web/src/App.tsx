import { useEffect, useState } from 'preact/hooks';
import { useNow, useStore } from './lib/store.tsx';
import { Header } from './components/Header.tsx';
import { LoginSheet } from './components/LoginSheet.tsx';
import { SetupSheet } from './components/SetupSheet.tsx';
import { WeatherTile } from './tiles/WeatherTile.tsx';
import { CountdownsTile } from './tiles/CountdownsTile.tsx';
import { BirthdaysTile } from './tiles/BirthdaysTile.tsx';
import { QuoteTile } from './tiles/QuoteTile.tsx';
import { PhotosTile } from './tiles/PhotosTile.tsx';
import { NightView } from './components/NightView.tsx';
import { DeviceSheet } from './components/DeviceSheet.tsx';
import { isNightTime, useNightSettings, WAKE_MS } from './lib/night.ts';
import { CalendarTile } from './tiles/CalendarTile.tsx';
import { ShoppingTile } from './tiles/ShoppingTile.tsx';
import { WasteTile } from './tiles/WasteTile.tsx';
import { SchoolTile } from './tiles/SchoolTile.tsx';
import { TodosTile } from './tiles/TodosTile.tsx';
import { NotesTile } from './tiles/NotesTile.tsx';
import { EnergyTile } from './tiles/EnergyTile.tsx';
import { DoorbellTile } from './tiles/DoorbellTile.tsx';
import { AppliancesTile } from './tiles/AppliancesTile.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { FamilyPage } from './pages/FamilyPage.tsx';
import { HomePage } from './pages/HomePage.tsx';
import { RemotePage, codeFromHash } from './pages/RemotePage.tsx';

/** Modul-ID → Kachel. Neue Module hier eintragen. */
const TILES: Record<string, () => preact.JSX.Element | null> = {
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
  photos: PhotosTile,
  doorbell: DoorbellTile,
  appliances: AppliancesTile,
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
  const [deviceOpen, setDeviceOpen] = useState(false);
  const night = useNightSettings();
  const now = useNow(15_000);
  const [wakeUntil, setWakeUntil] = useState(0);
  const [preview, setPreview] = useState(false);
  const openSettings = () => setDeviceOpen(true);

  if (!ready) return <div class="splash">🏡</div>;

  // Von unterwegs ohne freigeschaltetes Gerät: nur die Freischalt-Seite
  if (auth.remote && !auth.user) return <RemotePage />;
  // Schon freigeschaltet und noch einmal einen Freischalt-Link geöffnet: einfach zum Dashboard
  if (codeFromHash()) {
    history.replaceState(null, '', '/');
  }

  // Nachtansicht nur auf der Übersicht und nicht, während jemand gerade etwas eingibt
  const showNight = preview || (route === '/' && !deviceOpen && !loginRequested && isNightTime(night, now) && now.getTime() > wakeUntil);
  if (showNight) {
    return (
      <NightView
        onWake={() => {
          setPreview(false);
          setWakeUntil(Date.now() + WAKE_MS);
        }}
      />
    );
  }

  let content;
  if (route === '/verlauf') {
    content = (
      <>
        <Header title="Verlauf" back onSettings={openSettings} />
        <HistoryPage />
      </>
    );
  } else if (route === '/zuhause') {
    content = (
      <>
        <Header title="Zuhause" back onSettings={openSettings} />
        <HomePage />
      </>
    );
  } else if (route === '/familie') {
    content = (
      <>
        <Header title={auth.user?.role === 'admin' ? 'Familie' : 'Mein Profil'} back onSettings={openSettings} />
        <FamilyPage />
      </>
    );
  } else {
    content = (
      <>
        <Header onSettings={openSettings} />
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
      {deviceOpen && <DeviceSheet onClose={() => setDeviceOpen(false)} onPreview={() => setPreview(true)} />}
    </>
  );
}
