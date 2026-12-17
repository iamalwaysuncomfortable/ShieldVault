import shield from './shield.svg?inline'
import { useState } from 'react'
import { ArrowRight, Clock3, FlaskConical, ListOrdered, Wallet } from 'lucide-react'
import { EMPTY, format, inputValue, keeperStep, MAX, ONE, parse, price, totals, VAULT, type Action, type State } from './model'
import { minimumShares } from './network'
import type { Vault } from './useVault'

type Props = { s: State, vault: Vault, live: boolean, disabled: boolean }

function requestId() {
  // A nonzero 128-bit value fits comfortably inside an Aleo field.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return (BigInt('0x' + Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')) || 1n) + 'field'
}

export function Order({ s, vault, live, disabled }: Props) {
  const [deposit, setDeposit] = useState(true)
  const [text, setText] = useState('')
  const [minimum, setMinimum] = useState('')
  const connected = !live || Boolean(vault.user)
  const balance = deposit ? s.balance : s.shares
  const unit = deposit ? 'ALEO' : 'shALEO'
  const amount = parse(text)
  const quote = price(s, deposit ? 'deposit' : 'withdraw', amount ?? 0n)
  const floor = minimum === '' ? quote : parse(minimum)
  const { free } = totals(s)
  const older = s.head !== EMPTY
  const queued = !deposit && (older || quote > free)
  const approval = !deposit && live && amount !== null && amount > s.allowance
  const error = !text ? '' : amount === null ? 'Enter a number with up to six decimal places.' :
    amount === 0n ? 'Enter an amount greater than zero.' :
    deposit && amount < ONE ? 'The minimum deposit is 1 ALEO.' :
    connected && amount > balance ? 'Insufficient ' + unit + ' balance.' :
    live && connected && deposit && amount === balance ? 'Leave some public ALEO for the network fee.' :
    deposit && (quote + s.supply > MAX || amount + s.cash > MAX) ? 'This deposit exceeds the vault limit.' :
    !deposit && quote > MAX ? 'Reduce your withdrawal to fit the native payout limit.' :
    !quote ? 'Amount is too small to receive a payout.' :
    queued && floor === null ? 'Enter a valid minimum payout.' : ''
  function clear() { setText(''); setMinimum('') }
  async function submit() {
    if (!connected) { await vault.toggleWallet(); return }
    if (disabled || !amount || error || vault.blocked) return
    const action: Action = deposit ? { type: 'deposit', amount, output: quote } :
      approval ? { type: 'approve_public', amount: amount - s.allowance } :
      queued ? { type: 'request_withdraw', amount, output: floor!, id: requestId() } :
      { type: 'withdraw_immediate', amount, output: quote }
    if (await vault.run(action) && !approval) {
      clear()
      if (queued && !live) document.getElementById('withdrawals')?.scrollIntoView?.({ block: 'nearest' })
    }
  }
  return <section className="card order" aria-label="Manage shares">
    <div className="switch">
      {['Deposit', 'Withdraw'].map((name, i) => <button key={name} aria-pressed={deposit === (i === 0)} onClick={() => {
        if (deposit !== (i === 0)) { setDeposit(i === 0); clear() }
      }}>{name}</button>)}
    </div>
    <form onSubmit={e => { e.preventDefault(); void submit() }}>
      <div className="split balance">
        <label htmlFor="amount">Amount</label>
        {connected && <span><Wallet size={14} />{format(balance)} {unit}</span>}
      </div>
      <div className="input">
        <input id="amount" placeholder="0.00" inputMode="decimal" autoComplete="off" value={text}
          aria-label={deposit ? 'Deposit amount' : 'Withdrawal amount'} aria-invalid={Boolean(error)}
          onChange={e => setText(e.target.value)} />
        {connected && (!live || !deposit) && <button type="button" onClick={() => setText(inputValue(balance))}>Max</button>}
        <span className="token">{deposit ? <b aria-hidden="true">A</b> : <img src={shield} alt="" />}{unit}</span>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="quote">
        <div className="split"><span>Exchange rate</span><strong>1 shALEO = {s.supply ? format(price(s, 'withdraw', ONE), 3) : '—'} ALEO</strong></div>
        {deposit ? <div className="split"><span>Minimum deposit</span><strong>1 ALEO</strong></div> :
          <div className="split"><span>Available now</span><strong>{format(older ? 0n : free)} ALEO</strong></div>}
        <div className="split"><span>{queued ? 'Estimated payout' : live && deposit ? 'Estimated shares' : 'You receive'}</span><strong aria-live="polite">{quote ? format(quote) : '—'} {deposit ? 'shALEO' : 'ALEO'}</strong></div>
        {live && deposit && <div className="split"><span>Minimum (0.01% tolerance)</span><strong>{quote ? format(minimumShares(quote)) : '—'} shALEO</strong></div>}
      </div>
      {live && !deposit && !queued && amount !== null && amount > 0n && !error &&
        <p className="note">To pay exactly {format(quote)} ALEO, the vault can burn up to {format(amount)} shALEO. If the price rises, you keep any unused shares.</p>}
      {queued && <div className="queueNote">
        <p><Clock3 size={15} />{older ? 'An older request has priority.' : 'This amount exceeds free cash.'} Shares earn rewards until funding. Unbonding can take 360 blocks.</p>
        <label>Minimum payout (ALEO)<input value={minimum} inputMode="decimal" placeholder={inputValue(quote)} onChange={e => setMinimum(e.target.value)} /></label>
        {floor !== null && floor > quote && <p>At this price, the request would be deferred.</p>}
      </div>}
      {approval && amount && <p className="note">First approve {format(amount - s.allowance)} shALEO for {VAULT}. Confirm the withdrawal separately once the approval settles.</p>}
      <button className="primary" type="submit" disabled={vault.blocked || (connected && (disabled || !amount || Boolean(error)))}>
        {!connected ? 'Connect Shield Wallet' : vault.busy ? 'Processing…' : approval ? 'Approve shALEO' : deposit ? 'Deposit ALEO' : queued ? 'Queue withdrawal' : 'Withdraw now'}
        <ArrowRight size={17} />
      </button>
      <p className="fine">{live ? 'Public transaction. Leave ALEO for network fees.' : 'Demo only · No real funds or fees'}</p>
    </form>
  </section>
}

