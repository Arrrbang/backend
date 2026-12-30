'use strict';
const fs = require('fs/promises');
const path = require('path');
const JSZip = require('jszip');
const FORWARDERS = {'주성':'JSSY','람세스':'RLCL','중앙':'CEPV','티엔케이':'GGBO','로지피아':'LCFF'};
const escapeXml = value => String(value ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function cellMatch(xml,ref) {
 const re=new RegExp(`<c\\b(?=[^>]*\\br="${ref}")[^>]*?(?:\\/>|>[\\s\\S]*?<\\/c>)`);
 const match=xml.match(re);if(!match)throw Error(`HI-TEK 양식에 ${ref} 셀이 없습니다.`);return {re,match:match[0]};
}
function setCell(xml,ref,value,styleMap) {
 const {re,match}=cellMatch(xml,ref);let attrs=match.match(/^<c\b([^>]*?)(?:\/>|>)/)[1].replace(/\s+t="[^"]*"/g,'');
 const sm=attrs.match(/\bs="(\d+)"/);if(styleMap&&sm&&styleMap.has(+sm[1]))attrs=attrs.replace(/\bs="\d+"/,`s="${styleMap.get(+sm[1])}"`);
 return xml.replace(re,`<c${attrs} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`);
}
// 주소와 고객 정보는 여러 줄을 한 병합 셀에 넣습니다.
function makeWrappedStyles(styles,sheetXml,refs) {
 const match=styles.match(/<cellXfs\b[^>]*>[\s\S]*?<\/cellXfs>/);if(!match)throw Error('엑셀 셀 서식을 찾지 못했습니다.');
 const block=match[0],entries=[...block.matchAll(/<xf\b[^>]*?(?:\/>|>[\s\S]*?<\/xf>)/g)].map(m=>m[0]),used=new Set();
 for(const ref of refs){const cell=cellMatch(sheetXml,ref).match;const style=cell.match(/\bs="(\d+)"/);used.add(style?+style[1]:0);}
 const map=new Map(),added=[];
 for(const id of used){let xf=entries[id];if(!xf)throw Error('엑셀 셀 서식이 올바르지 않습니다.');
  const a=xf.match(/<alignment\b[^>]*\/>/);
  if(a){let alignment=a[0].replace(/\s+(?:horizontal|vertical|wrapText|shrinkToFit)="[^"]*"/g,'').replace(/\/>$/,' horizontal="left" vertical="center" wrapText="1" shrinkToFit="0"/>');xf=xf.replace(a[0],alignment);}
  else if(xf.endsWith('/>'))xf=xf.slice(0,-2)+'><alignment horizontal="left" vertical="center" wrapText="1"/></xf>';
  else xf=xf.replace('</xf>','<alignment horizontal="left" vertical="center" wrapText="1"/></xf>');
  xf=xf.replace(/\s+applyAlignment="[^"]*"/,'').replace(/^<xf\b/,'<xf applyAlignment="1"');map.set(id,entries.length+added.length);added.push(xf);
 }
 let updated=block.replace(/\bcount="\d+"/,`count="${entries.length+added.length}"`).replace('</cellXfs>',`${added.join('')}</cellXfs>`);
 return {styles:styles.replace(block,updated),map};
}
async function build(data,template) {
 const str=v=>typeof v==='string'?v.trim().slice(0,500):'';
 if(!data||!FORWARDERS[data.forwarder]||!Array.isArray(data.people)||![1,2].includes(data.people.length))throw Error('포워딩과 1~2건의 HBL을 확인해 주세요.');
 if(['mbl','etd','vessel','voyage'].some(k=>!str(data[k])))throw Error('MBL, ETD, 선명, 항차를 입력해 주세요.');
 for(const p of data.people){if(['hbl','name','origin1','destination','passport','birth','quantity','weight'].some(k=>!str(p[k])))throw Error('각 HBL의 필수 항목을 확인해 주세요.');if(!/\b[A-Z]{4}\d{7}\b/i.test(str(p.container)))throw Error('HBL별 컨테이너 번호를 확인해 주세요. 예: ABCD1234567');}
 const z=await JSZip.loadAsync(template), sheetPath='xl/worksheets/sheet1.xml';
 if(!z.file(sheetPath)||!z.file('xl/styles.xml'))throw Error('새 HI-TEK 엑셀 양식이 올바르지 않습니다.');
 const original=await z.file(sheetPath).async('string');
 const wrapRefs=['A16','A19','A22','A25','A28','A31','A48','A51'];
 const wrapped=makeWrappedStyles(await z.file('xl/styles.xml').async('string'),original,wrapRefs);z.file('xl/styles.xml',wrapped.styles);
 for(let i=0;i<data.people.length;i++){
  const p=data.people[i],kor=[p.name,p.origin1,p.origin2,p.origin3].map(str).filter(Boolean).join('\n'),us=[p.name,p.destination,p.destination2,p.destination3].map(str).filter(Boolean).join('\n');
  const identity=`[CUSTOMER INFO]\nPASSPORT#: ${str(p.passport)}  ISSUED COUNTRY: REPUBLIC OF KOREA  DOB: ${str(p.birth)}`;
  const pumex='NAME: PUMEX INTERNATIONAL MOVERS\nADD: #796-5 Pumex building Sulmundong ilsan dongku Goyangsi Kyeongkido, Korea';
  const container=str(p.container).match(/\b[A-Z]{4}\d{7}\b/i)[0].toUpperCase();
  const values={B9:str(data.mbl),B10:str(p.hbl),F10:FORWARDERS[data.forwarder],B11:container,B12:str(data.etd),A16:kor,A19:us,A22:identity,A25:identity,A28:kor,A31:us,A34:'REPUBLIC OF KOREA',A39:'USED HOUSEHOLD GOODS & PERSONAL EFFECTS',D39:'980400',A48:pumex,A51:pumex};
  let xml=original;for(const [ref,value] of Object.entries(values))xml=setCell(xml,ref,value,wrapRefs.includes(ref)?wrapped.map:null);
  z.file(i===0?sheetPath:'xl/worksheets/hitek-person-2.xml',xml);
 }
 if(data.people.length===2){
  let wb=await z.file('xl/workbook.xml').async('string'),rels=await z.file('xl/_rels/workbook.xml.rels').async('string'),types=await z.file('[Content_Types].xml').async('string');
  const usedIds=new Set([...rels.matchAll(/\bId="([^"]+)"/g)].map(m=>m[1]));let n=1;while(usedIds.has(`rId${n}`))n++;const rid=`rId${n}`;
  const ids=[...wb.matchAll(/\bsheetId="(\d+)"/g)].map(m=>+m[1]);const sid=Math.max(0,...ids)+1;
  const first=wb.match(/<sheet\b(?=[^>]*\bname="ISF")[^>]*\/>/);if(!first)throw Error('ISF 시트를 찾지 못했습니다.');
  wb=wb.replace(first[0],`${first[0]}<sheet name="ISF 2" sheetId="${sid}" r:id="${rid}"/>`);
  rels=rels.replace('</Relationships>',`<Relationship Id="${rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/hitek-person-2.xml"/></Relationships>`);
  types=types.replace('</Types>','<Override PartName="/xl/worksheets/hitek-person-2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  z.file('xl/workbook.xml',wb);z.file('xl/_rels/workbook.xml.rels',rels);z.file('[Content_Types].xml',types);
 }
 return z.generateAsync({type:'nodebuffer',compression:'DEFLATE'});
}
module.exports=async(req,res)=>{try{const template=await fs.readFile(path.join(process.cwd(),'templates','1.HI-TEK_ISF.xlsx'));const output=await build(req.body,template);res.set('Cache-Control','no-store');res.set('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');res.set('Content-Disposition','attachment; filename="ISF.xlsx"');res.send(output);}catch(e){console.error('[ISF HI-TEK]',e.message);res.status(e.code==='ENOENT'?500:400).json({error:e.code==='ENOENT'?'HI-TEK 엑셀 양식 파일을 찾을 수 없습니다.':e.message});}};
module.exports.build=build;
