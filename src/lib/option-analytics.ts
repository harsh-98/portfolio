import type { Position } from '../types'

export type OptionContract = { underlying: string; expiry: string; strike: number; side: 'call' | 'put'; occ: string; multiplier: number }
export type OptionQuote = { occ: string; premium?: number; quote_at?: string; underlying_price?: number; underlying_at?: string; model_spot?: number | null; model_at?: string | null; source?: string; fetched_at?: string; bid?: number | null; ask?: number | null; error?: string }
export type OptionQuoteCache = { version: number; fetched_at: string; quotes: Record<string, OptionQuote> }
export function optionContract(symbol: string, metadata: Record<string, unknown> = {}): OptionContract | null {
  const match = /^([A-Z.]+) (\d{2})\/(\d{2})\/(\d{4}) ([\d.]+) ([CP])$/.exec(symbol.toUpperCase())
  if (!match) return null
  const [, underlying, month, day, year, rawStrike, side] = match
  const strike = Number(rawStrike), expiry = `${year}-${month}-${day}`
  if (!Number.isFinite(strike) || strike <= 0 || !Number.isFinite(Date.parse(expiry))) return null
  const multiplier = Number(metadata.contract_multiplier ?? 100)
  if (!Number.isFinite(multiplier) || multiplier <= 0) return null
  return { underlying, expiry, strike, side: side === 'C' ? 'call' : 'put', occ: `${underlying}${year.slice(2)}${month}${day}${side}${Math.round(strike * 1000).toString().padStart(8, '0')}`, multiplier }
}
export function heldOptions(positions: Position[]) {
  return positions.flatMap((position) => {
    const contract = optionContract(position.asset.symbol, position.metadata)
    return contract && Number(position.quantity) !== 0 ? [{ position, contract }] : []
  }).sort((a, b) => a.contract.expiry.localeCompare(b.contract.expiry) || a.position.asset.symbol.localeCompare(b.position.asset.symbol))
}
const pdf = (x: number) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI)
// Standard normal CDF; Abramowitz–Stegun approximation (absolute error < 8e-8).
function cdf(x: number) {
  const t = 1 / (1 + .2316419 * Math.abs(x))
  const p = 1 - pdf(x) * t * (.319381530 + t * (-.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  return x >= 0 ? p : 1 - p
}
export type Greeks = { delta: number; gamma: number; theta: number; vega: number; premium: number; iv: number }
export function yearsToExpiry(expiry: string, at: number) {
  // Standard US equity options stop trading at 16:00 New York (DST aware).
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'shortOffset' }).formatToParts(new Date(`${expiry}T16:00:00Z`)).find((p) => p.type === 'timeZoneName')?.value
  const hour = offset === 'GMT-4' ? 20 : 21
  return (Date.parse(`${expiry}T${hour}:00:00Z`) - at) / (365 * 86400000)
}
export function modelGreeks(contract: OptionContract, spot: number, time: number, iv: number, rate = .04, dividend = 0): Greeks | null {
  if (![spot, time, iv, rate, dividend].every(Number.isFinite) || spot <= 0 || time <= 0 || iv <= 0 || iv > 10) return null
  const k = contract.strike, root = Math.sqrt(time), d1 = (Math.log(spot / k) + (rate - dividend + iv * iv / 2) * time) / (iv * root), d2 = d1 - iv * root
  const dq = Math.exp(-dividend * time), dr = Math.exp(-rate * time), phi = pdf(d1), call = contract.side === 'call'
  const premium = call ? spot * dq * cdf(d1) - k * dr * cdf(d2) : k * dr * cdf(-d2) - spot * dq * cdf(-d1)
  const thetaBase = -spot * dq * phi * iv / (2 * root)
  return { premium: Math.max(0, premium), iv, delta: dq * (call ? cdf(d1) : cdf(d1) - 1), gamma: dq * phi / (spot * iv * root), vega: spot * dq * phi * root / 100,
    theta: (thetaBase + (call ? -rate * k * dr * cdf(d2) + dividend * spot * dq * cdf(d1) : rate * k * dr * cdf(-d2) - dividend * spot * dq * cdf(-d1))) / 365 }
}
export function inferredGreeks(contract: OptionContract, quote?: OptionQuote): Greeks | null {
  if (!quote?.premium || !quote.model_spot || !quote.model_at || !quote.quote_at) return null
  const stamp = Date.parse(quote.quote_at), modelStamp = Date.parse(quote.model_at)
  if (!Number.isFinite(stamp) || !Number.isFinite(modelStamp) || Math.abs(stamp - modelStamp) > 300000) return null
  const time = yearsToExpiry(contract.expiry, stamp), spot = quote.model_spot, premium = quote.premium
  const low = modelGreeks(contract, spot, time, .0001), high = modelGreeks(contract, spot, time, 10)
  if (!low || !high || premium <= low.premium + .00001 || premium >= high.premium) return null
  let left = .0001, right = 10
  for (let i = 0; i < 80; i++) {
    const middle = (left + right) / 2, result = modelGreeks(contract, spot, time, middle)!
    if (result.premium > premium) right = middle
    else left = middle
  }
  return modelGreeks(contract, spot, time, (left + right) / 2)
}
export const optionHref = (symbol: string) => `#/option/${encodeURIComponent(symbol)}`
