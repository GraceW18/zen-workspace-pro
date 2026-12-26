import { Database } from "bun:sqlite";
import vm from "node:vm";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = f => readFileSync(f, "utf8");
const db = new Database(":memory:");
for (const f of ["0001_init", "0002_recovery"]) db.exec(read("drizzle/" + f + ".sql"));
db.exec("INSERT INTO users(id,email,display_name,created_at,updated_at) VALUES('u','test@example.org','test',0,0); INSERT INTO sessions(id,user_id,expires_at,created_at) VALUES('s','u',10,0); INSERT INTO password_resets VALUES('u','digest',10)");
const sql = read("src/server/auth.functions.ts").match(/UPDATE users SET password_hash=[^\u0060]+/)[0];
const reset = time => db.run(sql, ["hash","salt","{}",time,"digest",time]).changes;
assert.equal(reset(11),0);
assert.ok(reset(1) > 0);
assert.equal(reset(1),0);
assert.equal(db.query("SELECT count(*) AS n FROM sessions").get().n,0);
console.log("Reset expiry, one use and session revocation passed");
const worker = read("extension/background.js");
const session = {};
let exceptions = [{id:30007}], rules, redirect;
const tab = {id:7,url:"https://www.pinterest.com/"};
const chrome = {
  runtime:{getURL:p=>"chrome-extension://test/"+p},
  storage:{session:{get:async()=>session,set:async v=>Object.assign(session,v)}},
  alarms:{create:async()=>{}},
  tabs:{query:async()=>[tab],get:async()=>tab,update:async(_,v)=>redirect=v.url},
  declarativeNetRequest:{
    getDynamicRules:async()=>[], getSessionRules:async()=>exceptions,
    updateSessionRules:async()=>exceptions=[],updateDynamicRules:async v=>rules=v.addRules,
  }
};
const sync = vm.runInNewContext(worker.slice(worker.indexOf("const SHIELD_RULE_ID_START"),worker.indexOf("async function startTimer"))+
  worker.slice(worker.indexOf("function matchesDomain"),worker.indexOf("async function blockedContext"))+";syncShieldNow",
  {chrome,URL,console,currentAppStateKey:()=>"guest",activeIdentity:{mode:"guest"}});
const state = {running:true, mode:"focus", endsAt:Date.now()+60000,blockDuringFocusOnly:true,blocked:[{host:"pinterest.com",enabled:true}]};
await sync(state);
assert.equal(exceptions.length,0);
assert.match(redirect,/blocked.html\?host=pinterest.com/);
exceptions=[{id:30007}];
await sync(state);
assert.equal(exceptions.length,1);
await sync({...state,endsAt:state.endsAt+1});
assert.equal(exceptions.length,0);
await sync({...state,running:false});
assert.equal(rules.length,0);
await sync({...state,mode:"short"});
assert.equal(rules.length,0);
console.log("Open tab, bypass lifetime, pause and break passed");
