import { Outlet } from 'react-router-dom'
import Sidebar from './Sidebar'
import MobileNav from './MobileNav'
import CommandPalette from './CommandPalette'
import ReminderNotifier from './ReminderNotifier'
import { useApp } from '../context/AppContext'
export default function Layout() {
  const { sidebarOpen } = useApp()
  // Use --app-height (100dvh on modern browsers) so the layout fills the true
  // visible viewport on iOS — not 100vh, which includes the hidden URL bar
  // and pushes content off-screen when Safari/Chrome show it.
  //
  // Mobile (< lg): Sidebar is hidden by its own responsive classes, and the
  // MobileNav bottom bar takes over. Main content gets bottom padding equal
  // to the bar height + the device safe-area so pages aren't hidden under it.
  return (
    <div className="flex overflow-hidden" style={{ background: '#080B0F', height: 'var(--app-height, 100vh)' }}>
      {/* Desktop sidebar only. On phones the sidebar used to default OPEN and
          overlay the screen with every desktop tab, plus its floating ☰
          button sat on top of the search bar. Below lg it's not rendered
          at all — MobileNav (Leads / Reminders / Settings) is the only nav. */}
      <div className="hidden lg:flex h-full flex-shrink-0">
        <Sidebar />
      </div>
      <main
        className="flex-1 overflow-auto transition-all duration-300"
        style={{ paddingBottom: 'calc(56px + env(safe-area-inset-bottom, 0px))' }}>
        <Outlet />
      </main>
      <MobileNav />
      {/* Global command palette — mounted on every authenticated page.
          Triggered via Cmd+K / Ctrl+K from anywhere. Invisible until opened. */}
      <CommandPalette />
      {/* Desktop-only reminder popup — fires when you come back to the
          laptop (tab focus / page load) with anything that's come due,
          including reminders you set from your phone. */}
      <ReminderNotifier />
    </div>
  )
}