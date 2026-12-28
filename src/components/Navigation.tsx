import {
  Clock,
  MessageSquare,
  Users,
  Grid,
  Sun,
  Moon,
  PhoneIncoming,
  Wifi,
  Radio,
  Search,
  SquarePen,
  Plus,
  Download,
  Link2,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { AppTab, RouteMode } from '../types';

interface NavigationProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
  missedCount: number;
  unreadMessagesCount: number;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  globalRouteMode: RouteMode;
  onToggleGlobalRouteMode: () => void;
  onTriggerIncomingCall: () => void;
  onFloatingAction?: () => void;
  paired?: boolean;
  deviceName?: string;
  onOpenPairing?: () => void;
  /** Transport chip (Web / WiFi / Bluetooth) rendered in the sidebar. */
  transportSlot?: ReactNode;
}

export function DesktopSidebar({
  activeTab,
  onSelectTab,
  missedCount,
  unreadMessagesCount,
  darkMode,
  onToggleDarkMode,
  globalRouteMode,
  onToggleGlobalRouteMode,
  onTriggerIncomingCall,
  paired,
  deviceName,
  onOpenPairing,
  transportSlot,
}: NavigationProps) {
  const navItems: Array<{
    id: AppTab;
    label: string;
    icon: typeof Clock;
    badge?: number;
  }> = [
    { id: 'recents', label: 'Recents', icon: Clock, badge: missedCount },
    { id: 'messages', label: 'Messages', icon: MessageSquare, badge: unreadMessagesCount },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'keypad', label: 'Keypad', icon: Grid },
  ];

  return (
    <aside
      aria-label="Primary navigation"
      className="hidden md:flex flex-col w-[248px] shrink-0 h-full p-3 pr-1.5 select-none z-20"
    >
      <div className="liquid-glass rounded-[30px] h-full flex flex-col overflow-hidden">
        {/* Top Brand + Circular Glass Appearance Orb */}
        <div className="px-4 pt-5 pb-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] flex items-center justify-center text-white shadow-md shadow-[#007AFF]/25">
              <Radio className="w-4 h-4" aria-hidden="true" />
            </div>
            <span className="font-display text-lg font-bold tracking-tight text-[#1C1C1E] dark:text-[#F2F2F7] whitespace-nowrap">
              Relay
            </span>
          </div>
          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={darkMode ? 'Switch to light appearance' : 'Switch to dark appearance'}
            className="liquid-glass-orb w-10 h-10 rounded-full flex items-center justify-center text-[#3A3A3C] dark:text-[#E5E5EA] hover:scale-105 active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
          >
            {darkMode ? <Sun className="w-[17px] h-[17px]" /> : <Moon className="w-[17px] h-[17px]" />}
          </button>
        </div>

        {/* Liquid Glass Capsule Nav Items */}
        <nav className="px-2.5 py-2 space-y-1.5 flex-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                aria-current={active ? 'page' : undefined}
                className={`w-full min-h-[46px] px-3.5 py-2 rounded-full flex items-center justify-between text-[15px] transition-all whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                  active
                    ? 'liquid-glass-lens text-[#007AFF] dark:text-[#0A84FF] font-semibold'
                    : 'text-[#3A3A3C] dark:text-[#D1D1D6] hover:bg-black/[0.04] dark:hover:bg-white/[0.07] font-medium'
                }`}
              >
                <span className="flex items-center gap-3">
                  <span
                    className={`w-7 h-7 rounded-full flex items-center justify-center transition-colors ${
                      active
                        ? 'bg-[#007AFF]/12 dark:bg-[#0A84FF]/22 text-[#007AFF] dark:text-[#0A84FF]'
                        : 'text-[#636366] dark:text-[#AEAEB2]'
                    }`}
                  >
                    <Icon
                      className={`w-[17px] h-[17px] ${active ? 'stroke-[2.25]' : 'stroke-[1.85]'}`}
                      aria-hidden="true"
                    />
                  </span>
                  <span>{item.label}</span>
                </span>
                {item.badge !== undefined && item.badge > 0 && (
                  <span
                    aria-label={`${item.badge} unread`}
                    className={`min-w-[22px] h-[22px] px-1.5 rounded-full text-xs font-semibold tabular-nums flex items-center justify-center ${
                      item.id === 'recents'
                        ? 'bg-[#FF3B30] text-white'
                        : 'bg-[#007AFF] dark:bg-[#0A84FF] text-white'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Floating Glass Controls */}
        <div className="p-3 space-y-2.5 border-t border-black/[0.05] dark:border-white/[0.08]">
          {transportSlot && <div className="flex justify-center">{transportSlot}</div>}
          <button
            type="button"
            onClick={onToggleGlobalRouteMode}
            className="liquid-glass-orb w-full min-h-[48px] px-3.5 py-2 rounded-full flex items-center justify-between text-left hover:scale-[1.01] active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
          >
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center gap-1.5 whitespace-nowrap">
                <span
                  aria-hidden="true"
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    globalRouteMode === 'server-routed' ? 'bg-[#34C759]' : 'bg-[#FF9500]'
                  }`}
                />
                <span>
                  {globalRouteMode === 'server-routed' ? 'Server Bridge' : 'Carrier Line'}
                </span>
              </div>
              <div className="text-[11.5px] text-[#636366] dark:text-[#AEAEB2] truncate">
                {globalRouteMode === 'server-routed'
                  ? 'HD Calls & SMS active'
                  : 'Standard cellular fallback'}
              </div>
            </div>
            <Wifi className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF] shrink-0 ml-2" aria-hidden="true" />
          </button>

          <button
            type="button"
            onClick={onTriggerIncomingCall}
            className="liquid-glass-orb w-full min-h-[44px] px-3.5 py-2 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
          >
            <PhoneIncoming className="w-4 h-4 text-[#34C759]" aria-hidden="true" />
            <span>Test Incoming Call</span>
          </button>

          {onOpenPairing && (
            <button
              type="button"
              onClick={onOpenPairing}
              className="liquid-glass-orb w-full min-h-[44px] px-3.5 py-2 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
            >
              <Link2 className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" aria-hidden="true" />
              <span className="truncate">
                {paired ? `Paired · ${deviceName || 'Phone'}` : 'Phone pairing'}
              </span>
            </button>
          )}

          <a
            href="api/apk"
            download="petros-call.apk"
            className="liquid-glass-orb w-full min-h-[44px] px-3.5 py-2 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center justify-center gap-2 hover:scale-[1.01] active:scale-[0.98] whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
          >
            <Download className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" aria-hidden="true" />
            <span>Download Android App</span>
          </a>
        </div>
      </div>
    </aside>
  );
}

