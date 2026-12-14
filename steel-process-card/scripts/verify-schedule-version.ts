import assert from 'node:assert/strict';
import { createDatabaseClient } from '../server/db/client';
import { appConfig } from '../server/config';
import { migrateScheduleVersions, transitionSchedule } from '../server/db/schedule-version';

async function verify() {
  const url = new URL(appConfig.postgresUrl);
  assert.equal(appConfig.dbClient, 'postgres');
  assert.equal(url.hostname, '127.0.0.1');
  assert.match(url.pathname, /^\/process_card_v11_\d+$/);
  const db = createDatabaseClient();
  await db.init();
  db.exec(`
    CREATE TEMP TABLE process_cards(id text, source_card_id text, business_card_id text, status text, version_no integer);
    CREATE TEMP TABLE production_operation_progress(id text, business_card_id text, operation_code text, review_required integer);
    CREATE TEMP TABLE schedule_revision_history(revision_id text, operation_code text, snapshot text);
    CREATE TEMP TABLE card_operations AS SELECT * FROM public.card_operations WHERE false;
    CREATE TEMP TABLE card_operation_selected_options AS SELECT * FROM public.card_operation_selected_options WHERE false;
    CREATE TEMP TABLE operation_details AS SELECT * FROM public.operation_details WHERE false;
    INSERT INTO process_cards VALUES ('3','2','','draft',3),('2','1','','approved',2),('1','','','superseded',1);
    INSERT INTO production_operation_progress VALUES ('a','1','rolling',0),('b','1','custom',0),('c','1','removed',0),('d','1','same',0);
    INSERT INTO card_operations(id,card_id,operation_code,enabled,sort_order,custom_name,department)
      SELECT v || code,v,code,1,1,CASE WHEN code='custom' THEN v ELSE '' END,
        CASE WHEN code='rolling' THEN v ELSE '' END
      FROM unnest(ARRAY['2','3']) v CROSS JOIN unnest(ARRAY['rolling','custom','same','removed']) code
      WHERE v='2' OR code!='removed';
  `);
  migrateScheduleVersions(db);
  migrateScheduleVersions(db);
  assert.equal(db.query("SELECT id FROM process_cards WHERE business_card_id='1'").length, 3);
  db.transaction(() => transitionSchedule(db,'2','3',true));
  assert.deepEqual(db.query('SELECT id, review_required FROM production_operation_progress ORDER BY id'),
    [{id:'a',review_required:1},{id:'d',review_required:0}]);
  assert.equal(db.query('SELECT * FROM schedule_revision_history').length,4);
  db.exec("INSERT INTO production_operation_progress VALUES ('dup','2','rolling',0)");
  assert.throws(() => migrateScheduleVersions(db), /多份历史进度/);
  console.log('PASS: V3 root, idempotency, review, archive, conflicts');
}
verify().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
