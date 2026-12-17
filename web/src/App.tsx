import shield from './shield.svg?inline'
import { useState, type ReactNode } from 'react'
import { Activity, ArrowDownToLine, ArrowUpRight, Blocks, ChevronDown, CircleAlert, CircleCheck, FlaskConical, Layers3, RefreshCw, RotateCcw, Wallet, X } from 'lucide-react'
import { age, bps, format, ONE, percent, price, target, totals, VAULT, type State } from './model'
import { type Config } from './network'
import { useVault } from './useVault'
import { Order, Withdrawals } from './Orders'

const short = (address: string) => address.slice(0, 9) + '…' + address.slice(-6)
const amount = (n: bigint) => format(n) + ' ALEO'
const block = (n: number) => n.toLocaleString('en-US')

function Landscape() {
  // Each contour is drawn independently to stay sharp on retina displays.
  return <svg className="landscape" viewBox="0 0 440 180" preserveAspectRatio="none" aria-hidden="true">
    {Array.from({ length: 34 }, (_, i) => <path key={i} d={
      'M -10 ' + (112 + i * 3.1) + ' C 100 ' + (155 + i * 2) + ' 131 ' + (-34 + i * 5.8) +
      ' 239 ' + (44 + i * 3.3) + ' S 359 ' + (85 + i * 2.3) + ' 452 ' + (-41 + i * 5.4)
    } />)}
  </svg>
}

function Summary({ s }: { s: State }) {
  const { nav, free } = totals(s)
  return <section className="summary" aria-label="Vault summary">
    <Landscape />
    <div className="navAmount">
      <p>Net assets</p>
      <strong>{format(nav)}</strong> <span>ALEO</span>
    </div>
    <div className="metrics">
      <div><p>Share price</p><strong>{s.supply ? format(price(s, 'withdraw', ONE), 3) : '—'}</strong> ALEO</div>
      <div><p>Shares issued</p><strong>{format(s.supply)}</strong> shALEO</div>
      <div><p>Free cash</p><strong>{format(free)}</strong> ALEO</div>
    </div>
  </section>
}

