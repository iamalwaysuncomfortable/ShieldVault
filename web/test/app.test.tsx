// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { App } from '../src/App'

afterEach(cleanup)
const button = (name: string | RegExp) => screen.getByRole('button', { name })

it('shows a local example, expands metadata and updates quotes, allocations and portfolio after a deposit', async () => {
  const user = userEvent.setup()
  render(<App />)
  expect(screen.getByText(/local demo/i)).toBeTruthy()
  await user.click(button(/Validator A/))
  expect(screen.getByText('49,000 ALEO')).toBeTruthy()
  expect(screen.getByText('credits.aleo')).toBeTruthy()
  await user.type(screen.getByLabelText('Deposit amount'), '10.000001')
  expect(screen.getByText('10.000001 shALEO')).toBeTruthy()
  await user.click(button('Deposit ALEO'))
  expect(screen.getAllByText('100,010.000001')).toHaveLength(2)
  expect(screen.getByText('24,010.000001 shALEO')).toBeTruthy()
  await user.click(button('Reset demo'))
  expect(screen.getAllByText('100,000')).toHaveLength(2)
})

it('queues, advances, claims and prevents a second claim from the actual interface', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(button('Withdraw'))
  await user.type(screen.getByLabelText('Withdrawal amount'), '18000')
  await user.click(button('Queue withdrawal'))
  expect(button('Cancel request')).toBeTruthy()
  for (const name of ['Start unbonding', 'Advance 360 blocks', 'Return to vault', 'Reserve payout']) await user.click(button(name))
  await user.click(button('Claim 18,018 ALEO'))
  expect(screen.queryByRole('button', { name: /Claim 18,018/ })).toBeNull()
  expect(screen.getByText('Paid')).toBeTruthy()
  expect(screen.getByText('82,082')).toBeTruthy()
})

it('offers an instant exit when possible and restores escrow on cancellation', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(button('Withdraw'))
  await user.type(screen.getByLabelText('Withdrawal amount'), '50')
  await user.click(button('Withdraw now'))
  expect(screen.getAllByText('99,950')).toHaveLength(2)
  await user.click(button('Max'))
  await user.click(button('Queue withdrawal'))
  await user.click(button('Cancel request'))
  expect(screen.getByText('Cancelled')).toBeTruthy()
  expect(screen.getAllByText('23,950 shALEO').length).toBeGreaterThan(0)
})
