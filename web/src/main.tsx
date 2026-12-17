import { createRoot } from 'react-dom/client'
import './styles.css'
import { App } from './App'
import { configuration } from './network'

const root = createRoot(document.getElementById('root')!)
try {
  const config = import.meta.env.MODE === 'offline' ? undefined : configuration(import.meta.env)
  root.render(<App config={config} />)
} catch (e) {
  root.render(<main role="alert">{e instanceof Error ? e.message : 'Invalid deployment configuration.'}</main>)
}
