#!/usr/bin/env python3
"""Fetch public option last trades into private metadata; never change holdings.
Uses the same server key file as sync-portfolio.mjs (or environment variables).
"""
import argparse, datetime as dt, json, os, re, time, urllib.parse, urllib.request
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--key-file', default=os.environ.get('PORTFOLIO_SERVER_KEY_FILE'))
args = parser.parse_args()
config = dict(os.environ)
if args.key_file:
    for line in Path(args.key_file).read_text().splitlines():
        match = re.fullmatch(r'(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)', line.strip())
        if match:
            config.setdefault(match[1], match[2].strip().strip('\"\''))
base = config['SUPABASE_URL'].rstrip('/')
key = config['SUPABASE_SECRET_KEY']
now = dt.datetime.now(dt.timezone.utc)
headers = {'apikey': key, 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json', 'Prefer': 'return=representation'}
def db(table, params=None, method='GET', body=None):
    url = base + '/rest/v1/' + table + ('?' + urllib.parse.urlencode(params) if params else '')
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=30) as response:
        return json.load(response) if response.status != 204 else None
owner = config.get('PORTFOLIO_OWNER_ID', '')
if not re.fullmatch(r'[0-9a-fA-F-]{36}', owner):
    req = urllib.request.Request(base + '/auth/v1/admin/users?page=1&per_page=100', headers=headers)
    with urllib.request.urlopen(req, timeout=30) as response:
        users = json.load(response)['users']
    owner = next(u['id'] for u in users if u.get('email', '').lower() == config['PORTFOLIO_OWNER_EMAIL'].lower())
positions = []
while True:
    page = db('positions', {'owner_id': 'eq.' + owner, 'select': 'quantity,metadata,asset:assets(symbol)', 'limit': 1000, 'offset': len(positions)})
    positions.extend(page)
    if len(page) < 1000:
        break
contracts = {}
for p in positions:
    m = re.fullmatch(r'([A-Z.]+) (\d{2})/(\d{2})/(\d{4}) ([\d.]+) ([CP])', p['asset']['symbol'])
    if not m or not float(p['quantity']):
        continue
    symbol, month, day, year, strike, side = m.groups()
    expiry = f'{year}-{month}-{day}'
    occ = symbol + year[2:] + month + day + side + str(round(float(strike) * 1000)).zfill(8)
    contracts[occ] = {'symbol': p['asset']['symbol'], 'underlying': symbol, 'expiry': expiry}
cache = {}
def chart(symbol, params=None):
    tag = (symbol, json.dumps(params, sort_keys=True))
    if tag in cache:
        return cache[tag]
    query = params or {'range': '1d', 'interval': '1m'}
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + urllib.parse.quote(symbol) + '?' + urllib.parse.urlencode(query)
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 Portfolio/1.0'})
    with urllib.request.urlopen(req, timeout=15) as response:
        payload = json.load(response)
    result = payload['chart']['result'][0]
    cache[tag] = result
    time.sleep(.2)
    return result
quotes = {}; failures = 0
for occ, contract in contracts.items():
    try:
        option = chart(occ)['meta']; under = chart(contract['underlying'])['meta']
        stamp = int(option['regularMarketTime']); premium = float(option['regularMarketPrice'])
        assert option.get('currency') == 'USD' and premium > 0
        model_spot = None; model_time = None
        # Match the underlying to the option's last trade; never infer IV from an
        # old option premium and today's spot. Yahoo limits 1m history to 30 days.
        if 0 <= now.timestamp() - stamp < 29 * 86400:
            try:
                history = chart(contract['underlying'], {'period1': stamp - 300, 'period2': stamp + 120, 'interval': '1m'})
                timestamps = history.get('timestamp', [])
                closes = history.get('indicators', {}).get('quote', [{}])[0].get('close', [])
                candidates = [(int(t) + 60, float(c)) for t, c in zip(timestamps, closes) if c is not None and 0 <= stamp - (int(t) + 60) <= 300 and float(c) > 0]
                if candidates:
                    model_time, model_spot = max(candidates)
            except Exception:
                pass  # A history lookup failure must not discard a valid last trade.
        quotes[occ] = {**contract, 'occ': occ, 'premium': premium, 'quote_at': dt.datetime.fromtimestamp(stamp, dt.timezone.utc).isoformat(), 'underlying_price': under.get('regularMarketPrice'), 'underlying_at': dt.datetime.fromtimestamp(int(under['regularMarketTime']), dt.timezone.utc).isoformat(), 'model_spot': model_spot, 'model_at': dt.datetime.fromtimestamp(model_time, dt.timezone.utc).isoformat() if model_time else None, 'source': 'Yahoo Finance · last trade', 'fetched_at': now.isoformat(), 'bid': None, 'ask': None}
        print(json.dumps({'contract': occ, 'quote_at': quotes[occ]['quote_at'], 'aligned_model_inputs': model_spot is not None}), flush=True)
    except Exception as exc:
        failures += 1
        # Preserve any last successful quote below; a failed fetch is not zero.
        quotes[occ] = {'symbol': contract['symbol'], 'occ': occ, 'error': 'Public quote unavailable (' + type(exc).__name__ + ')', 'attempted_at': now.isoformat()}
params = {'owner_id': 'eq.' + owner, 'symbol': 'eq._OPTION_MARKET_DATA', 'network': 'eq.option-quotes:v1', 'select': 'id,updated_at,metadata'}
existing = db('assets', params)
assert len(existing) <= 1
old = existing[0] if existing else None
previous = (old or {}).get('metadata', {}).get('option_quotes', {}).get('quotes', {})
for occ, row in list(quotes.items()):
    if row.get('error') and previous.get(occ, {}).get('premium') is not None:
        quotes[occ] = {**previous[occ], 'error': row['error'], 'attempted_at': now.isoformat()}
doc = {'version': 1, 'fetched_at': now.isoformat(), 'source': 'Yahoo Finance · last trade', 'quotes': quotes, 'failures': failures}
metadata = {**((old or {}).get('metadata', {})), 'option_quotes': doc}
if old:
    saved = db('assets', {'id': 'eq.' + old['id'], 'owner_id': 'eq.' + owner, 'updated_at': 'eq.' + old['updated_at']}, 'PATCH', {'metadata': metadata})
    assert len(saved) == 1, 'Concurrent update; next refresh will retry'
else:
    saved = db('assets', None, 'POST', {'owner_id': owner, 'symbol': '_OPTION_MARKET_DATA', 'name': 'Private option quote cache', 'asset_class': 'alternative', 'currency': 'USD', 'network': 'option-quotes:v1', 'metadata': metadata})
assert saved[0]['metadata']['option_quotes'] == doc
print(json.dumps({'saved': True, 'contracts': len(contracts), 'failures': failures, 'holdings_changed': False}), flush=True)
if failures == len(contracts) and contracts:
    raise SystemExit('No option quotes refreshed; last successful values were retained')
