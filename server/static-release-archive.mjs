import {crc32,deflateRawSync} from 'node:zlib';
import {mkdtemp,readFile,readdir,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {readStaticRelease,writeStaticRelease} from './static-map-release.mjs';
const CAP=64*1024*1024;
// ZIP32: explicit bounded file set, UTF-8 paths, CRC32 and raw DEFLATE.
// Nothing outside the generated public directory can become an archive entry.
export function zipStaticFiles(files){
 if(files.length>4096)throw Error('Static release entry limit exceeded');
 const local=[],central=[];let offset=0,total=0;const seen=new Set();
 for(const f of files){
  if(!/^[a-zA-Z0-9_.\/-]+$/.test(f.name)||f.name.startsWith('/')||f.name.split('/').some(s=>!s||s==='..'||s==='.')||!Buffer.isBuffer(f.bytes))throw Error('Invalid static archive entry');
  if(seen.has(f.name))throw Error('Duplicate static archive entry');seen.add(f.name);
  total+=f.bytes.length;if(total>CAP)throw Error('Static release exceeds ZIP export size limit');
  const name=Buffer.from(f.name),packed=deflateRawSync(f.bytes,{level:6}),checksum=crc32(f.bytes),h=Buffer.alloc(30),c=Buffer.alloc(46);
  h.writeUInt32LE(0x04034b50,0);h.writeUInt16LE(20,4);h.writeUInt16LE(0x800,6);h.writeUInt16LE(8,8);h.writeUInt16LE(33,12);h.writeUInt32LE(checksum,14);h.writeUInt32LE(packed.length,18);h.writeUInt32LE(f.bytes.length,22);h.writeUInt16LE(name.length,26);
  c.writeUInt32LE(0x02014b50,0);c.writeUInt16LE(20,4);c.writeUInt16LE(20,6);c.writeUInt16LE(0x800,8);c.writeUInt16LE(8,10);c.writeUInt16LE(33,14);c.writeUInt32LE(checksum,16);c.writeUInt32LE(packed.length,20);c.writeUInt32LE(f.bytes.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(offset,42);
  local.push(h,name,packed);central.push(c,name);offset+=h.length+name.length+packed.length;
 }
 const directory=Buffer.concat(central),footer=Buffer.alloc(22);footer.writeUInt32LE(0x06054b50,0);footer.writeUInt16LE(files.length,8);footer.writeUInt16LE(files.length,10);footer.writeUInt32LE(directory.length,12);footer.writeUInt32LE(offset,16);
 return Buffer.concat([...local,directory,footer]);
}
export async function makeStaticArchive(pool){
 const root=await mkdtemp(path.join(tmpdir(),'campus-static-archive-')),destination=path.join(root,'release');
 try{
  const data=await readStaticRelease(pool);await writeStaticRelease(destination,data);const files=[];let bytesRead=0;
  async function scan(dir,base=''){for(const item of await readdir(dir,{withFileTypes:true})){const loc=path.join(dir,item.name),name=base+item.name;if(item.isDirectory())await scan(loc,name+'/');else if(item.isFile()){bytesRead+=(await stat(loc)).size;if(bytesRead>CAP||files.length>=4096)throw Error('Static release archive capacity exceeded');files.push({name,bytes:await readFile(loc)});}else throw Error('Nonregular static archive entry');}}
  await scan(destination);files.sort((a,b)=>a.name.localeCompare(b.name));return {bytes:zipStaticFiles(files),release:data.release};
 }finally{await rm(root,{recursive:true,force:true});}
}
