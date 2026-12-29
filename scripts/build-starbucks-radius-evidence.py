"""Generate public OSM source proof from an operator-supplied map XML, never invent a connector."""
import collections,hashlib,json,math,sys,xml.etree.ElementTree as ET
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
SEED=ROOT/'database/seed'
def read(p):return json.loads(p.read_text())
def write(p,value):p.write_text(json.dumps(value,ensure_ascii=False,separators=(',',':'))+'\n')
def tags(el):return {t.attrib['k']:t.attrib['v'] for t in el.findall('tag')}
SOURCE='https://api.openstreetmap.org/api/0.6/map?bbox=126.9913,37.5510,127.0101,37.5656'
BBOX=[126.9913,37.5510,127.0101,37.5656]
CENTER=[127.00067915,37.55827095]
RADIUS=800
STORES=[
 {'id':'4457','name':'스타벅스 충무로점','address':'서울특별시 중구 충무로 3','coordinate':[126.992823097196,37.5614959808102],'source':'https://www.starbucks.co.kr/store/store_map.do?in_biz_cd=4457'},
 {'id':'3296','name':'스타벅스 동국대점','address':'서울특별시 중구 서애로1길 11','coordinate':[126.998437,37.561542],'source':'https://www.starbucks.co.kr/store/store_map.do?in_biz_cd=3296'}]
def dist(a,b):return math.hypot((a[0]-b[0])*88200,(a[1]-b[1])*111195)
def orientation(a,b,c):return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0])
deny={'private','no','customers','permit','destination','delivery','agricultural','forestry','restricted'}
allowed={'footway','pedestrian','path','steps','residential','living_street'}
def ok(t):return t.get('highway') in allowed and not any(t.get(k) in deny for k in ['access','foot']) and not any(t.get(k) for k in ['construction','proposed','indoor']) and t.get('area')!='yes' and t.get('oneway:foot') not in ['yes','-1']
if len(sys.argv)!=2:raise SystemExit('usage: build-starbucks-radius-evidence.py <map.xml>')
source=Path(sys.argv[1]);raw=ET.parse(source).getroot()
nodes={x.attrib['id']:{'coordinate':[float(x.attrib['lon']),float(x.attrib['lat'])],'version':x.attrib['version'],'tags':tags(x)} for x in raw.findall('node')}
camp=read(SEED/'dgu-seoul-campus-outdoor-osm-evidence.json');ring=camp['campusBoundary']['geometry']['coordinates'][0]
def inside(p):
 x,y=p;return sum((a[1]>y)!=(b[1]>y) and x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0] for a,b in zip(ring,ring[1:]))%2==1
def crosses(a,b):
 if inside([(a[0]+b[0])/2,(a[1]+b[1])/2]):return True
 return any(orientation(a,b,p)*orientation(a,b,q)<0 and orientation(p,q,a)*orientation(p,q,b)<0 for p,q in zip(ring,ring[1:]))
# Deliberately broad hold around the reported eastern construction area;
# this is NOT a surveyed construction boundary or an approved closure.
def held(p):return p[0]>=127.0025 and 37.5574<=p[1]<=37.5595
def touches_hold(a,b):
 if held(a) or held(b):return True
 box=[[127.0025,37.5574],[127.0101,37.5574],[127.0101,37.5595],[127.0025,37.5595],[127.0025,37.5574]]
 return any(orientation(a,b,p)*orientation(a,b,q)<0 and orientation(p,q,a)*orientation(p,q,b)<0 for p,q in zip(box,box[1:]))
old=read(ROOT/'assets/reference/osm-routing.json');used={n['sourceNodeId'] for n in old['tables']['outdoor_nodes']};adj=collections.defaultdict(set)
existing=set()
for e in old['tables']['outdoor_edges']:
 a,b=e['from_node'][4:],e['to_node'][4:];adj[a].add(b);adj[b].add(a);existing.add((e['source']['wayId'],*sorted([a,b])))
