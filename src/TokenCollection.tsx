import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, ExternalLink, ListChecks, RefreshCw, X } from 'lucide-react'
import { supabase } from './lib/supabase'
import './token-collection.css'

type Row = { id: string; symbol: string; name: string; chain_id: number; network: string; wallet: string; contract: string | null; quantity: string | null; value_usd: number; price_usd: number | null; kind: 'wallet' | 'protocol'; protocol: string | null; locked: boolean; status: string; balance_at: string }
type Scan = { version: number; fetched_at: string; completed_at: string; wallet_count: number; rows: Row[]; rpc_checked: number }
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
const short = (s: string) => `${s.slice(0, 8)}…${s.slice(-6)}`
const time = (s: string) => Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : 'Unavailable'
const root = (chain: number) => chain === 1 ? 'https://etherscan.io' : 'https://arbiscan.io'
function canonical(s: string) {
  const symbol = s.trim().toUpperCase()
  if (['WETH'].includes(symbol)) return 'ETH'
  if (['WBTC', 'BBTC', 'BTCB', 'UBTC'].includes(symbol)) return 'BTC'
  if (['USDC.E', 'USDC0'].includes(symbol)) return 'USDC'
  if (['USDT0', 'USDT.E'].includes(symbol)) return 'USDT'
  return symbol
}
export function TokenCollection() {
  const dialog = useRef<HTMLDialogElement>(null)
  const request = useRef<AbortController | null>(null)
  const [scan, setScan] = useState<Scan | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [excluded, setExcluded] = useState('PENDLE, ETH, USDC, USDT, AAVE')
  const [minimum, setMinimum] = useState(1)
  const [network, setNetwork] = useState('all')
  const [wallet, setWallet] = useState('all')
  const [copied, setCopied] = useState('')
  useEffect(() => () => request.current?.abort(), [])
  async function load() {
    request.current?.abort()
    const controller = new AbortController(); request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 15000)
    setBusy(true); setError('')
    try {
      const result = await supabase.from('assets').select('metadata').eq('symbol', '_TOKEN_COLLECTION').eq('network', 'collection:eth-arb:v1').limit(1).abortSignal(controller.signal).maybeSingle()
      if (result.error) throw result.error
      const data = result.data?.metadata?.token_collection
      if (!data || data.version !== 1 || !Array.isArray(data.rows)) throw new Error('No collection scan is saved yet.')
      if (!controller.signal.aborted) setScan(data as Scan)
    } catch (e) {
      if (request.current === controller) setError(e instanceof Error ? e.message : 'Unable to load collection scan.')
    } finally { window.clearTimeout(timer); if (request.current === controller) { request.current = null; setBusy(false) } }
  }
  function close() { request.current?.abort(); dialog.current?.close() }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(value) } catch { setError('Copy was unavailable. The full wallet address is shown below.') }
  }
  const rows = useMemo(() => {
    const skip = new Set(excluded.split(/[,;\n]+/).map(canonical).filter(Boolean))
    return (scan?.rows || []).filter((r) => [1, 42161].includes(r.chain_id) && r.status !== 'written_off' && Number.isFinite(r.value_usd) && r.value_usd > 0 && r.value_usd >= minimum && !skip.has(canonical(r.symbol)) && (network === 'all' || String(r.chain_id) === network) && (wallet === 'all' || wallet === r.wallet)).sort((a, b) => b.value_usd - a.value_usd)
  }, [scan, excluded, minimum, network, wallet])
  const walletValue = rows.filter((r) => r.kind === 'wallet' && !r.locked).reduce((sum, r) => sum + r.value_usd, 0)
  const protocolValue = rows.filter((r) => r.kind === 'protocol' && !r.locked).reduce((sum, r) => sum + r.value_usd, 0)
  const lockedValue = rows.filter((r) => r.locked).reduce((sum, r) => sum + r.value_usd, 0)
  const wallets = [...new Set((scan?.rows || []).map((r) => r.wallet))].sort()
  const writeoffs = (scan?.rows || []).filter((r) => r.status === 'written_off')
  return <>
    <button className="prices-button" aria-haspopup="dialog" onClick={() => { dialog.current?.showModal(); void load() }}><ListChecks size={13} />Collect</button>
    <dialog ref={dialog} className="token-collection-dialog" aria-labelledby="token-collection-title" onCancel={() => request.current?.abort()} onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <header><div><h2 id="token-collection-title">Tokens to collect</h2><p>Ethereum &amp; Arbitrum · {scan?.wallet_count ?? '—'} wallets · scan {scan ? time(scan.fetched_at) : 'not loaded'}</p></div><button onClick={close} aria-label="Close token collection"><X size={17} /></button></header>
      <div className="collection-filters"><label>Keep these tokens<input value={excluded} onChange={(event) => setExcluded(event.target.value)} aria-label="Tokens excluded from collection" placeholder="Comma-separated symbols" /></label><label>Minimum value<select value={minimum} onChange={(event) => setMinimum(Number(event.target.value))}><option value={100}>$100+</option><option value={10}>$10+</option><option value={1}>$1+</option><option value={0}>All priced balances</option></select></label><label>Network<select value={network} onChange={(event) => setNetwork(event.target.value)}><option value="all">Both networks</option><option value="1">Ethereum</option><option value="42161">Arbitrum</option></select></label><label>Wallet<select value={wallet} onChange={(event) => setWallet(event.target.value)}><option value="all">All wallets</option>{wallets.map((w) => <option key={w} value={w}>{short(w)}</option>)}</select></label></div>
      <p className="collection-note">ETH also keeps WETH; USDC/USDT include bridged aliases. Add BTC above to keep BBTC and WBTC too. Amounts are gross estimates before gas and slippage; protocol exits and token transfer restrictions are not checked.</p>
      <div className="collection-totals"><span>Wallet tokens · estimated<strong>{usd(walletValue)}</strong></span><span>Protocol positions · estimated<strong>{usd(protocolValue)}</strong></span>{lockedValue > 0 && <span>Locked · excluded from the two totals<strong>{usd(lockedValue)}</strong></span>}<button disabled={busy} onClick={() => void load()}><RefreshCw size={12} />{busy ? 'Loading…' : 'Reload saved scan'}</button></div>
      <p className="collection-note">{rows.length} positions shown. Each row has its own balance-check time. Reloading reads the saved scan; it does not fetch new chain balances.</p>
      {error && <p className="collection-error" role="status">{error}</p>}
      {copied && <p className="collection-copied" role="status">Copied {copied}</p>}
      <div className="collection-table-scroll"><table><thead><tr><th>Token / network</th><th>Wallet</th><th>Units</th><th>Value · USD</th><th>Balance / access</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id}><td><strong>{r.symbol}</strong>{r.contract ? <a href={`${root(r.chain_id)}/token/${r.contract}?a=${r.wallet}`} target="_blank" rel="noreferrer">{r.network}<ExternalLink size={9} /></a> : <small>{r.network}</small>}<small>{r.kind === 'protocol' ? r.protocol || 'Protocol' : r.name}</small></td><td><a href={`${root(r.chain_id)}/address/${r.wallet}`} target="_blank" rel="noreferrer" title={r.wallet}>{short(r.wallet)}</a><button className="collection-copy" onClick={() => void copy(r.wallet)} aria-label={`Copy ${r.wallet}`}><Copy size={11} /></button><small className="collection-wallet-full">{r.wallet}</small></td><td title={r.quantity || 'Unknown units'}>{r.quantity == null || !Number.isFinite(Number(r.quantity)) ? 'Protocol position' : Number(r.quantity).toLocaleString('en-US', { maximumFractionDigits: 8 })}</td><td><strong>{usd(r.value_usd)}</strong></td><td><span className={r.locked ? 'collection-error' : ''}>{r.locked ? 'Locked' : r.status === 'wallet_checked' ? 'Wallet balance checked' : r.kind === 'protocol' ? 'Protocol · exit not checked' : 'Indexer estimate'}</span><small>{time(r.balance_at)}</small></td></tr>)}</tbody></table></div>
      {!busy && !rows.length && <p className="collection-note">No positions match these filters.</p>}
      {writeoffs.length > 0 && <details className="collection-writeoffs"><summary>Excluded write-offs · {writeoffs.length}</summary>{writeoffs.map((r) => <p key={r.id}>{r.symbol} · {r.network} · {short(r.wallet)} — owner write-off, counted as $0. Indexer nominal values are excluded.</p>)}</details>}
    </dialog>
  </>
}
