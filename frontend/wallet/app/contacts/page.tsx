'use client'

import { useState, type FormEvent } from 'react'

import { Shout } from '@/components/defi/Shout'
import { StellarIdenticon } from '@/components/StellarIdenticon'
import { Job } from '@/components/ui/Job'
import { PendingRows, Pill, Row } from '@/components/ui/primitives'
import { useContacts } from '@/components/useContacts'
import { shortAddress } from '@/lib/about'

export default function ContactsPage() {
  const { contacts, isLoaded, addContact, removeContact } = useContacts()
  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [error, setError] = useState<string | null>(null)
  const ready = name.trim().length > 0 && address.trim().length > 0

  function onSubmit(event: FormEvent) {
    event.preventDefault()
    if (!ready) return
    try {
      addContact(name, address)
      setName('')
      setAddress('')
      setError(null)
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const people = !isLoaded ? (
    <PendingRows count={3} className="" icon={40} />
  ) : contacts.length === 0 ? (
    <div className="veil-point">
      <h2 className="veil-h3">Nobody here yet</h2>
      <p className="veil-text">Add someone you pay often, and they will be in the list when you send.</p>
    </div>
  ) : (
    <div>
      {contacts.map((contact) => (
        <Row key={contact.id}>
          <StellarIdenticon address={contact.address} size={40} />
          <span className="veil-words">
            <strong>{contact.name}</strong>
            <small className="font-mono">{shortAddress(contact.address)}</small>
          </span>
          <Pill label={`Remove ${contact.name}`} onClick={() => removeContact(contact.id)}>
            Remove
          </Pill>
        </Row>
      ))}
    </div>
  )

  return (
    <Job
      step="add"
      title={<Shout lines={['People', 'you pay *']} thing="card" />}
      lead="Send to a name instead of copying an address. The list is kept in this browser only."
      side={people}
      first={contacts.length > 0 ? 'side' : 'form'}
    >
      <form onSubmit={onSubmit} className="veil-form on-sand">
        <h2 className="veil-h2">Add a contact</h2>
        <div>
          <label htmlFor="contact-name" className="veil-label">Name</label>
          <input
            id="contact-name"
            className="input-field"
            autoComplete="off"
            placeholder="e.g. Alice"
            value={name}
            onChange={(e) => { setName(e.target.value); setError(null) }}
          />
        </div>
        <div>
          <label htmlFor="contact-address" className="veil-label">Stellar address</label>
          <input
            id="contact-address"
            className="input-field mono"
            autoCapitalize="none"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="G…, C… or M…"
            aria-describedby={error ? 'contact-error' : undefined}
            aria-invalid={error ? true : undefined}
            value={address}
            onChange={(e) => { setAddress(e.target.value.trim()); setError(null) }}
          />
          {error && <p id="contact-error" role="alert" className="veil-error mt-2">{error}</p>}
        </div>
        <button type="submit" className="btn-gold" disabled={!ready}>
          Save contact
        </button>
      </form>
    </Job>
  )
}
