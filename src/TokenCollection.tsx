import { useEffect, useMemo, useRef, useState } from 'react'
import { Copy, ExternalLink, ListChecks, RefreshCw, X } from 'lucide-react'
import { supabase } from './lib/supabase'
import './token-collection.css'

type Row = { id: string; symbol: string; name: string; chain_id: number; network: string; wallet: string; contract: string | null; quantity: string | null; value_usd: number; price_usd: number | null; kind: 'wallet' | 'protocol' | 'reward' | 'recovery'; protocol: string | null; protocol_url?: string; locked: boolean; unlock_at?: string | null; debt_usd?: number; status: string; balance_at: string; explorer?: string; closing_network?: boolean; source?: string }
type Notice = { network: string; chain_id: number; status: string; deadline: string; note: string; source_url: string; action_url: string; matched_positions: number; indexed_value_usd: number; coverage: string }
type Scan = { version: number; fetched_at: string; completed_at: string; wallet_count: number; rows: Row[]; rpc_checked: number; networks: { chain_id: number; name: string; explorer?: string }[]; indexed_network_count: number; notices: Notice[]; debank_status: string; coverage_notes: string[] }
const usd = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)
const short = (s: string) => `${s.slice(0, 8)}…${s.slice(-6)}`
const time = (s: string) => Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : 'Unavailable'
const https = (s?: string) => s && /^https:\/\/[^\s]+$/.test(s) ? s.replace(/\/$/, '') : undefined
function canonical(s: string) {
  const symbol = s.trim().toUpperCase()
  if (symbol === 'WETH') return 'ETH'
  if (['WBTC', 'BBTC', 'BTCB', 'UBTC'].includes(symbol)) return 'BTC'
  if (['USDC.E', 'USDC0'].includes(symbol)) return 'USDC'
  if (['USDT0', 'USDT.E'].includes(symbol)) return 'USDT'
  return symbol
}
function access(row: Row) {
  if (row.status === 'withdrawal_queued') return 'Withdrawal queued · not claimable yet'
  if (row.status === 'withdrawal_claimable') return 'Withdrawal ready to claim'
  if (row.locked) return row.unlock_at ? `Locked until ${time(row.unlock_at)}` : 'Locked · unlock date unknown'
  if (row.status === 'wallet_checked') return 'Wallet balance checked'
  if (row.status === 'unclaimed_flag') return 'Recovery unclaimed · proof/claim execution not checked'
  if (row.status === 'claimable_api') return 'Merkl API reports unclaimed reward'
  if (row.status === 'repay_required') return 'Debt present · unwind position first'
  if (row.kind === 'reward') return 'Indexed reward · claim not verified'
  return row.kind === 'protocol' ? 'Protocol · exit not checked' : 'Indexed wallet balance'
}
export function TokenCollection() {
  const dialog = useRef<HTMLDialogElement>(null), request = useRef<AbortController | null>(null)
  const [scan, setScan] = useState<Scan | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  const [excluded, setExcluded] = useState(''), [minimum, setMinimum] = useState(1), [network, setNetwork] = useState('all'), [wallet, setWallet] = useState('all'), [copied, setCopied] = useState('')
  useEffect(() => () => request.current?.abort(), [])
  async function load() {
    request.current?.abort()
    const controller = new AbortController(); request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 15000)
    setBusy(true); setError('')
    try {
      const result = await supabase.from('assets').select('metadata').eq('symbol', '_TOKEN_COLLECTION').eq('network', 'collection:other-networks:v2').limit(1).abortSignal(controller.signal).maybeSingle()
      if (result.error) throw result.error
      const data = result.data?.metadata?.token_collection
      if (!data || data.version !== 2 || !Array.isArray(data.rows)) throw new Error('No other-network collection scan is saved yet.')
      if (!controller.signal.aborted) setScan(data as Scan)
    } catch (e) { if (request.current === controller) setError(e instanceof Error ? e.message : 'Unable to load collection scan.') }
    finally { window.clearTimeout(timer); if (request.current === controller) { request.current = null; setBusy(false) } }
  }
  function close() { request.current?.abort(); dialog.current?.close() }
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); setCopied(value) } catch { setError('Copy was unavailable. The full wallet address is shown below.') }
  }
  const rows = useMemo(() => {
    const skip = new Set(excluded.split(/[,;\n]+/).map(canonical).filter(Boolean))
    return (scan?.rows || []).filter((r) => ![1, 42161].includes(r.chain_id) && r.status !== 'written_off' && Number.isFinite(r.value_usd) && r.value_usd > 0 && (r.value_usd >= minimum || r.closing_network) && !skip.has(canonical(r.symbol)) && (network === 'all' || String(r.chain_id) === network) && (wallet === 'all' || wallet === r.wallet)).sort((a, b) => Number(Boolean(b.closing_network)) - Number(Boolean(a.closing_network)) || b.value_usd - a.value_usd)
  }, [scan, excluded, minimum, network, wallet])
  const networkTotals = useMemo(() => {
    const skip = new Set(excluded.split(/[,;\n]+/).map(canonical).filter(Boolean))
    const grouped = new Map<number, { name: string; value: number }>()
    for (const row of scan?.rows || []) {
      if ([1, 42161].includes(row.chain_id) || row.locked || row.status === 'written_off' || !Number.isFinite(row.value_usd) || row.value_usd <= 0 || skip.has(canonical(row.symbol)) || (wallet !== 'all' && row.wallet !== wallet)) continue
      const group = grouped.get(row.chain_id) || { name: row.network, value: 0 }
      group.value += row.value_usd; grouped.set(row.chain_id, group)
    }
    return [...grouped].filter(([, row]) => row.value >= .01).sort((a, b) => b[1].value - a[1].value)
  }, [scan, excluded, wallet])
  const total = (kind: string) => rows.filter((r) => r.kind === kind && !r.locked).reduce((sum, r) => sum + r.value_usd, 0)
  const lockedValue = rows.filter((r) => r.locked).reduce((sum, r) => sum + r.value_usd, 0)
  const wallets = [...new Set((scan?.rows || []).map((r) => r.wallet))].sort()
  return <>
    <button className="prices-button" aria-haspopup="dialog" onClick={() => { dialog.current?.showModal(); void load() }}><ListChecks size={13} />Collect</button>
    <dialog ref={dialog} className="token-collection-dialog" aria-labelledby="token-collection-title" onCancel={() => request.current?.abort()} onClick={(event) => { if (event.target === event.currentTarget) close() }}>
      <header><div><h2 id="token-collection-title">Collect from other networks</h2><p>Ethereum and Arbitrum excluded · {scan?.wallet_count ?? '—'} EVM wallets · {scan?.indexed_network_count ?? '—'} indexed networks · scan {scan ? time(scan.fetched_at) : 'not loaded'}</p></div><button onClick={close} aria-label="Close token collection"><X size={17} /></button></header>
      <p className="collection-note">Collect all token types on the other networks, including ETH, USDC, USDT, PENDLE and AAVE. Ethereum and Arbitrum are excluded by network. Values are estimates before gas and slippage.</p>
      <div className="collection-filters"><label>Additional tokens to keep<input value={excluded} onChange={(event) => setExcluded(event.target.value)} aria-label="Additional token exclusions on other networks" placeholder="None · optional comma-separated symbols" /></label><label>Minimum value<select value={minimum} onChange={(event) => setMinimum(Number(event.target.value))}><option value={100}>$100+</option><option value={10}>$10+</option><option value={1}>$1+</option><option value={0}>All priced balances</option></select></label><label>Network<select value={network} onChange={(event) => setNetwork(event.target.value)}><option value="all">All other networks</option>{[...(scan?.networks || [])].sort((a, b) => a.name.localeCompare(b.name)).map((n) => <option key={n.chain_id} value={n.chain_id}>{n.name}</option>)}</select></label><label>Wallet<select value={wallet} onChange={(event) => setWallet(event.target.value)}><option value="all">All wallets</option>{wallets.map((w) => <option key={w} value={w}>{short(w)}</option>)}</select></label></div>
      <div className="collection-totals"><span>Wallet tokens · gross<strong>{usd(total('wallet'))}</strong></span><span>Protocol positions · net estimate<strong>{usd(total('protocol'))}</strong></span><span>Rewards / recovery · estimate<strong>{usd(total('reward') + total('recovery'))}</strong></span>{lockedValue > 0 && <span>Locked / queued · excluded from the three totals<strong>{usd(lockedValue)}</strong></span>}<button disabled={busy} onClick={() => void load()}><RefreshCw size={12} />{busy ? 'Loading…' : 'Reload saved scan'}</button></div>
      {scan && <details className="collection-notices" open><summary>Closing / changed networks · coverage across all five wallets</summary><div>{scan.notices.map((n) => <section key={n.chain_id}><header><strong>{n.network}</strong><span>{n.status}</span></header><b>{n.deadline}</b><p>{n.note}</p><p>{n.coverage}{n.matched_positions > 0 ? ` Known positions: ${n.matched_positions} · ${usd(n.indexed_value_usd)} estimated.` : ''}</p><a href={https(n.source_url)} target="_blank" rel="noreferrer">Official notice <ExternalLink size={9} /></a>{n.action_url !== n.source_url && <a href={https(n.action_url)} target="_blank" rel="noreferrer">Official recovery / review page <ExternalLink size={9} /></a>}</section>)}</div></details>}
      {networkTotals.length > 0 && <details className="collection-network-totals" open><summary>Networks with priced balances · includes dust below the minimum, excludes locked / queued positions</summary><div>{networkTotals.map(([id, n]) => <button key={id} onClick={() => { setNetwork(String(id)); setMinimum(0) }}><span>{n.name}</span><strong>{usd(n.value)}</strong></button>)}</div></details>}
      <p className="collection-note">{rows.length} positions shown. Closing-network balances are shown below the minimum too. Locked funds and queued withdrawals are separate. Reloading reads the saved scan; it does not fetch new chain balances.</p>
      {error && <p className="collection-error" role="status">{error}</p>}{copied && <p className="collection-copied" role="status">Copied {copied}</p>}
      <div className="collection-table-scroll"><table><thead><tr><th>Token / network</th><th>Wallet</th><th>Units</th><th>Value · USD</th><th>Access / source time</th></tr></thead><tbody>{rows.map((r) => {
        const explorer = https(r.explorer)
        return <tr key={r.id} className={r.closing_network ? 'collection-priority-row' : ''}><td><strong>{r.symbol}</strong>{explorer && r.contract ? <a href={`${explorer}/${r.kind === 'wallet' ? 'token' : 'address'}/${r.contract}${r.kind === 'wallet' ? `?a=${r.wallet}` : ''}`} target="_blank" rel="noreferrer">{r.network}<ExternalLink size={9} /></a> : <small>{r.network}</small>}<small>{r.protocol || r.name}</small>{https(r.protocol_url) && <a href={https(r.protocol_url)} target="_blank" rel="noreferrer">Official protocol <ExternalLink size={9} /></a>}</td><td>{explorer ? <a href={`${explorer}/address/${r.wallet}`} target="_blank" rel="noreferrer">{short(r.wallet)}</a> : <span>{short(r.wallet)}</span>}<button className="collection-copy" onClick={() => void copy(r.wallet)} aria-label={`Copy ${r.wallet}`}><Copy size={11} /></button><small className="collection-wallet-full">{r.wallet}</small></td><td title={r.quantity || 'Multiple assets / unknown units'}>{r.quantity == null || !Number.isFinite(Number(r.quantity)) ? 'Multiple assets' : Number(r.quantity).toLocaleString('en-US', { maximumFractionDigits: 8 })}</td><td><strong>{usd(r.value_usd)}</strong>{Boolean(r.debt_usd) && <small>Net after {usd(r.debt_usd!)} debt; supply units shown</small>}</td><td><span className={r.locked ? 'collection-error' : ''}>{access(r)}</span><small>{time(r.balance_at)}</small><small>{r.source}</small></td></tr>
      })}</tbody></table></div>
      {!busy && !rows.length && <p className="collection-note">No positions match these filters. Unknown network coverage is not a zero balance.</p>}
      {scan && <details className="collection-writeoffs"><summary>Coverage and DeBank status</summary><p>{scan.debank_status}</p><ul>{scan.coverage_notes.map((note) => <li key={note}>{note}</li>)}</ul></details>}
    </dialog>
  </>
}
