/**
 * Shaker Khulief — publication request register
 * Deploy as a Google Apps Script web app (execute as owner; access: anyone).
 * Set SHEET_ID and the three private Drive file IDs listed in the setup guide.
 * No email is sent. No user data is returned to the browser.
 */
const BOOKS = {
  'prompt-engineering': {title:'هندسة الموجهات', property:'BOOK_PROMPT_ENGINEERING_URL'},
  'design-concept': {title:'من الدليل إلى الفكرة التصميمية', property:'BOOK_DESIGN_CONCEPT_URL'},
  'digital-transformation': {title:'دليل التحول الرقمي والذكاء الاصطناعي', property:'BOOK_DIGITAL_TRANSFORMATION_URL'}
};
const ROLES = {student:'طالب جامعي',engineer:'مهندس يعمل',academic:'عضو هيئة تدريس جامعي'};
const HEADERS = ['Request ID','Date / time','Book ID','Book title','Full name','Phone number','Email','Professional status','Employer / University','Language','Consent','Status'];

const CHUNK_BYTES = 4 * 1024 * 1024;
function privateBook_(bookId) {
  const key = BOOKS[bookId].property.replace(/_URL$/, '_FILE_ID');
  const id = PropertiesService.getScriptProperties().getProperty(key);
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('Book not configured');
  const file = DriveApp.getFileById(id);
  const size = file.getSize();
  if (file.getMimeType() !== 'application/pdf' || size < 5 || size > 100 * 1024 * 1024) throw new Error('Invalid PDF');
  return {id, size, version:file.getLastUpdated().getTime(), filename:bookId+'.pdf'};
}
function secret_() {
  const secret = PropertiesService.getScriptProperties().getProperty('DOWNLOAD_TOKEN_SECRET');
  if (!secret) throw new Error('Run setupRegister first');
  return secret;
}
function signature_(payload) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload,secret_())).replace(/=+$/,'');
}
function grant_(bookId, file) {
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({bookId,id:file.id,size:file.size,version:file.version,exp:Date.now()+30*60*1000}),Utilities.Charset.UTF_8).replace(/=+$/,'');
  return payload+'.'+signature_(payload);
}
function readGrant_(token) {
  if (typeof token !== 'string' || token.length > 1500) throw new Error('Bad token');
  const parts = token.split('.');
  if (parts.length !== 2) throw new Error('Bad token');
  const expected = signature_(parts[0]);
  let diff = expected.length ^ parts[1].length;
  for (let i=0;i<expected.length;i++) diff |= expected.charCodeAt(i) ^ (parts[1].charCodeAt(i)||0);
  if (diff) throw new Error('Bad signature');
  const p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0]+'='.repeat((4-parts[0].length%4)%4))).getDataAsString('UTF-8'));
  if (p.exp < Date.now() || !Object.prototype.hasOwnProperty.call(BOOKS,p.bookId)) throw new Error('Expired token');
  const file=privateBook_(p.bookId);
  if (file.id!==p.id || file.size!==p.size || file.version!==p.version) throw new Error('File changed');
  return file;
}
function downloadChunk_(p) {
  const f=readGrant_(p.token);
  const start=p.offset;
  if (!Number.isSafeInteger(start) || start<0 || start>=f.size || start%CHUNK_BYTES!==0) throw new Error('Bad offset');
  const end=Math.min(start+CHUNK_BYTES,f.size)-1;
  const res=UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(f.id)+'?alt=media&supportsAllDrives=true',{
    headers:{Authorization:'Bearer '+ScriptApp.getOAuthToken(),Range:'bytes='+start+'-'+end},
    muteHttpExceptions:true
  });
  const code=res.getResponseCode();
  if (code!==206 && !(code===200 && start===0 && end===f.size-1)) throw new Error('Drive download failed');
  const bytes=res.getContent();
  if (bytes.length!==end-start+1) throw new Error('Invalid chunk');
  return output_({ok:true,offset:start,base64:Utilities.base64Encode(bytes)});
}

