import { useState, useRef, useEffect } from 'react';
import {
  Search,
  Plus,
  Phone,
  MessageSquare,
  Video,
  Star,
  ChevronLeft,
  Server,
  Radio,
  X,
} from 'lucide-react';
import type { Contact, RouteMode } from '../types';
import { formatPhoneNumber, groupContactsByLetter } from '../utils/phoneLogic';
import { Avatar } from './Avatar';

interface ContactsViewProps {
  contacts: Contact[];
  selectedContactId: string | null;
  onSelectContact: (id: string) => void;
  onCall: (params: {
    contactId?: string;
    name: string;
    phone: string;
    routeMode: RouteMode;
    callKind?: 'audio' | 'video';
  }) => void;
  onMessage: (contactId?: string, name?: string, phone?: string) => void;
  onUpdateContact: (id: string, patch: Partial<Contact>) => void;
  onAddContact: (contact: Omit<Contact, 'id'>) => string;
  prefillNumber?: string | null;
  onClearPrefill?: () => void;
  addModalToken?: number;
  searchFocusToken?: number;
}

const AVATAR_COLORS = ['#007AFF', '#34C759', '#5856D6', '#FF9500', '#AF52DE', '#00C7BE'];

export function ContactsView({
  contacts,
  selectedContactId,
  onSelectContact,
  onCall,
  onMessage,
  onUpdateContact,
  onAddContact,
  prefillNumber,
  onClearPrefill,
  addModalToken,
  searchFocusToken,
}: ContactsViewProps) {
  const [query, setQuery] = useState('');
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [addModalOpen, setAddModalOpen] = useState(Boolean(prefillNumber));
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState(prefillNumber ?? '');
  const [newCompany, setNewCompany] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [formError, setFormError] = useState('');

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const sectionRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (prefillNumber) {
      setNewPhone(prefillNumber);
      setAddModalOpen(true);
    }
  }, [prefillNumber]);

  useEffect(() => {
    if (addModalToken && addModalToken > 0) {
      setFormError('');
      setAddModalOpen(true);
    }
  }, [addModalToken]);

  useEffect(() => {
    if (searchFocusToken && searchFocusToken > 0) {
      setMobileDetailOpen(false);
      searchInputRef.current?.focus();
    }
  }, [searchFocusToken]);

  const favorites = contacts.filter((c) => c.favorite);
  const grouped = groupContactsByLetter(contacts, query);
  const letters = grouped.map((g) => g.letter);

  const selectedContact =
    contacts.find((c) => c.id === selectedContactId) ?? contacts[0] ?? null;

  const handleOpenContact = (id: string) => {
    onSelectContact(id);
    setMobileDetailOpen(true);
  };

  const scrollToLetter = (letter: string) => {
    const el = sectionRefs.current[letter];
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCreateContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim() || !newPhone.trim()) {
      setFormError('Please enter both a name and a phone number.');
      return;
    }
    const id = onAddContact({
      name: newName.trim(),
      phone: formatPhoneNumber(newPhone.trim()) || newPhone.trim(),
      phoneLabel: 'mobile',
      company: newCompany.trim() || undefined,
      email: newEmail.trim() || undefined,
      avatarColor: AVATAR_COLORS[contacts.length % AVATAR_COLORS.length],
      favorite: false,
      preferredRoute: 'audio',
      routeMode: 'server-routed',
      notes: '',
    });
    setNewName('');
    setNewPhone('');
    setNewCompany('');
    setNewEmail('');
    setFormError('');
    setAddModalOpen(false);
    onClearPrefill?.();
    handleOpenContact(id);
  };

  return (
    <div className="flex h-full w-full overflow-hidden relative lg:p-3 lg:pl-1.5 lg:gap-3">
      {/* Left Directory Pane */}
      <section
        aria-label="Contacts directory"
        className={`relative flex flex-col w-full lg:w-[400px] xl:w-[430px] shrink-0 h-full bg-white/90 dark:bg-[#161618]/90 lg:rounded-[30px] lg:border border-black/[0.06] dark:border-white/[0.1] overflow-hidden ${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        {/* Floating Liquid Glass Header Controls */}
        <div className="absolute top-0 left-0 right-0 z-20 px-4 pt-3 pb-2 flex items-center justify-between pointer-events-none">
          <div className="pointer-events-auto liquid-glass px-5 h-[42px] rounded-full flex items-center">
            <h1 className="font-display text-[15px] font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
              Contacts
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              setFormError('');
              setAddModalOpen(true);
            }}
            aria-label="Add new contact"
            className="pointer-events-auto liquid-glass-orb w-[42px] h-[42px] rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] active:scale-95"
          >
            <Plus className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto ios-scroll pt-[66px] pb-28 md:pb-6 pr-7">
          <div className="px-4 pb-3">
            <div className="relative">
              <Search
                className="w-4 h-4 text-[#8E8E93] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search contacts"
                aria-label="Search contacts"
                className="w-full h-11 pl-10 pr-4 rounded-full bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.04] dark:border-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
              />
            </div>
          </div>

          {/* Favorites Strip */}
          {!query && favorites.length > 0 && (
            <div className="px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.07]">
              <div className="text-[12px] font-semibold text-[#8E8E93] mb-2.5">
                Favorites
              </div>
              <div className="flex items-center gap-3 overflow-x-auto pb-1">
                {favorites.map((fav) => (
                  <button
                    key={fav.id}
                    type="button"
                    onClick={() => handleOpenContact(fav.id)}
                    className="flex flex-col items-center min-w-[68px] p-1.5 rounded-[22px] hover:bg-black/[0.04] dark:hover:bg-white/[0.05] transition-colors shrink-0"
                  >
                    <Avatar
                      name={fav.name}
                      avatarUrl={fav.avatarUrl}
                      color={fav.avatarColor}
                      size="lg"
                    />
                    <span className="text-[12px] font-medium text-[#1C1C1E] dark:text-[#F2F2F7] mt-1.5 truncate max-w-[64px]">
                      {fav.name.split(' ')[0]}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Alphabetical Groups */}
          {grouped.length === 0 ? (
            <div className="py-16 px-6 text-center space-y-2">
              <p className="text-[16px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                No contacts found
              </p>
              <p className="text-[14px] text-[#8E8E93]">
                Try another search or tap + to add someone new.
              </p>
            </div>
          ) : (
            grouped.map((group) => (
              <div
                key={group.letter}
                ref={(el) => {
                  sectionRefs.current[group.letter] = el;
                }}
              >
                <div className="sticky top-0 z-10 px-4 py-1 bg-[#F2F2F7]/85 dark:bg-[#222226]/85 backdrop-blur-md text-[13px] font-bold text-[#636366] dark:text-[#AEAEB2]">
                  {group.letter}
                </div>
                <ul className="divide-y divide-black/[0.05] dark:divide-white/[0.07] px-2">
                  {group.items.map((contact) => {
                    const isSelected = selectedContact?.id === contact.id;
                    return (
                      <li key={contact.id}>
                        <button
                          type="button"
                          onClick={() => handleOpenContact(contact.id)}
                          className={`w-full min-h-[56px] px-2.5 py-2.5 rounded-2xl flex items-center gap-3 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF] ${
                            isSelected
                              ? 'lg:bg-[#007AFF]/[0.09] lg:dark:bg-[#0A84FF]/[0.16]'
                              : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.03]'
                          }`}
                        >
                          <Avatar
                            name={contact.name}
                            avatarUrl={contact.avatarUrl}
                            color={contact.avatarColor}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="text-[15px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                              {contact.name}
                            </div>
                            <div className="text-[13px] text-[#636366] dark:text-[#AEAEB2] truncate">
                              {contact.company ?? contact.phone}
                            </div>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))
          )}
        </div>

        {/* Quick A-Z Glass Index Capsule */}
        {letters.length > 1 && (
          <nav
            aria-label="Alphabetical quick index"
            className="absolute right-1.5 top-24 bottom-24 md:bottom-6 flex flex-col items-center justify-center z-20"
          >
            <div className="liquid-glass py-1.5 px-0.5 rounded-full flex flex-col items-center gap-0.5">
              {letters.map((letter) => (
                <button
                  key={letter}
                  type="button"
                  onClick={() => scrollToLetter(letter)}
                  aria-label={`Jump to ${letter}`}
                  className="w-5 h-5 text-[10.5px] font-bold text-[#007AFF] dark:text-[#0A84FF] hover:scale-110 transition-transform flex items-center justify-center"
                >
                  {letter}
                </button>
              ))}
            </div>
          </nav>
        )}
      </section>

      {/* Right Contact Detail Sheet */}
      <section
        aria-label="Contact details"
        className={`flex-1 h-full overflow-y-auto ios-scroll lg:rounded-[30px] bg-[#F2F2F7]/70 dark:bg-[#0D0D10]/80 lg:border border-black/[0.05] dark:border-white/[0.08] pb-28 md:pb-8 ${
          mobileDetailOpen ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
        }`}
      >
        {selectedContact ? (
          <div className="max-w-xl w-full mx-auto px-5 py-6 space-y-5">
            {mobileDetailOpen && (
              <div className="lg:hidden flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="liquid-glass-orb min-h-[42px] pl-3 pr-4 rounded-full flex items-center gap-1 text-[15px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
                >
                  <ChevronLeft className="w-5 h-5" />
                  <span>Contacts</span>
                </button>
              </div>
            )}

            {/* Liquid Glass Contact Hero Card */}
            <div className="liquid-glass rounded-[32px] p-7 flex flex-col items-center text-center relative">
              <button
                type="button"
                onClick={() =>
                  onUpdateContact(selectedContact.id, {
                    favorite: !selectedContact.favorite,
                  })
                }
                aria-label={
                  selectedContact.favorite ? 'Remove from favorites' : 'Add to favorites'
                }
                className="liquid-glass-orb absolute top-4 right-4 w-11 h-11 rounded-full flex items-center justify-center"
              >
                <Star
                  className={`w-5 h-5 ${
                    selectedContact.favorite
                      ? 'fill-[#FF9500] text-[#FF9500]'
                      : 'text-[#8E8E93]'
                  }`}
                />
              </button>

              <Avatar
                name={selectedContact.name}
                avatarUrl={selectedContact.avatarUrl}
                color={selectedContact.avatarColor}
                size="xl"
                className="ring-4 ring-white/60 dark:ring-white/10 shadow-lg"
              />
              <h2 className="font-display text-2xl font-bold text-[#1C1C1E] dark:text-[#F2F2F7] mt-4">
                {selectedContact.name}
              </h2>
              {(selectedContact.role || selectedContact.company) && (
                <p className="text-[14px] text-[#636366] dark:text-[#AEAEB2] mt-1">
                  {[selectedContact.role, selectedContact.company].filter(Boolean).join(' · ')}
                </p>
              )}

              {/* Circular Liquid Glass Action Orbs */}
              <div className="flex items-center justify-center gap-7 mt-7">
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onMessage(selectedContact.id, selectedContact.name, selectedContact.phone)
                    }
                    aria-label="Message"
                    className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                  >
                    <MessageSquare className="w-6 h-6" />
                  </button>
                  <span className="text-[12px] font-medium text-[#3A3A3C] dark:text-[#AEAEB2]">
                    Message
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onCall({
                        contactId: selectedContact.id,
                        name: selectedContact.name,
                        phone: selectedContact.phone,
                        routeMode: selectedContact.routeMode,
                        callKind: selectedContact.preferredRoute,
                      })
                    }
                    aria-label="Call"
                    className="w-14 h-14 rounded-full bg-[#34C759] dark:bg-[#30D158] text-white shadow-lg shadow-[#34C759]/30 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
                  >
                    <Phone className="w-6 h-6 fill-white" />
                  </button>
                  <span className="text-[12px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                    Call
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onCall({
                        contactId: selectedContact.id,
                        name: selectedContact.name,
                        phone: selectedContact.phone,
                        routeMode: 'server-routed',
                        callKind: 'video',
                      })
                    }
                    aria-label="Video"
                    className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                  >
                    <Video className="w-6 h-6" />
                  </button>
                  <span className="text-[12px] font-medium text-[#3A3A3C] dark:text-[#AEAEB2]">
                    Video
                  </span>
                </div>
              </div>
            </div>

            {/* Route Preferences */}
            <div className="bg-white/85 dark:bg-[#1C1C1E]/85 backdrop-blur-xl rounded-[26px] border border-black/[0.06] dark:border-white/[0.08] p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                    Default Call Mode
                  </div>
                  <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2]">
                    Audio or Video when tapping Call
                  </div>
                </div>
                <div className="liquid-glass p-1 rounded-full flex items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateContact(selectedContact.id, { preferredRoute: 'audio' })
                    }
                    className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold transition-all whitespace-nowrap ${
                      selectedContact.preferredRoute === 'audio'
                        ? 'liquid-glass-lens text-[#1C1C1E] dark:text-white'
                        : 'text-[#636366] dark:text-[#AEAEB2]'
                    }`}
                  >
                    Audio
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateContact(selectedContact.id, { preferredRoute: 'video' })
                    }
                    className={`px-3.5 py-1.5 rounded-full text-[13px] font-semibold transition-all whitespace-nowrap ${
                      selectedContact.preferredRoute === 'video'
                        ? 'liquid-glass-lens text-[#1C1C1E] dark:text-white'
                        : 'text-[#636366] dark:text-[#AEAEB2]'
                    }`}
                  >
                    Video
                  </button>
                </div>
              </div>

              <div className="h-px bg-black/[0.06] dark:bg-white/[0.08]" />

              <div className="flex items-center justify-between gap-4">
                <div>
                  <div className="text-[14px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                    Routing Path
                  </div>
                  <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2]">
                    Preferred path for calls and SMS
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateContact(selectedContact.id, {
                      routeMode:
                        selectedContact.routeMode === 'server-routed'
                          ? 'carrier'
                          : 'server-routed',
                    })
                  }
                  className="liquid-glass-orb min-h-[40px] px-4 py-2 rounded-full text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] flex items-center gap-2 whitespace-nowrap"
                >
                  {selectedContact.routeMode === 'server-routed' ? (
                    <>
                      <Server className="w-4 h-4" />
                      <span>Server-Routed</span>
                    </>
                  ) : (
                    <>
                      <Radio className="w-4 h-4" />
                      <span>Carrier Line</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Phone, Email, Notes */}
            <div className="bg-white/85 dark:bg-[#1C1C1E]/85 backdrop-blur-xl rounded-[26px] border border-black/[0.06] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.08]">
              <div className="px-5 py-3.5">
                <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2]">
                  {selectedContact.phoneLabel}
                </div>
                <div className="text-[16px] font-medium text-[#007AFF] dark:text-[#0A84FF] tabular-nums mt-0.5">
                  {selectedContact.phone}
                </div>
              </div>

              {selectedContact.email && (
                <div className="px-5 py-3.5">
                  <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2]">email</div>
                  <div className="text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] mt-0.5">
                    {selectedContact.email}
                  </div>
                </div>
              )}

              <div className="px-5 py-3.5">
                <label
                  htmlFor={`notes-${selectedContact.id}`}
                  className="block text-[12px] text-[#636366] dark:text-[#AEAEB2] mb-1.5"
                >
                  Notes
                </label>
                <textarea
                  id={`notes-${selectedContact.id}`}
                  rows={3}
                  value={selectedContact.notes}
                  onChange={(e) =>
                    onUpdateContact(selectedContact.id, { notes: e.target.value })
                  }
                  placeholder="Add call or routing notes..."
                  className="w-full rounded-2xl bg-black/[0.03] dark:bg-white/[0.04] p-3 text-[14px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF] resize-none"
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8 text-[#8E8E93]">
            Select a contact to view details.
          </div>
        )}
      </section>

      {/* Add Contact Liquid Glass Modal */}
      {addModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New contact"
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-md flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleCreateContact}
            className="liquid-glass w-full max-w-md rounded-[32px] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.1] flex items-center justify-between">
              <button
                type="button"
                onClick={() => {
                  setAddModalOpen(false);
                  onClearPrefill?.();
                }}
                className="liquid-glass-orb min-h-[38px] px-4 rounded-full text-[14px] font-medium text-[#007AFF] dark:text-[#0A84FF]"
              >
                Cancel
              </button>
              <h2 className="font-display text-lg font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
                New Contact
              </h2>
              <button
                type="submit"
                className="min-h-[38px] px-4 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[14px] font-semibold text-white"
              >
                Save
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              {formError && (
                <div className="px-4 py-2.5 rounded-full bg-[#FF3B30]/12 text-[#FF3B30] text-[13px] font-medium flex items-center justify-between">
                  <span>{formError}</span>
                  <button type="button" onClick={() => setFormError('')}>
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              <div>
                <label className="block text-[12px] font-medium text-[#636366] dark:text-[#AEAEB2] mb-1">
                  Full Name *
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="Alex Mercer"
                  className="w-full h-11 px-4 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#636366] dark:text-[#AEAEB2] mb-1">
                  Phone Number *
                </label>
                <input
                  type="tel"
                  value={newPhone}
                  onChange={(e) => setNewPhone(e.target.value)}
                  placeholder="(415) 555-0188"
                  className="w-full h-11 px-4 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#636366] dark:text-[#AEAEB2] mb-1">
                  Company
                </label>
                <input
                  type="text"
                  value={newCompany}
                  onChange={(e) => setNewCompany(e.target.value)}
                  placeholder="Optional"
                  className="w-full h-11 px-4 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                />
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#636366] dark:text-[#AEAEB2] mb-1">
                  Email
                </label>
                <input
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="Optional"
                  className="w-full h-11 px-4 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
                />
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
