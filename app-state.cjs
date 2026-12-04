'use strict';

const allowedKeys = new Set([
  'ccl_hr_items',
  'ccl_hr_knowledge',
  'ccl_reporting_years_v78',
  'ccl_one_followups_v29',
  'ccl_hr_ranking_targets_v22',
  'ccl_hr_ranking_monthly_v107',
  'ccl_talent_indonesia_vietnam_examples_v2',
  'ccl_jd_custom_positions_v111',
  'ccl_people_submitted_v1'
]);
const mapKeys = new Set(['ccl_hr_ranking_targets_v22','ccl_one_followups_v29']);
const adminOnlyKeys = new Set(['ccl_hr_ranking_monthly_v107']);

function createAppState(db, countries, fail) {
  db.exec(`CREATE TABLE IF NOT EXISTS app_state(
    key TEXT PRIMARY KEY,
    rev INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
  )`);
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const isObject=x=>x!==null&&typeof x==='object'&&!Array.isArray(x);
  const safeCountry=x=>x==='China · Hefei'?'China':x;
  function validate(key,value){
    if(!allowedKeys.has(key))fail(400,'This app data key is not supported.');
    const json=JSON.stringify(value);
    if(json===undefined||Buffer.byteLength(json)>2*1024*1024)fail(413,'App data is too large.');
    if(mapKeys.has(key)&&value!==null&&!isObject(value))fail(400,'Expected country keyed data.');
    if(['ccl_hr_items','ccl_hr_knowledge','ccl_reporting_years_v78','ccl_jd_custom_positions_v111'].includes(key)&&value!==null&&!Array.isArray(value))fail(400,'Expected a list of records.');
    if(key==='ccl_talent_indonesia_vietnam_examples_v2'&&value!==null&&(!isObject(value)||!Array.isArray(value.strategies)||!Array.isArray(value.cohorts)||!Array.isArray(value.people)))fail(400,'Invalid talent strategy data.');
    if(key==='ccl_hr_ranking_monthly_v107'&&value!==null&&!isObject(value))fail(400,'Expected monthly ranking data.');
    if(key==='ccl_people_submitted_v1'&&value!==null&&!isObject(value))fail(400,'Expected submission status data.');
    return json;
  }
  function scopeValue(key,incoming,current,user){
    if(user.role==='admin')return incoming;
    if(user.role!=='hr')fail(403,'Read-only access.');
    if(adminOnlyKeys.has(key))fail(403,'Administrator access required.');
    const country=safeCountry(user.country);
    if(mapKeys.has(key)){
      const out=isObject(current)?{...current}:{};
      if(Object.hasOwn(incoming||{},country))out[country]=incoming[country];else delete out[country];
      return out;
    }
    if(key==='ccl_people_submitted_v1'){
      const out=isObject(current)?{...current}:{};
      for(const k of Object.keys(out))if(k.startsWith(country+'|'))delete out[k];
      if(isObject(incoming))for(const [k,v] of Object.entries(incoming))if(k.startsWith(country+'|'))out[k]=v;
      return out;
    }
    if(key==='ccl_hr_items'||key==='ccl_hr_knowledge'){
      const old=Array.isArray(current)?current:[],next=Array.isArray(incoming)?incoming:[];
      const foreign=old.filter(row=>safeCountry(row?.country)!==country);
      const local=next.filter(row=>safeCountry(row?.country)===country);
      if(key==='ccl_hr_items')return [...foreign,...local];
      const unique=new Map();for(const row of [...old,...local])unique.set(JSON.stringify(row),row);
      return [...foreign,...[...unique.values()].filter(row=>safeCountry(row?.country)===country)];
    }
    if(key==='ccl_jd_custom_positions_v111'){
      const rows=[...(Array.isArray(current)?current:[]),...(Array.isArray(incoming)?incoming:[])];
      const unique=new Map();
      for(const row of rows)if(typeof row?.department==='string'&&typeof row?.position==='string')unique.set((row.department+'\u0000'+row.position).toLowerCase(),row);
      return [...unique.values()];
    }
    if(key==='ccl_reporting_years_v78'){
      return [...new Set([...(Array.isArray(current)?current:[]),...(Array.isArray(incoming)?incoming:[])].filter(year=>Number.isInteger(year)&&year>=2027&&year<=2100))].sort((a,b)=>a-b);
    }
    if(key==='ccl_talent_indonesia_vietnam_examples_v2'){
      const old=isObject(current)?current:{strategies:[],cohorts:[],people:[]};
      const next=isObject(incoming)?incoming:{strategies:[],cohorts:[],people:[]};
      const oldLocal=(old.strategies||[]).filter(row=>safeCountry(row?.country)===country);
      const newLocal=(next.strategies||[]).filter(row=>safeCountry(row?.country)===country);
      const localIds=new Set([...oldLocal,...newLocal].map(row=>row.id));
      return {
        strategies:[...(old.strategies||[]).filter(row=>safeCountry(row?.country)!==country),...newLocal],
        cohorts:[...(old.cohorts||[]).filter(row=>!localIds.has(row?.strategy)),...(next.cohorts||[]).filter(row=>localIds.has(row?.strategy))],
        people:[...(old.people||[]).filter(row=>!localIds.has(row?.strategy)),...(next.people||[]).filter(row=>localIds.has(row?.strategy))]
      };
    }
    fail(403,'This app data can only be changed by an administrator.');
  }
  function mergeBootstrap(key,incoming,current){
    if(current==null)return incoming;
    if(mapKeys.has(key)||key==='ccl_people_submitted_v1')return {...(incoming||{}),...(current||{})};
    if(key==='ccl_reporting_years_v78')return [...new Set([...(incoming||[]),...(current||[])])].sort((a,b)=>a-b);
    if(key==='ccl_hr_items'||key==='ccl_jd_custom_positions_v111'){
      const idOf=row=>key==='ccl_hr_items'?row?.id:(String(row?.department||'')+'\u0000'+String(row?.position||'')).toLowerCase();
      const rows=new Map();for(const row of incoming||[])rows.set(idOf(row),row);for(const row of current||[])rows.set(idOf(row),row);return [...rows.values()];
    }
    if(key==='ccl_hr_knowledge'){
      const rows=new Map();for(const row of [...(incoming||[]),...(current||[])])rows.set(JSON.stringify(row),row);return [...rows.values()];
    }
    if(key==='ccl_talent_indonesia_vietnam_examples_v2'){
      const mergeRows=(a,b,id)=>{const rows=new Map();for(const row of a||[])rows.set(row?.[id]??JSON.stringify(row),row);for(const row of b||[])rows.set(row?.[id]??JSON.stringify(row),row);return [...rows.values()];};
      return {strategies:mergeRows(incoming.strategies,current.strategies,'id'),cohorts:mergeRows(incoming.cohorts,current.cohorts,'id'),people:mergeRows(incoming.people,current.people,'id')};
    }
    return current;
  }
  function snapshot(){
    const rows=all('SELECT key,rev,body FROM app_state');
    const values={},revisions={};
    for(const row of rows){values[row.key]=JSON.parse(row.body);revisions[row.key]=row.rev;}
    return {values,revisions,empty:rows.length===0};
  }
  function write(key,value,expectedRev,user){
    const payload=validate(key,value);
    const existing=get('SELECT rev,body FROM app_state WHERE key=?',key);
    const rev=existing?.rev||0;
    if(!Number.isSafeInteger(expectedRev)||expectedRev!==rev)fail(409,'This shared table changed. Reload it and try again.');
    const current=existing?JSON.parse(existing.body):null;
    const merged=scopeValue(key,value,current,user);
    const body=validate(key,merged);
    run(`INSERT INTO app_state(key,rev,body,updated_at,updated_by) VALUES(?,1,?,?,?)
      ON CONFLICT(key) DO UPDATE SET rev=app_state.rev+1,body=excluded.body,updated_at=excluded.updated_at,updated_by=excluded.updated_by`,key,body,new Date().toISOString(),user.email);
    return rev+1;
  }
  function handle(method,body,user){
    if(method==='GET')return snapshot();
    if(method!=='POST')fail(405,'Method unavailable.');
    if(body.action==='bootstrap'){
      if(user.role!=='admin')fail(403,'Administrator access required.');
      if(!isObject(body.data))fail(400,'Browser app data is missing.');
      db.exec('BEGIN IMMEDIATE');
      try{
        for(const [key,value] of Object.entries(body.data)){
          if(!allowedKeys.has(key))continue;
          validate(key,value);
          const existing=get('SELECT rev,body FROM app_state WHERE key=?',key);
          const merged=mergeBootstrap(key,value,existing?JSON.parse(existing.body):null),json=validate(key,merged),now=new Date().toISOString();
          if(existing)run('UPDATE app_state SET rev=rev+1,body=?,updated_at=?,updated_by=? WHERE key=?',json,now,user.email,key);
          else run('INSERT INTO app_state(key,rev,body,updated_at,updated_by) VALUES(?,1,?,?,?)',key,json,now,user.email);
        }
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error;}
      return snapshot();
    }
    if(body.action!=='save')fail(400,'Invalid app data action.');
    if(!['admin','hr'].includes(user.role))fail(403,'Read-only access.');
    return {rev:write(body.key,body.value,body.rev,user)};
  }
  return {handle};
}

module.exports={createAppState,allowedKeys};
