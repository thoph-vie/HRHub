// Node.js 24; run behind the company's HTTPS reverse proxy.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { randomBytes, scryptSync, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');
const {createRegionalRecords}=require('./regional-records.cjs');
const {createAppState}=require('./app-state.cjs');
const scrypt=promisify(require('node:crypto').scrypt);
const DATA_DIR=path.join(__dirname,'server-data');
const ADMIN_CONFIG_FILE=path.join(__dirname,'admin-config.json');
const countries = ['Vietnam','Thailand','Indonesia','Philippines','Korea','China','Singapore'];
const counts = ['headcount','female','male'];
const percentages = ['turnover_pct','labor_cost_pct','ot_pct','successor_pct'];
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function validate(report) {
  const {k,d,w,mode} = report;
  if (!['draft','submitted'].includes(mode) || !k || !d) fail(400,'Invalid report.');
  for (const field of [...counts,...percentages]) {
    const n = k[field];
    if (n === null) continue;
    if (!Number.isFinite(n) || n < 0 || (counts.includes(field) ? !Number.isSafeInteger(n) : n > 100)) fail(400,'Invalid '+field+'.');
  }
  if (mode === 'submitted' && k.headcount === null) fail(400,'Headcount is required.');
  if (k.headcount !== null && (k.female??0)+(k.male??0)>k.headcount) fail(400,'Gender counts exceed headcount.');
  if (w !== null && (!Number.isFinite(w)||w<0)) fail(400,'Invalid wage.');
  for (const f of ['employment','wage','talent','organization','attention']) if (typeof d[f]!=='string') fail(400,'Invalid summary.');
}
function readJson(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8'));}catch(e){if(e.code==='ENOENT')return fallback;throw e;}}
function createHub(file, admin, password) {
  if(!admin||!password){const config=readJson(ADMIN_CONFIG_FILE,{});admin=admin||config.email;password=password||config.password;}
  admin=String(admin||'').trim().toLowerCase();
  if(!/^\S+@\S+\.\S+$/.test(admin)||typeof password!=='string'||password.length<8||password.length>512||password==='REPLACE_WITH_A_LONG_UNIQUE_PASSWORD')throw Error('Set a valid admin email and a password of 8 to 512 characters in admin-config.json.');
  const db=new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY,country TEXT,role TEXT,active INTEGER,salt TEXT,hash TEXT); CREATE TABLE IF NOT EXISTS reports(country TEXT,period TEXT,rev INTEGER,body TEXT,PRIMARY KEY(country,period)); CREATE TABLE IF NOT EXISTS site_monthly(country TEXT NOT NULL,period TEXT NOT NULL,rev INTEGER NOT NULL,body TEXT NOT NULL,updated_at TEXT NOT NULL,updated_by TEXT NOT NULL,PRIMARY KEY(country,period));');
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const one=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  function secret(p) {
    if(typeof p!=='string'||p.length<8||p.length>512) fail(400,'Use a password of 8 to 512 characters.');
    const salt=randomBytes(16).toString('hex'); return [salt,scryptSync(p,salt,32).toString('hex')];
  }
  db.exec(`CREATE TABLE IF NOT EXISTS report_controls(country TEXT,period TEXT,state TEXT,PRIMARY KEY(country,period)); CREATE TABLE IF NOT EXISTS report_audit(id INTEGER PRIMARY KEY,country TEXT,period TEXT,actor TEXT,at TEXT,action TEXT,before_body TEXT,after_body TEXT);`);
  const audit=(c,p,u,a,b,n)=>run('INSERT INTO report_audit(country,period,actor,at,action,before_body,after_body) VALUES(?,?,?,?,?,?,?)',c,p,u.email,new Date().toISOString(),a,b,n);
  const regional=createRegionalRecords(db,countries,fail);
  const appState=createAppState(db,countries,fail);
  migrateLegacy();
  const adminUser=one('SELECT email FROM users WHERE email=?',admin);
  if(adminUser)run("UPDATE users SET country='All',role='admin',active=1,salt=?,hash=? WHERE email=?",...secret(password),admin);
  else run('INSERT INTO users VALUES(?,?,?,?,?,?)',admin,'All','admin',1,...secret(password));
  function migrateLegacy(){
    db.exec('CREATE TABLE IF NOT EXISTS app_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
    if(one("SELECT value FROM app_meta WHERE key='legacy-import-v1'"))return;
    const legacyUsers=readJson(path.join(DATA_DIR,'users.json'),{});
    for(const [key,v] of Object.entries(legacyUsers||{})){
      if(!v||typeof v.salt!=='string'||typeof v.hash!=='string')continue;
      const role=['admin','hr','senior'].includes(v.role)?v.role:Array.isArray(v.roles)&&v.roles.includes('senior')?(v.roles.includes('hr')?'admin':'senior'):'hr';
      const email=String(v.email||key).trim().toLowerCase(),country=countries.includes(v.country)||v.country==='All'?v.country:(role==='hr'?'Vietnam':'All');
      if(!/^\S+@\S+\.\S+$/.test(email))continue;
      run('INSERT OR IGNORE INTO users VALUES(?,?,?,?,?,?)',email,country,role,v.active===false?0:1,v.salt,v.hash);
    }
    const legacyData=readJson(path.join(DATA_DIR,'data.json'),{}),store=legacyData?.shared||legacyData;
    const currentPeriod=new Date().toISOString().slice(0,7);
    const readStore=(key,fallback={})=>{try{return JSON.parse(store?.[key]||'null')||fallback;}catch{return fallback;}};
    const summaries=readStore('ccl_country_summary_v8'),kpis=readStore('ccl_ceo_kpis_v4'),wages=readStore('ccl_wage_usd_v13'),modes=readStore('ccl_country_submission_v9');
    for(const country of countries){
      const d=summaries[country],k=kpis[country];if(!d||!k||typeof d!=='object'||typeof k!=='object')continue;
      const body={d,k,w:Number.isFinite(Number(wages[country]))?Number(wages[country]):null,mode:modes[country]==='submitted'?'submitted':'draft'};
      try{validate(body);run('INSERT OR IGNORE INTO reports VALUES(?,?,1,?)',country,currentPeriod,JSON.stringify(body));}catch{}
    }
    const monthly=readStore('ccl_regional_monthly_v42',[]);
    // The legacy monthly import remains in server-data intact; the V9 report view only supports its HR summary schema.
    void monthly;
    const types=new Set(['Recruitment + Hiring','Onboarding']);
    for(const [key,kind,title] of [['ccl_hr_processes','process','process'],['ccl_jd_library_v68','jd','position']]){
      let rows=[];try{rows=JSON.parse(store?.[key]||'[]');}catch{}
      if(!Array.isArray(rows))continue;
      for(const old of rows){
        const country=old?.country,name=String(old?.[title]||'').trim(),body={...old};
        if(!countries.includes(country)||!name)continue;
        if(kind==='process')types.add(name);
        const id=String(old.id||randomBytes(16).toString('hex'));
        const recordName=name.toLowerCase();
        try{run('INSERT OR IGNORE INTO regional_records VALUES(?,?,?,?,1,?,NULL)',id,kind,country,recordName,JSON.stringify(body));}catch{}
      }
    }
    for(const name of types)run('INSERT OR IGNORE INTO regional_process_types VALUES(?,1)',name);
    const index=readJson(path.join(DATA_DIR,'uploaded-files.json'),{});
    for(const [id,meta] of Object.entries(index||{})){
      if(!/^[0-9a-f-]{36}$/i.test(id)||!meta||!countries.includes(meta.country)||!['process','jd'].includes(meta.context))continue;
      const filepath=path.join(DATA_DIR,'uploaded-files',id+'.bin');if(!fs.existsSync(filepath))continue;
      const kind=meta.context,title=kind==='process'?'process':'position',name=String(meta.record||'').trim();
      let row=name?one('SELECT id,body FROM regional_records WHERE kind=? AND country=? AND name=?',kind,meta.country,name.toLowerCase()):null;
      if(!row)continue;
      const bytes=fs.readFileSync(filepath),attachId=id;
      try{run('INSERT OR IGNORE INTO regional_files VALUES(?,?,?)',attachId,row.id,bytes);}catch{}
      const body=JSON.parse(row.body),fileField=kind==='process'?'sourceFile':'fileName';
      body.attachmentId=attachId;
      body[fileField]=body[fileField]||meta.fileName;
      body.fileHistory=Array.isArray(body.fileHistory)?body.fileHistory:[{fileName:meta.fileName,uploadedAt:meta.uploadedAt||'',attachmentId:attachId}];
      const latest=body.fileHistory.at(-1);if(latest&&!latest.attachmentId)latest.attachmentId=attachId;
      run('UPDATE regional_records SET body=? WHERE id=?',JSON.stringify(body),row.id);
    }
    run("INSERT OR REPLACE INTO app_meta VALUES('legacy-import-v1',?)",new Date().toISOString());
  }
  const sessions=new Map(), failures=new Map();
  function revoke(email) { for(const [id,s] of sessions) if(s.email===email) sessions.delete(id); }
  const publicUser=u=>({email:u.email,country:u.country,role:u.role,active:!!u.active});
  const server=http.createServer(async(req,res)=>{
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
    try {
      const url=new URL(req.url,'http://localhost'), route=url.pathname;
      if(req.method==='GET' && ['/', '/index.html'].includes(route)) {
        res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
        return res.end(fs.readFileSync(path.join(__dirname,'CCL_Regional_HR_Hub_V9.html'),'utf8').replace('<head>','<head><meta name="hub-service" content="enabled"><meta name="hub-node-data" content="enabled">'));
      }
      let b={}; if(req.method==='POST'){
        let chunks=[],size=0; for await(const c of req){size+=c.length;if(size>((route==='/api/regional-records'||route==='/api/site-monthly')?14*1024*1024:route==='/api/app-data'?3*1024*1024:131072))fail(413,'Request too large.');chunks.push(c);}
        try{b=JSON.parse(Buffer.concat(chunks).toString()||'{}')}catch{fail(400,'Invalid JSON.')}
        if(!b||typeof b!=='object')fail(400,'Invalid request.');
      }
      const token=(req.headers.authorization||'').replace(/^Bearer /,'');
      if(route==='/api/login'&&req.method==='POST'){
        const email=String(b.email).trim().toLowerCase(),u=one('SELECT * FROM users WHERE email=?',email);
        if((failures.get(email)?.count||0)>=10 && failures.get(email).until>Date.now())fail(429,'Try again in a few minutes.');
        const expected=Buffer.from(u?.hash||'','hex');
        if(!u?.active||typeof b.password!=='string'||b.password.length>512||expected.length<16||!timingSafeEqual(scryptSync(b.password,u.salt,expected.length),expected)||!['hr','senior'].includes(b.role)||(b.role==='senior')!==(u.role==='senior')){
          const prev=failures.get(email);failures.set(email,{count:prev?.until>Date.now()?prev.count+1:1,until:Date.now()+300000}); fail(401,'Incorrect sign-in details.');
        }
        failures.delete(email);const id=randomBytes(32).toString('hex');sessions.set(id,{email,until:Date.now()+8*3600000});return reply(200,{token:id,user:publicUser(u)});
      }
      const sess=sessions.get(token),u=sess&&one('SELECT * FROM users WHERE email=?',sess.email);
      if(!u?.active||sess.until<=Date.now())fail(401,'Please sign in again.');
      if(route==='/api/logout'&&req.method==='POST'){sessions.delete(token);return reply(200,{});}
      if(route==='/api/password'&&req.method==='POST'){
        const currentHash=Buffer.from(u.hash,'hex');
        if(typeof b.old!=='string'||b.old.length>512||currentHash.length<16||!timingSafeEqual(scryptSync(b.old,u.salt,currentHash.length),currentHash))fail(400,'Current password is incorrect.');
        const [salt,hash]=secret(b.next);run('UPDATE users SET salt=?,hash=? WHERE email=?',salt,hash,u.email);
        if(u.email===admin){const config=readJson(ADMIN_CONFIG_FILE,{});fs.writeFileSync(ADMIN_CONFIG_FILE,JSON.stringify({...config,email:u.email,password:b.next},null,2)+'\n',{mode:0o600});}
        revoke(u.email);return reply(200,{});
      }
      if(route==='/api/users'){
        if(u.role!=='admin')fail(403,'Administrator access required.');
        if(req.method==='POST'){
          const email=String(b.email).trim().toLowerCase(),old=one('SELECT * FROM users WHERE email=?',email);
          if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))fail(400,'Invalid email.');
          if(b.action==='create'||b.action==='edit'){
            if(!['admin','hr','senior'].includes(b.role)||!(countries.includes(b.country)||(b.country==='All'&&b.role!=='hr')))fail(400,'Invalid role or country.');
            if(b.action==='create'){if(old)fail(409,'Account already exists.');run('INSERT INTO users VALUES(?,?,?,?,?,?)',email,b.country,b.role,1,...secret(b.password));}
            else {if(!old||email===u.email)fail(400,'Select another account.');run('UPDATE users SET country=?,role=? WHERE email=?',b.country,b.role,email);revoke(email);}
          } else {
            if(!old||email===u.email)fail(400,'Select another account.');
            if(b.action==='reset')run('UPDATE users SET salt=?,hash=? WHERE email=?',...secret(b.password),email);
            else if(b.action==='toggle')run('UPDATE users SET active=? WHERE email=?',old.active?0:1,email);
            else fail(400,'Invalid action.');revoke(email);
          }
        }else if(req.method!=='GET')fail(405,'Method unavailable.');
        return reply(200,all('SELECT email,country,role,active FROM users').map(publicUser));
      }
      if(route==='/api/regional-file'){
        if(req.method!=='GET')fail(405,'Method unavailable.');
        const bytes=regional.file(u,url.searchParams.get('id'));
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment','Content-Length':bytes.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
        return res.end(bytes);
      }
      if(route==='/api/site-monthly'){
        if(req.method==='GET'){
          const rows=all('SELECT country,period,rev,body FROM site_monthly ORDER BY period,country').flatMap(r=>{
            const body=JSON.parse(r.body),own=u.role==='admin'||r.country===u.country,draft=body?._localDraft===true,published=!!(body?.peopleSubmittedAt||body?.updateDate||body?.importedAt);
            if(!own&&draft)return body?._previousSubmission?[{country:r.country,period:r.period,rev:r.rev,body:body._previousSubmission}]:[];
            if(!own&&!published)return[];
            return[{country:r.country,period:r.period,rev:r.rev,body}];
          });
          return reply(200,rows);
        }
        if(req.method!=='POST')fail(405,'Method unavailable.');
        const action=b.action;
        const save=(country,period,record)=>{
          if(!countries.includes(country)||!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))fail(400,'Invalid monthly country or period.');
          if(!(u.role==='admin'||(u.role==='hr'&&u.country===country)))fail(403,'No edit access for this country.');
          const body=JSON.stringify(record);if(body.length>200000)fail(413,'Monthly record is too large.');
          run('INSERT INTO site_monthly(country,period,rev,body,updated_at,updated_by) VALUES(?,?,1,?,?,?) ON CONFLICT(country,period) DO UPDATE SET rev=site_monthly.rev+1,body=excluded.body,updated_at=excluded.updated_at,updated_by=excluded.updated_by',country,period,body,new Date().toISOString(),u.email);
        };
        db.exec('BEGIN IMMEDIATE');let saved=0;
        try{
          if(action==='bootstrap'){
            if(u.role!=='admin')fail(403,'Administrator access required.');
            if(one('SELECT COUNT(*) AS n FROM site_monthly').n!==0)fail(409,'Shared monthly data already exists. Reload it instead of importing browser data again.');
            if(!b.data||typeof b.data!=='object'||Array.isArray(b.data))fail(400,'Browser monthly data is missing.');
            for(const [country,periods] of Object.entries(b.data)){
              if(!countries.includes(country)||!periods||typeof periods!=='object'||Array.isArray(periods))continue;
              for(const [period,record] of Object.entries(periods)){if(!record||typeof record!=='object'||Array.isArray(record))continue;save(country,period,{...record,country,period});saved++;}
            }
            if(!saved)fail(400,'No monthly records were found in this browser.');
            run("INSERT OR REPLACE INTO app_meta(key,value) VALUES('site-monthly-browser-import-v1',?)",new Date().toISOString());
          }else if(action==='save'){
            const record=b.record;if(!record||typeof record!=='object'||Array.isArray(record))fail(400,'Monthly record is missing.');
            save(String(record.country||''),String(record.period||''),record);saved=1;
          }else if(action==='saveMany'){
            if(!Array.isArray(b.records)||b.records.length<1||b.records.length>500)fail(400,'Select between 1 and 500 monthly records.');
            for(const record of b.records){if(!record||typeof record!=='object'||Array.isArray(record))fail(400,'Invalid monthly record.');save(String(record.country||''),String(record.period||''),record);saved++;}
          }else fail(400,'Invalid monthly data action.');
          db.exec('COMMIT');
        }catch(e){db.exec('ROLLBACK');throw e;}
        return reply(200,{saved});
      }
      if(route==='/api/app-data')return reply(200,appState.handle(req.method,b,u));
      if(route==='/api/regional-records')return reply(200,regional.handle(u,req.method,b));
      if(route==='/api/report-control'){
        if(u.role!=='admin')fail(403,'Administrator access required.');
        const period=url.searchParams.get('period');if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))fail(400,'Invalid month.');
        if(req.method==='GET')return reply(200,{controls:all('SELECT * FROM report_controls WHERE period=?',period),history:all('SELECT * FROM report_audit WHERE period=? ORDER BY id DESC LIMIT 500',period)});
        if(req.method!=='POST'||!countries.includes(b.country)||!['approved','locked','rejected','open'].includes(b.state))fail(400,'Invalid control.');
        const r=one('SELECT body FROM reports WHERE country=? AND period=?',b.country,period),old=one('SELECT state FROM report_controls WHERE country=? AND period=?',b.country,period)?.state||'open';
        if(b.state==='approved'&&JSON.parse(r?.body||'null')?.mode!=='submitted')fail(409,'Submit the report first.');
        if(b.state==='locked'&&old!=='approved')fail(409,'Approve first.');
        if(old==='locked'&&b.state!=='open')fail(409,'Unlock first.');
        db.exec('BEGIN IMMEDIATE');try{run('INSERT INTO report_controls VALUES(?,?,?) ON CONFLICT(country,period) DO UPDATE SET state=excluded.state',b.country,period,b.state);audit(b.country,period,u,'control',old,b.state);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
        return reply(200,{});
      }
      if(route!=='/api/reports')fail(404,'Unknown endpoint.');
      const period=url.searchParams.get('period');if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))fail(400,'Invalid reporting month.');
      if(req.method==='GET'){
        return reply(200,all('SELECT country,rev,body FROM reports WHERE period=?',period).map(r=>({...r,body:JSON.parse(r.body)})).filter(r=>u.role==='admin'||r.country===u.country||r.body?.mode==='submitted'));
      }
      if(req.method!=='POST')fail(405,'Method unavailable.');
      if(!countries.includes(b.country)||!(u.role==='admin'||(u.role==='hr'&&u.country===b.country)))fail(403,'No edit access for this country.');
      if(b.report!==null)validate(b.report);
      if(!Number.isSafeInteger(b.rev)||b.rev<0)fail(400,'Invalid revision.');
      const state=one('SELECT state FROM report_controls WHERE country=? AND period=?',b.country,period)?.state;
      if(['approved','locked'].includes(state))fail(409,'Report is approved or locked. Ask Regional HR to reopen it.');
      const previous=one('SELECT body FROM reports WHERE country=? AND period=?',b.country,period)?.body??null;
      const body=JSON.stringify(b.report);
      db.exec('BEGIN IMMEDIATE');try{
      const change=b.rev===0?run('INSERT INTO reports VALUES(?,?,1,?) ON CONFLICT DO NOTHING',b.country,period,body):run('UPDATE reports SET rev=rev+1,body=? WHERE country=? AND period=? AND rev=?',body,b.country,period,b.rev);
      if(change.changes!==1)fail(409,'This report changed. Reopen the editor to review the latest version.');
      audit(b.country,period,u,'save',previous,body);run('DELETE FROM report_controls WHERE country=? AND period=?',b.country,period);db.exec('COMMIT');}catch(e){db.exec('ROLLBACK');throw e;}
      reply(200,{rev:b.rev+1});
    }catch(e){reply(e.status||500,{error:e.status?e.message:'Server operation failed.'});}
  });
  server.on('close',()=>db.close());return server;
}
module.exports={createHub,validate};
if(require.main===module)createHub(process.env.HUB_DB||path.join(__dirname,'regional.sqlite'),process.env.HUB_ADMIN_EMAIL,process.env.HUB_ADMIN_PASSWORD).listen(Number(process.env.PORT||3001),process.env.HR_HUB_HOST||'127.0.0.1',()=>console.log(`Hub ready on ${process.env.HR_HUB_HOST||'127.0.0.1'}:${Number(process.env.PORT||3001)}.`));
