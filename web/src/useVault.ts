import { useCallback, useEffect, useRef, useState } from 'react'
import { isSuccessfulTransactionStatus, isTerminalTransactionStatus } from '@provablehq/aleo-types'
import { act, age, demo, price, totals, type DemoAction, type State } from './model'
import { fetchState, minimumShares, transaction, type Config, type LiveAction } from './network'
import type { connectShield } from './wallet'

type Session = Awaited<ReturnType<typeof connectShield>>
const message = (e: unknown) => e instanceof Error ? e.message : 'The operation failed.'
const missing = 'Could not verify the latest data. Transactions are disabled until the next complete read.'
const key = (config: Config, user: Session) => ['shield-vault', config.network, user.address].join('/')

function validate(s: State, action: LiveAction, old: State) {
  if (action.type === 'refresh') return
  if (action.type === 'cancel_withdraw' || action.type === 'claim_withdraw') {
    const r = s.requests.find(r => r.id === action.id)
    const valid = r && (action.type === 'claim_withdraw' ? r.status === 3 && r.assets === action.amount :
      (r.status === 1 || r.status === 2) && r.shares === action.amount)
    if (!valid) throw new Error('This withdrawal has changed. Review the updated request.')
    return
  }
  if (s.paused || age(s) > s.ageLimit) throw new Error('Pricing is paused or stale.')
  if (s.rows.some(r => r.kind !== 'staking' || r.protocol !== 'credits.aleo' || r.version !== 1))
    throw new Error('This deployment contains an unsupported strategy. Pricing is disabled.')
  const changed = 'The quote or wallet balance changed. Review the updated amounts.'
  if (action.type === 'approve_public' && s.allowance !== old.allowance) throw new Error(changed)
  if (action.type === 'deposit' && (action.amount >= s.balance || price(s, 'deposit', action.amount) < minimumShares(action.output)))
    throw new Error(changed)
  if (action.type === 'withdraw_immediate' || action.type === 'request_withdraw') {
    if (s.shares < action.amount || s.allowance < action.amount || s.head !== old.head) throw new Error(changed)
    if (action.type === 'withdraw_immediate' &&
      (price(s, 'withdraw', action.amount) < action.output || totals(s).free < action.output)) throw new Error(changed)
  }
}

export function useVault(config?: Config) {
  const [s, setState] = useState<State | undefined>(() => config ? undefined : demo())
  const [user, setUser] = useState<Session>()
  const [busy, setBusy] = useState(false)
  const [reading, setReading] = useState(false)
  const [readError, setReadError] = useState('')
  const [notice, setNotice] = useState('')
  const [pending, setPending] = useState('')
  const epoch = useRef(0)
  const reload = useCallback(async () => {
    if (!config) return
    const id = ++epoch.current
    setReading(true)
    try {
      const snapshot = await fetchState(config, user?.address)
      if (id !== epoch.current) return
      setState(snapshot)
      setReadError('')
      return snapshot
    } catch (err) {
      if (id === epoch.current) setReadError(message(err) + ' ' + missing)
    } finally {
      if (id === epoch.current) setReading(false)
    }
  }, [user, config])

  useEffect(() => {
    if (!config) return
    void reload()
    return () => { epoch.current++ }
  }, [config, reload])

  useEffect(() => {
    if (!config || busy || reading) return
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload()
    }, 15000)
    return () => window.clearInterval(timer)
  }, [config, reload, busy, reading])

  useEffect(() => {
    if (!config || !user) return
    const storageKey = key(config, user)
    function sync(event: StorageEvent) {
      if (event.key !== storageKey && event.key !== null) return
      setPending(localStorage.getItem(storageKey) || '')
      setNotice('')
      void reload()
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [config, user, reload])

  function clearUser() {
    epoch.current++
    setState(undefined)
    setUser(undefined)
    setPending('')
    setNotice('')
  }
  async function toggleWallet() {
    if (!config || busy) return
    setBusy(true)
    try {
      if (user) {
        clearUser()
        await user.wallet.disconnect()
      } else {
        const { connectShield } = await import('./wallet')
        const connected = await connectShield(config, clearUser)
        setState(undefined)
        setUser(connected)
        setPending(localStorage.getItem(key(config, connected)) || '')
        setNotice('')
      }
    } catch (err) { setNotice(message(err)) }
    finally { setBusy(false) }
  }
  async function checkStatus() {
    if (!pending || !user || !config || busy) return
    setBusy(true)
    try {
      const result = await user.wallet.transactionStatus(pending)
      if (isTerminalTransactionStatus(result.status)) {
        const storageKey = key(config, user)
        if (localStorage.getItem(storageKey) === pending) localStorage.removeItem(storageKey)
        setPending(localStorage.getItem(storageKey) || '')
        setNotice((isSuccessfulTransactionStatus(result.status) ? 'Confirmed' : 'Transaction ' + result.status) + ' · ' + (result.transactionId ?? pending))
        await reload()
      } else setNotice('Waiting for confirmation in Shield Wallet.')
    } catch { setNotice('Status unavailable. Check Shield Wallet before submitting anything else.') }
    finally { setBusy(false) }
  }
  async function run(a: DemoAction | LiveAction) {
    if (!s || busy || pending || readError) return false
    setNotice('')
    setBusy(true)
    try {
      if (!config) {
        if (a.type === 'refresh') return false
        setState(act(s, a))
        const messages = {
          deposit: 'Deposit complete. Your share balance has been updated.',
          withdraw_immediate: 'ALEO returned to your demo wallet.',
          request_withdraw: 'Shares moved into escrow. Continue in Withdrawals.',
          cancel_withdraw: 'Shares returned to your demo wallet.',
          claim_withdraw: 'The reserved ALEO is now in your demo wallet.',
          requeue_withdraw: 'Request moved to the end of the queue.',
          approve_public: '', advance: '',
        }
        setNotice(messages[a.type])
      } else {
        if (!user || a.type === 'advance') return false
        const fresh = await reload()
        if (!fresh) return false
        validate(fresh, a, s)
        if (user.wallet.account?.address !== user.address || user.wallet.network !== config.network)
          throw new Error('Reconnect your wallet before submitting.')
        const storageKey = key(config, user)
        const submit = async () => {
          const existing = localStorage.getItem(storageKey)
          if (existing) {
            setPending(existing)
            throw new Error('Check the pending transaction in Shield Wallet first.')
          }
          const { transactionId } = await user.wallet.executeTransaction(transaction(a))
          setPending(transactionId)
          localStorage.setItem(storageKey, transactionId)
          setNotice('Submitted to Shield Wallet. Check the result before continuing.')
        }
        // Do not queue an additional wallet prompt behind another open tab.
        if (navigator.locks) {
          await navigator.locks.request(storageKey, { ifAvailable: true }, async lock => {
            if (!lock) throw new Error('A wallet request is already open in another tab.')
            await submit()
          })
        } else await submit()
      }
      return true
    } catch (err) { setNotice(message(err)); return false }
    finally { setBusy(false) }
  }
  return {
    s, user, reading, busy, pending, notice, readError, run, reload, toggleWallet, checkStatus,
    blocked: busy || Boolean(pending || readError),
    reset: () => { setState(demo()); setNotice('') },
    dismiss: () => setNotice(''),
  }
}
export type Vault = ReturnType<typeof useVault>