extensions=[];ways={};roadrows=[];buildings=[]
roadclasses={**dict.fromkeys(['primary','secondary','tertiary','trunk','primary_link','secondary_link','tertiary_link'],'MAJOR'),**dict.fromkeys(['residential','living_street','unclassified','service'],'LOCAL'),**dict.fromkeys(['footway','steps','pedestrian','path','cycleway'],'WALK')}
for w in raw.findall('way'):
 t=tags(w);i=w.attrib['id'];ids=[n.attrib['ref'] for n in w.findall('nd')]
 # Display-only geometry. Preserve whole closed building outlines but do not
 # include a long external way just because it passes through the radius.
 coords=[nodes[n]['coordinate'] for n in ids if n in nodes]
 if len(coords)==len(ids) and any(dist(p,CENTER)<=RADIUS for p in coords):
  if t.get('highway') in roadclasses:
   lines=[];line=[]
   for p in coords:
    if BBOX[0]<=p[0]<=BBOX[2] and BBOX[1]<=p[1]<=BBOX[3]:
     line.append(p)
    else:
     if len(line)>=2:lines.append(line)
     line=[]
   if len(line)>=2:lines.append(line)
   if lines:roadrows.append({'source':{'id':i,'version':w.attrib['version']},'kind':roadclasses[t['highway']],'name':t.get('name'),'lines':lines})
  if t.get('building') and len(coords)>=4 and coords[0]==coords[-1]:buildings.append({'source':{'id':i,'version':w.attrib['version']},'ring':coords})
 if not ok(t):continue
 for a,b in zip(ids,ids[1:]):
  if a not in nodes or b not in nodes or a==b:continue
  na,nb=nodes[a],nodes[b];p,q=na['coordinate'],nb['coordinate']
  if any(dist(r,CENTER)>RADIUS for r in [p,q]) or touches_hold(p,q) or crosses(p,q) or (inside(p) and a not in used) or (inside(q) and b not in used):continue
  if any(n['tags'].get('access') in deny or n['tags'].get('foot') in deny or n['tags'].get('barrier') not in [None,'gate','bollard'] for n in [na,nb]):continue
  if dist(p,q)<.05 or dist(p,q)>500:continue
  adj[a].add(b);adj[b].add(a)
  if (i,*sorted([a,b])) in existing:continue
  extensions.append([i,a,b]);ways[i]={'version':w.attrib['version'],'nodeIds':ids,'tags':t}
# Retain only the source-exact component reachable from an established station
# anchor. This rejects apparent geometric crossings without a shared OSM node.
queue=['3403067521'];seen=set(queue)
for a in queue:
 for b in sorted(adj[a]-seen):seen.add(b);queue.append(b)
edges=[e for e in extensions if e[1] in seen and e[2] in seen];ways={i:ways[i] for i in sorted({e[0] for e in edges})}
ns={i:nodes[i] for i in sorted({j for e in edges for j in e[1:]})}
assert all(dist(s['coordinate'],CENTER)<=RADIUS for s in STORES)
for s in STORES:
 d,i=min((dist(s['coordinate'],nodes[i]['coordinate']),i) for i in seen if i in nodes)
 s['waypointNodeId']=i;s['straightLineGapM']=round(d,1);s['entranceVerified']=False
evidence={'schemaVersion':'DGU-STARBUCKS-RADIUS-EVIDENCE-v1','asOf':'2026-12-30','source':SOURCE,'sourceSha256':hashlib.sha256(source.read_bytes()).hexdigest(),'attribution':'© OpenStreetMap contributors (ODbL); Starbucks Korea store locator factual locations','scope':{'center':CENTER,'radiusM':RADIUS,'bounds':BBOX,'policy':'Exact source segments outside campus and outside conservative Lotus hold; main station-connected component only.'},'stores':STORES,'ways':ways,'nodes':ns,'edges':edges}
write(SEED/'dgu-starbucks-radius-extension-evidence.json',evidence)
context=read(SEED/'dgu-seoul-surroundings-osm-context.json')
# Retain all previously covered display geometry and merge expanded source.
for key,rows in [('roads',roadrows),('buildings',buildings)]:
 by={r['source']['id']:r for r in context[key]};by.update({r['source']['id']:r for r in rows});context[key]=list(by.values())
context['source']={'query':SOURCE,'sha256':evidence['sourceSha256'],'license':'© OpenStreetMap contributors ODbL'}
context['bounds']=BBOX;context['coverage']={'center':CENTER,'radiusM':RADIUS}
context['landmarks']=[{'name':s['name'],'coordinate':s['coordinate'],'sourceUrl':s['source']} for s in STORES]
write(SEED/'dgu-seoul-surroundings-osm-context.json',context)
print('roads',len(context['roads']),'buildings',len(context['buildings']),'extension edges',len(edges),'new nodes',len(set(ns)-used),'stores',STORES)