function output_(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
function text_(v, max) {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max) throw new Error('Invalid field');
  return v.trim();
}
function safeCell_(s) {
  // Keep user input as text, including phone numbers and formula-like strings.
  return "'" + String(s);
}
function register_() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!spreadsheetId) throw new Error('Missing sheet configuration');
  const spreadsheet = SpreadsheetApp.openById(spreadsheetId);
  return spreadsheet.getSheetByName('Downloads');
}
function setupRegister() {
  const spreadsheetId = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!spreadsheetId) throw new Error('Set SHEET_ID in script properties first');
  const ss = SpreadsheetApp.openById(spreadsheetId);
  let sh = ss.getSheetByName('Downloads');
  if (!sh) sh = ss.insertSheet('Downloads');
  if (sh.getLastRow() === 0) {
    sh.getRange(1,1,1,HEADERS.length).setValues([HEADERS]).setFontWeight('bold').setBackground('#202020').setFontColor('#ffffff');
    sh.setFrozenRows(1);
    sh.setColumnWidths(1,HEADERS.length,160);
    sh.setColumnWidth(2,185);sh.setColumnWidth(4,300);sh.setColumnWidth(7,245);sh.setColumnWidth(9,250);
  } else {
    const actual = sh.getRange(1,1,1,HEADERS.length).getValues()[0];
    if (actual.join('|') !== HEADERS.join('|')) throw new Error('Existing Downloads sheet has different headers');
  }
  sh.getRange('F2:F').setNumberFormat('@');
  sh.getRange('B2:B').setNumberFormat('yyyy-mm-dd hh:mm:ss');
  ss.setSpreadsheetTimeZone('Asia/Amman');
  const props=PropertiesService.getScriptProperties();
  if (!props.getProperty('DOWNLOAD_TOKEN_SECRET')) props.setProperty('DOWNLOAD_TOKEN_SECRET',Utilities.getUuid()+Utilities.getUuid()+Utilities.getUuid());
}
function doGet() {
  return output_({service:'publication-downloads',ready:!!register_()});
}
function doPost(e) {
  let requestId = '';
  let lock = null;
  try {
    if (!e || !e.postData || !e.postData.contents || e.postData.contents.length > 6000) return output_({ok:false,error:'invalid_request'});
    const p = JSON.parse(e.postData.contents);
    if (p.action==='chunk') return downloadChunk_(p);
    requestId = text_(p.requestId,100);
    if (!/^[a-zA-Z0-9-]{12,100}$/.test(requestId)) throw new Error('Invalid request ID');
    const bookId = text_(p.book,60), occupation = text_(p.occupation,30);
    if (!Object.prototype.hasOwnProperty.call(BOOKS,bookId) || !Object.prototype.hasOwnProperty.call(ROLES,occupation)) throw new Error('Invalid selection');
    if (p.consent !== 'on' && p.consent !== true) throw new Error('Consent required');
    const name = text_(p.name,120), institution = text_(p.institution,180);
    const email = text_(p.email,254).toLowerCase();
    const phone = text_(p.phone,32);
    const digits = phone.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[\s()+.\-]/g,'');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !/^\d{7,20}$/.test(digits)) throw new Error('Invalid contact');
    const lang = p.lang === 'en' ? 'en' : 'ar';
    const book = BOOKS[bookId];
    const file = privateBook_(bookId);
    const token = grant_(bookId,file);
    const sh = register_();
    if (!sh) return output_({ok:false,requestId,error:'register_not_configured'});
    lock = LockService.getScriptLock();
    lock.waitLock(15000);
    const last = sh.getLastRow();
    const previous = last > 1 ? sh.getRange(2,1,last-1,1).createTextFinder(requestId).matchEntireCell(true).findNext() : null;
    if (previous) {
      const row = sh.getRange(previous.getRow(),1,1,HEADERS.length).getDisplayValues()[0];
      if (row[2] !== bookId || row[6].toLowerCase() !== email) return output_({ok:false,requestId,error:'request_conflict'});
    } else {
      sh.appendRow([requestId,new Date(),bookId,book.title,safeCell_(name),safeCell_(phone),safeCell_(email),ROLES[occupation],safeCell_(institution),lang,'Yes','Download authorized']);
      SpreadsheetApp.flush();
    }
    // Only release a short-lived download grant after the row has been saved.
    return output_({ok:true,requestId,token,filename:file.filename,size:file.size,chunkSize:CHUNK_BYTES});
  } catch (err) {
    return output_({ok:false,requestId,error:'request_failed'});
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}
