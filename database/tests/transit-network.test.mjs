import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {findTransitRoute,validateTransitNetwork} from '../../js/campus/transit-network.js';
const data=JSON.parse(await readFile(new URL('../../assets/reference/transit-network.json',import.meta.url),'utf8'));
const network=validateTransitNetwork(data);
test('core is exact union of ±3 station windows on lines 3 and 4, with separately marked transfer connectors',()=>{
 assert.equal(network.stations.size,21);assert.equal(data.stations.filter(s=>s.kind==='core').length,14);
 assert.deepEqual(network.lines.get('3').stationIds,['안국','종로3가','을지로3가','충무로','동대입구','약수','금호','옥수']);
 assert.deepEqual(network.lines.get('4').stationIds,['혜화','동대문','동대문역사문화공원','충무로','명동','회현','서울역']);
 assert.equal(data.lines.reduce((n,l)=>n+l.stationIds.length-1,0),28);
 assert.equal(data.lines.filter(l=>l.kind==='core').length,2);
 assert.deepEqual(network.stations.get('충무로').lines,['3','4']);
 assert.deepEqual(network.stations.get('동대입구').lines,['3']);
});
test('every ride segment is adjacent on two independent directional source relations',()=>{
 for(const l of data.lines){
  assert.notEqual(l.directions[0].osmRelationId,l.directions[1].osmRelationId);
  assert.deepEqual(l.directions[1].directionStationIds,l.stationIds.slice().reverse());
  for(const d of l.directions)assert.ok(d.orderedStops.every((x,i)=>!i||x.stopIndex===d.orderedStops[i-1].stopIndex+1));
 }
 assert.equal(data.source.trackGeometry,'NOT_PROVIDED; schematic station adjacency only');
});
test('including genuine 3/4 transfer and auxiliary transfer paths',()=>{
 let r=findTransitRoute(data,'혜화','동대입구');assert.equal(r.transfers,1);assert.equal(r.stops,4);
 assert.deepEqual(r.steps.filter(s=>s.kind==='transfer'),[{kind:'transfer',station:'충무로',fromLine:'4',toLine:'3'}]);
 r=findTransitRoute(data,'약수','동대문역사문화공원');assert.equal(r.stops,2);assert.equal(r.transfers,1);
 assert.deepEqual(r.steps.filter(s=>s.kind==='transfer'),[{kind:'transfer',station:'청구',fromLine:'6',toLine:'5'}]);
 r=findTransitRoute(data,'충무로','충무로',{fromLine:'3',toLine:'4'});assert.equal(r.stops,0);assert.equal(r.transfers,1);
 r=findTransitRoute(data,'안국','옥수');assert.equal(r.stops,7);assert.equal(r.transfers,0);
 assert.equal(r.estimatedSeconds,null);assert.equal(r.geometry,null);
});
test('external transfer service indicators never create fictitious trains or through journeys',()=>{
 assert.deepEqual(network.stations.get('서울역').externalTransfers.map(x=>x.line),['경의중앙선','공항철도','GTX-A']);
 assert.deepEqual(network.stations.get('옥수').externalTransfers.map(x=>x.line),['경의중앙선']);
 assert.throws(()=>findTransitRoute(data,'서울역','옥수',{fromLine:'GTX-A'}),/노선/);
 assert.throws(()=>findTransitRoute(data,'서울역','인천공항2터미널'),/범위/);
});
test('all station pairs route in both modes with only adjacent rides and same-station transfers',()=>{
 const all=[...network.stations.keys()];
 for(const a of all)for(const b of all)for(const priority of ['stops','transfers']){
  const r=findTransitRoute(data,a,b,{priority});assert.ok(r,`${a}→${b}`);
  let station=a,line=r.fromLine,stops=0,transfers=0;
  for(const step of r.steps){
   if(step.kind==='ride'){assert.equal(step.from,station);assert.equal(step.line,line);const nodes=network.lines.get(line).stationIds;assert.equal(Math.abs(nodes.indexOf(step.from)-nodes.indexOf(step.to)),1);station=step.to;stops++;}
   else{assert.equal(step.station,station);assert.equal(step.fromLine,line);assert.ok(network.stations.get(station).lines.includes(step.toLine));line=step.toLine;transfers++;}
  }
  assert.equal(station,b);assert.equal(line,r.toLine);assert.equal(r.stops,stops);assert.equal(r.transfers,transfers);
 }
});
test('corrupted source proof and route scope fail closed',()=>{
 for(const alter of [
  n=>n.lines[0].directions[0].orderedStops[1].stopIndex=999,
  n=>n.lines[0].stationIds.pop(),
  n=>n.stations[0].coordinate=[0,0],
  n=>n.stations.find(s=>s.id==='서울역').externalTransfers[0].routingEligible=true,
  n=>n.stations.find(s=>s.id==='충무로').lines.push('2')
 ]){const n=structuredClone(data);alter(n);assert.throws(()=>validateTransitNetwork(n),/검증 실패/);}
});
