#!/usr/bin/env python3
"""Publish a private collection scan for EVM networks other than Ethereum/Arbitrum.
Consumes saved read-only provider responses; never writes holdings or transactions.
"""
import argparse, datetime as dt, json, os, re, urllib.parse, urllib.request
from pathlib import Path
from decimal import Decimal as D
p=argparse.ArgumentParser();p.add_argument('--scan-dir',required=True);p.add_argument('--key-file',required=True);p.add_argument('--explorer-registry');p.add_argument('--prepare-only',action='store_true');args=p.parse_args();folder=Path(args.scan_dir)
raw=json.loads((folder/'rabby.json').read_text());assert raw.get('finished_at') and not raw['errors'],'Incomplete provider scan'
required={(w,k) for w in raw['wallets'] for k in ['tokens','protocols']}
actual=[(r['wallet'],r['kind']) for r in raw['responses'] if r['kind'] in ['tokens','protocols']]
assert len(actual)==len(required) and set(actual)==required,'Incomplete or duplicate wallet coverage'
chains=json.loads((folder/'chains.json').read_text());bychain={c['id']:c for c in chains};wallets=raw['wallets'];assert len(wallets)==5
now=dt.datetime.now(dt.timezone.utc).isoformat();registry=json.loads(Path(args.explorer_registry).read_text()) if args.explorer_registry else {}
explorers={1:'https://etherscan.io',10:'https://optimistic.etherscan.io',56:'https://bscscan.com',137:'https://polygonscan.com',8453:'https://basescan.org',999:'https://hyperevmscan.io',9745:'https://plasmascan.to',59144:'https://lineascan.build',534352:'https://scrollscan.com',7560:'https://cyberscan.co',1101:'https://zkevm.polygonscan.com',7000:'https://zetascan.com'}
for ident,c in registry.items():
 if str(ident).isdigit() and c.get('explorers') and int(ident) not in explorers:
  url=c['explorers'][0].get('url','').rstrip('/')
  if url.startswith('https://'):explorers[int(ident)]=url
network_meta={int(c['community_id']):{'chain_id':int(c['community_id']),'name':c['name'],'explorer':explorers.get(int(c['community_id']))} for c in chains if int(c['community_id']) not in [1,42161]}
def chain_info(name):
 c=bychain.get(name)
 return (int(c['community_id']),c['name']) if c else (None,name)
rows=[];seen=set();ethprice=None
for response in raw['responses']:
 if response['kind']!='tokens':continue
 for t in response['data']:
  if t.get('symbol')=='ETH' and float(t.get('price') or 0)>0:ethprice=float(t['price'])
  if t.get('chain') in ['eth','arb'] or t.get('is_scam') or t.get('is_suspicious') or t.get('is_wallet') is False:continue
  chain,name=chain_info(t['chain']);qty=D(str(t.get('amount') or 0));price=D(str(t.get('price') or 0));value=qty*price
  if chain is None or value<=0:continue
  ident=f'wallet:{response["wallet"]}:{chain}:{t["id"]}'
  if ident in seen:continue
  seen.add(ident);contract=t['id'] if re.fullmatch(r'0x[0-9a-fA-F]{40}',str(t['id'])) else None
  rows.append({'id':ident,'symbol':t.get('optimized_symbol') or t.get('symbol') or 'TOKEN','name':t.get('name') or t.get('symbol'),'chain_id':chain,'network':name,'wallet':response['wallet'],'contract':contract,'quantity':str(qty),'value_usd':float(value),'price_usd':float(price),'kind':'wallet','protocol':None,'locked':False,'status':'indexed','balance_at':response['at'],'source':'Rabby cached wallet index','explorer':explorers.get(chain)})
