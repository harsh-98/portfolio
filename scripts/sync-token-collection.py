#!/usr/bin/env python3
"""Save a private Ethereum/Arbitrum collection scan without changing holdings."""
import argparse, datetime as dt, json, os, re, time, urllib.parse, urllib.request
from decimal import Decimal as D
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument('--key-file', default=os.environ.get('PORTFOLIO_SERVER_KEY_FILE'))
parser.add_argument('--input-json', help='Previously fetched private scan JSON')
args = parser.parse_args()
config = dict(os.environ)
if args.key_file:
    for line in Path(args.key_file).read_text().splitlines():
        match = re.fullmatch(r'(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)', line.strip())
        if match:
            config.setdefault(match[1], match[2].strip().strip('\"\''))
base = config['SUPABASE_URL'].rstrip('/')
headers = {'apikey': config['SUPABASE_SECRET_KEY'], 'Authorization': 'Bearer ' + config['SUPABASE_SECRET_KEY'], 'Content-Type': 'application/json', 'Prefer': 'return=representation'}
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
wallets = [w.strip().lower() for w in config['PORTFOLIO_EVM_ADDRESSES'].split(',') if w.strip()]
if args.input_json:
    raw = json.loads(Path(args.input_json).read_text())
    assert set(raw['wallets']) == set(wallets)
else:
    raw = {'fetched_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'wallets': wallets, 'responses': [], 'errors': []}
    for wallet in wallets:
        for kind in ['tokens', 'protocols']:
            req = urllib.request.Request('https://api.1inch.com/portfolio/portfolio/v5.0/' + kind + '/snapshot?' + urllib.parse.urlencode({'addresses': wallet}), headers={'Authorization': 'Bearer ' + config['ONEINCH_API_KEY'], 'Accept': 'application/json'})
            with urllib.request.urlopen(req, timeout=30) as response:
                payload = json.load(response)
            rows = payload.get('result', payload) if isinstance(payload, dict) else payload
            assert isinstance(rows, list), 'Unexpected provider data'
            raw['responses'].append({'wallet': wallet, 'kind': kind, 'rows': [r for r in rows if int(r.get('chain_id') or r.get('chain') or 0) in [1, 42161]]})
            time.sleep(1.2)
assert not raw.get('errors'), 'Scan incomplete; keeping previous saved collection list'
assert {(r['wallet'], r['kind']) for r in raw['responses']} == {(w, k) for w in wallets for k in ['tokens', 'protocols']}, 'Incomplete wallet coverage'
rows = []; seen = set()
for response in raw['responses']:
    for row in response['rows']:
        if row.get('status') is not None and int(row['status']) != 1:
            continue
        chain = int(row.get('chain_id') or row.get('chain') or 0)
        if chain not in [1, 42161] or int(row.get('asset_sign') or 1) < 0:
            continue
        value = D(str(row.get('value_usd') or 0))
        if value < D('.01'):
            continue
        underlying = row.get('underlying_tokens') or []
        detail = underlying[0] if len(underlying) == 1 else {}
        contract = str(row.get('contract_address') or detail.get('address') or '').lower()
        symbol = str(row.get('contract_symbol') or detail.get('symbol') or ('DEFI' if response['kind'] == 'protocols' else 'TOKEN')).upper()
        wallet = response['wallet']; ident = f'{wallet}:{chain}:{response["kind"]}:{row.get("index") or contract}'
        if ident in seen:
            continue
        seen.add(ident)
        written_off = contract == '0xf0795c47fa58d00f5f77f4d5c01f31ee891e21b4'
        if written_off:
            symbol = 'RUSDC'
        qty = detail.get('amount') if len(underlying) == 1 else row.get('amount')
        decimals = detail.get('decimals')
        price = detail.get('price_usd') or detail.get('price_to_usd')
        rows.append({'id': ident, 'symbol': symbol[:50], 'name': str(row.get('contract_name') or detail.get('name') or symbol)[:160], 'chain_id': chain, 'network': 'Ethereum' if chain == 1 else 'Arbitrum', 'wallet': wallet, 'contract': contract if re.fullmatch(r'0x[0-9a-f]{40}', contract) else None, 'quantity': str(qty) if qty is not None else None, 'value_usd': 0 if written_off else float(value), 'price_usd': 0 if written_off else float(price) if price is not None else None, 'kind': 'wallet' if response['kind'] == 'tokens' else 'protocol', 'protocol': row.get('protocol_group_name') if response['kind'] == 'protocols' else None, 'locked': bool(row.get('locked')), 'status': 'written_off' if written_off else 'locked' if row.get('locked') else 'indexed', 'balance_at': raw['fetched_at'], 'decimals': decimals})
# Confirm the useful non-core wallet balances directly. Failures remain explicitly
# indexed rather than being presented as verified, and never zero out a holding.
excluded = {'PENDLE', 'ETH', 'WETH', 'USDC', 'USDC.E', 'USDT', 'USDT0', 'AAVE'}
verified = 0
for row in rows:
    if row['kind'] != 'wallet' or row['symbol'] in excluded or row['value_usd'] < 1 or row['status'] != 'indexed' or not row['contract'] or row['decimals'] is None:
        continue
    endpoints = ['https://ethereum-rpc.publicnode.com', 'https://eth.llamarpc.com'] if row['chain_id'] == 1 else ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc']
    for endpoint in endpoints:
        try:
            params = [{'to': row['contract'], 'data': '0x70a08231' + row['wallet'][2:].zfill(64)}, 'latest']
            req = urllib.request.Request(endpoint, data=json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'eth_call', 'params': params}).encode(), headers={'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0'})
            with urllib.request.urlopen(req, timeout=12) as response:
                payload = json.load(response)
            assert re.fullmatch(r'0x[0-9a-fA-F]{64}', payload.get('result', ''))
            qty = D(int(payload['result'], 16)) / D(10) ** int(row['decimals'])
            old_qty = D(row['quantity'] or '0')
            row['value_usd'] = float(qty * D(str(row['price_usd']))) if row['price_usd'] is not None else float(D(str(row['value_usd'])) * qty / old_qty) if old_qty else 0
            row['quantity'] = str(qty); row['status'] = 'wallet_checked'; row['balance_at'] = dt.datetime.now(dt.timezone.utc).isoformat(); verified += 1
            break
        except Exception:
            continue