export function MobileBottomTabBar({
  activeTab,
  onSelectTab,
  missedCount,
  unreadMessagesCount,
  onFloatingAction,
}: Pick<
  NavigationProps,
  'activeTab' | 'onSelectTab' | 'missedCount' | 'unreadMessagesCount' | 'onFloatingAction'
>) {
  const tabs: Array<{
    id: AppTab;
    label: string;
    icon: typeof Clock;
    badge?: number;
  }> = [
    { id: 'recents', label: 'Recents', icon: Clock, badge: missedCount },
    { id: 'messages', label: 'Messages', icon: MessageSquare, badge: unreadMessagesCount },
    { id: 'contacts', label: 'Contacts', icon: Users },
    { id: 'keypad', label: 'Keypad', icon: Grid },
  ];

  const actionMeta =
    activeTab === 'messages'
      ? { label: 'New message', Icon: SquarePen }
      : activeTab === 'contacts'
        ? { label: 'Add new contact', Icon: Plus }
        : { label: 'Search', Icon: Search };

  const ActionIcon = actionMeta.Icon;

  return (
    <div className="md:hidden fixed bottom-3 left-3 right-3 z-30 flex items-center gap-2.5 pointer-events-none">
      {/* Main Floating iOS 27 Liquid Glass Capsule Tab Bar */}
      <nav
        aria-label="Mobile sections"
        className="pointer-events-auto flex-1 h-[60px] rounded-full liquid-glass p-1.5 grid grid-cols-4 items-center gap-1"
      >
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              aria-current={active ? 'page' : undefined}
              className={`relative h-full min-h-[44px] rounded-full flex flex-col items-center justify-center gap-0.5 transition-all active:scale-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                active
                  ? 'liquid-glass-lens text-[#007AFF] dark:text-[#0A84FF]'
                  : 'text-[#3A3A3C] dark:text-[#AEAEB2]'
              }`}
            >
              <div className="relative">
                <Icon
                  className={`w-[20px] h-[20px] ${active ? 'stroke-[2.25]' : 'stroke-[1.8]'}`}
                  aria-hidden="true"
                />
                {tab.badge !== undefined && tab.badge > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#FF3B30] text-white text-[10px] font-bold tabular-nums flex items-center justify-center shadow-sm">
                    {tab.badge}
                  </span>
                )}
              </div>
              <span className="text-[10.5px] font-semibold tracking-tight leading-none">
                {tab.label}
              </span>
            </button>
          );
        })}
      </nav>

      {/* Detached iOS 27 Circular Liquid Glass Action Orb */}
      <button
        type="button"
        onClick={onFloatingAction}
        aria-label={actionMeta.label}
        className="pointer-events-auto w-[60px] h-[60px] rounded-full liquid-glass-orb flex items-center justify-center text-[#1C1C1E] dark:text-[#F2F2F7] active:scale-92 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
      >
        <ActionIcon className="w-[22px] h-[22px] stroke-[2]" />
      </button>
    </div>
  );
}