for response in raw['responses']:
 if response['kind']!='protocols':continue
 for proto in response['data']:
  if proto.get('chain') in ['eth','arb']:continue
  chain,name=chain_info(proto['chain'])
  if chain is None:continue
  for index,item in enumerate(proto.get('portfolio_item_list',[])):
   stats=item.get('stats',{});value=float(stats.get('net_usd_value') or 0);debt=float(stats.get('debt_usd_value') or 0)
   if value<=0:continue
   detail=item.get('detail') or {};tokens=detail.get('supply_token_list') or item.get('asset_token_list') or detail.get('reward_token_list') or []
   tokens=[t for t in tokens if not t.get('is_scam')];single=tokens[0] if len(tokens)==1 else None
   unlock=detail.get('unlock_at');locked='lock' in str(item.get('name','')).lower() or bool(unlock and float(unlock)>dt.datetime.now(dt.timezone.utc).timestamp())
   kind='reward' if 'reward' in str(item.get('name','')).lower() else 'protocol'
   symbol=(single.get('optimized_symbol') or single.get('symbol')) if single else ' / '.join(dict.fromkeys(t.get('symbol','TOKEN') for t in tokens)) or 'POSITION'
   ident=f'protocol:{response["wallet"]}:{proto["id"]}:{(item.get("pool") or {}).get("id",index)}:{index}'
   if ident in seen:continue
   seen.add(ident);contract=(item.get('pool') or {}).get('id');contract=contract if re.fullmatch(r'0x[0-9a-fA-F]{40}',str(contract)) else None
   rows.append({'id':ident,'symbol':symbol,'name':item.get('name') or proto['name'],'chain_id':chain,'network':name,'wallet':response['wallet'],'contract':contract,'quantity':str(single['amount']) if single and single.get('amount') is not None else None,'value_usd':value,'price_usd':single.get('price') if single else None,'kind':kind,'protocol':proto['name'],'protocol_url':proto.get('site_url'),'locked':locked,'unlock_at':dt.datetime.fromtimestamp(float(unlock),dt.timezone.utc).isoformat() if unlock else None,'debt_usd':debt,'status':'locked' if locked else 'repay_required' if debt>0.000001 else 'reward_indexed' if kind=='reward' else 'indexed','balance_at':dt.datetime.fromtimestamp(float(item['update_at']),dt.timezone.utc).isoformat() if item.get('update_at') else response['at'],'source':'Rabby protocol index','explorer':explorers.get(chain)})
priority=json.loads((folder/'priority-networks.json').read_text())
for network in priority:
 if network['network'] not in ['Scroll','Cyber'] or network.get('error'):continue
 for b in network.get('balances',[]):
  if b.get('error'):continue
  row=next((r for r in rows if r['kind']=='wallet' and r['wallet']==b['wallet'] and r['chain_id']==network['chain_id'] and r['contract'] is None),None)
  qty=D(b['quantity'])
  if row:row.update(quantity=str(qty),value_usd=float(qty)*ethprice,status='wallet_checked',balance_at=network['checked_at'])
  elif qty>0:
   rows.append({'id':f'native:{network["chain_id"]}:{b["wallet"]}','symbol':'ETH','name':'Ether','chain_id':network['chain_id'],'network':network['network'],'wallet':b['wallet'],'contract':None,'quantity':str(qty),'value_usd':float(qty)*ethprice,'price_usd':ethprice,'kind':'wallet','protocol':None,'locked':False,'status':'wallet_checked','balance_at':network['checked_at'],'source':'Official RPC native balance','explorer':explorers.get(network['chain_id'])})
claims=json.loads((folder/'polygon-claims.json').read_text())
for c in claims['claims']:
 if c.get('claimed') or c.get('error'):continue
 rows.append({'id':f'polygon-recovery:{c["deposit_count"]}:{c["source_bridge_network"]}','symbol':'ETH','name':'Polygon zkEVM recovery','chain_id':1101,'network':'Polygon zkEVM','wallet':c['wallet'].lower(),'contract':claims['bridge'],'quantity':str(c['amount_eth']),'value_usd':c['amount_eth']*ethprice,'price_usd':ethprice,'kind':'recovery','protocol':'Polygon recovery','protocol_url':'https://zkevm-claims.polygon.technology/','locked':False,'status':'unclaimed_flag','balance_at':claims['checked_at'],'source':'Known recovery record; current claimed flag checked on Ethereum','explorer':'https://etherscan.io'})
merkl=json.loads((folder/'merkl-hyperevm.json').read_text()) if (folder/'merkl-hyperevm.json').exists() else None
if merkl:
 for entry in merkl['data']:
  for reward in entry.get('rewards',[]):
   token=reward.get('token') or {};amount=(D(str(reward['amount']))-D(str(reward['claimed'])))/D(10)**int(token['decimals'])
   row=next((r for r in rows if r['wallet']==merkl['wallet'] and r['chain_id']==999 and r['protocol']=='Merkl' and r['symbol']=='USDC'),None)
   if row and token.get('symbol')=='USDC':row.update(quantity=str(max(D(0),amount)),value_usd=float(max(D(0),amount))*float(token.get('price') or 1),status='claimable_api',balance_at=merkl['checked_at'],protocol_url='https://app.merkl.xyz/users/'+merkl['wallet'],source='Current Merkl reward API: cumulative minus claimed')
if (folder/'wallet-balance-checks.json').exists():
 for check in json.loads((folder/'wallet-balance-checks.json').read_text()):
  if check.get('error'):continue
  row=next((r for r in rows if r['id']==check['id']),None)
  if row:row.update(quantity=check['quantity'],value_usd=float(D(check['quantity']))*float(row['price_usd']),status='wallet_checked',balance_at=check['checked_at'],source='Current public RPC balance; indexer price')
