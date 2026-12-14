import type { DatabaseClient } from './client';

type Version = { id: string; source_card_id: string; business_card_id: string };

export function migrateScheduleVersions(db: DatabaseClient) {
  db.transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS schedule_revision_history (
      revision_id TEXT NOT NULL, operation_code TEXT NOT NULL, snapshot TEXT NOT NULL,
      PRIMARY KEY (revision_id, operation_code)
    )`);
    const cards = db.query<Version>('SELECT id, source_card_id, business_card_id FROM process_cards');
    const versions = new Map(cards.map(card => [card.id, card]));
    for (const card of cards) {
      if (card.business_card_id) continue;
      let root = card;
      const seen = new Set<string>();
      while (root.source_card_id && !root.business_card_id) {
        const parent = versions.get(root.source_card_id);
        if (!parent || seen.has(parent.id)) throw new Error('版本链异常，请核查工艺卡 ' + card.id);
        seen.add(root.id);
        root = parent;
      }
      card.business_card_id = root.business_card_id || root.id;
      db.run('UPDATE process_cards SET business_card_id = ? WHERE id = ?', [card.business_card_id, card.id]);
    }
    // Older releases sometimes saved progress under the immediate parent of V3+.
    for (const row of db.query<{id:string; business_card_id:string; operation_code:string}>(
      'SELECT id, business_card_id, operation_code FROM production_operation_progress')) {
      const root = versions.get(row.business_card_id)?.business_card_id;
      if (!root || root === row.business_card_id) continue;
      if (db.query('SELECT id FROM production_operation_progress WHERE business_card_id = ? AND operation_code = ?', [root, row.operation_code]).length) {
        throw new Error('同一工序有多份历史进度，请人工核对后迁移 ' + root + ' / ' + row.operation_code);
      }
      db.run('UPDATE production_operation_progress SET business_card_id = ?, review_required = 1 WHERE id = ?', [root, row.id]);
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_card_business_version ON process_cards(business_card_id, status, version_no)');
  });
}

function route(db: DatabaseClient, id: string) {
  return new Map(db.query<{id:string; operation_code:string; custom_name:string; department:string; other_requirements:string}>(
    'SELECT id, operation_code, custom_name, department, other_requirements, delivery_time FROM card_operations WHERE card_id = ? AND enabled = 1 ORDER BY sort_order', [id]
  ).map(({id, ...op}, index) => [op.operation_code, {
    ...op, index,
    options: db.query('SELECT option_code FROM card_operation_selected_options WHERE card_operation_id = ? ORDER BY option_code', [id]),
    details: db.query('SELECT detail_type, params_json FROM operation_details WHERE card_operation_id = ? ORDER BY detail_seq', [id]),
  }]));
}

export function transitionSchedule(db: DatabaseClient, previous: string, revision: string, postgres: boolean) {
  const [source] = db.query<Version>(`SELECT business_card_id FROM process_cards WHERE id = ? AND status = 'approved' ${postgres ? 'FOR UPDATE' : ''}`, [previous]);
  if (!source) throw new Error('原版本已失效，请刷新后核对。');
  const before = route(db, previous);
  const after = route(db, revision);
  const counts = { inherited: 0, review: 0, archived: 0 };
  const rows = db.query<{id:string; operation_code:string}>('SELECT * FROM production_operation_progress WHERE business_card_id = ?', [source.business_card_id]);
  for (const row of rows) {
    const old = before.get(row.operation_code);
    const next = after.get(row.operation_code);
    db.run('INSERT INTO schedule_revision_history (revision_id, operation_code, snapshot) VALUES (?, ?, ?)', [revision, row.operation_code, JSON.stringify(row)]);
    if (!old || !next || old.custom_name !== next.custom_name) {
      db.run('DELETE FROM production_operation_progress WHERE id = ?', [row.id]);
      counts.archived++;
    } else if (JSON.stringify(old) !== JSON.stringify(next)) {
      db.run('UPDATE production_operation_progress SET review_required = 1 WHERE id = ?', [row.id]);
      counts.review++;
    } else {
      counts.inherited++;
    }
  }
  return counts;
}
