import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
const prepared=new WeakMap();
// Each immutable context object is serialized and compressed once. The
// weak validator covers semantic content, with Vary for actual encoding.
export function prepareMapContextResponse(context){
 let result=prepared.get(context);if(result)return result;
 const body=Buffer.from(JSON.stringify(context));const gzip=gzipSync(body,{level:6});
 result={body,gzip,etag:'W/"'+createHash('sha256').update(body).digest('hex')+'"'};prepared.set(context,result);return result;
}
export function acceptsGzip(header){
 if(typeof header!=='string')return false;
 let gzip=null,wildcard=null;
 for(const token of header.split(',')){const [name,...params]=token.trim().toLowerCase().split(';');let q=1;for(const s of params){const m=/^\s*q\s*=\s*(0(?:\.\d{0,3})?|1(?:\.0{0,3})?)\s*$/.exec(s);if(m)q=Number(m[1]);else if(/\bq\s*=/.test(s))q=0;}if(name.trim()==='gzip')gzip=q;if(name.trim()==='*')wildcard=q;}
 return (gzip??wildcard??0)>0;
}
export function matchesMapContextEtag(header,etag){
 if(typeof header!=='string')return false;
 const weak=s=>s.trim().replace(/^W\//,'');return header.split(',').some(s=>s.trim()==='*'||weak(s)===weak(etag));
}
