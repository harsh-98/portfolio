import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { X, RefreshCw, ArrowLeft } from 'lucide-react'
import type { Position } from './types'
import { supabase } from './lib/supabase'
import { heldOptions, inferredGreeks, modelGreeks, optionContract, optionHref, yearsToExpiry, type Greeks, type OptionQuoteCache } from './lib/option-analytics'
import { TickerThesis } from './TickerThesis'
import './option-analytics.css'
const usd = (n: number | null | undefined) => n != null && Number.isFinite(n) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n) : '—'
const number = (n: number | undefined, digits = 4) => n != null && Number.isFinite(n) ? n.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—'
const date = (s?: string | null) => s && Number.isFinite(Date.parse(s)) ? new Date(s).toLocaleString() : 'Unavailable'
const fields = [
  { key: 'delta', title: 'Delta', unit: 'per $1 move', description: 'Approximate option premium change for a $1 rise in the underlying.' },
  { key: 'gamma', title: 'Gamma', unit: 'delta per $1 move', description: 'Change in delta for a $1 rise in the underlying.' },
  { key: 'theta', title: 'Theta', unit: 'USD / calendar day', description: 'Approximate premium change after one calendar day, with other inputs held fixed.' },
  { key: 'vega', title: 'Vega', unit: 'USD / 1% IV', description: 'Approximate premium change for a one percentage point rise in implied volatility.' },
] as const
function readRoute() {
  if (!window.location.hash.startsWith('#/option/')) return null
  try { return decodeURIComponent(window.location.hash.slice(9)).slice(0, 120) || null } catch { return null }
}
function GreekCells({ greeks, multiplier = 1 }: { greeks: Greeks | null; multiplier?: number }) {
  return <>{fields.map((f) => <td key={f.key} title={f.description}>{number(greeks ? greeks[f.key] * multiplier : undefined)}</td>)}</>
}
export function OptionAnalytics({ positions, loading, detailOnly = false }: { positions: Position[]; loading: boolean; detailOnly?: boolean }) {
  const held = useMemo(() => heldOptions(positions), [positions])
  const [cache, setCache] = useState<OptionQuoteCache | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  const [symbol, setSymbol] = useState(readRoute)
  const [reload, setReload] = useState(0)
  const [open, setOpen] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const change = () => { setSymbol(readRoute()); dialog.current?.close(); setOpen(false) }
    window.addEventListener('hashchange', change)
    return () => window.removeEventListener('hashchange', change)
  }, [])
  const load = useCallback(async () => {
    request.current?.abort()
    const controller = new AbortController(); request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 15000)
    setBusy(true); setError('')
    try {
      const result = await supabase.from('assets').select('metadata').eq('symbol', '_OPTION_MARKET_DATA').eq('network', 'option-quotes:v1').limit(1).abortSignal(controller.signal).maybeSingle()
      if (result.error) throw result.error
      const doc = result.data?.metadata?.option_quotes
      if (!doc || doc.version !== 1 || typeof doc.quotes !== 'object') throw new Error('Option quote feed has not been populated yet.')
      if (!controller.signal.aborted) setCache(doc as OptionQuoteCache)
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'Unable to load saved option quotes.')
      else if (request.current === controller) setError('Option quote request timed out. Try again.')
    } finally { window.clearTimeout(timer); if (request.current === controller) { request.current = null; setBusy(false) } }
  }, [])
  useEffect(() => {
    if (detailOnly ? !symbol : !open) return
    void load()
    const timer = window.setInterval(() => { if (!document.hidden) void load() }, 60000)
    return () => { window.clearInterval(timer); request.current?.abort(); request.current = null }
  }, [detailOnly, open, held.length, symbol, load, reload])
  const closeDetail = () => { window.history.replaceState(null, '', window.location.pathname + window.location.search); setSymbol(null) }
  return <>
    {!detailOnly && <><button className="option-greeks-trigger" type="button" onClick={() => { setOpen(true); dialog.current?.showModal() }}>Open options · Greeks <small>{held.length} positions</small><span>Δ · Γ · Θ · ν →</span></button>
    <dialog ref={dialog} className="options-analytics-dialog" aria-labelledby="option-overview-title" onClose={() => setOpen(false)} onClick={(e) => { if (e.target === e.currentTarget) e.currentTarget.close() }}>
      <header><div><small>CURRENT HOLDINGS</small><h2 id="option-overview-title">Options &amp; Greeks</h2></div><button aria-label="Close options" onClick={() => dialog.current?.close()}><X size={16} /></button></header>
      {open && <><div className="option-feed-status"><span>Public last trades · not a live bid / ask feed<br />Fetched {date(cache?.fetched_at)} · server refresh about every 15m during US market hours</span><button disabled={busy} onClick={() => void load()}><RefreshCw size={12} />{busy ? 'Loading…' : 'Reload saved quotes'}</button></div>
      {error && <p className="option-data-error" role="status">{error}</p>}
      <p className="option-data-note">Greeks are Black–Scholes estimates at each option’s quoted trade time, using a matching underlying price. Rates: 4%; dividend yield: 0%. Each row can have a different timestamp. Click a contract for position exposure and editable model inputs.</p>
      <div className="option-greeks-scroll"><table className="option-greeks-table"><thead><tr><th>Contract / quote time</th><th>Qty</th><th>Last / share</th>{fields.map((f) => <th key={f.key} title={f.description}>{f.title}</th>)}</tr></thead><tbody>{held.map(({ position, contract }) => {
        const quote = cache?.quotes[contract.occ], greek = inferredGreeks(contract, quote)
        const expired = yearsToExpiry(contract.expiry, Date.now()) <= 0
        return <tr key={position.id}><td><a href={optionHref(position.asset.symbol)}>{position.asset.symbol}</a><small>{position.account.name} · {expired ? 'Expired · reconcile holding' : `${date(quote?.quote_at)}${quote?.quote_at && Date.now() - Date.parse(quote.quote_at) > 86400000 ? ' · stale' : ''}`}</small>{quote?.error && <small className="option-data-error">Refresh failed · showing last saved data</small>}</td><td>{number(Number(position.quantity), 2)}</td><td>{usd(quote?.premium)}</td><GreekCells greeks={expired ? null : greek} /></tr>
      })}</tbody></table></div>
      {!held.length && <p>{loading ? 'Loading positions…' : 'No open option positions in the saved portfolio.'}</p>}
      <p className="option-data-note">Greeks above are per share. “—” means the data cannot support a reliable estimate. Expired and closed contracts have no current Greeks.</p></>}
    </dialog>
    </>}
    {detailOnly && symbol && <OptionDetail key={symbol} symbol={symbol} positions={positions} loading={loading} cache={cache} error={error} busy={busy} onReload={() => { setReload((n) => n + 1) }} onClose={closeDetail} />}
  </>
}
function OptionDetail({ symbol, positions, loading, cache, error, busy, onReload, onClose }: { symbol: string; positions: Position[]; loading: boolean; cache: OptionQuoteCache | null; error: string; busy: boolean; onReload: () => void; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const holdings = positions.filter((p) => p.asset.symbol === symbol && Number(p.quantity) !== 0)
  const contract = optionContract(symbol, holdings[0]?.metadata)
  const quote = contract ? cache?.quotes[contract.occ] : undefined
  const expired = contract ? yearsToExpiry(contract.expiry, Date.now()) <= 0 : false
  const greek = contract && !expired ? inferredGreeks(contract, quote) : null
  const quantity = holdings.reduce((sum, p) => sum + Number(p.quantity), 0)
  const [iv, setIv] = useState(''), [spot, setSpot] = useState(''), [rate, setRate] = useState('4'), [dividend, setDividend] = useState('0')
  useEffect(() => { ref.current?.showModal() }, [])
  const s = spot === '' ? Number(quote?.underlying_price) : Number(spot)
  const v = iv === '' ? null : Number(iv) / 100
  const scenario = contract && v != null && rate !== '' && dividend !== '' ? modelGreeks(contract, s, yearsToExpiry(contract.expiry, Date.now()), v, Number(rate) / 100, Number(dividend) / 100) : null
  return <dialog ref={ref} className="options-analytics-dialog option-detail-page" aria-labelledby="option-detail-title" onCancel={(e) => { e.preventDefault(); onClose() }}>
    <header><div><small>OPTION CONTRACT</small><h2 id="option-detail-title">{symbol}</h2></div><button onClick={onClose} aria-label="Close option details"><X size={16} /></button></header>
    <nav><button onClick={onClose}><ArrowLeft size={12} />Portfolio</button><TickerThesis symbol={symbol}>Edit investment thesis</TickerThesis></nav>
    {!contract ? <p>Unrecognized option contract.</p> : <>
      <div className="option-contract-facts"><span>Underlying<strong>{contract.underlying}</strong></span><span>Strike<strong>{usd(contract.strike)}</strong></span><span>Type<strong>{contract.side}</strong></span><span>Expiry<strong>{contract.expiry}</strong></span><span>Contracts<strong>{number(quantity, 2)}</strong></span><span>Multiplier<strong>{contract.multiplier} shares</strong></span></div>
      {!holdings.length && <p className="option-data-note">{loading ? 'Loading holdings…' : 'This contract is closed or is not in the current portfolio.'}</p>}
      {quote?.quote_at && Date.now() - Date.parse(quote.quote_at) > 86400000 && <p className="option-data-error">Stale last trade: this contract has not reported a trade within 24 hours. Historical Greeks below do not describe today’s market.</p>}
      {expired && <p className="option-data-error">Expired contract. Current Greeks are unavailable; reconcile any remaining saved holding.</p>}
      <div className="option-feed-status"><span>{quote?.source || 'Public option feed'}<br />Last trade {date(quote?.quote_at)} · fetched {date(quote?.fetched_at)}</span><button disabled={busy} onClick={onReload}><RefreshCw size={12} />{busy ? 'Loading…' : 'Reload saved quotes'}</button></div>
      {(error || quote?.error) && <p className="option-data-error" role="status">{error || quote?.error}</p>}
      <div className="option-contract-facts"><span>Last premium / share<strong>{usd(quote?.premium)}</strong></span><span>Last / contract<strong>{quote?.premium == null ? '—' : usd(quote.premium * contract.multiplier)}</strong></span><span>Underlying last<strong>{usd(quote?.underlying_price)}</strong><small>{date(quote?.underlying_at)}</small></span></div>
      <h3>Greeks at last trade</h3>
      <p className="option-data-note">{greek ? `Estimated IV ${number(greek.iv * 100, 2)}%. Underlying ${usd(quote?.model_spot)} at ${date(quote?.model_at)}.` : 'No estimate: a matching underlying price or a valid implied volatility is unavailable.'} These are historical estimates at the option trade time, not current live Greeks.</p>
      <div className="option-greek-cards">{fields.map((f) => <article key={f.key}><small>{f.title}</small><strong>{number(greek?.[f.key])}</strong><span>{f.unit}</span><p>{f.description}</p></article>)}</div>
      <div className="option-greeks-scroll"><table className="option-greeks-table"><thead><tr><th>Exposure</th>{fields.map((f) => <th key={f.key}>{f.title}</th>)}</tr></thead><tbody><tr><td>One {contract.multiplier}-share contract</td><GreekCells greeks={greek} multiplier={contract.multiplier} /></tr><tr><td>Entire position · {number(quantity, 2)} contracts</td><GreekCells greeks={greek} multiplier={contract.multiplier * quantity} /></tr></tbody></table></div>
      <h3>Current model estimate</h3><p className="option-data-note">Enter an IV to calculate a scenario at today’s time to expiry. Inputs are assumptions; this does not create a market quote or update your balance.</p>
      <div className="option-model-inputs"><label>Underlying USD<input type="number" min="0.0001" step="any" placeholder={quote?.underlying_price == null ? 'Spot price' : String(quote.underlying_price)} value={spot} onChange={(e) => setSpot(e.target.value)} /></label><label>IV %<input type="number" min="0.01" max="1000" step="any" placeholder="Enter IV" value={iv} onChange={(e) => setIv(e.target.value)} /></label><label>Interest rate %<input type="number" step="any" value={rate} onChange={(e) => setRate(e.target.value)} /></label><label>Dividend yield %<input type="number" step="any" value={dividend} onChange={(e) => setDividend(e.target.value)} /></label></div>
      {iv && !scenario && <p className="option-data-error">Enter valid spot, IV, rate and dividend inputs for an unexpired contract.</p>}
      <div className="option-greeks-scroll"><table className="option-greeks-table"><thead><tr><th>Scenario / share</th>{fields.map((f) => <th key={f.key}>{f.title}</th>)}</tr></thead><tbody><tr><td>Theoretical premium {usd(scenario?.premium)}</td><GreekCells greeks={scenario} /></tr></tbody></table></div>
      <p className="option-data-note">Black–Scholes uses European exercise and a continuous dividend yield. US equity and ETF options usually allow early exercise; dividends, illiquid prints and near-expiry contracts can materially change broker Greeks. Historical IV uses assumed 4% interest and 0% dividend yield. Quotes may be delayed or stale.</p>
    </>}
  </dialog>
}
