'use client'

/** The people saved in Contacts, to pick one from while sending. */
import { useState } from 'react'

import { Sheet } from '@/components/ui/Sheet'
import { PendingRows } from '@/components/ui/primitives'
import { useContacts, type Contact } from './useContacts'

export function ContactPicker({ onSelect, onClose }: { onSelect: (contact: Contact) => void; onClose: () => void }) {
  const { contacts, isLoaded } = useContacts()
  const [search, setSearch] = useState('')

  const wanted = search.toLowerCase()
  const found = contacts.filter(
    (contact) => contact.name.toLowerCase().includes(wanted) || contact.address.toLowerCase().includes(wanted),
  )

  return (
    <Sheet title="Contacts" onClose={onClose}>
      <input
        data-first=""
        type="search"
        className="input-field"
        aria-label="Search your contacts"
        placeholder="A name or an address"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {!isLoaded ? (
        <PendingRows count={3} className="" />
      ) : found.length === 0 ? (
        <p className="veil-text">{search ? 'Nobody by that name or address.' : 'You have not saved anyone yet.'}</p>
      ) : (
        <ul className="veil-sheet__list">
          {found.map((contact) => (
            <li key={contact.id}>
              <button type="button" onClick={() => onSelect(contact)}>
                <span>
                  <strong>{contact.name}</strong>
                  <span className="veil-mono">
                    {contact.address.slice(0, 12)}…{contact.address.slice(-12)}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  )
}
