import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { AllCommunityModule, ModuleRegistry, themeQuartz, type ColDef } from 'ag-grid-community'
import { AgGridReact } from 'ag-grid-react'
import { Area, AreaChart, Brush, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coins,
  ExternalLink,
  Layers3,
  LogOut,
  Maximize2,
  Menu,
  Minimize2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import { PortfolioSparkline } from './PortfolioSparkline'
import { GoldVenueDetails } from './GoldVenueDetails'
import { TokenCollection } from './TokenCollection'
import { OptionHistory } from './OptionHistory'
import { OptionAnalytics } from './OptionAnalytics'
import { optionHref, optionContract } from './lib/option-analytics'
import { CryptoRealizedHistory } from './CryptoRealizedHistory'
import { RiskPage } from './RiskPage'
import { ReportsPage } from './ReportsPage'
import { PortfolioChat } from './PortfolioChat'
import { TickerThesis, ThesisRouter } from './TickerThesis'
import { isConfigured, supabase } from './lib/supabase'
import { effectiveAssetClass, usesStockQuotes } from './lib/asset-classification'
import { fetchStockPrices } from './lib/stock-prices'
import { fetchLiveCryptoPrices } from './lib/crypto-prices'
import { saveMarketPrices } from './lib/save-market-prices'
import { fetchUsdInr } from './lib/fx-rates'
import type { Account, AssetClass, BrokerageTransaction, LossEvent, Position, Snapshot, SpendTransaction, SyncRun } from './types'

ModuleRegistry.registerModules([AllCommunityModule])

const portfolioGridTheme = themeQuartz.withParams({
  accentColor: '#68d3a0',
  backgroundColor: '#0d1216',
  borderColor: '#242c33',
  browserColorScheme: 'dark',
  foregroundColor: '#cbd3d7',
  headerBackgroundColor: '#11171c',
  headerTextColor: '#78858d',
  oddRowBackgroundColor: '#0f1418',
  rowHoverColor: '#151c21',
  fontFamily: 'Manrope, sans-serif',
  fontSize: 10,
})

type HoldingGridRow = {
  id: string
  asset: string
  name: string
  account: string
  institution: string
  assetClass: string
  quantity: number
  price: number
  value: number
  pnl: number | null
  weight: number
}

type TransactionGridRow = {
  id: string
  eventTime: Date
  eventType: string
  asset: string
  quantity: number | null
  price: number | null
  amount: number | null
  realizedPnl: number | null
}

type EquityGridRow = {
  quantity: number
  symbol: string
  name: string
  venueSplit: string
  averageBuy: number | null
  currentPrice: number | null
  value: number
  pnl: number | null
  pnlPercent: number | null
  realizedPnl: number | null
  realizedPnlPercent: number | null
  allocation: number
}

const classMeta: Record<AssetClass, { label: string; color: string }> = {
  cash: { label: 'Cash', color: '#2f7d64' },
  stablecoin: { label: 'Stablecoins', color: '#75a58c' },
  equity: { label: 'Equities', color: '#c77a43' },
  crypto: { label: 'Crypto', color: '#7567a8' },
  fixed_income: { label: 'Fixed income', color: '#5c86a6' },
  gold: { label: 'Gold', color: '#bc9a47' },
  nft: { label: 'NFTs', color: '#a06072' },
  alternative: { label: 'Alternatives', color: '#75806f' },
  liability: { label: 'Liabilities', color: '#9b4b43' },
}

type View = 'overview' | 'crypto' | 'losses' | 'holdings' | 'activity' | 'risk' | 'reports'
type OverviewPanel = 'platforms' | 'allocation' | 'digital' | 'equities' | 'spending'
type DisplayCurrency = 'USD' | 'INR'
type PriceCategory = 'Equities' | 'Options' | 'Gold' | 'Crypto' | 'Other'
type CryptoRange = '3M' | '6M' | '1Y' | '3Y' | 'ALL'

const cryptoRanges: CryptoRange[] = ['3M', '6M', '1Y', '3Y', 'ALL']
type HistoryComposition = {
  platforms: Record<string, number>
  assets: Record<string, Record<string, { label: string; value: number; quantity: number }>>
}
type HistoryChartPayload = {
  points: { date: string; total: number; platforms: Record<string, number> }[]
  start: HistoryComposition
  latest: HistoryComposition
  stats: { first_date: string; last_date: string; first_total: number; last_total: number; week_count: number; previous_date: string | null; latest_change: number }
}
type HistoryChartManifest = { built_at: string; platforms: string[]; keys: Record<string, string>; max_points: number }

const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

const moneyCents = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

function formatMoney(value: number) {
  return money.format(Number.isFinite(value) ? value : 0)
}

function formatMoneyCents(value: number) {
  return moneyCents.format(Number.isFinite(value) ? value : 0)
}

function pnlPercent(pnl: number, cost: number): number | null {
  return Number.isFinite(pnl) && Number.isFinite(cost) && cost > 0 ? pnl / cost * 100 : null
}

function formatPnlPercent(value: number | null) {
  return value == null ? '—' : `${value >= 0 ? '+' : ''}${value.toFixed(2)}%`
}

function realizedPnlPercent(transactions: BrokerageTransaction[]): number | null {
  const rows = transactions.filter((transaction) => transaction.realized_pnl_usd != null)
  if (!rows.length || rows.some((row) => {
    const cost = row.metadata?.purchase_value_usd
    return cost == null || !Number.isFinite(Number(cost)) || Number(cost) < 0
  })) return null
  const cost = rows.reduce((sum, row) => sum + Number(row.metadata?.purchase_value_usd), 0)
  const pnl = rows.reduce((sum, row) => sum + Number(row.realized_pnl_usd), 0)
  return pnlPercent(pnl, cost)
}

function formatAmount(value: number) {
  return new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(value)
}

function spendCashback(transaction: SpendTransaction) {
  const value = Number(transaction.metadata?.cashback_earned || 0)
  return Number.isFinite(value) ? value : 0
}

function usdCashbackEarned(transaction: SpendTransaction) {
  return String(transaction.metadata?.cashback_currency || '').trim().toUpperCase() === 'USD' ? spendCashback(transaction) : 0
}

function spendTransactionUrl(transaction: SpendTransaction) {
  const metadata = transaction.metadata || {}
  const explicitUrl = String(metadata.explorer_url || metadata.transaction_url || '')
  if (/^https:\/\//i.test(explicitUrl)) return explicitUrl
  const transactionHash = String(metadata.transaction_hash || metadata.tx_hash || '')
  return /^0x[a-fA-F0-9]{64}$/.test(transactionHash) ? `https://blockscan.com/tx/${transactionHash}` : null
}

function canonicalCryptoSymbol(symbol: string) {
  const normalized = symbol.toUpperCase()
  if (['WBTC', 'UBTC', 'BTCB', 'BBTC'].includes(normalized)) return 'BTC'
  if (['WETH', 'STETH', 'WSTETH', 'RETH', 'WEETH', 'EETH'].includes(normalized)) return 'ETH'
  if (['XAUT0', 'XAUT'].includes(normalized)) return 'XAUT'
  if (normalized === 'RUSDC') return 'rUSDC'
  return normalized
}

function livePriceSymbol(symbol: string) {
  const normalized = symbol.toUpperCase()
  if (['WETH', 'STETH', 'WSTETH', 'RETH', 'WEETH', 'EETH'].includes(normalized)) return 'ETH'
  if (['WBTC', 'UBTC', 'BTCB', 'BBTC'].includes(normalized)) return 'BTC'
  if (normalized === 'XAUT') return 'XAUT0'
  return normalized
}


function applyCryptoQuotes(positions: Position[], prices: Awaited<ReturnType<typeof fetchLiveCryptoPrices>>, fetchedAt: string) {
  return positions.map((position) => {
    const assetClass = effectiveAssetClass(position.asset)
    if (usesStockQuotes(position.asset) || !['crypto', 'stablecoin', 'gold'].includes(assetClass) || ['WSTETH', 'RETH', 'WEETH'].includes(position.asset.symbol.toUpperCase())) return position
    const override = position.metadata.valuation_override as { price_usd?: number } | undefined
    if (typeof override?.price_usd === 'number' && Number.isFinite(override.price_usd) && override.price_usd >= 0) {
      return { ...position, price_usd: override.price_usd, value_usd: Math.round(Number(position.quantity) * override.price_usd * 100) / 100 }
    }
    const quoteSymbol = livePriceSymbol(position.asset.symbol)
    const quote = prices.get(quoteSymbol)
    if (!quote) return position
    return { ...position, price_usd: quote.price, value_usd: Math.round(Number(position.quantity) * quote.price * 100) / 100, metadata: { ...position.metadata, market_quote: { source: quote.source, kind: quote.kind, quote_symbol: quoteSymbol, fetched_at: fetchedAt } } }
  })
}

function applyStockQuotes(positions: Position[], prices: Map<string, number>, source: string, fetchedAt: string) {
  return positions.map((position) => {
    if (!usesStockQuotes(position.asset)) return position
    const symbol = canonicalEquitySymbol(position.asset.symbol)
    const price = prices.get(symbol)
    if (price == null) return position
    return { ...position, price_usd: price, value_usd: Math.round(Number(position.quantity) * price * 100) / 100, metadata: { ...position.metadata, market_quote: { source, kind: 'Live quote', quote_symbol: symbol, fetched_at: fetchedAt } } }
  })
}


function isDigitalAsset(asset: { symbol: string; asset_class: AssetClass }) {
  return ['crypto', 'stablecoin', 'nft'].includes(asset.asset_class) || ['XAUT', 'XAUT0', 'PAXG'].includes(asset.symbol.toUpperCase())
}

function canonicalEquitySymbol(symbol: string) {
  const normalized = symbol.toUpperCase()
  if (normalized === 'GOOG') return 'GOOGL'
  return normalized
}

function shortAddress(value: string) {
  const match = value.match(/0x[a-fA-F0-9]{10,}/)
  const normalized = match?.[0].toLowerCase()
  return normalized ? `${normalized.slice(0, 6)}…${normalized.slice(-4)}` : null
}

function platformIdentity(account: Pick<Account, 'name' | 'institution'>, sourceKey = '') {
  const identity = `${account.name} ${account.institution} ${sourceKey}`
  const address = shortAddress(identity)
  if (address) return address
  if (/rabby|hyperliquid/i.test(identity)) return account.name.split(' · ')[0].replace(/^Hyperliquid\s*[·:-]?\s*/i, '') || 'Self-custody'
  if (/schwab|charles/i.test(identity)) return 'Charles Schwab'
  if (/wio/i.test(identity)) return 'Wio'
  if (/xtb/i.test(identity)) return 'XTB'
  if (/binance/i.test(identity)) return 'Binance'
  if (/india|inr/i.test(identity)) return 'India cash'
  if (/ether\.fi|etherfi|gbp/i.test(identity)) return 'Ether.fi UK'
  if (/kast/i.test(identity)) return 'KAST'
  return account.institution || account.name
}

function positionPlatform(position: Position) {
  return platformIdentity(position.account, position.source_key)
}

function networkDisplayName(network: string | null) {
  if (!network) return 'Other holdings'
  const names: Record<string, string> = {
    eth: 'Ethereum', 'eth-mainnet': 'Ethereum', '1': 'Ethereum',
    arb: 'Arbitrum', 'arbitrum-mainnet': 'Arbitrum', '42161': 'Arbitrum',
    op: 'Optimism', 'optimism-mainnet': 'Optimism', '10': 'Optimism',
    'base-mainnet': 'Base', base: 'Base', '8453': 'Base',
    matic: 'Polygon', 'matic-mainnet': 'Polygon', '137': 'Polygon',
    bsc: 'BNB Chain', 'bsc-mainnet': 'BNB Chain', '56': 'BNB Chain',
    'plasma-mainnet': 'Plasma', plasma: 'Plasma', '9745': 'Plasma',
    'linea-mainnet': 'Linea', linea: 'Linea', '59144': 'Linea',
    '324': 'zkSync', 'zksync-mainnet': 'zkSync', zksync: 'zkSync',
    '143': 'Monad', monad: 'Monad', '999': 'HyperEVM', hyperevm: 'HyperEVM',
    hyperliquid: 'Hyperliquid', binance: 'Binance', wio: 'Wio', xtb: 'XTB',
  }
  return names[network.toLowerCase()] || network
}

function digitalPositionLocation(position: Position) {
  const platform = positionPlatform(position)
  if (!platform.startsWith('0x')) return platform
  const network = String(position.asset.network || 'Unknown network')
  const identity = `${position.account.name} ${position.account.institution}`.toLowerCase()
  if (identity.includes('hyperliquid')) {
    const location = identity.includes('lending') ? 'lending' : identity.includes('staking') ? 'staking' : identity.includes('vault') ? 'vault' : identity.includes('perps') ? 'perps' : 'spot'
    return `Hyperliquid ${location} · ${platform}`
  }
  const accountContext = position.account.name.split(' · ').at(-1) || ''
  const isDirectWallet = accountContext.toLowerCase() === String(position.asset.network || '').toLowerCase() || accountContext === String(position.metadata?.chain_id || '')
  const venue = isDirectWallet ? 'Wallet' : accountContext || position.account.institution || 'Wallet'
  return `${venue} · ${network} · ${platform}`
}

function cardSourceForPosition(position: Position) {
  const identity = `${position.account.name} ${position.account.institution}`.toLowerCase()
  if (/ether\.?fi/.test(identity)) return 'ether.fi'
  if (identity.includes('kast')) return 'kast'
  if (identity.includes('ethena')) return 'ethena'
  return null
}

function Login() {
  const [email, setEmail] = useState('')
  const [loginMethod, setLoginMethod] = useState<'link' | 'password'>('link')
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'verifying' | 'error'>('idle')
  const [message, setMessage] = useState('')
  const [linkSent, setLinkSent] = useState(false)
  const [signInProof, setSignInProof] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setStatus('sending')
    setMessage('')
    const redirectTo = `${window.location.origin}${import.meta.env.BASE_URL}`
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirectTo, shouldCreateUser: false },
    })
    if (error) {
      setStatus('error')
      setMessage(error.message)
      return
    }
    setStatus('sent')
    setLinkSent(true)
    setMessage('Check your newest sign-in email. Enter its code below if provided, or copy the unopened sign-in link. Requesting another email replaces the previous code or link.')
  }


  async function signInWithPassword(event: FormEvent) {
    event.preventDefault()
    const enteredPassword = password
    setPassword('')
    setStatus('verifying')
    setMessage('')
    try {
      const result = await supabase.auth.signInWithPassword({ email: email.trim(), password: enteredPassword })
      if (result.error) throw new Error(result.error.code === 'invalid_credentials' ? 'Email or password not recognized. If you have not set a password, use Set/change password in your already logged-in browser’s profile menu.' : result.error.message)
      if (!result.data.session) throw new Error('Sign-in did not create a session. Please try again.')
      setStatus('sent')
      setMessage('Signed in. Opening your portfolio…')
    } catch (failure) {
      setStatus('error')
      setMessage(failure instanceof Error ? failure.message : 'Unable to sign in. Please try again.')
    }
  }

  async function verifyHere(event: FormEvent) {
    event.preventDefault()
    const proof = signInProof.trim()
    setSignInProof('')
    setStatus('verifying')
    setMessage('')
    try {
      let result
      if (/^\d{6,10}$/.test(proof)) {
        result = await supabase.auth.verifyOtp({ email: email.trim(), token: proof, type: 'email' })
      } else {
        const link = new URL(proof)
        const expectedOrigin = new URL(import.meta.env.VITE_SUPABASE_URL).origin
        const tokenHash = link.searchParams.get('token_hash') || link.searchParams.get('token')
        const kind = link.searchParams.get('type')
        if (link.origin !== expectedOrigin || link.pathname !== '/auth/v1/verify' || !tokenHash || !['magiclink', 'email', 'signup'].includes(kind || '')) {
          throw new Error('Paste the original sign-in link from the email. If it was already opened, request a fresh link.')
        }
        result = await supabase.auth.verifyOtp({ token_hash: tokenHash, type: kind === 'magiclink' || kind === 'signup' ? kind : 'email' })
      }
      if (result.error) {
        if (result.error.code === 'otp_expired') throw new Error('This one-time code or link is expired or was already used. A link preview can use it too. Request a fresh email and use only its code, or copy its link without opening or previewing it.')
        throw new Error(result.error.message)
      }
      if (!result.data.session) throw new Error('Sign-in did not create a session. Request a fresh email and try again.')
      setStatus('sent')
      setMessage('Signed in. Opening your portfolio…')
    } catch (failure) {
      setStatus('error')
      setMessage(failure instanceof TypeError ? 'Paste the sign-in link from your email, or enter its one-time code if provided.' : failure instanceof Error ? failure.message : 'Unable to sign in. Request a fresh email link and try again.')
    }
  }

  return (
    <main className="login-shell">
      <section className="login-story">
        <div className="brand-mark"><Sparkles size={18} /> Northstar</div>
        <div className="story-copy">
          <p className="eyebrow">PRIVATE WEALTH OVERVIEW</p>
          <h1>Every account.<br />One clear direction.</h1>
          <p>Track traditional assets, digital assets and cash across every platform without losing sight of the whole.</p>
        </div>
        <div className="trust-line"><ShieldCheck size={18} /> Protected by account-level access policies</div>
      </section>
      <section className="login-panel">
        <div className="login-card">
          <p className="eyebrow">WELCOME BACK</p>
          <h2>Open your portfolio</h2>
          <p className="muted">{loginMethod === 'password' ? 'Sign in with your approved email and password directly in this app.' : 'Enter your approved email to receive a one-time sign-in link.'}</p>
          <div className="login-methods" aria-label="Sign-in method">{(['link', 'password'] as const).map((method) => <button key={method} type="button" aria-pressed={loginMethod === method} className={loginMethod === method ? 'active' : ''} onClick={() => { setLoginMethod(method); setPassword(''); setSignInProof(''); setMessage(''); setStatus('idle') }} disabled={status === 'sending' || status === 'verifying'}>{method === 'link' ? 'Email link' : 'Password'}</button>)}</div>
          <form onSubmit={loginMethod === 'password' ? signInWithPassword : submit}>
            <label htmlFor="email">Email address</label>
            <input id="email" type="email" autoComplete="username" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" required />
            {loginMethod === 'password' && <><label htmlFor="login-password">Password</label><input id="login-password" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} required /></>}
            <button className="primary-button" type="submit" disabled={status === 'sending' || status === 'verifying'}>
              {status === 'sending' ? 'Sending…' : status === 'verifying' ? 'Signing in…' : loginMethod === 'password' ? 'Sign in' : 'Send sign-in email'}
            </button>
          </form>
          {loginMethod === 'password' && <p className="fine-print">First time with a password? In your already logged-in browser, open the profile menu and choose Set/change password. Each person sets their own password.</p>}
          {loginMethod === 'link' && linkSent && <form className="installed-sign-in" onSubmit={verifyHere}>
            <p>Sign in here to keep your login in this app. Enter the code from your newest email if provided. For link-only emails, copy the link without opening or previewing it.</p>
            <label htmlFor="sign-in-proof">One-time code or unopened email link</label>
            <input id="sign-in-proof" type="text" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={signInProof} onChange={(event) => setSignInProof(event.target.value)} placeholder="Enter code or paste unopened link" required />
            <button className="primary-button" type="submit" disabled={status === 'sending' || status === 'verifying'}>{status === 'verifying' ? 'Signing in…' : 'Sign in here'}</button>
          </form>}
          {message && <div className={`form-message ${status}`}>{message}</div>}
          <p className="fine-print">Financial data is available only after authentication. The public site contains no portfolio records.</p>
        </div>
      </section>
    </main>
  )
}