# Replace the redeemed beHYPE index entry with its independently checked queue claim.
queue_file=folder/'behype-withdrawal-state.json'
if queue_file.exists():
 q=json.loads(queue_file.read_text());encoded=q['results']['getWithdrawalQueue(uint256)'][2:]
 assert len(encoded)==256,'Invalid withdrawal queue response'
 words=[encoded[i:i+64] for i in range(0,256,64)];wallet='0x'+words[0][-40:];amount=D(int(words[2],16))/D(10)**18;claimed=bool(int(words[3],16));claimable=bool(int(q['results']['canClaimWithdrawal(uint256)'],16))
 if q.get('behype_wallet_balance_raw')==0:
  rows=[r for r in rows if not (r['wallet'].lower()==wallet and r['chain_id']==999 and r['kind']=='protocol' and (r.get('contract') or '').lower() in ['0xd8fc8f0b03eba61f64d08b0bef69d80916e5dda9',q['contract'].lower()])]
 if not claimed:
  price=next(r['price_usd'] for r in rows if r['chain_id']==999 and r['symbol']=='HYPE' and r.get('price_usd'))
  rows.append({'id':f'behype-withdrawal:{q["request_id"]}','symbol':'HYPE','name':f'beHYPE withdrawal #{q["request_id"]}','chain_id':999,'network':'HyperEVM','wallet':wallet,'contract':q['contract'],'quantity':str(amount),'value_usd':float(amount)*price,'price_usd':price,'kind':'protocol','protocol':'Hyperbeat','protocol_url':'https://app.hyperbeat.org/','locked':not claimable,'status':'withdrawal_claimable' if claimable else 'withdrawal_queued','balance_at':q['checked_at'],'source':'WithdrawManager queue and canClaimWithdrawal read on-chain','explorer':explorers[999]})
notices=[
 {'network':'Silicon','chain_id':2355,'status':'Closing','deadline':'31 Dec 2026, 03:00 UTC','note':'Withdrawal support ends; network and explorer shut down afterwards.','source_url':'https://silicon.network/','action_url':'https://silicon.network/'},
 {'network':'Neon EVM','chain_id':245022934,'status':'Wind-down','deadline':'Before 31 Dec 2026','note':'Complete withdrawals/migration to Solana. Official notice does not specify a cutoff hour.','source_url':'https://neonevm.org/','action_url':'https://docs.neonevm.org/docs/token_transferring/neonpass_withdrawal/'},
 {'network':'Scroll','chain_id':534352,'status':'Proposed DeFi exit','deadline':'Before 1 Jan 2027','note':'Proposal plans permissioned-network upgrade in early January. Exit DeFi before Jan 1; bridge support is stated to continue. Governance outcome must be checked.','source_url':'https://forum.scroll.io/t/revised-proposal-evolving-scroll-into-a-privacy-focused-application-specific-network-for-ai/1887','action_url':'https://positions.scroll.io/'},
 {'network':'Cyber L2','chain_id':7560,'status':'Closing','deadline':'Start bridge withdrawal by 5 Jan 2027, 12:00 UTC','note':'Bridge UI closes Jan 5; chain stops Jan 11 at 12:00 UTC. CYBER uses separate BNB Chain snapshot claim; remaining eligible assets have a Jan 15 recovery route.','source_url':'https://cyber.co/bridge?instantBridge=true','action_url':'https://cyber.co/l2-migration/claim'},
 {'network':'Lisk','chain_id':1135,'status':'Already closed','deadline':'Manual claims planned Jan 2027','note':'Portal and bridge closed Nov 2, 2026. Individual recovery eligibility is not confirmed.','source_url':'https://lisk.com/blog/posts/lisk-chain-has-closed','action_url':'https://lisk.com/blog/posts/lisk-chain-has-closed'},
 {'network':'Polygon zkEVM','chain_id':1101,'status':'Recovery only','deadline':'Claims interface through 31 Dec 2027','note':'Sequencer stopped July 3, 2026. EOA recovery uses Ethereum; contract-locked assets are not covered by this interface.','source_url':'https://polygon.technology/polygon-zkevm','action_url':'https://zkevm-claims.polygon.technology/'},
 {'network':'ZetaChain','chain_id':7000,'status':'Already halted','deadline':'Snapshot/halt 9 Dec 2026','note':'Native ZETA migration is 1:1 to Solana through the official portal. Wallet eligibility and claim status remain unchecked.','source_url':'https://www.zetachain.com/docs/about/overview.en-US','action_url':'https://hub.zetachain.com/migrate'},
]
for n in notices:
 network_meta.setdefault(n['chain_id'],{'chain_id':n['chain_id'],'name':n['network'],'explorer':explorers.get(n['chain_id'])})
 matches=[r for r in rows if r['chain_id']==n['chain_id']];native=next((r for r in priority if r['chain_id']==n['chain_id']),None)
 n['matched_positions']=len(matches);n['indexed_value_usd']=sum(r['value_usd'] for r in matches)
 n['coverage']='Balances unknown: no current RPC/indexer coverage.' if native and native.get('error') else 'Known recovery records only; full claim discovery not verified.' if n['chain_id']==1101 else 'Native balances checked; no indexed tokens found. Snapshot-claim eligibility is not verified.' if n['chain_id']==7560 and not matches else 'Indexed positions shown; withdrawal execution not verified.'
