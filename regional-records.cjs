'use strict';
const {randomUUID}=require('node:crypto');
const defaults=['Recruitment + Hiring','Onboarding'];
const textFields={
  process:['process','owner','steps','sla_days','system','evidence','policy','status','sourceFile','sourceType','sharedUrl'],
  jd:['position','department','status','fileName','fileType','sharedUrl']
};
function createRegionalRecords(db,countries,fail){
  db.exec(`
    CREATE TABLE IF NOT EXISTS regional_records (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, country TEXT NOT NULL,
      name TEXT NOT NULL, rev INTEGER NOT NULL, body TEXT NOT NULL,
      deleted_at TEXT, UNIQUE(kind,country,name)
    );
    CREATE TABLE IF NOT EXISTS regional_files(
      id TEXT PRIMARY KEY, record_id TEXT NOT NULL, content BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS regional_process_types(name TEXT PRIMARY KEY COLLATE NOCASE, active INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS regional_activity(
      id INTEGER PRIMARY KEY, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL,
      kind TEXT NOT NULL, country TEXT NOT NULL, name TEXT NOT NULL
    );
  `);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  for(const name of defaults)run('INSERT OR IGNORE INTO regional_process_types VALUES(?,1)',name);
  const writable=(u,c)=>u.role==='admin'||(u.role==='hr'&&u.country===c);
  const audit=(u,action,kind,country,name)=>run('INSERT INTO regional_activity(at,actor,action,kind,country,name) VALUES(?,?,?,?,?,?)',new Date().toISOString(),u.email,action,kind,country,name);
  const pack=row=>({...JSON.parse(row.body),id:row.id,country:row.country,kind:row.kind,rev:row.rev,deletedAt:row.deleted_at});
  function transaction(fn){
    db.exec('BEGIN IMMEDIATE');
    try{const result=fn();db.exec('COMMIT');return result;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  function snapshot(u){
    const data=all('SELECT * FROM regional_records WHERE deleted_at IS NULL').map(pack);
    return {
      process:data.filter(r=>r.kind==='process'),
      jd:data.filter(r=>r.kind==='jd'),
      processTypes:all('SELECT name FROM regional_process_types WHERE active=1 ORDER BY rowid').map(r=>r.name),
      deleted:u.role==='admin'?all('SELECT * FROM regional_records WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC').map(pack):[],
      activity:u.role==='admin'?all('SELECT at,actor,action,kind,country,name FROM regional_activity ORDER BY id DESC LIMIT 100'):[]
    };
  }
  function processType(u,b){
    if(b.action==='deleteType'&&u.role!=='admin')fail(403,'Administrator access required.');
    const name=typeof b.name==='string'?b.name.trim().replace(/\s+/g,' '):'';
    if(!name||name.length>100)fail(400,'Enter a process type name of 1 to 100 characters.');
    const existing=get('SELECT * FROM regional_process_types WHERE name=?',name);
    if(b.action==='deleteType'){
      if(!existing?.active)fail(404,'Process type not found.');
      if(get("SELECT id FROM regional_records WHERE kind='process' AND name=? AND deleted_at IS NULL",existing.name.toLowerCase()))fail(409,'Archive active submissions before removing this process type.');
      run('UPDATE regional_process_types SET active=0 WHERE name=?',existing.name);
    }else if(existing?.active)fail(409,'This process type already exists.');
    else run('INSERT INTO regional_process_types VALUES(?,1) ON CONFLICT(name) DO UPDATE SET active=1',name);
    audit(u,b.action,'process type','All',existing?.name||name);
  }
  function writeRecord(u,b){
    const {kind,country}=b,data=b.record;
    if(!Object.hasOwn(textFields,kind)||!countries.includes(country)||!data||typeof data!=='object')fail(400,'Invalid record.');
    if(!writable(u,country))fail(403,'No edit access for this country.');
    const title=kind==='process'?'process':'position';
    let name=typeof data[title]==='string'?data[title].trim():'';
    if(!name||name.length>120)fail(400,'A valid record name is required.');
    if(kind==='process'){
      const type=get('SELECT name FROM regional_process_types WHERE name=? AND active=1',name);
      if(!type)fail(400,'Select an active process type.');
      name=type.name;
    }
    const key=name.toLowerCase(),current=get('SELECT * FROM regional_records WHERE kind=? AND country=? AND name=?',kind,country,key);
    if(current?.deleted_at)fail(409,'This record was archived. Ask an Admin to restore it.');
    if((current?.rev||0)!==b.rev)fail(409,'This record changed. Reopen it before saving.');
    const previous=current?JSON.parse(current.body):{};
    const record={...previous,[title]:name};
    for(const field of textFields[kind]){
      if(field===title||data[field]===undefined)continue;
      const value=data[field];
      if(typeof value!=='string'||value.length>(field==='steps'?50000:2048))fail(400,'Invalid '+field+'.');
      record[field]=value.trim();
    }
    if(kind==='process'&&record.sla_days&&!/^\d+$/.test(record.sla_days))fail(400,'SLA must be a non-negative whole number.');
    const validStatuses=kind==='process'?['Documented','Draft','Under Review','Not Applicable']:['Under Review','Approved','Revision Required'];
    if(!validStatuses.includes(record.status))fail(400,'Invalid record status.');
    if(kind==='jd')record.status='Under Review';
    if(record.sharedUrl){
      let url;try{url=new URL(record.sharedUrl);}catch{fail(400,'Enter a valid HTTPS document URL.');}
      if(url.protocol!=='https:'||url.username||url.password)fail(400,'Enter a valid HTTPS document URL.');
    }
    const now=new Date().toISOString();
    const file=kind==='process'?'sourceFile':'fileName';
    const id=current?.id||randomUUID();
    if(b.documentData!==undefined){
      if(b.upload!==true||!record[file]||typeof b.documentData!=='string'||b.documentData.length>Math.ceil(10*1024*1024/3)*4||!(/^[A-Za-z0-9+/]+={0,2}$/).test(b.documentData))fail(400,'Invalid attachment.');
      const bytes=Buffer.from(b.documentData,'base64');
      if(!bytes.length||bytes.length>10*1024*1024||bytes.toString('base64')!==b.documentData)fail(400,'Invalid attachment.');
      record.attachmentId=randomUUID();
      run('INSERT INTO regional_files VALUES(?,?,?)',record.attachmentId,id,bytes);
    }else if(b.upload===true&&record[file])delete record.attachmentId;
    if(b.upload===true&&record[file]){
      record.uploadedAt=now;
      record.fileHistory=[...(previous.fileHistory||[]),{fileName:record[file],uploadedAt:now,status:record.status,attachmentId:record.attachmentId}];
    }
    record.updated=now;
    if(current)run('UPDATE regional_records SET body=?,rev=rev+1 WHERE id=?',JSON.stringify(record),current.id);
    else run('INSERT INTO regional_records VALUES(?,?,?,?,1,?,NULL)',id,kind,country,key,JSON.stringify(record));
    audit(u,current?'update':'submit',kind,country,name);
  }
  function updateRecord(u,b){
    const row=typeof b.id==='string'?get('SELECT * FROM regional_records WHERE id=?',b.id):null;
    if(!row)fail(404,'Record not found.');
    const adminAction=['archive','restore'].includes(b.action);
    if(adminAction&&u.role!=='admin')fail(403,'Administrator access required.');
    if(b.action==='status'&&!writable(u,row.country))fail(403,'No edit access for this country.');
    if(b.action==='removeFileVersion'&&!writable(u,row.country))fail(403,'No edit access for this country.');
    if(b.rev!==row.rev)fail(409,'This record changed. Refresh it before continuing.');
    const record=JSON.parse(row.body),name=record.process||record.position;
    if(b.action==='removeFileVersion'){
      const attachmentId=typeof b.attachmentId==='string'?b.attachmentId:'';
      if(!/^[0-9a-f-]{36}$/i.test(attachmentId))fail(400,'Select a valid uploaded file.');
      if(row.deleted_at)fail(409,'This record is archived.');
      const history=Array.isArray(record.fileHistory)?record.fileHistory:[];
      const referenced=history.some(version=>version?.attachmentId===attachmentId)||record.attachmentId===attachmentId;
      if(!referenced)fail(404,'This file is not part of the selected record.');
      const removed=run('DELETE FROM regional_files WHERE id=? AND record_id=?',attachmentId,row.id);
      if(removed.changes!==1)fail(404,'The uploaded original is no longer available.');
      record.fileHistory=history.filter(version=>version?.attachmentId!==attachmentId);
      if(record.attachmentId===attachmentId){
        const previous=[...record.fileHistory].reverse().find(version=>version?.attachmentId);
        const fileField=row.kind==='process'?'sourceFile':'fileName';
        if(previous){record.attachmentId=previous.attachmentId;record[fileField]=previous.fileName||record[fileField]||'';record.uploadedAt=previous.uploadedAt||'';}
        else{delete record.attachmentId;record[fileField]='';record.uploadedAt='';}
      }
      record.updated=new Date().toISOString();
      run('UPDATE regional_records SET body=?,rev=rev+1 WHERE id=?',JSON.stringify(record),row.id);
    }else if(b.action==='restore'){
      if(!row.deleted_at)fail(409,'This record is already active.');
      if(row.kind==='process'&&!get('SELECT name FROM regional_process_types WHERE name=? AND active=1',name))fail(409,'Add the process type back before restoring its submission.');
      run('UPDATE regional_records SET deleted_at=NULL,rev=rev+1 WHERE id=?',row.id);
    }else{
      if(row.deleted_at)fail(409,'This record is archived.');
      if(b.action==='archive')run('UPDATE regional_records SET deleted_at=?,rev=rev+1 WHERE id=?',new Date().toISOString(),row.id);
      else {
        if(b.action==='status'){
          if(row.kind!=='jd'||!['Approved','Revision Required'].includes(b.status))fail(400,'Invalid JD status.');
          record.status=b.status;
        }
        const comment=typeof b.comment==='string'?b.comment.trim():'';
        if(comment.length>5000||(!comment&&b.action==='comment'))fail(400,'Enter a review comment of 1 to 5,000 characters.');
        const key=row.kind==='process'?'reviewComments':'comments';
        record[key]=[...(record[key]||[]),{reviewer:u.email,reviewerCountry:u.country,comment:comment||b.status,at:new Date().toISOString()}];
        run('UPDATE regional_records SET body=?,rev=rev+1 WHERE id=?',JSON.stringify(record),row.id);
      }
    }
    audit(u,b.action,row.kind,row.country,name);
  }
  function handle(u,method,b){
    if(method==='GET')return snapshot(u);
    if(method!=='POST')fail(405,'Method unavailable.');
    if(!['admin','hr'].includes(u.role))fail(403,'Read-only access.');
    transaction(()=>{
      if(['addType','deleteType'].includes(b.action))processType(u,b);
      else if(b.action==='save')writeRecord(u,b);
      else if(['archive','restore','comment','status','removeFileVersion'].includes(b.action))updateRecord(u,b);
      else fail(400,'Invalid action.');
    });
    return snapshot(u);
  }
  function file(u,id){
    const row=typeof id==='string'?get('SELECT f.content, r.deleted_at FROM regional_files f JOIN regional_records r ON r.id=f.record_id WHERE f.id=?',id):null;
    if(!row||(row.deleted_at&&u.role!=='admin'))fail(404,'Original document not found.');
    return Buffer.from(row.content);
  }
  return {handle,audit,file};
}
module.exports={createRegionalRecords};