function ConfigurationNotice() {
  return (
    <main className="configuration-shell">
      <div className="configuration-card">
        <div className="icon-tile"><ShieldCheck size={24} /></div>
        <p className="eyebrow">CONFIGURATION REQUIRED</p>
        <h1>Connect the private data layer</h1>
        <p>This build is healthy, but the Supabase project URL and publishable key have not been supplied to the deployment environment.</p>
        <code>VITE_SUPABASE_URL<br />VITE_SUPABASE_PUBLISHABLE_KEY</code>
      </div>
    </main>
  )
}

interface HoldingFormProps {
  accounts: Account[]
  onClose: () => void
  onSaved: () => Promise<void>
}

function HoldingForm({ accounts, onClose, onSaved }: HoldingFormProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [accountId, setAccountId] = useState(accounts[0]?.id || '')
  const [newAccount, setNewAccount] = useState('')
  const [symbol, setSymbol] = useState('')
  const [name, setName] = useState('')
  const [assetClass, setAssetClass] = useState<AssetClass>('cash')
  const [quantity, setQuantity] = useState('')
  const [price, setPrice] = useState('1')
  const [costBasis, setCostBasis] = useState('')

  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const { data: auth } = await supabase.auth.getUser()
    const ownerId = auth.user?.id
    if (!ownerId) {
      setError('Your session has expired. Please sign in again.')
      setBusy(false)
      return
    }

    let selectedAccountId = accountId
    if (!selectedAccountId && newAccount.trim()) {
      const { data, error: accountError } = await supabase
        .from('accounts')
        .insert({
          owner_id: ownerId,
          name: newAccount.trim(),
          institution: newAccount.trim(),
          account_type: 'manual',
          currency: 'USD',
          source: 'manual',
        })
        .select('id')
        .single()
      if (accountError) {
        setError(accountError.message)
        setBusy(false)
        return
      }
      selectedAccountId = data.id
    }

    if (!selectedAccountId) {
      setError('Choose an account or create a new one.')
      setBusy(false)
      return
    }

    const normalizedSymbol = symbol.trim().toUpperCase()
    const { data: existingAsset } = await supabase
      .from('assets')
      .select('id')
      .eq('owner_id', ownerId)
      .eq('symbol', normalizedSymbol)
      .is('network', null)
      .maybeSingle()

    let assetId = existingAsset?.id
    if (!assetId) {
      const { data, error: assetError } = await supabase
        .from('assets')
        .insert({
          owner_id: ownerId,
          symbol: normalizedSymbol,
          name: name.trim() || normalizedSymbol,
          asset_class: assetClass,
          currency: 'USD',
        })
        .select('id')
        .single()
      if (assetError) {
        setError(assetError.message)
        setBusy(false)
        return
      }
      assetId = data.id
    }

    const quantityNumber = Number(quantity)
    const priceNumber = Number(price)
    const { error: positionError } = await supabase.from('positions').insert({
      owner_id: ownerId,
      account_id: selectedAccountId,
      asset_id: assetId,
      quantity: quantityNumber,
      price_usd: priceNumber,
      value_usd: quantityNumber * priceNumber,
      cost_basis_usd: costBasis ? Number(costBasis) : null,
      source_key: `manual:${selectedAccountId}:${assetId}:${Date.now()}`,
      as_of: new Date().toISOString(),
    })
    if (positionError) {
      setError(positionError.message)
      setBusy(false)
      return
    }
    await onSaved()
    onClose()
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="add-holding-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-header">
          <div><p className="eyebrow">MANUAL POSITION</p><h2 id="add-holding-title">Add a holding</h2></div>
          <button className="icon-button" onClick={onClose} aria-label="Close"><X size={19} /></button>
        </div>
        <form className="holding-form" onSubmit={save}>
          <label>Account
            <select value={accountId} onChange={(event) => setAccountId(event.target.value)}>
              <option value="">Create a new account</option>
              {accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
            </select>
          </label>
          {!accountId && <label>New account name<input value={newAccount} onChange={(event) => setNewAccount(event.target.value)} placeholder="e.g. Wio Cash" required /></label>}
          <div className="form-grid">
            <label>Symbol<input value={symbol} onChange={(event) => setSymbol(event.target.value)} placeholder="USD" required /></label>
            <label>Asset class
              <select value={assetClass} onChange={(event) => setAssetClass(event.target.value as AssetClass)}>
                {Object.entries(classMeta).map(([key, meta]) => <option key={key} value={key}>{meta.label}</option>)}
              </select>
            </label>
          </div>
          <label>Asset name<input value={name} onChange={(event) => setName(event.target.value)} placeholder="US Dollar" /></label>
          <div className="form-grid">
            <label>Quantity<input type="number" step="any" min="0" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></label>
            <label>Price in USD<input type="number" step="any" min="0" value={price} onChange={(event) => setPrice(event.target.value)} required /></label>
          </div>
          <label>Total cost basis (optional)<input type="number" step="any" min="0" value={costBasis} onChange={(event) => setCostBasis(event.target.value)} /></label>
          {error && <div className="form-message error">{error}</div>}
          <div className="modal-actions">
            <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
            <button type="submit" className="primary-button compact" disabled={busy}>{busy ? 'Saving…' : 'Save holding'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}

function Dashboard({ session }: { session: Session }) {
  const [view, setView] = useState<View>(() => window.location.hash === '#reports' ? 'reports' : window.location.hash === '#risk' ? 'risk' : 'overview')
  const [riskRefreshToken, setRiskRefreshToken] = useState(0)
  const [mobileNav, setMobileNav] = useState(false)
  const [profileOpen, setProfileOpen] = useState(false)
  const [showPasswordSettings, setShowPasswordSettings] = useState(false)
  const [positions, setPositions] = useState<Position[]>([])
  const [accounts, setAccounts] = useState<Account[]>([])
  const [snapshots, setSnapshots] = useState<Array<Pick<Snapshot, 'snapshot_date' | 'total_value_usd'>>>([])
  const [historyPayload, setHistoryPayload] = useState<HistoryChartPayload | null>(null)
  const [selectedHistoryDate, setSelectedHistoryDate] = useState<string | null>(null)
  const [selectedHistoryComposition, setSelectedHistoryComposition] = useState<HistoryComposition | null>(null)
  const [compositionLoading, setCompositionLoading] = useState(false)
  const [compositionError, setCompositionError] = useState('')
  const compositionAbortRef = useRef<AbortController | null>(null)
  const compositionCacheRef = useRef(new Map<string, HistoryComposition>())

  const [historyManifest, setHistoryManifest] = useState<HistoryChartManifest | null>(null)
  const historyManifestRef = useRef<HistoryChartManifest | null>(null)
  const historyCacheRef = useRef(new Map<string, HistoryChartPayload>())
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const historyAbortRef = useRef<AbortController | null>(null)
  const loadAbortRef = useRef<AbortController | null>(null)
  const [syncRuns, setSyncRuns] = useState<SyncRun[]>([])
  const [brokerageTransactions, setBrokerageTransactions] = useState<BrokerageTransaction[]>([])
  const [spendTransactions, setSpendTransactions] = useState<SpendTransaction[]>([])
  const [lossEvents, setLossEvents] = useState<LossEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [showHoldingForm, setShowHoldingForm] = useState(false)
  const [expandedDigital, setExpandedDigital] = useState<string | null>(null)
  const [goalsHost, setGoalsHost] = useState<HTMLDivElement | null>(null)
  const [expandedEquity, setExpandedEquity] = useState<string | null>(null)
  const [selectedAllocation, setSelectedAllocation] = useState<AssetClass | null>(null)
  const [selectedPlatform, setSelectedPlatform] = useState<string | null>(null)
  const platformTriggerRef = useRef<HTMLButtonElement | null>(null)
  const closePlatformDetail = useCallback(() => {
    setSelectedPlatform(null)
    window.requestAnimationFrame(() => platformTriggerRef.current?.focus())
  }, [])
  useEffect(() => {
    if (!selectedPlatform) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePlatformDetail()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedPlatform, closePlatformDetail])
  const [selectedBrokerDetail, setSelectedBrokerDetail] = useState<{ symbol: string; venue: string } | null>(null)
  const [brokerFullscreen, setBrokerFullscreen] = useState(false)
  const [expandedPanel, setExpandedPanel] = useState<OverviewPanel | null>(null)
  const [compactStocks, setCompactStocks] = useState(() => window.matchMedia('(max-width: 700px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(max-width: 700px)')
    const update = () => setCompactStocks(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  const cardMonthDialogRef = useRef<HTMLDialogElement | null>(null)
  const [spendMonth, setSpendMonth] = useState(new Date().toISOString().slice(0, 7))
  const [selectedCardSources, setSelectedCardSources] = useState(['ether.fi', 'kast', 'ethena'])
  const [selectedActivityTypes, setSelectedActivityTypes] = useState(['purchase', 'refund', 'cashback'])
  const [displayCurrency, setDisplayCurrency] = useState<DisplayCurrency>(() => localStorage.getItem('northstar-currency') === 'INR' ? 'INR' : 'USD')
  const [cryptoRange, setCryptoRange] = useState<CryptoRange>('1Y')
  const [selectedCryptoPlatform, setSelectedCryptoPlatform] = useState('all')
  const [lastLivePriceAt, setLastLivePriceAt] = useState<Date | null>(null)
  const [livePriceDelayed, setLivePriceDelayed] = useState(false)
  const [lastStockPriceAt, setLastStockPriceAt] = useState<Date | null>(null)
  const [stockPriceError, setStockPriceError] = useState('')
  const stockQuoteAbortRef = useRef<AbortController | null>(null)
  const cryptoQuoteAbortRef = useRef<AbortController | null>(null)
  const [showPrices, setShowPrices] = useState(false)
  const [showPortfolioHistory, setShowPortfolioHistory] = useState(false)
  const portfolioHistoryDialogRef = useRef<HTMLDialogElement | null>(null)
  useEffect(() => {
    const dialog = portfolioHistoryDialogRef.current
    if (!dialog) return
    if (showPortfolioHistory && !dialog.open) dialog.showModal()
    if (!showPortfolioHistory && dialog.open) dialog.close()
  }, [showPortfolioHistory])
  const [priceSearch, setPriceSearch] = useState('')
  const [priceRefreshBusy, setPriceRefreshBusy] = useState(false)
  const priceSaveBusyRef = useRef(false)
  const [priceSaveStatus, setPriceSaveStatus] = useState('')
  const priceDialogRef = useRef<HTMLDialogElement | null>(null)
  useEffect(() => {
    const dialog = priceDialogRef.current
    if (!dialog) return
    if (showPrices && !dialog.open) dialog.showModal()
    if (!showPrices && dialog.open) dialog.close()
  }, [showPrices])

  const [stockPriceDelayed, setStockPriceDelayed] = useState(false)
  const positionsRef = useRef<Position[]>([])
  const [fxQuote, setFxQuote] = useState<{ rate: number; date: string; fetchedAt: string } | null>(null)
  const [fxError, setFxError] = useState('')
  const fxAbortRef = useRef<AbortController | null>(null)
  const refreshFxRate = useCallback(async () => {
    if (fxAbortRef.current) return
    const controller = new AbortController()
    fxAbortRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 15000)
    try {
      const quote = await fetchUsdInr(controller.signal)
      if (fxAbortRef.current !== controller) return
      setFxQuote(quote)
      setFxError('')
    } catch (failure) {
      if (fxAbortRef.current === controller) setFxError(controller.signal.aborted ? 'USD/INR update timed out; showing the last available rate.' : failure instanceof Error ? failure.message : 'Unable to refresh USD/INR.')
    } finally {
      window.clearTimeout(timeout)
      if (fxAbortRef.current === controller) fxAbortRef.current = null
    }
  }, [])
  useEffect(() => {
    const resume = () => { if (document.visibilityState === 'visible') void refreshFxRate() }
    void refreshFxRate()
    const timer = window.setInterval(resume, 300000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      const controller = fxAbortRef.current
      fxAbortRef.current = null
      controller?.abort()
    }
  }, [refreshFxRate])
  useEffect(() => { if (showPrices) void refreshFxRate() }, [showPrices, refreshFxRate])

  const inrPerUsd = useMemo(() => {
    const indiaPosition = positions.find((position) => position.source_key === 'india:inr')
    const quantity = Number(indiaPosition?.quantity || 0)
    const value = Number(indiaPosition?.value_usd || 0)
    return quantity > 0 && value > 0 ? quantity / value : 95.13
  }, [positions])
  const currencyFormatter = useMemo(() => new Intl.NumberFormat(displayCurrency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: displayCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }), [displayCurrency])
  const currencyFormatterCents = useMemo(() => new Intl.NumberFormat(displayCurrency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency',
    currency: displayCurrency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }), [displayCurrency])
  const displayRate = displayCurrency === 'INR' ? inrPerUsd : 1
  const compactCurrencyFormatter = useMemo(() => new Intl.NumberFormat(displayCurrency === 'INR' ? 'en-IN' : 'en-US', { style: 'currency', currency: displayCurrency, notation: 'compact', maximumFractionDigits: 1 }), [displayCurrency])
  const formatMoney = useCallback((value: number) => currencyFormatter.format((Number.isFinite(value) ? value : 0) * displayRate), [currencyFormatter, displayRate])
  const formatMoneyCents = useCallback((value: number) => currencyFormatterCents.format((Number.isFinite(value) ? value : 0) * displayRate), [currencyFormatterCents, displayRate])
  const formatCompactMoney = useCallback((value: number) => compactCurrencyFormatter.format((Number.isFinite(value) ? value : 0) * displayRate), [compactCurrencyFormatter, displayRate])

  useEffect(() => { localStorage.setItem('northstar-currency', displayCurrency) }, [displayCurrency])

  const load = useCallback(async (refreshQuotes = true) => {
    loadAbortRef.current?.abort()
    cryptoQuoteAbortRef.current?.abort()
    cryptoQuoteAbortRef.current = null
    stockQuoteAbortRef.current?.abort()
    stockQuoteAbortRef.current = null
    const controller = new AbortController()
    loadAbortRef.current = controller
    setLoading(true)
    setError('')
    const timeout = window.setTimeout(() => {
      if (loadAbortRef.current !== controller) return
      setError('Loading took too long. Please refresh to try again.')
      setLoading(false)
      controller.abort()
    }, 30000)
    try {
      const [positionsResult, accountsResult, snapshotsResult, syncRunsResult, brokerageResult, spendResult, lossEventsResult] = await Promise.all([
        supabase.from('positions').select('*, account:accounts(*), asset:assets(*)').order('value_usd', { ascending: false }).abortSignal(controller.signal).then(async (result) => {
          if (!controller.signal.aborted) {
            if (result.error) setError(result.error.message)
            else {
              // Publish holdings only after both opening quote attempts settle. Saved
              // import marks are a fallback, not the first displayed valuation.
              const loadedPositions = (result.data || []) as unknown as Position[]
              let valuedPositions = loadedPositions
              if (refreshQuotes) {
                const symbols = [...new Set(loadedPositions.filter((position) => usesStockQuotes(position.asset)).map((position) => canonicalEquitySymbol(position.asset.symbol)))]
                const quoteSignal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)])
                const [cryptoResult, stockResult] = await Promise.allSettled([
                  fetchLiveCryptoPrices(quoteSignal),
                  symbols.length ? fetchStockPrices(symbols, quoteSignal) : Promise.resolve(null),
                ])
                if (controller.signal.aborted) return result
                const fetchedAt = new Date().toISOString()
                if (cryptoResult.status === 'fulfilled') {
                  valuedPositions = applyCryptoQuotes(valuedPositions, cryptoResult.value, fetchedAt)
                  setLastLivePriceAt(new Date(fetchedAt))
                  setLivePriceDelayed(false)
                } else {
                  setLivePriceDelayed(true)
                }
                if (stockResult.status === 'fulfilled') {
                  if (stockResult.value) {
                    const { prices, source } = stockResult.value
                    valuedPositions = applyStockQuotes(valuedPositions, prices, source, fetchedAt)
                    const missing = symbols.filter((symbol) => !prices.has(symbol))
                    setLastStockPriceAt(new Date(fetchedAt))
                    setStockPriceDelayed(missing.length > 0)
                    setStockPriceError(missing.length ? `No quote for ${missing.join(', ')}. Other stocks updated.` : '')
                  }
                } else {
                  setStockPriceDelayed(true)
                  setStockPriceError(stockResult.reason instanceof Error ? stockResult.reason.message : 'Stock prices unavailable. Tap Retry.')
                }
              }
              positionsRef.current = valuedPositions
              setPositions(valuedPositions)
            }
            setLoading(false)
          }
          return result
        }),
        supabase.from('accounts').select('*').order('name').abortSignal(controller.signal),
        supabase.from('portfolio_snapshots').select('snapshot_date,total_value_usd').gte('snapshot_date', new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10)).order('snapshot_date', { ascending: true }).limit(367).abortSignal(controller.signal),
        supabase.from('sync_runs').select('id,source,status,records_written,message,started_at,finished_at').order('started_at', { ascending: false }).limit(20).abortSignal(controller.signal),
        supabase.from('brokerage_transactions').select('id,event_time,event_type,quantity,price_usd,amount_usd,realized_pnl_usd,metadata,account:accounts(name,institution),asset:assets(symbol,name)').order('event_time', { ascending: false }).limit(1000).abortSignal(controller.signal),
        supabase.from('spend_transactions').select('id,source,occurred_at,merchant,description,amount_usd,category,status,transaction_type,metadata').order('occurred_at', { ascending: false }).limit(5000).abortSignal(controller.signal),
        supabase.from('loss_events').select('id,event_key,event_at,date_precision,title,category,status,loss_low_usd,loss_high_usd,details').order('event_at', { ascending: false, nullsFirst: false }).abortSignal(controller.signal),
      ])
      if (controller.signal.aborted) return
      const failure = positionsResult.error || accountsResult.error || snapshotsResult.error || syncRunsResult.error || brokerageResult.error || spendResult.error || lossEventsResult.error
      if (failure) setError(failure.message)
      setAccounts((accountsResult.data || []) as Account[])
      setSnapshots((snapshotsResult.data || []) as Array<Pick<Snapshot, 'snapshot_date' | 'total_value_usd'>>)
      setSyncRuns((syncRunsResult.data || []) as SyncRun[])
      setBrokerageTransactions((brokerageResult.data || []) as unknown as BrokerageTransaction[])
      setSpendTransactions((spendResult.data || []) as SpendTransaction[])
      setLossEvents((lossEventsResult.data || []) as LossEvent[])
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load portfolio. Please refresh to try again.')
    } finally {
      window.clearTimeout(timeout)
      if (loadAbortRef.current === controller) {
        loadAbortRef.current = null
        setLoading(false)
      }
    }
  }, [])

  const loadHistory = useCallback(async (force = false) => {
    historyAbortRef.current?.abort()
    const controller = new AbortController()
    historyAbortRef.current = controller
    setHistoryLoading(true)
    setHistoryError('')
    setHistoryPayload(null)
    compositionAbortRef.current?.abort()
    setSelectedHistoryDate(null)
    setSelectedHistoryComposition(null)
    setCompositionLoading(false)
    setCompositionError('')
    const timeout = window.setTimeout(() => {
      if (historyAbortRef.current !== controller) return
      setHistoryError('History loading took too long. Please retry.')
      setHistoryLoading(false)
      controller.abort()
    }, 30000)
    try {
      let manifest = historyManifestRef.current
      if (force || !manifest) {
        const result = await supabase.from('assets').select('manifest:metadata->manifest').eq('symbol', '_HISTORY_CHART_CACHE').eq('network', 'chart-cache:v1').abortSignal(controller.signal).single()
        if (controller.signal.aborted) return
        if (result.error) throw new Error(result.error.message)
        manifest = result.data.manifest as unknown as HistoryChartManifest
        if (!manifest?.keys) throw new Error('History summary is unavailable. Please retry after the next import.')
        if (force || manifest.built_at !== historyManifestRef.current?.built_at) historyCacheRef.current.clear()
        historyManifestRef.current = manifest
        setHistoryManifest(manifest)
      }
      const scope = manifest.keys[selectedCryptoPlatform]
      if (!scope) throw new Error('This wallet history is unavailable. Select another wallet or refresh.')
      const key = `${scope}:${cryptoRange}`
      let payload = historyCacheRef.current.get(key)
      if (!payload) {
        // Supabase projects just the selected summary, never the raw history.
        const result = await supabase.from('assets').select(`chart:metadata->datasets->${scope}->r_${cryptoRange}`).eq('symbol', '_HISTORY_CHART_CACHE').eq('network', 'chart-cache:v1').abortSignal(controller.signal).single()
        if (controller.signal.aborted) return
        if (result.error) throw new Error(result.error.message)
        payload = (result.data as unknown as { chart: HistoryChartPayload }).chart
        if (!payload?.points || payload.points.length > 200) throw new Error('Invalid chart summary. Please refresh.')
        historyCacheRef.current.set(key, payload)
      }
      setHistoryPayload(payload)
    } catch (failure) {
      if (!controller.signal.aborted) setHistoryError(failure instanceof Error ? failure.message : 'Unable to load wallet history.')
    } finally {
      window.clearTimeout(timeout)
      if (historyAbortRef.current === controller) {
        historyAbortRef.current = null
        setHistoryLoading(false)
      }
    }
  }, [cryptoRange, selectedCryptoPlatform])

  const selectHistoryPoint = useCallback(async (date: string | null) => {
    compositionAbortRef.current?.abort()
    setSelectedHistoryDate(date)
    setSelectedHistoryComposition(null)
    setCompositionError('')
    setCompositionLoading(false)
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
    const cacheKey = `${historyManifestRef.current?.built_at}:${date}`
    const cached = compositionCacheRef.current.get(cacheKey)
    if (cached) { setSelectedHistoryComposition(cached); return }
    const controller = new AbortController()
    compositionAbortRef.current = controller
    setCompositionLoading(true)
    const timeout = window.setTimeout(() => {
      if (compositionAbortRef.current === controller) {
        setCompositionError('Snapshot loading took too long. Select the date to retry.')
        setCompositionLoading(false)
        controller.abort()
      }
    }, 30000)
    try {
      const key = `d_${date.replaceAll('-', '_')}`
      // Fetch only this point's summarized composition, never raw snapshots.
      const result = await supabase.from('assets').select(`composition:metadata->compositions->${key}`).eq('symbol', '_HISTORY_CHART_CACHE').eq('network', 'chart-cache:v1').abortSignal(controller.signal).single()
      if (controller.signal.aborted) return
      if (result.error) throw new Error(result.error.message)
      const composition = (result.data as unknown as { composition: HistoryComposition }).composition
      if (!composition?.assets || !composition.platforms) throw new Error('This snapshot composition is unavailable. Refresh history to retry.')
      compositionCacheRef.current.set(cacheKey, composition)
      setSelectedHistoryComposition(composition)
    } catch (failure) {
      if (!controller.signal.aborted) setCompositionError(failure instanceof Error ? failure.message : 'Unable to load snapshot composition.')
    } finally {
      window.clearTimeout(timeout)
      if (compositionAbortRef.current === controller) {
        compositionAbortRef.current = null
        setCompositionLoading(false)
      }
    }
  }, [])
  useEffect(() => () => compositionAbortRef.current?.abort(), [])


  useEffect(() => {
    void load()
    return () => loadAbortRef.current?.abort()
  }, [load])
  useEffect(() => {
    if (view === 'crypto') void loadHistory()
    return () => {
      historyAbortRef.current?.abort()
      setHistoryLoading(false)
    }
  }, [view, loadHistory])
  useEffect(() => { positionsRef.current = positions }, [positions])

  const refreshLiveCryptoPrices = useCallback(async () => {
    if (priceSaveBusyRef.current || cryptoQuoteAbortRef.current || loadAbortRef.current || !positionsRef.current.length) return
    const controller = new AbortController()
    cryptoQuoteAbortRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 12000)
    try {
      const prices = await fetchLiveCryptoPrices(controller.signal)
      if (cryptoQuoteAbortRef.current !== controller) return
      const fetchedAt = new Date().toISOString()
      setPositions((current) => applyCryptoQuotes(current, prices, fetchedAt))
      setLastLivePriceAt(new Date())
      setLivePriceDelayed(false)
    } catch {
      if (cryptoQuoteAbortRef.current === controller) setLivePriceDelayed(true)
    } finally {
      window.clearTimeout(timeout)
      if (cryptoQuoteAbortRef.current === controller) cryptoQuoteAbortRef.current = null
    }
  }, [])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible' && !loadAbortRef.current && positionsRef.current.length) void refreshLiveCryptoPrices()
    }, 5000)
    return () => {
      window.clearInterval(timer)
      cryptoQuoteAbortRef.current?.abort()
      cryptoQuoteAbortRef.current = null
    }
  }, [refreshLiveCryptoPrices])

  const refreshStockPrices = useCallback(async () => {
    if (priceSaveBusyRef.current || stockQuoteAbortRef.current || loadAbortRef.current) return
    const symbols = [...new Set(positionsRef.current
      .filter((position) => usesStockQuotes(position.asset))
      .map((position) => canonicalEquitySymbol(position.asset.symbol)))]
    if (!symbols.length) return
    const controller = new AbortController()
    stockQuoteAbortRef.current = controller
    const timeout = window.setTimeout(() => controller.abort(), 20000)
    try {
      const { prices, source } = await fetchStockPrices(symbols, controller.signal)
      if (stockQuoteAbortRef.current !== controller) return
      const fetchedAt = new Date().toISOString()
      setPositions((current) => applyStockQuotes(current, prices, source, fetchedAt))
      const missing = symbols.filter((symbol) => !prices.has(symbol))
      setLastStockPriceAt(new Date(fetchedAt))
      setStockPriceDelayed(missing.length > 0)
      setStockPriceError(missing.length ? `No quote for ${missing.join(', ')}. Other stocks updated.` : '')
    } catch (failure) {
      if (stockQuoteAbortRef.current !== controller) return
      setStockPriceDelayed(true)
      setStockPriceError(controller.signal.aborted ? 'Stock quote request timed out. Tap Retry.' : failure instanceof Error ? failure.message : 'Could not reach the stock price feed.')
    } finally {
      window.clearTimeout(timeout)
      if (stockQuoteAbortRef.current === controller) stockQuoteAbortRef.current = null
    }
  }, [])

  useEffect(() => {
    const resume = () => { if (document.visibilityState === 'visible') void refreshStockPrices() }
    const timer = window.setInterval(resume, 60000)
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('focus', resume)
    window.addEventListener('online', resume)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('focus', resume)
      window.removeEventListener('online', resume)
      const controller = stockQuoteAbortRef.current
      stockQuoteAbortRef.current = null
      controller?.abort()
    }
  }, [refreshStockPrices])

  const assetPriceRows = useMemo(() => {
    const grouped = new Map<string, { id: string; symbol: string; category: PriceCategory; price: number; fetchedAt: number; priority: number }>()
    positions.forEach((position) => {
      const quote = position.metadata.market_quote as { fetched_at?: string } | undefined
      const override = position.metadata.valuation_override as { price_usd?: number; effective_at?: string } | undefined
      const isOverride = typeof override?.price_usd === 'number' && Number.isFinite(override.price_usd) && override.price_usd >= 0
      const symbol = position.asset.symbol.toUpperCase()
      const category: PriceCategory = position.metadata.instrument_type === 'option' || /\b\d{2}\/\d{2}\/\d{4}\s+[\d.]+\s+[CP]$/.test(symbol)
        ? 'Options' : effectiveAssetClass(position.asset) === 'gold' ? 'Gold' : effectiveAssetClass(position.asset) === 'equity' ? 'Equities' : isDigitalAsset(position.asset) ? 'Crypto' : 'Other'
      const key = `${category}:${symbol}`
      const price = isOverride ? override.price_usd! : symbol === 'INR' && fxQuote ? 1 / fxQuote.rate : Number(position.price_usd)
      const priority = isOverride ? 3 : quote || (symbol === 'INR' && fxQuote) ? 2 : 1
      const fetchedAt = Date.parse((isOverride ? override.effective_at : symbol === 'INR' && fxQuote ? fxQuote.fetchedAt : quote?.fetched_at) || position.as_of) || 0
      const previous = grouped.get(key)
      if (!previous || priority > previous.priority || (priority === previous.priority && fetchedAt > previous.fetchedAt)) {
        grouped.set(key, { id: key, symbol, category, price, fetchedAt, priority })
      }
    })
    return [...grouped.values()].sort((a, b) => a.symbol.localeCompare(b.symbol))
  }, [positions, fxQuote])
  const visibleAssetPriceRows = assetPriceRows.filter((row) => (row.symbol === 'INR' ? 'USD/INR' : row.symbol).toLowerCase().includes(priceSearch.toLowerCase()))
  const assetPriceSections = (['Equities', 'Options', 'Gold', 'Crypto', 'Other'] as const)
    .map((category) => ({ category, rows: visibleAssetPriceRows.filter((row) => row.category === category) }))
    .filter((section) => section.rows.length > 0)
  const refreshDisplayedPrices = async () => {
    if (priceSaveBusyRef.current || loading || loadAbortRef.current) return
    cryptoQuoteAbortRef.current?.abort()
    cryptoQuoteAbortRef.current = null
    stockQuoteAbortRef.current?.abort()
    stockQuoteAbortRef.current = null
    priceSaveBusyRef.current = true
    setPriceRefreshBusy(true)
    setPriceSaveStatus('Fetching prices…')
    try {
      const { data, error: readError } = await supabase.from('positions').select('*, account:accounts(*), asset:assets(*)').abortSignal(AbortSignal.timeout(15000))
      if (readError) throw readError
      const saved = (data || []) as unknown as Position[]
      if (!saved.some((position) => position.owner_id === session.user.id)) throw new Error('Only the portfolio owner can save prices.')
      const symbols = [...new Set(saved.filter((position) => usesStockQuotes(position.asset)).map((position) => canonicalEquitySymbol(position.asset.symbol)))]
      const signal = AbortSignal.timeout(20000)
      const [crypto, stocks, fx] = await Promise.allSettled([
        fetchLiveCryptoPrices(signal),
        symbols.length ? fetchStockPrices(symbols, signal) : Promise.resolve(null),
        fetchUsdInr(signal),
      ])
      const fetchedAt = new Date().toISOString()
      if (crypto.status === 'fulfilled') { setLastLivePriceAt(new Date(fetchedAt)); setLivePriceDelayed(false) }
      else setLivePriceDelayed(true)
      if (stocks.status === 'fulfilled' && stocks.value) {
        setLastStockPriceAt(new Date(fetchedAt))
        const missing = symbols.filter((symbol) => !stocks.value!.prices.has(symbol))
        setStockPriceDelayed(missing.length > 0)
        setStockPriceError(missing.length ? `No quote for ${missing.join(', ')}.` : '')
      } else if (stocks.status === 'rejected') {
        setStockPriceDelayed(true)
        setStockPriceError(stocks.reason instanceof Error ? stocks.reason.message : 'Stock feed unavailable.')
      }
      if (fx.status === 'fulfilled') { setFxQuote(fx.value); setFxError('') }
      else setFxError('USD/INR unavailable; keeping the last saved rate.')
      setPriceSaveStatus('Saving prices…')
      const result = await saveMarketPrices(supabase, saved, session.user.id, {
        crypto: crypto.status === 'fulfilled' ? crypto.value : new Map(),
        stocks: stocks.status === 'fulfilled' && stocks.value ? stocks.value.prices : new Map(),
        stockSource: stocks.status === 'fulfilled' && stocks.value ? stocks.value.source : '',
        fx: fx.status === 'fulfilled' ? fx.value : null,
        fetchedAt,
      })
      await load(false)
      setPriceSaveStatus(`Saved ${result.saved} prices to Supabase at ${new Date().toLocaleTimeString()}.${result.failed ? ` ${result.failed} could not be saved; retry.` : ''}${result.unavailable.length ? ` Kept saved prices for ${result.unavailable.join(', ')}.` : ''}`)
    } catch (failure) {
      setPriceSaveStatus(`Price update failed: ${failure instanceof Error ? failure.message : 'Unable to save prices.'}`)
    } finally {
      priceSaveBusyRef.current = false
      setPriceRefreshBusy(false)
    }
  }
  const formatUnitPrice = (value: number) => !Number.isFinite(value) ? 'Unavailable' : value > 0 && value < 0.000001 ? `$${value.toPrecision(5)}` : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: value < 1 ? 10 : value < 100 ? 6 : 2 }).format(value)

  const total = useMemo(() => positions.reduce((sum, position) => sum + Number(position.value_usd), 0), [positions])
  const latestPortfolioSnapshot = snapshots[snapshots.length - 1]
  const snapshotChange = latestPortfolioSnapshot && Number.isFinite(Number(latestPortfolioSnapshot.total_value_usd))
    ? total - Number(latestPortfolioSnapshot.total_value_usd) : null
  const snapshotChangePercent = snapshotChange == null ? null : pnlPercent(snapshotChange, Number(latestPortfolioSnapshot.total_value_usd))
  const allocation = useMemo(() => {
    const grouped = new Map<string, { value: number; pricedValue: number; cost: number; knownPositions: number; positions: number }>()
    positions.forEach((position) => {
      const assetClass = effectiveAssetClass(position.asset)
      const group = grouped.get(assetClass) || { value: 0, pricedValue: 0, cost: 0, knownPositions: 0, positions: 0 }
      const value = Number(position.value_usd)
      const cost = position.cost_basis_usd == null ? null : Number(position.cost_basis_usd)
      group.value += value
      group.positions++
      if (cost != null && Number.isFinite(cost) && cost >= 0) {
        group.pricedValue += value
        group.cost += cost
        group.knownPositions++
      }
      grouped.set(assetClass, group)
    })
    return Object.entries(classMeta).map(([key, meta]) => {
      const group = grouped.get(key) || { value: 0, pricedValue: 0, cost: 0, knownPositions: 0, positions: 0 }
      const pnl = group.knownPositions ? group.pricedValue - group.cost : null
      return { key, ...meta, ...group, pnl, pnlPercent: pnl == null ? null : pnlPercent(pnl, group.cost), hasMissingCost: group.knownPositions < group.positions }
    }).filter((item) => item.value > 0)
  }, [positions])
  const allocationReturnLabel = (item: typeof allocation[number]) => item.knownPositions === 0 ? 'Cost pending' : `P/L ${formatPnlPercent(item.pnlPercent)}`
  const allocationReturnTitle = (item: typeof allocation[number]) => item.knownPositions === 0
    ? 'Purchase costs are not available for this category.'
    : `Unrealized P/L ${formatMoney(item.pnl ?? 0)} divided by ${formatMoney(item.cost)} recorded purchase cost.${item.hasMissingCost ? ' Known costs only; positions without cost are excluded.' : ''}`
  const liquid = allocation.filter((item) => ['cash', 'stablecoin'].includes(item.key)).reduce((sum, item) => sum + item.value, 0)
  const allocationArcs = allocation.map((item, index) => ({
    ...item,
    percent: total ? (item.value / total) * 100 : 0,
    offset: -(total ? (allocation.slice(0, index).reduce((sum, entry) => sum + entry.value, 0) / total) * 100 : 0),
  }))
  const equities = allocation.find((item) => item.key === 'equity')?.value || 0
  const crypto = allocation.filter((item) => ['crypto', 'nft'].includes(item.key)).reduce((sum, item) => sum + item.value, 0)
  const allocationBreakdowns = useMemo(() => {
    const classes = new Map<AssetClass, Map<string, number>>()
    positions.forEach((position) => {
      const assetClass = effectiveAssetClass(position.asset)
      const platforms = classes.get(assetClass) || new Map<string, number>()
      const location = digitalPositionLocation(position)
      const platform = isDigitalAsset(position.asset) || assetClass === 'gold' ? `${canonicalCryptoSymbol(position.asset.symbol)} · ${location}` : location
      platforms.set(platform, (platforms.get(platform) || 0) + Number(position.value_usd))
      classes.set(assetClass, platforms)
    })
    return classes
  }, [positions])
  const selectedAllocationItem = allocation.find((item) => item.key === selectedAllocation)
  const selectedAllocationPlatforms = selectedAllocation
    ? [...(allocationBreakdowns.get(selectedAllocation)?.entries() || [])].sort((a, b) => b[1] - a[1])
    : []
  const platformTotals = useMemo(() => {
    const grouped = new Map<string, number>()
    positions.forEach((position) => {
      const platform = positionPlatform(position)
      grouped.set(platform, (grouped.get(platform) || 0) + Number(position.value_usd))
    })
    return [...grouped.entries()].map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value)
  }, [positions])
  const selectedPlatformDetail = useMemo(() => {
    if (!selectedPlatform) return null
    const matching = positions.filter((position) => positionPlatform(position) === selectedPlatform)
    const networks = new Map<string, { name: string; value: number; positions: Position[] }>()
    matching.forEach((position) => {
      const name = networkDisplayName(position.asset.network)
      const network = networks.get(name) || { name, value: 0, positions: [] }
      network.value += Number(position.value_usd)
      network.positions.push(position)
      networks.set(name, network)
    })
    return {
      value: matching.reduce((sum, position) => sum + Number(position.value_usd), 0),
      count: matching.length,
      networks: [...networks.values()].map((network) => ({ ...network, positions: network.positions.sort((a, b) => Number(b.value_usd) - Number(a.value_usd)) })).sort((a, b) => b.value - a.value),
    }
  }, [positions, selectedPlatform])
  const equityPositions = positions.filter((position) => effectiveAssetClass(position.asset) === 'equity')
  const cryptoExposure = useMemo(() => {
    const grouped = new Map<string, { symbol: string; name: string; value: number; quantity: number; pricedCost: number; pricedValue: number; pricedQuantity: number; writtenDown: boolean; breakdown: Map<string, { value: number; quantity: number; costBasis: number; pricedValue: number; pricedQuantity: number }> }>()
    positions.filter((position) => ['crypto', 'stablecoin'].includes(effectiveAssetClass(position.asset))).forEach((position) => {
      const symbol = canonicalCryptoSymbol(position.asset.symbol)
      const current = grouped.get(symbol) || { symbol, name: position.asset.name, value: 0, quantity: 0, pricedCost: 0, pricedValue: 0, pricedQuantity: 0, writtenDown: false, breakdown: new Map<string, { value: number; quantity: number; costBasis: number; pricedValue: number; pricedQuantity: number }>() }
      const value = Number(position.value_usd)
      const quantity = Number(position.quantity)
      const costBasis = position.cost_basis_usd == null ? 0 : Number(position.cost_basis_usd)
      const override = position.metadata.valuation_override as { price_usd?: number } | undefined
      current.writtenDown ||= override?.price_usd === 0
      current.value += value
      current.quantity += quantity
      if (position.cost_basis_usd != null) {
        current.pricedCost += costBasis
        current.pricedValue += value
        current.pricedQuantity += quantity
      }
      const platform = digitalPositionLocation(position)
      const detail = current.breakdown.get(platform) || { value: 0, quantity: 0, costBasis: 0, pricedValue: 0, pricedQuantity: 0 }
      detail.value += value
      detail.quantity += quantity
      if (position.cost_basis_usd != null) {
        detail.costBasis += costBasis
        detail.pricedValue += value
        detail.pricedQuantity += quantity
      }
      current.breakdown.set(platform, detail)
      grouped.set(symbol, current)
    })
    return [...grouped.values()].filter((item) => item.value >= 100 || (item.writtenDown && item.pricedCost >= 100)).sort((a, b) => b.value - a.value)
  }, [positions])
  const digitalAssetsTotal = cryptoExposure.reduce((sum, asset) => sum + asset.value, 0)
  const digitalPnl = useMemo(() => {
    const shownSymbols = new Set(cryptoExposure.map((asset) => asset.symbol))
    const digitalPositions = positions.filter((position) => ['crypto', 'stablecoin'].includes(effectiveAssetClass(position.asset)) && shownSymbols.has(canonicalCryptoSymbol(position.asset.symbol)))
    const knownCostPositions = digitalPositions.filter((position) => position.cost_basis_usd != null)
    const pricedAssets = cryptoExposure.filter((asset) => asset.pricedQuantity > 0)
    const value = pricedAssets.length ? pricedAssets.reduce((sum, asset) => sum + asset.pricedValue - asset.pricedCost, 0) : null
    const cost = pricedAssets.reduce((sum, asset) => sum + asset.pricedCost, 0)
    return {
      value,
      percent: value == null ? null : pnlPercent(value, cost),
      hasMissingCost: knownCostPositions.length < digitalPositions.length,
    }
  }, [positions, cryptoExposure])
  const equityExposure = useMemo(() => {
    const grouped = new Map<string, { symbol: string; name: string; value: number; quantity: number; costBasis: number; pricedCost: number; pricedValue: number; pricedQuantity: number; breakdown: Map<string, { value: number; quantity: number; costBasis: number; pricedValue: number; pricedQuantity: number }> }>()
    equityPositions.forEach((position) => {
      const symbol = canonicalEquitySymbol(position.asset.symbol)
      const current = grouped.get(symbol) || { symbol, name: symbol === 'GOOGL' ? 'Alphabet' : position.asset.name, value: 0, quantity: 0, costBasis: 0, pricedCost: 0, pricedValue: 0, pricedQuantity: 0, breakdown: new Map<string, { value: number; quantity: number; costBasis: number; pricedValue: number; pricedQuantity: number }>() }
      const value = Number(position.value_usd)
      const quantity = Number(position.quantity)
      const costBasis = position.cost_basis_usd == null ? 0 : Number(position.cost_basis_usd)
      current.value += value
      current.quantity += quantity
      current.costBasis += costBasis
      if (position.cost_basis_usd != null) {
        current.pricedCost += costBasis
        current.pricedValue += value
        current.pricedQuantity += quantity
      }
      const venue = positionPlatform(position)
      const detail = current.breakdown.get(venue) || { value: 0, quantity: 0, costBasis: 0, pricedValue: 0, pricedQuantity: 0 }
      detail.value += value
      detail.quantity += quantity
      detail.costBasis += costBasis
      if (position.cost_basis_usd != null) { detail.pricedValue += value; detail.pricedQuantity += quantity }
      current.breakdown.set(venue, detail)
      grouped.set(symbol, current)
    })
    return [...grouped.values()].sort((a, b) => b.value - a.value)
  }, [equityPositions])
  const stockCostBasis = equityExposure.reduce((sum, asset) => sum + asset.pricedCost, 0)
  const stockPnl = equityExposure.reduce((sum, asset) => sum + asset.pricedValue - asset.pricedCost, 0)
  const stockPnlPercent = pnlPercent(stockPnl, stockCostBasis)
  const equityGridRows = useMemo<EquityGridRow[]>(() => equityExposure.map((asset) => ({
    quantity: asset.quantity,
    symbol: asset.symbol,
    name: asset.name,
    venueSplit: [...asset.breakdown.entries()].sort((a, b) => b[1].value - a[1].value).map(([name, detail]) => `${name} ${asset.value ? ((detail.value / asset.value) * 100).toFixed(0) : '0'}%`).join(' · '),
    averageBuy: asset.pricedQuantity > 0 ? asset.pricedCost / asset.pricedQuantity : null,
    currentPrice: asset.quantity > 0 ? asset.value / asset.quantity : null,
    value: asset.value,
    pnl: asset.pricedQuantity ? asset.pricedValue - asset.pricedCost : null,
    pnlPercent: pnlPercent(asset.pricedValue - asset.pricedCost, asset.pricedCost),
    realizedPnlPercent: realizedPnlPercent(brokerageTransactions.filter((transaction) => transaction.asset?.symbol && canonicalEquitySymbol(transaction.asset.symbol) === asset.symbol)),
    realizedPnl: brokerageTransactions.some((transaction) => transaction.asset?.symbol && canonicalEquitySymbol(transaction.asset.symbol) === asset.symbol && transaction.realized_pnl_usd != null)
      ? brokerageTransactions.filter((transaction) => transaction.asset?.symbol && canonicalEquitySymbol(transaction.asset.symbol) === asset.symbol).reduce((sum, transaction) => sum + Number(transaction.realized_pnl_usd || 0), 0)
      : null,
    allocation: equities ? (asset.value / equities) * 100 : 0,
  })), [brokerageTransactions, equities, equityExposure])
  const equityColumns = useMemo<ColDef<EquityGridRow>[]>(() => [
    { field: 'symbol', headerName: compactStocks ? 'Asset' : 'Asset / venue', minWidth: compactStocks ? 58 : 105, flex: 1.8, filter: 'agTextColumnFilter', cellRenderer: ({ data }: { data?: EquityGridRow }) => data ? <span className="grid-asset"><strong><TickerThesis symbol={data.symbol} /></strong><small>{data.venueSplit || data.name}</small></span> : null },
    { field: 'averageBuy', headerName: 'Avg buy (now)', minWidth: compactStocks ? 78 : 115, flex: 1.2, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : formatMoneyCents(Number(value)), cellRenderer: ({ data }: { data?: EquityGridRow }) => data ? <span className="grid-average-now" title={`Average buy: ${data.averageBuy == null ? 'unknown' : formatMoneyCents(data.averageBuy)} · Current price: ${data.currentPrice == null ? 'unknown' : formatMoneyCents(data.currentPrice)}`}><span>{data.averageBuy == null ? '—' : formatMoneyCents(data.averageBuy)}</span><small className={data.currentPrice == null || data.averageBuy == null || data.currentPrice === data.averageBuy ? '' : data.currentPrice > data.averageBuy ? 'value-positive' : 'value-negative'}>({data.currentPrice == null ? '—' : formatMoneyCents(data.currentPrice)})</small></span> : null },
    { field: 'value', headerName: compactStocks ? 'Value' : 'Value / units', minWidth: compactStocks ? 65 : 85, flex: 1.1, sort: 'desc', filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => formatMoney(Number(value)), cellRenderer: ({ data }: { data?: EquityGridRow }) => data ? <span className="grid-asset grid-value"><strong>{formatMoney(data.value)}</strong><small>({formatAmount(data.quantity)} units)</small></span> : null },
    { field: 'pnl', headerName: compactStocks ? 'Unreal.' : 'Unrealized', minWidth: compactStocks ? 56 : 65, flex: .9, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : `${Number(value) >= 0 ? '+' : ''}${formatMoney(Number(value))}`, cellRenderer: ({ data }: { data?: EquityGridRow }) => data?.pnl == null ? '—' : <span className="grid-pnl"><b>{data.pnl >= 0 ? '+' : ''}{formatMoney(data.pnl)}</b><small title="P/L as a percentage of recorded purchase cost">{formatPnlPercent(data.pnlPercent)}</small></span>, cellClass: ({ value }) => value == null ? '' : Number(value) >= 0 ? 'grid-pnl-positive' : 'grid-pnl-negative' },
    { field: 'realizedPnl', headerName: compactStocks ? 'Real.' : 'Realized', minWidth: compactStocks ? 56 : 65, flex: .9, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : `${Number(value) >= 0 ? '+' : ''}${formatMoney(Number(value))}`, cellRenderer: ({ data }: { data?: EquityGridRow }) => data?.realizedPnl == null ? '—' : <span className="grid-pnl"><b>{data.realizedPnl >= 0 ? '+' : ''}{formatMoney(data.realizedPnl)}</b><small title="P/L as a percentage of recorded purchase cost">{formatPnlPercent(data.realizedPnlPercent)}</small></span>, cellClass: ({ value }) => value == null ? '' : Number(value) >= 0 ? 'grid-pnl-positive' : 'grid-pnl-negative' },
    { field: 'allocation', headerName: compactStocks ? '%' : 'Alloc.', minWidth: compactStocks ? 30 : 50, flex: .6, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => `${Number(value).toFixed(1)}%` },
  ], [compactStocks, formatMoney, formatMoneyCents])
  const formatDigitalPrice = useCallback((value: number) => new Intl.NumberFormat(displayCurrency === 'INR' ? 'en-IN' : 'en-US', {
    style: 'currency', currency: displayCurrency, minimumFractionDigits: 2,
    maximumFractionDigits: Math.abs(value * displayRate) < 1 ? 10 : Math.abs(value * displayRate) < 100 ? 6 : 2,
  }).format(value * displayRate), [displayCurrency, displayRate])
  const refreshCryptoSales = useCallback(async () => {
    const result = await supabase.from('brokerage_transactions')
      .select('id,event_time,event_type,quantity,price_usd,amount_usd,realized_pnl_usd,metadata,account:accounts(name,institution),asset:assets(symbol,name)')
      .eq('metadata->>instrument_type', 'crypto').order('event_time', { ascending: false }).limit(1000).abortSignal(AbortSignal.timeout(15000))
    if (result.error) throw new Error(`Unable to refresh recorded crypto trades: ${result.error.message}`)
    const sales = (result.data || []) as unknown as BrokerageTransaction[]
    setBrokerageTransactions((current) => [...current.filter((row) => row.metadata?.instrument_type !== 'crypto'), ...sales])
  }, [])
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'visible') void refreshCryptoSales().catch(() => { /* The history dialog offers an explicit retry with an error message. */ })
    }
    document.addEventListener('visibilitychange', refresh)
    return () => document.removeEventListener('visibilitychange', refresh)
  }, [refreshCryptoSales])
  useEffect(() => {
    if (expandedDigital) void refreshCryptoSales().catch(() => { /* Preserve saved rows; retry is available in the history dialog. */ })
  }, [expandedDigital, refreshCryptoSales])
  const digitalRecordedTransactions = useMemo(() => brokerageTransactions.filter((transaction) => transaction.metadata?.instrument_type === 'crypto'), [brokerageTransactions])
  const digitalUnpricedSales = digitalRecordedTransactions.filter((transaction) => transaction.event_type.toLowerCase().includes('sell') && transaction.realized_pnl_usd == null)
  const digitalKnownRealized = digitalRecordedTransactions.filter((transaction) => transaction.realized_pnl_usd != null)
  const digitalRealizedTotal = digitalKnownRealized.reduce((sum, transaction) => sum + Number(transaction.realized_pnl_usd), 0)
  const digitalGridRows = useMemo<EquityGridRow[]>(() => cryptoExposure.map((asset) => ({
    symbol: asset.symbol, name: asset.name, quantity: asset.quantity, value: asset.value,
    venueSplit: [...asset.breakdown.entries()].sort((a, b) => b[1].value - a[1].value).map(([name]) => name).join(' · '),
    averageBuy: asset.pricedQuantity > 0 ? asset.pricedCost / asset.pricedQuantity : null,
    currentPrice: asset.quantity > 0 ? asset.value / asset.quantity : null,
    pnl: asset.pricedQuantity > 0 ? asset.pricedValue - asset.pricedCost : null,
    pnlPercent: asset.pricedQuantity > 0 ? pnlPercent(asset.pricedValue - asset.pricedCost, asset.pricedCost) : null,
    realizedPnl: digitalRecordedTransactions.some((row) => row.asset && canonicalCryptoSymbol(row.asset.symbol) === asset.symbol && row.realized_pnl_usd != null)
      ? digitalRecordedTransactions.filter((row) => row.asset && canonicalCryptoSymbol(row.asset.symbol) === asset.symbol).reduce((sum, row) => sum + Number(row.realized_pnl_usd || 0), 0) : null,
    realizedPnlPercent: realizedPnlPercent(digitalRecordedTransactions.filter((row) => row.asset && canonicalCryptoSymbol(row.asset.symbol) === asset.symbol)),
    allocation: digitalAssetsTotal > 0 ? asset.value / digitalAssetsTotal * 100 : 0,
  })), [cryptoExposure, digitalAssetsTotal, digitalRecordedTransactions])
  const digitalColumns = useMemo<ColDef<EquityGridRow>[]>(() => equityColumns.map((column) => {
    if (column.field !== 'averageBuy') return column
    return { ...column, valueFormatter: ({ value }) => value == null ? '—' : formatDigitalPrice(Number(value)),
      cellRenderer: ({ data }: { data?: EquityGridRow }) => data ? <span className="grid-average-now" title={`Average buy: ${data.averageBuy == null ? 'unknown' : formatDigitalPrice(data.averageBuy)} · Current price: ${data.currentPrice == null ? 'unknown' : formatDigitalPrice(data.currentPrice)}`}><span>{data.averageBuy == null ? '—' : formatDigitalPrice(data.averageBuy)}</span><small className={data.currentPrice == null || data.averageBuy == null || data.currentPrice === data.averageBuy ? '' : data.currentPrice > data.averageBuy ? 'value-positive' : 'value-negative'}>({data.currentPrice == null ? '—' : formatDigitalPrice(data.currentPrice)})</small></span> : null,
    }
  }), [equityColumns, formatDigitalPrice])
  const brokerageByAsset = useMemo(() => {
    const grouped = new Map<string, BrokerageTransaction[]>()
    brokerageTransactions.forEach((transaction) => {
      if (!transaction.asset?.symbol) return
      const symbol = canonicalEquitySymbol(transaction.asset.symbol)
      grouped.set(symbol, [...(grouped.get(symbol) || []), transaction])
    })
    return grouped
  }, [brokerageTransactions])
  const selectedBrokerTransactions = selectedBrokerDetail
    ? (brokerageByAsset.get(selectedBrokerDetail.symbol) || []).filter((transaction) => transaction.account && platformIdentity(transaction.account) === selectedBrokerDetail.venue)
    : []
  const displayBrokerTransactions = useMemo(() => {
    const dayKey = (transaction: BrokerageTransaction) => transaction.event_time.slice(0, 10)
    const closedDays = new Set(selectedBrokerTransactions.filter((transaction) => transaction.event_type.toLowerCase() === 'closed position').map(dayKey))
    return selectedBrokerTransactions.filter((transaction) => {
      const eventType = transaction.event_type.toLowerCase()
      return !(eventType === 'stock sell' && closedDays.has(dayKey(transaction)))
    })
  }, [selectedBrokerTransactions])
  const transactionGridRows = useMemo<TransactionGridRow[]>(() => displayBrokerTransactions.map((transaction) => {
    const rawType = transaction.event_type.toLowerCase()
    const eventType = rawType === 'stock purchase' ? 'Buy' : rawType === 'stock sell' || rawType === 'closed position' ? 'Sell' : transaction.event_type
    return {
    id: transaction.id,
    eventTime: new Date(transaction.event_time),
    eventType,
    asset: transaction.asset?.name || transaction.asset?.symbol || selectedBrokerDetail?.symbol || '',
    quantity: transaction.quantity == null ? null : Number(transaction.quantity),
    price: transaction.price_usd == null ? null : Number(transaction.price_usd),
    amount: transaction.amount_usd == null ? null : Number(transaction.amount_usd),
    realizedPnl: transaction.realized_pnl_usd == null ? null : Number(transaction.realized_pnl_usd),
  }}), [displayBrokerTransactions, selectedBrokerDetail])
  const displayedBuyCount = transactionGridRows.filter((transaction) => transaction.eventType === 'Buy').length
  const displayedSellCount = transactionGridRows.filter((transaction) => transaction.eventType === 'Sell').length
  const hasDisplayedRealizedPnl = transactionGridRows.some((transaction) => transaction.realizedPnl != null)
  const displayedRealizedPnl = transactionGridRows.reduce((sum, transaction) => sum + Number(transaction.realizedPnl || 0), 0)
  const transactionColumns = useMemo<ColDef<TransactionGridRow>[]>(() => [
    { field: 'eventTime', headerName: 'Date', minWidth: 105, sort: 'desc', filter: 'agDateColumnFilter', valueFormatter: ({ value }) => value instanceof Date ? value.toLocaleDateString() : '—' },
    { field: 'eventType', headerName: 'Trade', minWidth: 90, filter: 'agTextColumnFilter' },
    { field: 'asset', headerName: 'Asset', minWidth: 150, flex: 1, filter: 'agTextColumnFilter' },
    { field: 'quantity', headerName: 'Quantity', minWidth: 105, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : formatAmount(Number(value)) },
    { field: 'price', headerName: 'Price', minWidth: 100, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : formatMoneyCents(Number(value)) },
    { field: 'amount', headerName: 'Amount', minWidth: 105, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : formatMoney(Number(value)) },
    { field: 'realizedPnl', headerName: 'Realized P/L', minWidth: 115, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : `${Number(value) >= 0 ? '+' : ''}${formatMoney(Number(value))}`, cellClass: ({ value }) => value == null ? '' : Number(value) >= 0 ? 'grid-pnl-positive' : 'grid-pnl-negative' },
  ], [formatMoney, formatMoneyCents])
  const cryptoHistory = useMemo(() => (historyPayload?.points || []).map((point, index, points) => {
    const composition = index === points.length - 1 ? historyPayload?.latest : index === 0 ? historyPayload?.start : undefined
    return {
      ...point,
      platforms: new Map(Object.entries(point.platforms)),
      assets: new Map(Object.entries(composition?.assets || {}).map(([name, assets]) => [name, new Map(Object.entries(assets))])),
    }
  }), [historyPayload])
  const cryptoPlatforms = historyManifest?.platforms || []
  const rangedCryptoHistory = cryptoHistory
  const chartCryptoHistory = cryptoHistory
  const cryptoChartData = useMemo(() => chartCryptoHistory.map((point) => ({ date: point.date, value: point.total })), [chartCryptoHistory])
  const currentDigitalValue = positions.filter((position) => isDigitalAsset(position.asset)).reduce((sum, position) => sum + Number(position.value_usd), 0)
  const firstCryptoPoint = historyPayload ? { date: historyPayload.stats.first_date, total: historyPayload.stats.first_total } : undefined
  const latestCryptoPoint = cryptoHistory[cryptoHistory.length - 1]
  const firstRangeCryptoPoint = rangedCryptoHistory[0]
  const latestRangeCryptoPoint = rangedCryptoHistory[rangedCryptoHistory.length - 1]
  const priorCryptoPoint = historyPayload?.stats.previous_date ? { date: historyPayload.stats.previous_date } : undefined
  const cryptoWeeklyChange = historyPayload?.stats.latest_change || 0
  const cryptoSinceStart = latestCryptoPoint && firstCryptoPoint ? latestCryptoPoint.total - firstCryptoPoint.total : 0
  const compositionPoint = selectedHistoryDate
    ? selectedHistoryComposition ? {
      total: Object.values(selectedHistoryComposition.platforms).reduce((sum, value) => sum + value, 0),
      platforms: new Map(Object.entries(selectedHistoryComposition.platforms)),
      assets: new Map(Object.entries(selectedHistoryComposition.assets).map(([name, assets]) => [name, new Map(Object.entries(assets))])),
    } : undefined
    : latestCryptoPoint
  const cryptoCompositionTotal = compositionPoint
    ? selectedCryptoPlatform === 'all' ? compositionPoint.total : compositionPoint.platforms.get(selectedCryptoPlatform) || 0
    : 0
  const cryptoPlatformRows = compositionPoint
    ? selectedCryptoPlatform === 'all'
      ? [...compositionPoint.platforms.entries()].map(([platform, value]) => ({ platform, value, quantity: null as number | null, start: firstRangeCryptoPoint?.platforms.get(platform) || 0 })).sort((a, b) => b.value - a.value)
      : [...(compositionPoint.assets.get(selectedCryptoPlatform)?.values() || [])].map((asset) => ({ platform: asset.label, value: asset.value, quantity: asset.quantity, start: firstRangeCryptoPoint?.assets.get(selectedCryptoPlatform)?.get(asset.label)?.value || 0 })).sort((a, b) => b.value - a.value)
    : []
  const stockTransactions = brokerageTransactions.filter((transaction) => transaction.metadata?.instrument_type !== 'crypto' && transaction.asset?.symbol.toUpperCase() !== 'IAU')
  const realizedXtb = stockTransactions.reduce((sum, transaction) => sum + Number(transaction.realized_pnl_usd || 0), 0)
  const realizedXtbPercent = realizedPnlPercent(stockTransactions)
  const cardBalances = positions.filter((position) => { const source = cardSourceForPosition(position); return source && selectedCardSources.includes(source) }).sort((a, b) => Number(b.value_usd) - Number(a.value_usd))
  const cardBalanceTotal = cardBalances.reduce((sum, position) => sum + Number(position.value_usd), 0)
  const spendMonths = [...new Set(spendTransactions.map((transaction) => transaction.occurred_at.slice(0, 7)))].sort()
  const minSpendMonth = spendMonths[0] || spendMonth
  const maxSpendMonth = spendMonths[spendMonths.length - 1] || spendMonth
  const selectedMonthLabel = new Date(`${spendMonth}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const selectedCardActivity = spendTransactions.filter((transaction) => selectedCardSources.includes(transaction.source) && transaction.occurred_at.slice(0, 7) === spendMonth && String(transaction.status).trim().toLowerCase() === 'cleared')
  const recentPurchases = selectedCardActivity.filter((transaction) => transaction.transaction_type === 'purchase')
  const recentRefunds = selectedCardActivity.filter((transaction) => transaction.transaction_type === 'refund')
  const recentCashback = selectedCardActivity.filter((transaction) => transaction.transaction_type === 'cashback')
  const visibleCardActivity = selectedCardActivity.filter((transaction) => selectedActivityTypes.includes(transaction.transaction_type)).sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
  const recentSpendTotal = recentPurchases.reduce((sum, transaction) => sum + Math.abs(Number(transaction.amount_usd)), 0)
  const recentRefundTotal = recentRefunds.reduce((sum, transaction) => sum + Math.abs(Number(transaction.amount_usd)), 0)
  const recentCashbackTotal = recentCashback.reduce((sum, transaction) => sum + Math.abs(Number(transaction.amount_usd)), 0)
  const recentCashbackEarnedTotal = recentPurchases.reduce((sum, transaction) => sum + usdCashbackEarned(transaction), 0)
  const monthlyCardSummaries = spendMonths.slice(-2).reverse().map((month) => {
    const importedRows = spendTransactions.filter((row) => row.occurred_at.startsWith(month) && selectedCardSources.includes(row.source))
    const rows = importedRows.filter((row) => String(row.status).trim().toLowerCase() === 'cleared')
    const purchases = rows.filter((row) => row.transaction_type === 'purchase')
    return {
      month,
      label: new Date(`${month}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
      purchases: purchases.length,
      through: importedRows.reduce((latest, row) => row.occurred_at > latest ? row.occurred_at : latest, ''),
      spend: purchases.reduce((sum, row) => sum + Math.abs(Number(row.amount_usd)), 0),
      refunds: rows.filter((row) => row.transaction_type === 'refund').reduce((sum, row) => sum + Math.abs(Number(row.amount_usd)), 0),
      earned: purchases.reduce((sum, row) => sum + usdCashbackEarned(row), 0),
      credited: rows.filter((row) => row.transaction_type === 'cashback').reduce((sum, row) => sum + Math.abs(Number(row.amount_usd)), 0),
    }
  })
  const filteredPositions = positions.filter((position) => {
    const query = search.toLowerCase()
    return [position.asset.symbol, position.asset.name, position.account.name, position.account.institution].some((value) => value.toLowerCase().includes(query))
  })
  const holdingGridRows = useMemo<HoldingGridRow[]>(() => positions.map((position) => {
    const value = Number(position.value_usd)
    const costBasis = position.cost_basis_usd == null ? null : Number(position.cost_basis_usd)
    return {
      id: position.id,
      asset: position.asset.symbol,
      name: position.asset.name,
      account: position.account.name,
      institution: position.account.institution,
      assetClass: classMeta[effectiveAssetClass(position.asset)].label,
      quantity: Number(position.quantity),
      price: Number(position.price_usd),
      value,
      pnl: costBasis == null ? null : value - costBasis,
      weight: total ? (value / total) * 100 : 0,
    }
  }), [positions, total])
  const holdingColumns = useMemo<ColDef<HoldingGridRow>[]>(() => [
    { field: 'asset', headerName: 'Asset', minWidth: 110, pinned: 'left', filter: 'agTextColumnFilter', cellRenderer: ({ data }: { data?: HoldingGridRow }) => data ? <span className="grid-asset"><strong>{optionContract(data.asset) ? <a className="ticker-thesis-link" href={optionHref(data.asset)} onClick={(event) => event.stopPropagation()}>{data.asset}</a> : <TickerThesis symbol={data.asset} />}</strong><small>{data.name}</small></span> : null },
    { field: 'account', headerName: 'Account', minWidth: 170, flex: 1, filter: 'agTextColumnFilter', cellRenderer: ({ data }: { data?: HoldingGridRow }) => data ? <span className="grid-asset"><strong>{data.account}</strong><small>{data.institution}</small></span> : null },
    { field: 'assetClass', headerName: 'Class', minWidth: 120, filter: 'agTextColumnFilter' },
    { field: 'quantity', headerName: 'Quantity', minWidth: 115, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => formatAmount(Number(value)) },
    { field: 'price', headerName: 'Price', minWidth: 105, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => formatMoneyCents(Number(value)) },
    { field: 'value', headerName: 'Value / units', minWidth: 130, sort: 'desc', filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => formatMoney(Number(value)), cellRenderer: ({ data }: { data?: HoldingGridRow }) => data ? <span className="grid-asset grid-value"><strong>{formatMoney(data.value)}</strong><small>({formatAmount(data.quantity)} units)</small></span> : null },
    { field: 'pnl', headerName: 'P/L', minWidth: 115, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => value == null ? '—' : `${Number(value) >= 0 ? '+' : ''}${formatMoney(Number(value))}`, cellClass: ({ value }) => value == null ? '' : Number(value) >= 0 ? 'grid-pnl-positive' : 'grid-pnl-negative' },
    { field: 'weight', headerName: 'Weight', minWidth: 100, filter: 'agNumberColumnFilter', valueFormatter: ({ value }) => `${Number(value).toFixed(2)}%` },
  ], [formatMoney, formatMoneyCents])
  const lossTotalLow = lossEvents.reduce((sum, event) => sum + Number(event.loss_low_usd || 0), 0)
  const lossTotalHigh = lossEvents.reduce((sum, event) => sum + Number(event.loss_high_usd || event.loss_low_usd || 0), 0)
  const realizedLoss = lossEvents.filter((event) => event.status === 'realized').reduce((sum, event) => sum + Number(event.loss_low_usd || 0), 0)
  const unrealizedLoss = lossEvents.filter((event) => ['unrealized', 'mixed'].includes(event.status)).reduce((sum, event) => sum + Number(event.loss_low_usd || 0), 0)
  const pendingLossEvents = lossEvents.filter((event) => event.status === 'pending' || event.loss_low_usd == null).length
  const lossColumns = useMemo<ColDef<LossEvent>[]>(() => [
    { field: 'event_at', headerName: 'Date / time', minWidth: 145, filter: 'agDateColumnFilter', valueFormatter: ({ value, data }) => { if (!value || data?.date_precision === 'unknown') return 'Unconfirmed'; const date = new Date(value); if (data?.date_precision === 'month') return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' }); const label = date.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' }); return data?.date_precision === 'valuation_date' ? `${label} valuation` : label } },
    { field: 'title', headerName: 'Event', minWidth: 210, flex: 1, filter: 'agTextColumnFilter', cellRenderer: ({ data }: { data?: LossEvent }) => data ? <span className="grid-asset"><strong>{data.title}</strong><small>{data.category}</small></span> : null },
    { field: 'status', headerName: 'Status', minWidth: 110, filter: 'agTextColumnFilter', cellClass: ({ value }) => `loss-status-${value}` },
    { field: 'loss_low_usd', headerName: 'Estimated loss', minWidth: 155, filter: 'agNumberColumnFilter', valueFormatter: ({ data }) => { if (!data || data.loss_low_usd == null) return 'Pending'; const low = Number(data.loss_low_usd); const high = Number(data.loss_high_usd ?? low); return low === high ? `-${formatMoney(low)}` : `-${formatMoney(low)} to -${formatMoney(high)}` }, cellClass: 'grid-pnl-negative' },
    { field: 'details', headerName: 'Reconciliation details', minWidth: 360, flex: 2, filter: 'agTextColumnFilter', wrapText: true, autoHeight: true },
  ], [formatMoney])

  const navItems: Array<{ id: View; label: string; icon: typeof BarChart3 }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'crypto', label: 'Crypto value', icon: Coins },
    { id: 'risk', label: 'Risk', icon: ShieldCheck },
    { id: 'reports', label: 'Reports', icon: Layers3 },
    { id: 'losses', label: 'Losses', icon: AlertTriangle },
    { id: 'holdings', label: 'Holdings', icon: Layers3 },
    { id: 'activity', label: 'Activity', icon: Activity },
  ]

  function chooseView(next: View) {
    setView(next)
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${next === 'risk' ? '#risk' : next === 'reports' ? '#reports' : ''}`)
    setMobileNav(false)
    if (next !== 'overview') setSelectedPlatform(null)
  }

  function shiftSpendMonth(delta: number) {
    const [year, month] = spendMonth.split('-').map(Number)
    const next = new Date(Date.UTC(year, month - 1 + delta, 1)).toISOString().slice(0, 7)
    if (next >= minSpendMonth && next <= maxSpendMonth) setSpendMonth(next)
  }

  function overviewPanelClass(panel: OverviewPanel, base: string) {
    return `panel ${base} ${expandedPanel === panel ? 'panel-expanded' : ''}`
  }

  function toggleCardSource(source: string) {
    setSelectedCardSources((current) => current.includes(source) ? current.filter((item) => item !== source) : [...current, source])
  }

  function toggleActivityType(type: string) {
    setSelectedActivityTypes((current) => current.includes(type) ? current.filter((item) => item !== type) : [...current, type])
  }

  return (
    <div className="app-shell">
      <aside className={`sidebar ${mobileNav ? 'open' : ''}`}>
        <div className="sidebar-brand"><button className="brand-button" onClick={() => chooseView('overview')}><span><Sparkles size={17} /></span><strong>Northstar</strong></button><button className="mobile-close" onClick={() => setMobileNav(false)} aria-label="Close navigation"><X size={19} /></button></div>
        <nav>
          <p>PORTFOLIO</p>
          {navItems.map((item) => {
            const Icon = item.icon
            return <button key={item.id} className={view === item.id ? 'active' : ''} onClick={() => chooseView(item.id)}><Icon size={18} />{item.label}</button>
          })}
        </nav>
        <div className="sidebar-foot">
          <div className="privacy-card"><ShieldCheck size={20} /><div><strong>Private by design</strong><span>Row-level access active</span></div></div>
          <button className="sign-out" onClick={() => supabase.auth.signOut()}><LogOut size={17} />Sign out</button>
        </div>
      </aside>
      {mobileNav && <div className="nav-scrim" onClick={() => setMobileNav(false)} />}

      <PasswordSettings open={showPasswordSettings} email={session.user.email || ''} onClose={() => setShowPasswordSettings(false)} />

      <dialog ref={portfolioHistoryDialogRef} className="asset-prices-dialog portfolio-history-dialog" aria-labelledby="portfolio-history-title" onClose={() => setShowPortfolioHistory(false)} onClick={(event) => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setShowPortfolioHistory(false) } }}>
        <div className="asset-prices-header"><h2 id="portfolio-history-title">Portfolio history</h2><button className="asset-prices-close" aria-label="Close portfolio history" onClick={() => setShowPortfolioHistory(false)} autoFocus><X size={18} /></button></div>
        {showPortfolioHistory && <PortfolioSparkline snapshots={snapshots} formatMoney={formatMoney} />}
      </dialog>

      <dialog ref={priceDialogRef} className="asset-prices-dialog compact-prices-dialog" aria-labelledby="asset-prices-title" onClose={() => setShowPrices(false)} onClick={(event) => { if (event.target === event.currentTarget) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setShowPrices(false) } }}>
        <div className="asset-prices-header"><div><h2 id="asset-prices-title">Prices <small>USD</small></h2></div><button className="asset-prices-close" aria-label="Close asset prices" onClick={() => setShowPrices(false)} autoFocus><X size={18} /></button></div>
        <div className="asset-prices-tools"><input type="search" aria-label="Search asset prices" placeholder="Search symbol" value={priceSearch} onChange={(event) => setPriceSearch(event.target.value)} /><button className="secondary-button" onClick={() => void refreshDisplayedPrices()} disabled={priceRefreshBusy || loading}><RefreshCw size={13} className={priceRefreshBusy ? 'spinning' : ''} />{priceRefreshBusy ? 'Updating…' : 'Update prices'}</button></div>
        {priceSaveStatus && <p className="asset-prices-note" role="status">{priceSaveStatus}</p>}
        {(livePriceDelayed || stockPriceDelayed) && <p className="asset-prices-note" role="status">{livePriceDelayed ? 'Crypto feed delayed. ' : ''}{stockPriceDelayed ? `${stockPriceError || 'Stock feed delayed.'} ` : ''}Last available prices remain below.</p>}
        {fxError && <p className="asset-prices-note" role="status">{fxError}</p>}
        <div className="asset-price-sections">{assetPriceSections.map((section) => <section key={section.category} aria-label={`${section.category} prices`}><h3>{section.category}{section.category === 'Options' && <small>Saved USD / contract · open for latest fetched quote</small>}{section.category === 'Equities' && <small>{stockPriceDelayed ? 'delayed' : lastStockPriceAt ? `fetched ${lastStockPriceAt.toLocaleTimeString()}` : 'fetching…'}</small>}{section.category === 'Other' && fxQuote && <small>FX · ECB {fxQuote.date}</small>}</h3><div className="asset-prices-list">{section.rows.map((row) => <article key={row.id} className="asset-price-row"><strong>{row.category === 'Options' ? <a className="ticker-thesis-link" href={optionHref(row.symbol)} onClick={() => setShowPrices(false)}>{row.symbol}</a> : <TickerThesis symbol={row.symbol}>{row.symbol === 'INR' ? 'USD/INR' : row.symbol}</TickerThesis>}</strong><b>{row.symbol === 'INR' ? Number.isFinite(row.price) && row.price > 0 ? new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1 / row.price) : 'Unavailable' : formatUnitPrice(row.price)}</b></article>)}</div></section>)}{!visibleAssetPriceRows.length && <p>No matching assets.</p>}</div>
        <p className="asset-prices-note">{assetPriceRows.length} symbols</p>
      </dialog>

      <main className="dashboard-main">
        <header className="topbar">
          <div className="topbar-left"><button className="menu-button" onClick={() => setMobileNav(true)} aria-label="Open navigation"><Menu size={21} /></button><button className="topbar-brand" onClick={() => chooseView('overview')}><Sparkles size={16} />Northstar</button></div>
          <div className="workspace-status" title={`Crypto: ${livePriceDelayed ? 'delayed' : lastLivePriceAt ? `updated ${lastLivePriceAt.toLocaleTimeString()}` : 'waiting for first update'} · Stocks: ${stockPriceDelayed ? '1m feed unavailable; using imported snapshot' : lastStockPriceAt ? `updated ${lastStockPriceAt.toLocaleTimeString()}` : 'waiting for first update'}`}><span className={`status-dot ${livePriceDelayed || stockPriceDelayed ? 'delayed' : ''}`} />Crypto 5s · Stocks 1m</div>
          <div className="topbar-actions"><div className="header-goals-slot" ref={setGoalsHost} /><TokenCollection key={`collection:${session.user.id}`} /><button className="prices-button" onClick={() => setShowPortfolioHistory(true)} aria-haspopup="dialog" aria-label="Open portfolio value graph"><BarChart3 size={13} /><span className="history-button-label">Graph</span></button><button className="prices-button" onClick={() => void refreshDisplayedPrices()} disabled={priceRefreshBusy || loading}><RefreshCw size={13} className={priceRefreshBusy ? 'spinning' : ''} />{priceRefreshBusy ? 'Updating…' : 'Update prices'}</button><button className="prices-button" onClick={() => setShowPrices(true)} aria-haspopup="dialog"><Coins size={13} />Prices</button><a className="earnings-link" href="https://www.qfex.com/earnings-calendar" target="_blank" rel="noreferrer"><span>Earnings calendar</span><ExternalLink size={12} /></a><div className="notional-toggle" aria-label="Display notional currency"><span>Notional</span>{(['USD', 'INR'] as DisplayCurrency[]).map((currency) => <button key={currency} className={displayCurrency === currency ? 'active' : ''} onClick={() => setDisplayCurrency(currency)}>{currency}</button>)}</div><div className="profile-wrap"><button className="profile-button" onClick={() => setProfileOpen((open) => !open)} aria-expanded={profileOpen}><span>{session.user.email?.slice(0, 1).toUpperCase()}</span><ChevronDown size={15} /></button>{profileOpen && <div className="profile-menu"><strong>{session.user.email}</strong><small>Approved portfolio access</small><button onClick={() => { setProfileOpen(false); setShowPasswordSettings(true) }}><ShieldCheck size={15} />Set/change password</button><button onClick={() => supabase.auth.signOut()}><LogOut size={15} />Sign out</button></div>}</div></div>
        </header>

        <div className={`page-content ${view === 'overview' ? 'overview-page' : ''}`}>
          {view !== 'overview' && <div className="page-heading">
            <div><p className="eyebrow">{view.toUpperCase()}</p><h1>{view === 'crypto' ? 'Crypto value history' : view === 'losses' ? 'Loss history' : view === 'holdings' ? 'All holdings' : view === 'risk' ? 'Portfolio risk' : view === 'reports' ? 'Reports & analysis' : 'Portfolio activity'}</h1></div>
            <div className="heading-actions"><button className="secondary-button" onClick={() => { void load(); if (view === 'crypto') void loadHistory(true); if (view === 'risk') setRiskRefreshToken((value) => value + 1) }} disabled={loading || (view === 'crypto' && historyLoading)}><RefreshCw size={16} className={loading || (view === 'crypto' && historyLoading) ? 'spinning' : ''} />Refresh</button>{view === 'holdings' && <button className="primary-button compact" onClick={() => setShowHoldingForm(true)}><Plus size={17} />Add holding</button>}</div>
          </div>}

          {!loading && (livePriceDelayed || stockPriceDelayed) && <div className="error-banner" role="status"><AlertTriangle size={18} /><span>Some prices could not be refreshed. Total includes last saved prices and may change when the feed recovers.</span></div>}
          {priceSaveStatus && <p className="asset-prices-note" role="status">{priceSaveStatus}</p>}
          {error && <div className="error-banner"><ShieldCheck size={18} /><span>{error}</span></div>}

          {view === 'overview' && (
            <section className="overview-dashboard">
              <div className="overview-kpis">
                <article className="wealth-strip"><section className="wealth-net-worth"><span>Net worth</span><strong>{loading ? '—' : formatMoney(total)}</strong>{loading && <small role="status">Updating prices…</small>}</section><section className="wealth-cash"><span>Cash available</span><strong>{loading ? '—' : formatMoney(liquid)}</strong><small>{total ? `${((liquid / total) * 100).toFixed(1)}%` : '—'}</small></section><section className="wealth-invested"><span>Invested</span><strong>{loading ? '—' : formatMoney(total - liquid)}</strong><small>{total ? `${(((total - liquid) / total) * 100).toFixed(1)}%` : '—'}</small></section><div className="wealth-snapshot-change"><span>Changed since the last snapshot</span>{!loading && snapshotChange != null ? <><strong className={snapshotChange > 0 ? 'value-positive' : snapshotChange < 0 ? 'value-negative' : ''}>{snapshotChange >= 0 ? '+' : ''}{formatMoney(snapshotChange)} <small>({formatPnlPercent(snapshotChangePercent)})</small></strong><time dateTime={latestPortfolioSnapshot.snapshot_date}>{new Date(`${latestPortfolioSnapshot.snapshot_date}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })}</time></> : <strong>{loading ? '—' : 'No snapshot yet'}</strong>}</div></article>
              </div>

              <div className="overview-grid">
                <article className={overviewPanelClass('platforms', 'overview-platforms')}>
                  <div className="panel-heading" inert={Boolean(selectedPlatform)}><div><p className="eyebrow">BY PLATFORM / ADDRESS</p><h2>Portfolio network</h2></div><div className="panel-heading-actions"><span className="panel-badge">{platformTotals.length}</span><button className="panel-expand-button" onClick={() => setExpandedPanel(expandedPanel === 'platforms' ? null : 'platforms')} aria-label="Expand portfolio network">{expandedPanel === 'platforms' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button></div></div>
                  <div className="platform-list" inert={Boolean(selectedPlatform)}>{platformTotals.map((source) => <button type="button" key={source.name} onClick={(event) => { platformTriggerRef.current = event.currentTarget; setSelectedPlatform(source.name) }} aria-label={`View ${source.name} assets across networks`}><span><strong>{source.name}</strong><small>{total ? ((source.value / total) * 100).toFixed(1) : '0.0'}%</small></span><b>{formatMoney(source.value)}</b><ChevronRight size={11} /></button>)}</div>
                  {selectedPlatform && selectedPlatformDetail && <div className="platform-drilldown" role="region" aria-label={`${selectedPlatform} assets`}>
                    <div className="platform-detail-heading"><div><p className="eyebrow">ASSETS BY NETWORK</p><h2>{selectedPlatform}</h2><small>{selectedPlatformDetail.count} holdings · {formatMoney(selectedPlatformDetail.value)}</small></div><div className="panel-heading-actions"><button type="button" className="platform-detail-action" onClick={() => setExpandedPanel(expandedPanel === 'platforms' ? null : 'platforms')} aria-label={expandedPanel === 'platforms' ? 'Minimize asset list' : 'Expand asset list'}>{expandedPanel === 'platforms' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button><button type="button" className="platform-detail-action" onClick={closePlatformDetail} aria-label="Close asset list" autoFocus><X size={14} /></button></div></div>
                    <div className="platform-network-list">{selectedPlatformDetail.networks.map((network) => <section key={network.name}><h3><span>{network.name}</span><b>{formatMoney(network.value)}</b></h3>{network.positions.map((position) => <div className="platform-asset-row" key={position.id}><span><strong>{position.asset.symbol}</strong><small>{position.asset.name}</small><small>{String(position.metadata?.protocol_name || position.account.name.split(' · ').at(-1) || position.account.institution)}</small></span><span className="platform-asset-value"><b>{formatMoney(Number(position.value_usd))}</b><small>({formatAmount(Number(position.quantity))} units)</small></span></div>)}</section>)}{!selectedPlatformDetail.count && <p className="activity-empty">No current holdings in this category.</p>}</div>
                  </div>}
                </article>

                <article className={overviewPanelClass('allocation', 'overview-allocation')}>
                  <div className="panel-heading"><div><p className="eyebrow">ASSET ALLOCATION</p><h2>Where the wealth sits</h2></div><button className="panel-expand-button" onClick={() => setExpandedPanel(expandedPanel === 'allocation' ? null : 'allocation')} aria-label="Expand asset allocation">{expandedPanel === 'allocation' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button></div>
                  <div className="allocation-visual">
                    <div className="allocation-pie interactive-pie"><svg viewBox="0 0 42 42" aria-label="Interactive asset allocation">{allocationArcs.map((item) => <circle key={item.key} cx="21" cy="21" r="15.9155" fill="none" stroke={item.color} strokeWidth="9" pathLength="100" strokeDasharray={`${item.percent} ${100 - item.percent}`} strokeDashoffset={item.offset} role="button" tabIndex={0} aria-label={`${item.label}, ${item.percent.toFixed(1)} percent allocation, ${allocationReturnLabel(item)}${item.hasMissingCost ? ', known costs only' : ''}`} onClick={() => setSelectedAllocation(item.key as AssetClass)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') setSelectedAllocation(item.key as AssetClass) }}><title>{`${item.label}: ${item.percent.toFixed(1)}% allocation · ${allocationReturnLabel(item)}${item.hasMissingCost ? ' · known costs only' : ''}`}</title></circle>)}</svg><span><strong>{allocation.length}</strong>classes</span></div>
                    <div className="allocation-legend">{allocation.map((item) => <button key={item.key} onClick={() => setSelectedAllocation(item.key as AssetClass)}><span><i style={{ background: item.color }} />{item.label}</span><strong className="allocation-weight">Alloc. {total ? ((item.value / total) * 100).toFixed(1) : '0.0'}%</strong><small className="allocation-value">{formatMoney(item.value)}</small><em title={allocationReturnTitle(item)} className={`allocation-return${item.pnl != null && item.pnl > 0 ? ' value-positive' : item.pnl != null && item.pnl < 0 ? ' value-negative' : ''}`}>{allocationReturnLabel(item)}</em>{item.hasMissingCost && item.knownPositions > 0 && <small className="allocation-cost-note">Known costs only</small>}</button>)}</div>
                  </div>
                  {selectedAllocation && selectedAllocationItem && <div className="allocation-drilldown"><div className="drilldown-head"><span><i style={{ background: selectedAllocationItem.color }} /><strong>{selectedAllocationItem.label}</strong><small>{formatMoney(selectedAllocationItem.value)}</small></span><div className="drilldown-actions">{selectedAllocation === 'gold' && <button type="button" onClick={() => setExpandedPanel(expandedPanel === 'allocation' ? null : 'allocation')} aria-label={expandedPanel === 'allocation' ? 'Minimize gold detail' : 'Expand gold detail'}>{expandedPanel === 'allocation' ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button>}<button onClick={() => setSelectedAllocation(null)} aria-label="Close allocation detail"><X size={14} /></button></div></div><p title={allocationReturnTitle(selectedAllocationItem)}><strong className={selectedAllocationItem.pnl != null && selectedAllocationItem.pnl > 0 ? 'value-positive' : selectedAllocationItem.pnl != null && selectedAllocationItem.pnl < 0 ? 'value-negative' : ''}>Unrealized {allocationReturnLabel(selectedAllocationItem)}</strong>{selectedAllocationItem.hasMissingCost && selectedAllocationItem.knownPositions > 0 ? ' · Known costs only' : ''}</p>{selectedAllocation === 'gold' ? <GoldVenueDetails positions={positions.filter((position) => effectiveAssetClass(position.asset) === 'gold')} location={digitalPositionLocation} symbolFor={canonicalCryptoSymbol} formatMoney={formatMoney} formatPrice={formatMoneyCents} /> : <div>{selectedAllocationPlatforms.map(([platform, value]) => <section key={platform}><span>{platform}</span><strong>{formatMoney(value)}</strong><small>{((value / selectedAllocationItem.value) * 100).toFixed(1)}%</small></section>)}</div>}</div>}
                </article>

                <article className={overviewPanelClass('digital', 'overview-digital')}>
                  <div className="panel-heading"><div><p className="eyebrow">DIGITAL ASSETS · &gt;$100</p><h2>{formatMoney(digitalAssetsTotal)} total</h2></div><div className="panel-heading-actions"><div className="equity-pnl-strip"><span><small>Unrealized</small><strong className={digitalPnl.value == null ? '' : digitalPnl.value >= 0 ? 'value-positive' : 'value-negative'}>{digitalPnl.value == null ? '—' : `${digitalPnl.value >= 0 ? '+' : ''}${formatMoney(digitalPnl.value)}`}</strong><em className={digitalPnl.value == null ? 'pnl-return' : digitalPnl.value >= 0 ? 'pnl-return value-positive' : 'pnl-return value-negative'}>{formatPnlPercent(digitalPnl.percent)}</em></span><span><small title={digitalUnpricedSales.length > 0 ? 'Only sales with known purchase costs are included. Open Crypto realized history to inspect pending costs.' : 'Realized profit from recorded historical crypto sales'}>{digitalUnpricedSales.length > 0 ? 'Realized · known' : 'Realized'}</small><strong className={!digitalKnownRealized.length ? '' : digitalRealizedTotal >= 0 ? 'value-positive' : 'value-negative'}>{digitalKnownRealized.length ? `${digitalRealizedTotal >= 0 ? '+' : ''}${formatMoney(digitalRealizedTotal)}` : '—'}</strong><em>{formatPnlPercent(realizedPnlPercent(digitalRecordedTransactions))}</em></span></div><button className="panel-expand-button" onClick={() => setExpandedPanel(expandedPanel === 'digital' ? null : 'digital')} aria-label="Expand digital assets">{expandedPanel === 'digital' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button></div></div>
                  <div className="equity-grid digital-grid"><AgGridReact<EquityGridRow> theme={portfolioGridTheme} rowData={digitalGridRows} columnDefs={digitalColumns} defaultColDef={{ sortable: true, resizable: true, suppressHeaderFilterButton: compactStocks }} getRowId={({ data }) => data.symbol} rowHeight={32} headerHeight={28} onRowClicked={({ data }) => data && setExpandedDigital(data.symbol)} /></div>
                  <div className="equity-footer"><span>{cryptoExposure.length} assets · {formatMoney(cryptoExposure.reduce((sum, asset) => sum + asset.pricedCost, 0))} known cost</span><span>{digitalPnl.hasMissingCost ? 'Unrealized · known costs only' : 'Unrealized P/L'}</span></div>
                  <CryptoRealizedHistory transactions={digitalRecordedTransactions} formatMoney={formatMoney} onRefresh={refreshCryptoSales} />
                  {expandedDigital && (() => {
                    const asset = cryptoExposure.find((item) => item.symbol === expandedDigital)
                    if (!asset) return null
                    const details = [...asset.breakdown.entries()].sort((a, b) => b[1].value - a[1].value)
                    const hasCost = asset.pricedQuantity > 0
                    const pnl = asset.pricedValue - asset.pricedCost
                    const assetSales = digitalRecordedTransactions.filter((row) => row.asset && canonicalCryptoSymbol(row.asset.symbol) === asset.symbol)
                    const realizedSales = assetSales.filter((row) => row.realized_pnl_usd != null)
                    const realized = realizedSales.reduce((sum, row) => sum + Number(row.realized_pnl_usd), 0)
                    return <div className="equity-drilldown digital-drilldown">
                      <div className="drilldown-head"><span><i /><strong>{asset.symbol} · {asset.name}</strong><small>Position by venue and network</small></span><button onClick={() => setExpandedDigital(null)} aria-label="Close digital asset detail"><X size={14} /></button></div>
                      <div className="equity-drilldown-summary">
                        <span><small>Current value</small><strong>{formatMoney(asset.value)}</strong></span>
                        <span><small>Unrealized P/L</small><strong className={hasCost ? pnl >= 0 ? 'value-positive' : 'value-negative' : ''}>{hasCost ? `${pnl >= 0 ? '+' : ''}${formatMoney(pnl)}` : 'Cost pending'}<span className="pnl-return">{hasCost ? formatPnlPercent(pnlPercent(pnl, asset.pricedCost)) : '—'}</span></strong></span>
                        <span><small>Realized{assetSales.some((row) => row.event_type.toLowerCase().includes('sell') && row.realized_pnl_usd == null) ? ' · known costs' : ''}</small><strong className={!realizedSales.length ? '' : realized >= 0 ? 'value-positive' : 'value-negative'}>{realizedSales.length ? `${realized >= 0 ? '+' : ''}${formatMoney(realized)}` : '—'}<span className="pnl-return">{formatPnlPercent(realizedPnlPercent(assetSales))}</span></strong></span>
                      </div>
                      <div className="digital-venue-scroll"><table className="digital-venue-table">
                        <thead><tr><th>Venue / network</th><th>Units / average</th><th>Value</th><th>Unrealized</th></tr></thead>
                        <tbody>{details.map(([name, detail]) => {
                          const detailPnl = detail.pricedValue - detail.costBasis
                          const detailHasCost = detail.pricedQuantity > 0
                          return <tr key={name}><td>{name}</td><td>{formatAmount(detail.quantity)}<small>{detailHasCost ? `Avg ${formatDigitalPrice(detail.costBasis / detail.pricedQuantity)}` : 'Cost pending'}</small></td><td>{formatMoney(detail.value)}</td><td className={detailHasCost ? detailPnl >= 0 ? 'value-positive' : 'value-negative' : ''}>{detailHasCost ? `${detailPnl >= 0 ? '+' : ''}${formatMoney(detailPnl)}` : '—'}<small>{detailHasCost ? formatPnlPercent(pnlPercent(detailPnl, detail.costBasis)) : '—'}</small></td></tr>
                        })}</tbody>
                      </table></div>
                      <CryptoRealizedHistory transactions={assetSales} symbol={asset.symbol} formatMoney={formatMoney} onRefresh={refreshCryptoSales} />
                    </div>
                  })()}
                </article>

                <article className={overviewPanelClass('equities', 'overview-equities')}>
                  <div className="panel-heading"><div><p className="eyebrow">STOCKS &amp; ETFS</p><h2>{formatMoney(equities)} total</h2></div><div className="panel-heading-actions"><div className="equity-pnl-strip"><span><small>Unrealized</small><strong className={stockPnl >= 0 ? 'value-positive' : 'value-negative'}>{stockPnl >= 0 ? '+' : ''}{formatMoney(stockPnl)}</strong><em className={stockPnl >= 0 ? 'value-positive' : 'value-negative'}>{formatPnlPercent(stockPnlPercent)}</em></span><span><small>Realized</small><strong className={realizedXtb >= 0 ? 'value-positive' : 'value-negative'}>{realizedXtb >= 0 ? '+' : ''}{formatMoney(realizedXtb)}</strong><em className={realizedXtb >= 0 ? 'value-positive' : 'value-negative'}>{formatPnlPercent(realizedXtbPercent)}</em></span></div><button className="panel-expand-button" onClick={() => setExpandedPanel(expandedPanel === 'equities' ? null : 'equities')} aria-label="Expand stocks and ETFs">{expandedPanel === 'equities' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button></div></div>
                  <div className={`stock-price-status ${stockPriceDelayed ? 'delayed' : ''}`} role="status"><span>{stockPriceError || (lastStockPriceAt ? `Prices fetched ${lastStockPriceAt.toLocaleTimeString()} · refresh every 1m` : 'Fetching stock prices…')}</span><button type="button" disabled={priceRefreshBusy || loading} onClick={() => void refreshDisplayedPrices()}>{priceRefreshBusy ? 'Updating…' : 'Update prices'}</button></div>
                  <div className="equity-grid"><AgGridReact<EquityGridRow> theme={portfolioGridTheme} rowData={equityGridRows} columnDefs={equityColumns} defaultColDef={{ sortable: true, resizable: true, suppressHeaderFilterButton: compactStocks }} getRowId={({ data }) => data.symbol} rowHeight={32} headerHeight={28} onRowClicked={({ data }) => data && setExpandedEquity(data.symbol)} /></div>
                  <div className="equity-footer"><span>{equityExposure.length} securities · {formatMoney(stockCostBasis)} known cost</span><span>{brokerageTransactions.length ? 'Realized P/L from XTB history' : 'Realized P/L unavailable'}</span></div>
                  <OptionAnalytics positions={positions} loading={loading} />
                  <OptionHistory transactions={brokerageTransactions} />
                  {expandedEquity && (() => {
                    const asset = equityExposure.find((item) => item.symbol === expandedEquity)
                    if (!asset) return null
                    const brokerDetails = new Map(asset.breakdown)
                    const assetTransactions = brokerageByAsset.get(asset.symbol) || []
                    assetTransactions.forEach((transaction) => {
                      if (!transaction.account) return
                      const venue = platformIdentity(transaction.account)
                      if (!brokerDetails.has(venue)) brokerDetails.set(venue, { value: 0, quantity: 0, costBasis: 0, pricedValue: 0, pricedQuantity: 0 })
                    })
                    const details = [...brokerDetails.entries()].sort((a, b) => b[1].value - a[1].value)
                    const assetRealizedRows = assetTransactions.filter((transaction) => transaction.realized_pnl_usd != null)
                    const assetRealizedPnl = assetRealizedRows.reduce((sum, transaction) => sum + Number(transaction.realized_pnl_usd), 0)
                    const assetUnrealizedPnl = asset.pricedValue - asset.pricedCost
                    const realizedVenues = [...new Set(assetRealizedRows.map((transaction) => transaction.account ? platformIdentity(transaction.account) : 'Unknown broker'))].join(', ')
                    return <div className="equity-drilldown">
                      <div className="drilldown-head"><span><i /><strong>{asset.symbol} · {asset.name}</strong><small>All brokers · includes closed positions · choose a broker for trade history</small></span><button onClick={() => setExpandedEquity(null)} aria-label="Close position detail"><X size={14} /></button></div>
                      <div className="equity-drilldown-summary">
                        <span><small>Current value</small><strong>{formatMoney(asset.value)}</strong></span>
                        <span><small>Unrealized P/L</small><strong className={asset.pricedQuantity ? (assetUnrealizedPnl >= 0 ? 'value-positive' : 'value-negative') : ''}>{asset.pricedQuantity ? `${assetUnrealizedPnl >= 0 ? '+' : ''}${formatMoney(assetUnrealizedPnl)}` : '—'}<span className="pnl-return">{formatPnlPercent(pnlPercent(assetUnrealizedPnl, asset.pricedCost))}</span></strong></span>
                        <span><small>Reported realized P/L{realizedVenues ? ` · ${realizedVenues}` : ''}</small><strong className={assetRealizedRows.length ? (assetRealizedPnl >= 0 ? 'value-positive' : 'value-negative') : ''}>{assetRealizedRows.length ? `${assetRealizedPnl >= 0 ? '+' : ''}${formatMoney(assetRealizedPnl)}` : '—'}<span className="pnl-return">{formatPnlPercent(realizedPnlPercent(assetRealizedRows))}</span></strong></span>
                      </div>
                      <div className="equity-breakdown-labels"><span>Platform</span><span>Quantity / average</span><span>Value</span><span>Unrealized</span><span>Realized</span><span /></div>
                      <div className="asset-breakdown equity-breakdown">{details.map(([name, detail]) => {
                        const detailPnl = detail.pricedValue - detail.costBasis
                        const venueTransactions = assetTransactions.filter((transaction) => transaction.account && platformIdentity(transaction.account) === name)
                        const venueRealizedRows = venueTransactions.filter((transaction) => transaction.realized_pnl_usd != null)
                        const venueRealizedPnl = venueRealizedRows.reduce((sum, transaction) => sum + Number(transaction.realized_pnl_usd), 0)
                        return <button key={name} onClick={() => venueTransactions.length && setSelectedBrokerDetail({ symbol: asset.symbol, venue: name })} disabled={!venueTransactions.length}>
                          <span>{name}<small>{venueTransactions.length ? `${detail.quantity === 0 ? 'Closed · ' : ''}${venueTransactions.length} transactions · click to open` : 'Position detail only'}</small></span>
                          <span className="equity-quantity"><strong>{formatAmount(detail.quantity)} shares</strong><small>{detail.costBasis ? `Avg ${formatMoneyCents(detail.costBasis / detail.quantity)}` : detail.quantity === 0 ? 'No current holding' : 'Average cost pending'}</small></span>
                          <b>{formatMoney(detail.value)}</b>
                          <em className={detail.costBasis ? (detailPnl >= 0 ? 'value-positive' : 'value-negative') : ''}>{detail.costBasis ? `${detailPnl >= 0 ? '+' : ''}${formatMoney(detailPnl)}` : '—'}<small className="pnl-return">{formatPnlPercent(pnlPercent(detailPnl, detail.costBasis))}</small></em>
                          <em className={venueRealizedRows.length ? (venueRealizedPnl >= 0 ? 'value-positive' : 'value-negative') : ''}>{venueRealizedRows.length ? `${venueRealizedPnl >= 0 ? '+' : ''}${formatMoney(venueRealizedPnl)}` : '—'}<small className="pnl-return">{formatPnlPercent(realizedPnlPercent(venueRealizedRows))}</small></em>
                          <ChevronRight size={12} />
                        </button>
                      })}</div>
                    </div>
                  })()}
                  {selectedBrokerDetail && <div className={`broker-drilldown ${brokerFullscreen ? 'fullscreen' : ''}`}><div className="drilldown-head"><span><i /><strong>{selectedBrokerDetail.symbol} · {selectedBrokerDetail.venue}</strong><small>{displayedBuyCount} buys · {displayedSellCount} sells · reported realized <b className={!hasDisplayedRealizedPnl ? '' : displayedRealizedPnl >= 0 ? 'value-positive' : 'value-negative'}>{hasDisplayedRealizedPnl ? `${displayedRealizedPnl >= 0 ? '+' : ''}${formatMoney(displayedRealizedPnl)}` : 'Not reported'}</b></small></span><div className="drilldown-actions"><button onClick={() => setBrokerFullscreen((value) => !value)} aria-label={brokerFullscreen ? 'Exit full screen' : 'Maximize transaction history'} title={brokerFullscreen ? 'Exit full screen' : 'Maximize'}>{brokerFullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}</button><button onClick={() => { setSelectedBrokerDetail(null); setBrokerFullscreen(false) }} aria-label="Close transaction history"><X size={14} /></button></div></div><div className="broker-grid"><AgGridReact<TransactionGridRow> theme={portfolioGridTheme} rowData={transactionGridRows} columnDefs={transactionColumns} defaultColDef={{ sortable: true, resizable: true, floatingFilter: true }} getRowId={({ data }) => data.id} rowHeight={32} headerHeight={28} floatingFiltersHeight={26} /></div></div>}
                </article>

                <aside className={overviewPanelClass('spending', 'overview-spending')}>
                  <div className="panel-heading"><div><p className="eyebrow">CARD ACCOUNTS</p><h2>Balances &amp; activity</h2></div><div className="panel-heading-actions"><button className="panel-expand-button" onClick={() => setExpandedPanel(expandedPanel === 'spending' ? null : 'spending')} aria-label="Expand card activity">{expandedPanel === 'spending' ? <Minimize2 size={13} /> : <Maximize2 size={13} />}</button></div></div>
                  <div className="month-selector"><button onClick={() => shiftSpendMonth(-1)} disabled={spendMonth <= minSpendMonth} aria-label="Previous month"><ChevronLeft size={13} /></button><button className="month-summary-trigger" onClick={() => cardMonthDialogRef.current?.showModal()} title="View recent monthly totals" aria-label={`${selectedMonthLabel} · open monthly summaries`}>{selectedMonthLabel}<ChevronDown size={11} /></button><button onClick={() => shiftSpendMonth(1)} disabled={spendMonth >= maxSpendMonth} aria-label="Next month"><ChevronRight size={13} /></button></div>
                  <dialog ref={cardMonthDialogRef} className="card-month-dialog" aria-labelledby="card-month-title" onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
                    <header><div><h2 id="card-month-title">Monthly card activity</h2><p>{selectedCardSources.map((source) => source === 'ether.fi' ? 'Ether.fi' : source === 'kast' ? 'KAST' : 'Ethena').join(' · ') || 'No card sources selected'}</p></div><button onClick={() => cardMonthDialogRef.current?.close()} aria-label="Close monthly card activity"><X size={15} /></button></header>
                    <p className="card-month-note">Cleared transactions only. Cashback earned is recorded on purchases; reward credits are separate imported events. They are shown separately to avoid counting the same reward twice. Each month reflects imported activity and may be incomplete.</p>
                    <div className="card-month-scroll"><table><thead><tr><th>Month</th><th>Cleared spend</th><th>Refunds</th><th>Cashback earned</th><th>Credits recorded</th></tr></thead><tbody>{monthlyCardSummaries.map((row) => <tr key={row.month}><td><button className="card-month-select" aria-pressed={spendMonth === row.month} onClick={() => { setSpendMonth(row.month); cardMonthDialogRef.current?.close() }}>{row.label}</button><small>{row.purchases} purchases{row.through ? ` · through ${new Date(row.through).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}` : ''}</small></td><td>{formatMoneyCents(row.spend)}</td><td>{formatMoneyCents(row.refunds)}</td><td className="value-positive">{formatMoneyCents(row.earned)}</td><td className="value-positive">{formatMoneyCents(row.credited)}</td></tr>)}</tbody></table></div>
                    {!monthlyCardSummaries.length && <p className="card-month-note">No imported card activity yet.</p>}
                    <p className="card-month-note">Choose a month to view its transactions. Amounts follow the card source filters. Cashback earned includes only rewards reported in USD.</p>
                  </dialog>
                  <div className="source-toggles">{[{ key: 'ether.fi', label: 'Ether.fi' }, { key: 'kast', label: 'KAST' }, { key: 'ethena', label: 'Ethena' }].map((source) => <label key={source.key}><input type="checkbox" checked={selectedCardSources.includes(source.key)} onChange={() => toggleCardSource(source.key)} /><span>{source.label}</span></label>)}</div>
                  <div className="activity-type-toggles">{[{ key: 'purchase', label: 'Transactions' }, { key: 'refund', label: 'Refunds' }, { key: 'cashback', label: 'Cashback' }].map((type) => <label key={type.key}><input type="checkbox" checked={selectedActivityTypes.includes(type.key)} onChange={() => toggleActivityType(type.key)} /><span>{type.label}</span></label>)}</div>
                  <div className="card-activity-summary"><div><span>Current balance</span><strong>{formatMoneyCents(cardBalanceTotal)}</strong></div><div><span>Cleared spend</span><strong>{formatMoneyCents(recentSpendTotal)}</strong></div><div><span>Refunds</span><strong className="value-positive">+{formatMoneyCents(recentRefundTotal)}</strong></div><div><span title="USD cashback recorded on cleared purchases; separate reward credits are shown below and are not added again">Cashback earned</span><strong className="value-positive">+{formatMoneyCents(recentCashbackEarnedTotal)}</strong><small>Credits recorded +{formatMoneyCents(recentCashbackTotal)}</small></div></div>
                  <div className="spend-section"><div className="spend-section-title"><span>Balances</span><small>{cardBalances.length}</small></div><div className="balance-list">{cardBalances.map((position) => <div key={position.id}><span><strong>{position.asset.symbol}</strong><small>{formatAmount(Number(position.quantity))} units · {position.account.name} · as of {new Date(position.as_of).toLocaleDateString()}</small></span><b>{formatMoney(Number(position.value_usd))}</b></div>)}</div></div>
                  <div className="spend-section activity-section unified-activity"><div className="spend-section-title"><span>Transaction events</span><small>{visibleCardActivity.length}</small></div><div className="recent-spend-list">{visibleCardActivity.map((transaction) => {
                    const cashback = spendCashback(transaction)
                    const transactionUrl = spendTransactionUrl(transaction)
                    const isRefund = transaction.transaction_type === 'refund'
                    const isCashback = transaction.transaction_type === 'cashback'
                    const label = isRefund ? 'Refund' : isCashback ? 'Cashback' : 'Tx'
                    const merchant = transaction.merchant || transaction.description || (isRefund ? 'Card refund' : isCashback ? 'Standalone cashback' : 'Card transaction')
                    return <div key={transaction.id}>
                      <span><strong>{merchant}</strong><small><i className={`tx-type ${transaction.transaction_type}`}>{label}</i>{transaction.source} · {new Date(transaction.occurred_at).toLocaleDateString()}{transactionUrl && <a href={transactionUrl} target="_blank" rel="noreferrer" aria-label="Open transaction on explorer">Tx <ExternalLink size={8} /></a>}</small>{!isCashback && cashback > 0 && <em className="tx-cashback">+{formatMoneyCents(cashback)} cashback</em>}</span>
                      <b className={isRefund || isCashback ? 'value-positive' : 'value-negative'}>{isRefund || isCashback ? '+' : '-'}{formatMoneyCents(Math.abs(Number(transaction.amount_usd)))}</b>
                    </div>
                  })}{!visibleCardActivity.length && <p className="activity-empty">No matching events for this month.</p>}</div></div>
                </aside>
              </div>
            </section>
          )}

          {view === 'crypto' && (
            <section className="crypto-history-page">
              {historyError && <div className="error-banner"><ShieldCheck size={18} /><span>{historyError}</span><button className="secondary-button" onClick={() => void loadHistory(true)} disabled={historyLoading}>Retry history</button></div>}
              {historyLoading && <p role="status">Loading chart… up to 200 points</p>}
              <div className="history-kpis">
                <article><span>Current digital wealth</span><strong>{formatMoney(currentDigitalValue)}</strong><small>Crypto, stablecoins, NFTs and tokenized gold</small></article>
                <article><span>Latest weekly change</span><strong className={cryptoWeeklyChange >= 0 ? 'value-positive' : 'value-negative'}>{cryptoWeeklyChange >= 0 ? '+' : ''}{formatMoney(cryptoWeeklyChange)}</strong><small>{priorCryptoPoint ? `Since ${new Date(`${priorCryptoPoint.date}T00:00:00`).toLocaleDateString()}` : 'A second weekly snapshot is required'}</small></article>
                <article><span>Since tracking began</span><strong className={cryptoSinceStart >= 0 ? 'value-positive' : 'value-negative'}>{cryptoSinceStart >= 0 ? '+' : ''}{formatMoney(cryptoSinceStart)}</strong><small>{firstCryptoPoint ? `From ${new Date(`${firstCryptoPoint.date}T00:00:00`).toLocaleDateString()}` : 'Historical backfill pending'}</small></article>
                <article><span>History coverage</span><strong>{historyPayload?.stats.week_count || 0} weeks</strong><small>{firstCryptoPoint && latestCryptoPoint ? `${firstCryptoPoint.date} → ${latestCryptoPoint.date}` : 'No snapshots available'}</small></article>
              </div>

              <div className="history-grid">
                <article className="panel history-chart-panel">
                  <div className="panel-heading"><div><p className="eyebrow">WEEKLY ADDRESS SNAPSHOTS</p><h2>Crypto wealth over time</h2></div><div className="history-chart-actions"><span>{latestRangeCryptoPoint ? `${formatMoney(latestRangeCryptoPoint.total)} · ${chartCryptoHistory.length} points` : 'Pending'}</span><div className="history-filter-row"><label>Address / platform<select value={selectedCryptoPlatform} onChange={(event) => setSelectedCryptoPlatform(event.target.value)}><option value="all">All addresses / platforms</option>{cryptoPlatforms.map((platform) => <option key={platform} value={platform}>{platform}</option>)}</select></label><div className="range-toggle" aria-label="Crypto chart range">{cryptoRanges.map((range) => <button key={range} className={cryptoRange === range ? 'active' : ''} onClick={() => setCryptoRange(range)}>{range}</button>)}</div></div></div></div>
                  {chartCryptoHistory.length ? <div className="history-chart"><div className="history-chart-scroll"><div className="history-chart-canvas"><ResponsiveContainer width="100%" height="100%"><AreaChart data={cryptoChartData} onClick={(state) => { const date = String(state.activeLabel || ''); if (chartCryptoHistory.some((point) => point.date === date)) void selectHistoryPoint(date) }} margin={{ top: 8, right: 12, left: 8, bottom: 4 }}><defs><linearGradient id="cryptoArea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#68d3a0" stopOpacity={0.32} /><stop offset="1" stopColor="#68d3a0" stopOpacity={0} /></linearGradient></defs><CartesianGrid stroke="#1e252b" vertical={false} /><XAxis dataKey="date" minTickGap={42} tick={{ fill: '#5d6971', fontSize: 8 }} tickLine={false} axisLine={false} /><YAxis width={58} domain={['auto', 'auto']} tickFormatter={(value) => formatCompactMoney(Number(value))} tick={{ fill: '#5d6971', fontSize: 8 }} tickLine={false} axisLine={false} /><Tooltip formatter={(value) => [formatMoney(Number(value)), 'Wealth']} contentStyle={{ background: '#11171c', border: '1px solid #2a333a', borderRadius: 7, fontSize: 10 }} labelStyle={{ color: '#8d999f' }} />{selectedHistoryDate && <ReferenceLine x={selectedHistoryDate} stroke="#a6d9bd" strokeDasharray="3 3" />}<Area type="monotone" dataKey="value" stroke="#68d3a0" strokeWidth={2} fill="url(#cryptoArea)" dot={false} activeDot={{ r: 4, fill: '#0d1216', stroke: '#68d3a0' }} /><Brush dataKey="date" height={24} travellerWidth={8} stroke="#315b47" fill="#0d1216" tickFormatter={(date) => String(date).slice(0, 7)} /></AreaChart></ResponsiveContainer></div></div></div> : <div className="history-empty"><Coins size={24} /><strong>{historyLoading ? 'Loading wallet history…' : historyError ? 'History could not be loaded' : 'No wallet history available'}</strong><p>{historyLoading ? 'Current balances are available while the historical chart loads.' : historyError ? 'Use Retry history to load the chart again.' : 'Historical snapshots will appear here after a successful import.'}</p></div>}
                </article>

                <article className="panel history-address-panel">
                  <div className="panel-heading"><div><p className="eyebrow">{selectedCryptoPlatform === 'all' ? 'ADDRESS / PLATFORM' : 'ASSET / NETWORK'}</p><h2>{selectedHistoryDate ? 'Snapshot composition' : 'Latest composition'}</h2></div><span>{selectedHistoryDate && !selectedHistoryComposition ? compositionLoading ? 'Loading…' : 'Unavailable' : formatMoney(cryptoCompositionTotal)}</span></div>
                  <div className="history-composition-picker"><label>Snapshot <select aria-label="Snapshot composition date" value={selectedHistoryDate || ''} onChange={(event) => void selectHistoryPoint(event.target.value || null)}><option value="">Latest</option>{chartCryptoHistory.map((point) => <option key={point.date} value={point.date}>{point.date}</option>)}</select></label><small>Tap a chart point to inspect its weekly snapshot.</small></div>
                  {compositionLoading && <p role="status">Loading snapshot composition…</p>}
                  {compositionError && <p role="alert">{compositionError} <button className="secondary-button" onClick={() => void selectHistoryPoint(selectedHistoryDate)}>Retry</button></p>}
                  <div className="history-address-list">{cryptoPlatformRows.map((row) => { const delta = row.value - row.start; return <div key={row.platform}><span><strong>{row.platform}</strong><small>{cryptoCompositionTotal ? ((row.value / cryptoCompositionTotal) * 100).toFixed(1) : '0.0'}%{row.quantity == null ? ' of digital wealth' : ` · ${formatAmount(row.quantity)} units`}</small></span><b>{formatMoney(row.value)}</b><em className={delta >= 0 ? 'value-positive' : 'value-negative'}>{delta >= 0 ? '+' : ''}{formatMoney(delta)}</em></div> })}</div>
                </article>

                <article className="panel history-method-panel">
                  <div><p className="eyebrow">VALUATION METHOD</p><h2>Observed vs reconstructed</h2></div>
                  <p><strong>Observed</strong> snapshots use the balances and USD prices returned during each weekly sync. They are the source of truth going forward.</p>
                  <p><strong>Reconstructed</strong> history uses historical balances at each weekly block plus that asset’s USD price on the same date. Token and supported DeFi positions are combined across wallets and networks in Tuesday-to-Monday buckets. Each wallet/network contributes one observation per week. Older legacy weeks and unsupported protocols can remain partial. Reconstruction covers configured EVM wallets; Binance and Hyperliquid history starts with recorded syncs.</p>
                  <span>The complete wallet backfill includes token and DeFi positions from $0.01; the dashboard’s $100 display filter does not apply to this chart.</span>
                </article>
              </div>
            </section>
          )}

          {view === 'losses' && (
            <section className="losses-page">
              <div className="loss-kpis">
                <article><span>Estimated historical losses</span><strong className="value-negative">{lossTotalLow === lossTotalHigh ? `-${formatMoney(lossTotalLow)}` : `-${formatMoney(lossTotalLow)} to -${formatMoney(lossTotalHigh)}`}</strong><small>Do not subtract again from current net worth</small></article>
                <article><span>Realized</span><strong className="value-negative">-{formatMoney(realizedLoss)}</strong><small>Confirmed or user-reported closed losses</small></article>
                <article><span>Unrealized / mixed</span><strong className="value-negative">-{formatMoney(unrealizedLoss)}</strong><small>Current impairment and unresolved incidents</small></article>
                <article><span>Pending reconciliation</span><strong>{pendingLossEvents}</strong><small>Events missing cost, date, or final outcome</small></article>
              </div>
              <article className="panel losses-panel">
                <div className="panel-heading"><div><p className="eyebrow">EVENT LEDGER</p><h2>Loss events and valuation dates</h2></div><span>{lossEvents.length} events</span></div>
                <div className="losses-grid"><AgGridReact<LossEvent> theme={portfolioGridTheme} rowData={lossEvents} columnDefs={lossColumns} defaultColDef={{ sortable: true, resizable: true, floatingFilter: true }} getRowId={({ data }) => data.id} rowHeight={46} headerHeight={30} floatingFiltersHeight={28} /></div>
              </article>
            </section>
          )}

          {view === 'holdings' && (
            <section className="panel holdings-panel">
              <div className="table-tools"><label><Search size={17} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search assets or accounts" /></label><span>{filteredPositions.length} positions · click headers to sort</span></div>
              {positions.length ? (
                <div className="holdings-grid"><AgGridReact<HoldingGridRow> theme={portfolioGridTheme} rowData={holdingGridRows} columnDefs={holdingColumns} defaultColDef={{ sortable: true, resizable: true, floatingFilter: true }} quickFilterText={search} getRowId={({ data }) => data.id} rowHeight={36} headerHeight={30} floatingFiltersHeight={28} onRowClicked={({ data }) => { if (data && optionContract(data.asset)) window.location.hash = optionHref(data.asset) }} /></div>
              ) : <EmptyState onAdd={() => setShowHoldingForm(true)} />}
            </section>
          )}

          {view === 'risk' && <RiskPage positions={positions} positionsLoading={loading} currentTotal={total} refreshToken={riskRefreshToken} />}

          {view === 'reports' && <ReportsPage positions={positions} positionsLoading={loading} currentTotal={total} userId={session.user.id} />}

          {view === 'activity' && (
            <section className="panel compact-panel">
              <div className="panel-heading"><div><p className="eyebrow">AUDIT TRAIL</p><h2>Sync history</h2></div><span>{syncRuns.length} recent runs</span></div>
              {syncRuns.length ? <div className="table-scroll"><table className="dense-table"><thead><tr><th>Source</th><th>Status</th><th>Records</th><th>Started</th><th>Message</th></tr></thead><tbody>{syncRuns.map((run) => <tr key={run.id}><td><strong>{run.source}</strong></td><td><span className={`status-pill ${run.status}`}>{run.status}</span></td><td>{run.records_written}</td><td>{new Date(run.started_at).toLocaleString()}</td><td>{run.message || '—'}</td></tr>)}</tbody></table></div> : <EmptyState compact />}
            </section>
          )}
        </div>
      </main>
      {showHoldingForm && <HoldingForm accounts={accounts} onClose={() => setShowHoldingForm(false)} onSaved={load} />}
      <OptionAnalytics key={`options:${session.user.id}`} detailOnly positions={positions} loading={loading} />
      <ThesisRouter key={`thesis:${session.user.id}`} session={session} />
      <PortfolioChat key={session.user.id} session={session} goalsHost={goalsHost} />
    </div>
  )
}

function PasswordSettings({ open, email, onClose }: { open: boolean; email: string; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    setPassword('')
    setConfirmation('')
    setMessage('')
    setSaved(false)
    if (open && !dialog.open) dialog.showModal()
    if (!open && dialog.open) dialog.close()
  }, [open])
  async function save(event: FormEvent) {
    event.preventDefault()
    if (password.length < 12) { setMessage('Use at least 12 characters.'); return }
    if (password !== confirmation) { setMessage('The passwords do not match.'); return }
    setBusy(true)
    setMessage('')
    const enteredPassword = password
    setPassword('')
    setConfirmation('')
    try {
      // The current authenticated user changes only their own password.
      const result = await supabase.auth.updateUser({ password: enteredPassword })
      if (result.error) throw new Error(result.error.message)
      setSaved(true)
      setMessage('Password saved. Open the home-screen app, choose Password and sign in with your email and password.')
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : 'Unable to save the password. Please try again.')
    } finally { setBusy(false) }
  }
  return <dialog ref={dialogRef} className="asset-prices-dialog password-settings-dialog" aria-labelledby="password-settings-title" onClose={onClose}>
    <div className="asset-prices-header"><div><p className="eyebrow">YOUR ACCOUNT</p><h2 id="password-settings-title">Set/change password</h2></div><button className="asset-prices-close" aria-label="Close password settings" onClick={onClose}><X size={18} /></button></div>
    <p className="muted">Set a password for your own account to sign in directly from the home-screen app.</p>
    {!saved && <form className="password-settings-form" onSubmit={save}>
      <label htmlFor="password-account-email">Email address</label><input id="password-account-email" type="email" autoComplete="username" value={email} readOnly />
      <label htmlFor="account-password">New password</label><input id="account-password" type="password" autoComplete="new-password" minLength={12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder="At least 12 characters" disabled={busy} required />
      <label htmlFor="account-password-confirm">Confirm password</label><input id="account-password-confirm" type="password" autoComplete="new-password" minLength={12} maxLength={128} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} disabled={busy} required />
      <button className="primary-button" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save password'}</button>
    </form>}
    {message && <p className={`form-message ${saved ? 'sent' : 'error'}`} role="status">{message}</p>}
    {saved && <button className="secondary-button" onClick={onClose}>Done</button>}
  </dialog>
}


function EmptyState({ compact = false, onAdd }: { compact?: boolean; onAdd?: () => void }) {
  return <div className={`empty-state ${compact ? 'compact' : ''}`}><div className="icon-tile"><Layers3 size={22} /></div><strong>Your portfolio is ready for data</strong><p>Connect an importer or add the first holding manually.</p>{onAdd && <button className="primary-button compact" onClick={onAdd}><Plus size={17} />Add holding</button>}</div>
}

export default function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true) })
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => { setSession(nextSession); setReady(true) })
    return () => data.subscription.unsubscribe()
  }, [])

  if (!isConfigured) return <ConfigurationNotice />
  if (!ready) return <div className="loading-screen"><Sparkles size={24} /><span>Opening Northstar…</span></div>
  return session ? <Dashboard session={session} /> : <Login />
}
