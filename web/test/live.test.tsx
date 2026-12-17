// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../src/App'
import { VAULT_ADDRESS } from '../src/network'
import { account, config, rpc, vault } from './fixtures'

const executeTransaction = vi.fn(async () => ({ transactionId: 'wallet-reference' }))
const transactionStatus = vi.fn(async () => ({ status: 'pending' }))
const connect = vi.fn(async () => ({ address: account }))

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); localStorage.clear() })

const button = (name: string | RegExp) => screen.getByRole('button', { name })

it('reserves room for a network fee on a public deposit', async () => {
  const user = await live({ account: '2000000u64' })
  expect(screen.queryByRole('button', { name: 'Max' })).toBeNull()
  await user.type(screen.getByLabelText('Deposit amount'), '2')
  expect((button('Deposit ALEO') as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('alert').textContent).toMatch(/network fee/)
  expect(executeTransaction).not.toHaveBeenCalled()
})
async function live(overrides: Record<string,string> = {}) {
  const user = userEvent.setup()
  vi.stubGlobal('shield', { connect, on: vi.fn(), off: vi.fn(), executeTransaction, transactionStatus })
  vi.stubGlobal('fetch', (url: string) => rpc(overrides)(url))
  render(<App config={config} />)
  await screen.findByText('shield_stake_a_test_v1.aleo')
  expect(screen.queryByText('Local demo')).toBeNull()
  await user.click(button('Connect wallet'))
  await screen.findByText('Ready to claim')
  expect(connect).toHaveBeenCalledWith('testnet', 'NO_DECRYPT', expect.arrayContaining(['shield_vault_test_v1.aleo', 'shield_shares_test_v1.aleo']), expect.anything())
  return user
}

it('requires separate approval of only the missing shares, then a second user action to withdraw', async () => {
  const data = { allowances: '303u128' }
  const user = await live(data)
  await user.click(button('Withdraw'))
  await user.type(screen.getByLabelText('Withdrawal amount'), '0.0005')
  await user.click(button('Approve shALEO'))
  await screen.findByText(/Wallet reference/)
  expect(executeTransaction).toHaveBeenCalledWith(expect.objectContaining({
    program: 'shield_shares_test_v1.aleo', function: 'approve_public', inputs: [VAULT_ADDRESS, '197u128'],
  }))
  await user.click(button('Check status'))
  expect((button('Approve shALEO') as HTMLButtonElement).disabled).toBe(true)
  data.allowances = '500u128'
  transactionStatus.mockResolvedValueOnce({ status: 'accepted' })
  await user.click(button('Check status'))
  await screen.findByRole('button', { name: 'Withdraw now' })
  expect(executeTransaction).toHaveBeenCalledTimes(1)
  expect(screen.getByText(/burn up to 0.0005 shALEO/i)).toBeTruthy()
  await user.click(button('Withdraw now'))
  await waitFor(() => expect(executeTransaction).toHaveBeenCalledWith(expect.objectContaining({
    program: 'shield_vault_test_v1.aleo', function: 'withdraw_at_most', inputs: ['500u128', '500u128'],
  })))
})

it('keeps a funded claim available while pricing is paused', async () => {
  const user = await live({ vault_state: vault.replace('false', 'true') })
  await user.type(screen.getByLabelText('Deposit amount'), '1')
  expect((button('Deposit ALEO') as HTMLButtonElement).disabled).toBe(true)
  await user.click(button('Claim 0.000801 ALEO'))
  await waitFor(() => expect(executeTransaction).toHaveBeenCalledWith(expect.objectContaining({
    function: 'claim_withdraw', inputs: ['8field', '801u128'],
  })))
})

it('keeps a failed refresh visibly separate from the last complete snapshot', async () => {
  const data = { vault_state: vault }
  const user = await live(data)
  data.vault_state = '{}'
  await user.click(button('Reload public mappings'))
  await screen.findByRole('alert')
  expect(screen.getByText('shield_stake_a_test_v1.aleo')).toBeTruthy()
  expect((button('Claim 0.000801 ALEO') as HTMLButtonElement).disabled).toBe(true)
  expect(executeTransaction).not.toHaveBeenCalled()
})

it('does not submit a no-longer-eligible instant withdrawal after a preflight read', async () => {
  const data = { allowances: '500u128', queue_head: '0field' }
  const user = await live(data)
  await user.click(button('Withdraw'))
  await user.type(screen.getByLabelText('Withdrawal amount'), '0.0005')
  data.queue_head = '16field'
  await user.click(button('Withdraw now'))
  await screen.findByText(/quote or wallet balance changed/i)
  expect(executeTransaction).not.toHaveBeenCalled()
})

it('uses the visible one-basis-point floor and never submits on connection or quote entry', async () => {
  const user = await live()
  expect(executeTransaction).not.toHaveBeenCalled()
  await user.type(screen.getByLabelText('Deposit amount'), '10.000001')
  expect(screen.getByText('9.999001 shALEO')).toBeTruthy()
  expect(executeTransaction).not.toHaveBeenCalled()
  await user.click(button('Deposit ALEO'))
  await waitFor(() => expect(executeTransaction).toHaveBeenCalledWith(expect.objectContaining({
    program: 'shield_vault_test_v1.aleo', function: 'deposit_min', inputs: ['10000001u128', '9999001u128'],
  })))
})

it('adopts a pending reference recorded elsewhere and preserves a newer reference', async () => {
  const user = await live()
  const storageKey = 'shield-vault/testnet/' + account
  localStorage.setItem(storageKey, 'other-tab')
  await user.type(screen.getByLabelText('Deposit amount'), '2')
  await user.click(button('Deposit ALEO'))
  await screen.findByRole('button', { name: 'Check status' })
  expect(executeTransaction).not.toHaveBeenCalled()
  transactionStatus.mockImplementationOnce(async () => {
    localStorage.setItem(storageKey, 'next-reference')
    return { status: 'accepted' }
  })
  await user.click(button('Check status'))
  await screen.findByText(/next-reference/)
  expect(localStorage.getItem(storageKey)).toBe('next-reference')
})
