import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,readFile,writeFile,stat,rm,mkdir,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
const exec=promisify(execFile);
const err=(message,statusCode=400)=>Object.assign(new Error(message),{statusCode});
const sha=buffer=>createHash('sha256').update(buffer).digest('hex');
const maxBytes=8*1024*1024;
export function isPdf(buffer){return Buffer.isBuffer(buffer)&&buffer.subarray(0,5).toString('ascii')==='%PDF-';}
async function command(bin,args,timeout=20000){
 const env={...Object.fromEntries(['PATH','Path','SystemRoot','SYSTEMROOT','HOME','USERPROFILE','TEMP','TMP','TMPDIR'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),LC_ALL:'C',LANG:'C'};
 try{return await exec(bin,args,{windowsHide:true,timeout,maxBuffer:1024*1024,env});}
 catch(e){if(e.code==='ENOENT')throw err('로컬 PDF 분석기(Poppler)를 설치하십시오.',503);throw err('PDF 처리 실패: 암호화·손상·용량 또는 처리시간을 확인하십시오.',422);}
}
function numberAttribute(text,key){const m=text.match(new RegExp('(?:^|\\s)'+key+'="([0-9.]+)"'));return m?Number(m[1]):NaN;}
export function extractPdfLabelTokens(xml,width,height){
 const page=xml.match(/<page\b([^>]+)>/i);if(!page)return [];
 const pw=numberAttribute(page[1],'width'),ph=numberAttribute(page[1],'height');
 if(!(pw>0&&ph>0&&width>0&&height>0)||Math.abs((pw/ph)/(width/height)-1)>.035)return [];
 const out=[];
 for(const m of xml.matchAll(/<word\b([^>]*)>([A-Z]?[0-9]{2,4}(?:-[0-9]{1,2})?)<\/word>/g)){
  const x1=numberAttribute(m[1],'xMin'),x2=numberAttribute(m[1],'xMax'),y1=numberAttribute(m[1],'yMin'),y2=numberAttribute(m[1],'yMax');
  if(![x1,x2,y1,y2].every(Number.isFinite)||x1<0||y1<0||x2<=x1||y2<=y1||x2>pw||y2>ph)continue;
  out.push({token:m[2],point:[(x1+x2)/2*width/pw,(y1+y2)/2*height/ph],box:[x1*width/pw,y1*height/ph,x2*width/pw,y2*height/ph],evidence:'LOCAL_PDF_NATIVE_TEXT_BOX'});
  if(out.length>=256)break;
 }
 return out;
}
export async function renderPdfFloorPage(pdf,pageNo=1){
 if(!isPdf(pdf)||pdf.length>maxBytes)throw err('8MiB 이하 PDF 파일 필요');
 if(!Number.isInteger(pageNo)||pageNo<1||pageNo>200)throw err('PDF 페이지 번호는 1~200의 정수입니다.');
 const dir=await mkdtemp(path.join(tmpdir(),'campus-pdf-'));try{
  const input=path.join(dir,'source.pdf'),prefix=path.join(dir,'page'),xml=path.join(dir,'words.html');
  await writeFile(input,pdf,{mode:0o600});
  const commands={info:process.env.LOCAL_PDFINFO||'pdfinfo',render:process.env.LOCAL_PDFTOPPM||'pdftoppm',text:process.env.LOCAL_PDFTOTEXT||'pdftotext'};
  const info=(await command(commands.info,[input],8000)).stdout;
  const pages=Number(info.match(/^Pages:\s*(\d+)\s*$/m)?.[1]??0);
  if(!pages||pages>200||pageNo>pages)throw err('PDF 페이지 범위를 확인하십시오.');
  if(/^Encrypted:\s*yes/im.test(info))throw err('암호가 없는 PDF를 제공하십시오.',422);
  await command(commands.render,['-f',String(pageNo),'-l',String(pageNo),'-singlefile','-png','-scale-to','2400',input,prefix],25000);
  const out=prefix+'.png';const st=await stat(out);if(st.size>maxBytes||st.size<24)throw err('변환된 PDF 페이지 크기 초과 또는 변환 실패',422);
  const buffer=await readFile(out);const width=buffer.readUInt32BE(16),height=buffer.readUInt32BE(20);
  if(width>2400||height>2400||width<32||height<32)throw err('PDF 페이지 해상도가 적절하지 않습니다.',422);
  let tokens=[];try{await command(commands.text,['-f',String(pageNo),'-l',String(pageNo),'-bbox',input,xml],10000);if((await stat(xml)).size<=1024*1024)tokens=extractPdfLabelTokens(await readFile(xml,'utf8'),width,height);}catch{/* Scanned PDFs and optional text tools still support the raster path. */}
  return {buffer,documentSha256:sha(pdf),documentBytes:pdf.length,pageNo,pageCount:pages,renderer:'POPPLER_SCALE_2400_V1',tokens};
 }finally{await rm(dir,{recursive:true,force:true});}
}
export async function retainPdfSource(mediaRoot,pdf,documentSha256){
 const root=await realpath(mediaRoot),folder=path.join(root,'private-documents');await mkdir(folder,{recursive:false,mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
 if(await realpath(folder)!==folder||sha(pdf)!==documentSha256)throw err('PDF 원본 경로 또는 해시 불일치',409);
 const filename=path.join(folder,documentSha256+'.pdf');try{await writeFile(filename,pdf,{flag:'wx',mode:0o600});}catch(e){if(e.code!=='EEXIST')throw e;if(await realpath(filename)!==filename||sha(await readFile(filename))!==documentSha256)throw err('PDF 원본 파일 충돌',409);}
 return 'private-documents/'+documentSha256+'.pdf';
}