rows.sort(key=lambda r: -r['value_usd'])
doc = {'version': 1, 'fetched_at': raw['fetched_at'], 'completed_at': dt.datetime.now(dt.timezone.utc).isoformat(), 'source': '1inch snapshots · RPC balance checks where available', 'networks': ['Ethereum', 'Arbitrum'], 'wallet_count': len(wallets), 'rows': rows, 'rpc_checked': verified, 'holdings_changed': False}
params = {'owner_id': 'eq.' + owner, 'symbol': 'eq._TOKEN_COLLECTION', 'network': 'eq.collection:eth-arb:v1', 'select': 'id,updated_at,metadata'}
existing = db('assets', params); assert len(existing) <= 1
old = existing[0] if existing else None
metadata = {**(old.get('metadata', {}) if old else {}), 'token_collection': doc}
if old:
    saved = db('assets', {'owner_id': 'eq.' + owner, 'id': 'eq.' + old['id'], 'updated_at': 'eq.' + old['updated_at']}, 'PATCH', {'metadata': metadata}); assert len(saved) == 1, 'Concurrent update'
else:
    saved = db('assets', None, 'POST', {'owner_id': owner, 'symbol': '_TOKEN_COLLECTION', 'name': 'Private token collection list', 'asset_class': 'alternative', 'currency': 'USD', 'network': 'collection:eth-arb:v1', 'metadata': metadata})
assert saved[0]['metadata']['token_collection'] == doc
print(json.dumps({'saved': True, 'networks': doc['networks'], 'wallets': len(wallets), 'rows': len(rows), 'rpc_balance_checks': verified, 'holdings_changed': False}))
