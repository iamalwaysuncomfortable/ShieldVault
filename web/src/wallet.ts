import { Network } from '@provablehq/aleo-types'
import { DecryptPermission } from '@provablehq/aleo-wallet-adapter-core'
import { ShieldWalletAdapter } from '@provablehq/aleo-wallet-adapter-shield'
import { VAULT, SHARES } from './model'
import { STRATEGIES, type Config } from './network'

export async function connectShield(config: Config, invalidate: () => void) {
  if (!('shield' in window)) throw new Error('Open this page in Shield or install the Shield Wallet extension.')
  const wallet = new ShieldWalletAdapter({ appName: 'ShieldVault' })
  const network = config.network === 'mainnet' ? Network.MAINNET : Network.TESTNET
  const account = await wallet.connect(network, DecryptPermission.NoDecrypt, [VAULT, SHARES, 'credits.aleo', ...Object.keys(STRATEGIES)])
  if (!account.address || wallet.network !== network) throw new Error('Check your wallet account and network.')
  wallet.on('disconnect', invalidate)
  wallet.on('accountChange', invalidate)
  wallet.on('networkChange', invalidate)
  return { wallet, address: account.address }
}