for r in rows:
 assert r['chain_id'] not in [1,42161]
 r['closing_network']=r['chain_id'] in {n['chain_id'] for n in notices}
rows.sort(key=lambda r:(not r['closing_network'],-r['value_usd']))
doc={'version':2,'scope':'Networks other than Ethereum and Arbitrum','fetched_at':raw['finished_at'],'completed_at':now,'source':'Rabby public index + official recovery APIs/RPC','networks':list(network_meta.values()),'wallet_count':len(wallets),'indexed_network_count':len([c for c in chains if c['id'] not in ['eth','arb']]),'rows':rows,'rpc_checked':sum(r['status'] in ['wallet_checked','unclaimed_flag'] for r in rows),'holdings_changed':False,'notices':notices,'debank_status':'Wallet endpoint returned HTTP 403. No DeBank wallet holdings were obtained; only its chain registry was accessible.','coverage_notes':['Five configured EVM wallets; Ethereum and Arbitrum excluded by network, not by token.','Cached token coverage is not an exhaustive unpriced/spam-token inventory.','Silicon, Neon, Lisk and ZetaChain balances remain unknown where RPC/indexer access failed.','Binance and Hyperliquid trading accounts and non-EVM wallets are not covered by this EVM network scan.','Reward/protocol estimates are not confirmation that a withdrawal transaction will succeed.']}
(folder/'collection.json').write_text(json.dumps(doc,indent=2))
if args.prepare_only:
 print(json.dumps({'prepared':True,'positions':len(rows)}));raise SystemExit(0)
config={}
for line in Path(args.key_file).read_text().splitlines():
 m=re.fullmatch(r'(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)',line.strip())
 if m:config[m[1]]=m[2].strip().strip('\"\'')
headers={'apikey':config['SUPABASE_SECRET_KEY'],'Authorization':'Bearer '+config['SUPABASE_SECRET_KEY'],'Content-Type':'application/json','Prefer':'return=representation'};base=config['SUPABASE_URL'].rstrip('/')
def db(table,params=None,method='GET',body=None):
 req=urllib.request.Request(base+'/rest/v1/'+table+('?'+urllib.parse.urlencode(params) if params else ''),headers=headers,method=method,data=json.dumps(body).encode() if body is not None else None)
 with urllib.request.urlopen(req,timeout=30) as r:return json.load(r)
owner=config.get('PORTFOLIO_OWNER_ID','')
if not re.fullmatch(r'[0-9a-fA-F-]{36}',owner):
 req=urllib.request.Request(base+'/auth/v1/admin/users?page=1&per_page=100',headers=headers)
 with urllib.request.urlopen(req,timeout=30) as r:users=json.load(r)['users']
 owner=next(u['id'] for u in users if u.get('email','').lower()==config['PORTFOLIO_OWNER_EMAIL'].lower())
existing=db('assets',{'owner_id':'eq.'+owner,'symbol':'eq._TOKEN_COLLECTION','network':'eq.collection:other-networks:v2','select':'id,updated_at,metadata'});assert len(existing)<=1
if existing:
 old=existing[0];saved=db('assets',{'id':'eq.'+old['id'],'owner_id':'eq.'+owner,'updated_at':'eq.'+old['updated_at']},'PATCH',{'metadata':{**old['metadata'],'token_collection':doc}});assert len(saved)==1
else:saved=db('assets',None,'POST',{'owner_id':owner,'symbol':'_TOKEN_COLLECTION','name':'Other-network token collection','asset_class':'alternative','currency':'USD','network':'collection:other-networks:v2','metadata':{'token_collection':doc}})
assert saved[0]['metadata']['token_collection']==doc
print(json.dumps({'saved':True,'wallets':len(wallets),'indexed_networks':doc['indexed_network_count'],'positions':len(rows),'wallet_gross_at_least_1':sum(r['value_usd'] for r in rows if r['kind']=='wallet' and not r['locked'] and r['value_usd']>=1),'protocol_net_at_least_1':sum(r['value_usd'] for r in rows if r['kind']=='protocol' and not r['locked'] and r['value_usd']>=1),'rewards_recoveries':sum(r['value_usd'] for r in rows if r['kind'] in ['reward','recovery'] and not r['locked']),'locked_gross':sum(r['value_usd'] for r in rows if r['locked']),'holdings_changed':False}))