const statuses = ['', 'Queued', 'Deferred', 'Ready to claim', 'Paid', 'Cancelled']

export function Withdrawals({ s, vault, live, disabled }: Props) {
  const step = !live && keeperStep(s)
  const open = s.requests.filter(r => r.status < 4)
  const history = s.requests.filter(r => r.status >= 4)
  return <section className="card withdrawals" id="withdrawals">
    <div className="split"><h2>Withdrawals</h2><span className="hint"><ListOrdered size={16} />{open.length} open</span></div>
    {!s.requests.length && <p className="empty">{live && !vault.user ? 'Connect your wallet to see withdrawal requests.' :
      'No requests yet. Withdrawals above the available cash enter the queue.'}</p>}
    {[...open, ...history].map(r => <div key={r.id} className="request">
      <div className="split">
        <strong>{format(r.shares)} shALEO</strong>
        <span className={'badge status' + r.status}>{statuses[r.status]}</span>
      </div>
      <p>{r.status <= 2 ? 'Minimum payout · ' + format(r.minimum) + ' ALEO' :
        r.status === 5 ? 'Shares returned' : 'Payout · ' + format(r.assets) + ' ALEO'}</p>
      {live && <small>{r.id}</small>}
      {r.status < 4 && <div className="actions">
        {r.status === 3 ? <button className="dark" disabled={vault.blocked}
          onClick={() => vault.run({ type: 'claim_withdraw', id: r.id, amount: r.assets })}>Claim {format(r.assets)} ALEO</button> :
          <>
            {r.status === 2 && <button className="dark" disabled={vault.blocked || disabled}
              onClick={() => vault.run({ type: 'requeue_withdraw', id: r.id, output: price(s, 'withdraw', r.shares) })}>
              Requeue at {format(price(s, 'withdraw', r.shares))} ALEO minimum</button>}
            <button className="subtle" disabled={vault.blocked} onClick={() => vault.run({ type: 'cancel_withdraw', id: r.id, amount: r.shares })}>Cancel request</button>
          </>}
      </div>}
    </div>)}
    {step && <div className="keeper">
      <div><strong><FlaskConical size={16} /> Simulate settlement</strong>
        <p>{step === 'Advance 360 blocks' ? 'Move to maturity and credit 50 ALEO per bonded validator.' :
          step === 'Return to vault' ? 'Move released funds from the strategy into vault cash.' :
          step === 'Reserve payout' ? 'Burn escrowed shares and fix the payout.' :
          step === 'Defer request' ? 'The minimum payout exceeds the current quote.' : 'Release stake to cover the shortfall and buffer.'}</p></div>
      <button className="dark" disabled={vault.blocked} onClick={() => vault.run({ type: 'advance' })}>{step}<ArrowRight size={15} /></button>
    </div>}
  </section>
}