function Disclosure({ title, children }: { title: ReactNode, children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <div className="allocation">
    <button type="button" className="tableRow" onClick={() => setOpen(!open)} aria-expanded={open}>
      {title}<ChevronDown className={open ? 'up' : ''} size={16} />
    </button>
    {open && <dl className="details">{children}</dl>}
  </div>
}

function Info({ label, children }: { label: string, children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>
}

function Allocations({ s, live }: { s: State, live: boolean }) {
  const { nav, cash } = totals(s)
  const slices = [...s.rows.map(r => ({
    name: live ? r.program : r.destination, assets: r.assets,
  })), { name: 'Vault cash', assets: cash }]
  const share = (n: bigint) => nav ? percent(bps(n, nav)) : '—'
  return <section className="card allocations">
    <div className="split">
      <h2>Allocations</h2>
      <span className="hint"><Layers3 size={15} /> {s.rows.length} strategies</span>
    </div>
    <div className="bar" role="img" aria-label={slices.map(x => x.name + ' ' + share(x.assets)).join(', ')}>
      {slices.map(x => <div key={x.name} title={x.name + ' · ' + share(x.assets)} style={{ flexGrow: Number(x.assets), display: x.assets ? undefined : 'none' }} />)}
    </div>
    <div className="tableRow headings" aria-hidden="true">
      <span>Destination</span><span>ALEO</span><span>Allocation</span><span>Target</span><span>Cap (ALEO)</span><span />
    </div>
    {s.rows.map((r, i) => {
      const status = ['', 'Active', 'Paused', 'Retiring'][r.status]
      const stale = s.evaluated - r.height > s.ageLimit
      return <Disclosure key={r.program} title={<>
        <span className="destination"><i className={'dot color' + i} /><span>{slices[i].name}
          <small className={stale || r.status !== 1 ? 'warning' : ''}>{stale ? 'Stale · ' : ''}{live ? short(r.destination) : r.program}{r.status !== 1 && ' · ' + status}</small>
        </span></span>
        <span>{format(r.assets)}</span><span>{share(r.assets)}</span><span>{percent(r.weight)}</span><span>{format(r.cap)}</span>
      </>}>
        <Info label="Target after buffer">{amount(target(s, r))}</Info>
        <Info label="Target weight">{percent(r.weight)}</Info>
        <Info label="Exposure cap">{amount(r.cap)}</Info>
        <Info label="Liquid in strategy">{amount(r.liquid)}</Info>
        <Info label="Pending return">{amount(r.pending)}</Info>
        <Info label="Status">{status}</Info>
        <Info label="Strategy type">{r.kind} · v{r.version}</Info>
        <Info label="Protocol">{r.protocol}</Info>
        <Info label="Valuation block">{block(r.height)}{stale && ' · Stale'}</Info>
        <Info label="Strategy program">{r.program}</Info>
        <Info label="Market ID">{r.market}</Info>
        {r.unlock && <Info label="Unlock block">{block(r.unlock)}</Info>}
        <Info label="Metadata hash">{r.hash}</Info>
        <Info label="Program address">{r.address}</Info>
        <Info label="Destination">{r.destination}</Info>
      </Disclosure>
    })}
    <Disclosure title={<>
      <span className="destination"><i className="dot cashColor" /><span>Vault cash<small>Unreserved</small></span></span>
      <span>{format(cash)}</span><span>{share(cash)}</span><span>—</span><span>—</span>
    </>}>
      <Info label="Total vault cash">{amount(s.cash)}</Info>
      <Info label="Reserved payouts">{amount(s.reserved)}</Info>
      <Info label="Buffer target">{amount(s.buffer)}</Info>
      <Info label="Free cash">{amount(totals(s).free)}</Info>
      <Info label="Escrowed shares">{format(s.queued)} shALEO</Info>
    </Disclosure>
    <p className="footnote">Targets apply after the {amount(s.buffer)} operating buffer. Expand a row for details.</p>
  </section>
}

export function App({ config }: { config?: Config }) {
  const vault = useVault(config)
  const { s, user, reading, readError, busy, pending, notice, run, reload, toggleWallet } = vault
  const [resetId, setResetId] = useState(0)
  const connected = !config || Boolean(user)
  const stale = s && age(s) > s.ageLimit
  const unknown = s?.rows.some(r => r.kind !== 'staking' || r.version !== 1 || r.protocol !== 'credits.aleo')
  const pause = !s ? '' : s.paused ? 'Pricing paused' : stale ? 'Stale valuations' : unknown ? 'Unsupported strategy' :
    !s.supply || !totals(s).nav ? 'No backing available' : ''
  const count = s?.requests.filter(r => r.status <= 3).length ?? 0
  return <>
    <header><div className="wrap top">
      <a href="#overview" className="brand"><img src={shield} alt="" />ShieldVault</a>
      <nav><a href="#overview">Overview</a><a href="#withdrawals">Withdrawals{count > 0 && <b>{count}</b>}</a></nav>
      <div className="network">
        {config ? <>
          <span className="tag"><Blocks size={14} /> {config.network}</span>
          <button className="dark" disabled={busy} onClick={toggleWallet} title={user ? 'Disconnect Shield Wallet' : 'Connect Shield Wallet'}>
            <Wallet size={16} />{user ? short(user.address) + ' · Disconnect' : 'Connect wallet'}
          </button>
        </> : <>
          <span className="tag demo"><FlaskConical size={15} /> Local demo</span>
          <button className="subtle" aria-label="Reset demo" title="Reset demo" onClick={() => { vault.reset(); setResetId(n => n + 1) }}>
            <RotateCcw size={15} /><span>Reset demo</span>
          </button>
        </>}
      </div>
    </div></header>
    <main id="overview" className="wrap">
      <div className="title split">
        <div>
          <div className="heading"><h1>Native ALEO staking</h1>
            {s && <span className={'status ' + (pause || readError ? 'warn' : '')}><i />{readError ? 'Read failed' : pause || 'Active'}</span>}
          </div>
          <p>Pool public ALEO across validators and earn staking rewards through shALEO.</p>
        </div>
        {s && <div className="snapshot">
          <div><Activity size={15} /> Block {block(s.height)}{config && <button className="icon" aria-label="Reload public mappings" disabled={reading || busy} onClick={reload}><RefreshCw size={14} className={reading ? 'spin' : ''} /></button>}</div>
          <span>Snapshot #{String(s.snapshot)} · Oldest report {age(s)} {age(s) === 1 ? 'block' : 'blocks'} ago</span>
        </div>}
      </div>
      {readError && <div className="banner problem" role="alert"><CircleAlert />{readError}
        <button className="subtle" disabled={reading} onClick={reload}>Retry</button></div>}
      {s && pause && <div className="banner problem"><CircleAlert />{pause}. Deposits and new withdrawals are unavailable. You can still claim funded requests or cancel escrow.
        {stale && user && !s.paused && <button className="subtle" disabled={vault.blocked} onClick={() => run({ type: 'refresh' })}>Refresh on-chain</button>}</div>}
      {(notice || pending) && <div className="banner" role="status">
        <CircleCheck /><div>{notice}{pending && <small>Wallet reference · {pending}</small>}</div>
        {pending ? <button className="subtle" disabled={busy} onClick={vault.checkStatus}>Check status</button> :
          <button className="icon" aria-label="Dismiss" onClick={vault.dismiss}><X size={16} /></button>}
      </div>}
      {!s ? !readError && <p role="status">Reading public vault balances…</p> :
        <div className="layout">
          <Summary s={s} />
          <aside>
            <Order key={resetId + (user?.address || '')} s={s} vault={vault} live={Boolean(config)} disabled={Boolean(pause)} />
            <section className="card position">
              <h2><Wallet size={18} /> My position</h2>
              {connected ? <>
                <div className="split"><span>Available shares</span><strong>{format(s.shares)} shALEO</strong></div>
                <div className="split"><span>Estimated value</span><strong>{amount(price(s, 'withdraw', s.shares))}</strong></div>
                <div className="split"><span>In escrow</span><strong>{format(s.requests.reduce((n, r) => n + (r.status < 3 ? r.shares : 0n), 0n))} shALEO</strong></div>
                <a href="#withdrawals"><ArrowDownToLine size={15} /> My withdrawals <ArrowUpRight size={15} /></a>
              </> : <p>Connect Shield Wallet to see your shares and requests.</p>}
            </section>
          </aside>
          <Allocations s={s} live={Boolean(config)} />
          <Withdrawals s={s} vault={vault} live={Boolean(config)} disabled={Boolean(pause)} />
        </div>}
    </main>
    <footer className="wrap split"><span>ShieldVault · {VAULT}</span><span>{config ? 'Public balances and transactions on Aleo ' + config.network : 'Simulated balances only. No wallet or real funds.'}</span></footer>
  </>
}
