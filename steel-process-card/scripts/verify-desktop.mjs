// Run only against a disposable restore. No real passwords or browser credentials are needed.
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import Fastify from 'fastify';
import {createServer} from 'vite';
import {repository as repo} from '../server/db/repository.ts';
import {authRoutes} from '../server/routes/auth.ts';
import {appConfig} from '../server/config.ts';

async function verify(){
  const dbUrl=new URL(appConfig.postgresUrl);
  assert.equal(appConfig.dbClient,'postgres');
  assert.equal(dbUrl.hostname,'127.0.0.1');
  assert.equal(dbUrl.pathname,'/process_card_v11_121401');
  await repo.init();
  const app=Fastify();
  await app.register(authRoutes,{prefix:'/api/auth'});
  const db=repo.sqlite;
  const [card]=db.query("SELECT id,current_handler_user_id FROM process_cards WHERE status='pending_approve' LIMIT 1");
  const [other]=db.query('SELECT id FROM users WHERE is_active=1 AND id<>? LIMIT 1',[card.current_handler_user_id]);
  function session(id){
    const token=randomBytes(32).toString('hex');
    db.run('INSERT INTO sessions(token,user_id,created_at,expires_at) VALUES(?,?,?,?)',
      [token,id,new Date().toISOString(),new Date(Date.now()+90000).toISOString()]);
    return token;
  }
  const a=session(card.current_handler_user_id), b=session(other.id);
  const target='/cards/'+card.id+'/print';
  const post=(path,payload,token)=>app.inject({method:'POST',url:'/api/auth/'+path,payload,
    headers:token?{authorization:'Bearer '+token}:{}});
  const issue=async()=>{
    const res=await post('desktop-ticket',{target},a);
    assert.equal(res.statusCode,200);
    return res.json().ticket;
  };
  const redeem=ticket=>post('desktop-exchange',{ticket});
  assert.equal((await post('desktop-ticket',{target},b)).statusCode,409);
  const race=await issue();
  assert.deepEqual((await Promise.all([redeem(race),redeem(race)])).map(r=>r.statusCode).sort(),[200,401]);
  const expired=await issue();
  db.run("UPDATE desktop_tickets SET expires_at='2000-01-01'");
  assert.equal((await redeem(expired)).statusCode,401);
  const withdrawn=await issue();
  db.run("UPDATE process_cards SET status='voided' WHERE id=?",[card.id]);
  assert.equal((await redeem(withdrawn)).statusCode,401);
  db.run("UPDATE process_cards SET status='pending_approve' WHERE id=?",[card.id]);

  const vite=await createServer({configFile:false,server:{middlewareMode:true,hmr:false}});
  const auth=await vite.ssrLoadModule('/src/lib/auth-store.ts');
  const storage=()=>{const values=new Map();return {getItem:key=>values.get(key)??null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)};};
  globalThis.localStorage=storage();
  let accepted=false, prompted=0, path;
  globalThis.window={localStorage,sessionStorage:storage(),confirm:()=>{prompted++;return accepted;}};
  globalThis.history={replaceState:(_,__,value)=>path=value};
  globalThis.fetch=async(url,opts)=>{
    const res=await app.inject({url,method:opts.method??'GET',headers:opts.headers,payload:opts.body});
    return new Response(res.body,{status:res.statusCode});
  };
  auth.setAuthToken(b);
  globalThis.location={hash:'#'+await issue()};
  await assert.rejects(auth.enterDesktop(),/已取消/);
  assert.equal(auth.getAuthToken(),'');
  accepted=true;
  location.hash='#'+await issue();
  await auth.enterDesktop();
  assert.equal(prompted,2);
  assert.equal(path,target);
  const child=auth.getAuthToken();
  assert.equal((await repo.getAuthUserByToken(child)).id,card.current_handler_user_id);
  assert.equal((await post('desktop-ticket',{target},child)).statusCode,401);
  auth.clearAuthToken();
  assert.equal(auth.getAuthToken(),'');
  window.sessionStorage=storage();
  assert.equal(auth.getAuthToken()===b,true);
  await repo.logout(a);
  assert.equal(await repo.getAuthUserByToken(child),null);
  assert.equal((await repo.getAuthUserByToken(b)).id,other.id);
  await app.close();
  await vite.close();
  console.log('PASS: ownership, replay, expiration, withdrawal, cancel, tab isolation, target, logout');
}
verify().then(()=>process.exit(0),e=>{console.error(e);process.exit(1);});
