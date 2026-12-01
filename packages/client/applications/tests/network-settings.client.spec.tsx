// @vitest-environment jsdom
/**
 * The application network proxy page. The form it consumes is the platform's
 * `ConfigFormController` — a class whose `getSnapshot`/`subscribe` read
 * `this` — so these cases use a class-shaped fake: passing those methods
 * detached must be proven not to crash the settings page.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { NetworkSettings, type NetworkForm } from '../src/client/NetworkSettings.tsx'

const t = ((key: string) => key) as never

type Snapshot = ReturnType<NetworkForm['getSnapshot']>

/** A controller-shaped form: every method lives on the prototype, like the real one. */
class PrototypeForm implements NetworkForm {
  private listeners = new Set<() => void>()
  private state: Snapshot = { status: 'ready', value: undefined, base: undefined, user: undefined, revision: 1, writable: true }
  readonly writes: { readonly ops: readonly unknown[]; readonly revision: number | undefined }[] = []

  getSnapshot(): Snapshot {
    return this.state
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  async mutate(ops: readonly unknown[], revision?: number): Promise<boolean> {
    this.writes.push({ ops, revision })
    return true
  }

  /** Test-only: replace the snapshot and notify, as the platform store does. */
  set(patch: Partial<Snapshot>): void {
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) listener()
  }
}

function page(form: NetworkForm | undefined): ReactElement {
  return <NetworkSettings form={form} t={t} />
}

afterEach(() => { cleanup() })

describe('the application network proxy page', () => {
  it('renders through a controller whose methods need this', async () => {
    const form = new PrototypeForm()
    const view = render(page(form))
    expect(view.container.querySelector('[data-app-network-proxy]')).not.toBeNull()
    // A later store notification proves both methods kept their receiver.
    form.set({ value: { proxy: 'http://127.0.0.1:3128' } })
    await waitFor(() => {
      expect((view.container.querySelector('#app-network-proxy') as HTMLInputElement).value).toBe('http://127.0.0.1:3128')
    })
  })

  it('stages a valid proxy and writes it with the current revision', async () => {
    const form = new PrototypeForm()
    const view = render(page(form))
    const input = view.container.querySelector('#app-network-proxy') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'http://proxy.example:8080' } })
    const save = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'network.save')!
    fireEvent.click(save)
    await waitFor(() => {
      expect(form.writes).toEqual([{ ops: [{ op: 'set', path: ['proxy'], value: 'http://proxy.example:8080' }], revision: 1 }])
    })
  })

  it('refuses an unusable value inline and keeps Save disabled', () => {
    const form = new PrototypeForm()
    const view = render(page(form))
    fireEvent.change(view.container.querySelector('#app-network-proxy')!, { target: { value: 'socks5://proxy.example:1080' } })
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('network.invalid')
    const save = [...view.container.querySelectorAll('button')].find(button => button.textContent === 'network.save')!
    expect(save.hasAttribute('disabled')).toBe(true)
    expect(form.writes).toEqual([])
  })

  it('says the deployment has no form when the settings client is absent', () => {
    const view = render(page(undefined))
    expect(view.container.querySelector('[data-app-network-unavailable]')).not.toBeNull()
  })
})
