/**
 * Shaker Khulief — publication request register
 * Deploy as a Google Apps Script web app (execute as owner; access: anyone).
 * Accept requests only from the configured Cloudflare gateway.
 * No email is sent. No user data is returned to the browser.
 */
const BOOKS = {
  'prompt-engineering': {title:'هندسة الموجهات', property:'BOOK_PROMPT_ENGINEERING_URL'},
  'design-concept': {title:'من الدليل إلى الفكرة التصميمية', property:'BOOK_DESIGN_CONCEPT_URL'},
  'architectural-decision': {title:'القرار المعماري في العصر الرقمي', property:'BOOK_ARCHITECTURAL_DECISION_URL'},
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
  const payload = Utilities.base64EncodeWebSafe(JSON.stringify({bookId,fileKey:signature_(file.id),size:file.size,version:file.version,exp:Date.now()+20*60*1000}),Utilities.Charset.UTF_8).replace(/=+$/,'');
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
  if (signature_(file.id)!==p.fileKey || file.size!==p.size || file.version!==p.version) throw new Error('File changed');
  return file;
}
function downloadChunk_(p) {
  let f;
  try { f = readGrant_(p.token); } catch { return output_({ok:false,error:'grant_invalid'}); }
  const start=p.offset;
  if (!Number.isSafeInteger(start) || start<0 || start>=f.size || start%CHUNK_BYTES!==0) throw new Error('Bad offset');
  if (!takeBudget_('chunk', 120, 2000)) return output_({ok:false,error:'busy'});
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
  return s ? "'" + String(s) : '';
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
  return output_({service:'publication-downloads'});
}

function gatewayAuthorized_(provided) {
  const secret = PropertiesService.getScriptProperties().getProperty('GATEWAY_SHARED_SECRET');
  if (!secret || secret.length < 32 || typeof provided !== 'string' || provided.length !== secret.length) return false;
  let difference = 0;
  for (let i = 0; i < secret.length; i++) difference |= secret.charCodeAt(i) ^ provided.charCodeAt(i);
  return difference === 0;
}

function takeBudget_(kind, perMinute, perDay) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return false;
  try {
    const properties = PropertiesService.getScriptProperties();
    const key = 'PUBLICATION_BUDGET_' + kind;
    const budget = JSON.parse(properties.getProperty(key) || '{}');
    const minute = Math.floor(Date.now() / 60000);
    const day = Math.floor(minute / 1440);
    const perMinuteCount = budget.minute === minute ? budget.minuteCount : 0;
    const perDayCount = budget.day === day ? budget.dayCount : 0;
    if (perMinuteCount >= perMinute || perDayCount >= perDay) return false;
    properties.setProperty(key, JSON.stringify({
      minute, day, minuteCount: perMinuteCount + 1, dayCount: perDayCount + 1
    }));
    return true;
  } finally {
    lock.releaseLock();
  }
}

function doPost(e) {
  let lock = null;
  try {
    if (!e?.postData?.contents || e.postData.contents.length > 6000) {
      return output_({ok:false,error:'invalid_request'});
    }
    const p = JSON.parse(e.postData.contents);
    if (!p || !gatewayAuthorized_(p.gatewaySecret)) return output_({ok:false,error:'unauthorized'});
    if (p.action === 'health') return output_({ok:true,protocol:'gateway-v1'});
    if (p.action === 'chunk') return downloadChunk_(p);
    if (p.action !== 'register') return output_({ok:false,error:'invalid_request'});
    const requestId = text_(p.requestId,100);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{11,99}$/.test(requestId)) throw new Error('Invalid request ID');
    const bookId = text_(p.book,60), occupation = text_(p.occupation,30);
    if (!Object.prototype.hasOwnProperty.call(BOOKS,bookId) || !Object.prototype.hasOwnProperty.call(ROLES,occupation)) {
      throw new Error('Invalid selection');
    }
    const name = text_(p.name,120);
    const phone = text_(p.phone,32);
    if (!/^\d{7,20}$/.test(phone.replace(/[\u0660-\u0669]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[\u06f0-\u06f9]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[\s()+.\-]/g,''))) throw new Error('Invalid phone');
    const institution = p.institution ? text_(p.institution,180) : '';
    const email = text_(p.email,254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Invalid email');
    const lang = p.lang === 'en' ? 'en' : 'ar';
    if (!takeBudget_('register', 30, 400)) return output_({ok:false,error:'busy'});

    const file = privateBook_(bookId);
    const token = grant_(bookId,file);
    const sh = register_();
    if (!sh) return output_({ok:false,error:'unavailable'});
    lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return output_({ok:false,error:'busy'});
    const last = sh.getLastRow();
    if (last > 1) {
      const idCell = sh.getRange(2,1,last-1,1).createTextFinder(requestId).matchEntireCell(true).findNext();
      if (idCell) {
        const previous = sh.getRange(idCell.getRow(),3,1,5).getDisplayValues()[0];
        if (previous[0] !== bookId || previous[4].toLowerCase() !== email) {
          return output_({ok:false,error:'request_conflict'});
        }
      } else {
        const matchingEmails = sh.getRange(2,7,last-1,1).createTextFinder(email).matchEntireCell(true).findAll();
        const existing = matchingEmails.some(cell => sh.getRange(cell.getRow(),3).getValue() === bookId);
        if (!existing) appendRegistration_(sh, requestId, bookId, name, phone, email, occupation, institution, lang);
      }
    } else {
      appendRegistration_(sh, requestId, bookId, name, phone, email, occupation, institution, lang);
    }
    SpreadsheetApp.flush();
    return output_({ok:true,requestId,token,size:file.size,chunkSize:CHUNK_BYTES});
  } catch {
    return output_({ok:false,error:'request_failed'});
  } finally {
    if (lock && lock.hasLock()) lock.releaseLock();
  }
}

function appendRegistration_(sheet, requestId, bookId, name, phone, email, occupation, institution, lang) {
  sheet.appendRow([requestId,new Date(),bookId,BOOKS[bookId].title,safeCell_(name),safeCell_(phone),safeCell_(email),
    ROLES[occupation],safeCell_(institution),lang,'','Download authorized']);
}
