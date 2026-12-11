import { expect, it } from 'vitest';
import { foreignTables } from '../../../../scripts/table-ownership';

it('keeps queries inside the owner, including qualified table names and multiline SQL', () => {
  expect(foreignTables('finance/views.ts', 'select * from finance_module')).toEqual([]);
  expect(foreignTables('backups/collect/memories.ts', "select to_regclass('finance_module')")).toEqual([]);
  for (const sql of [
    'select * from "public"."finance_module"',
    'update\n  mail_trigger_items set body = null',
    'insert into helpdesk_items values (1)',
    'delete from ONLY public.helpdesk_cursors',
    'TRUNCATE TABLE mail_cursors',
  ]) {
    expect(foreignTables('files/service.ts', sql)).toHaveLength(1);
  }
  expect(foreignTables('finance/views.ts', 'select * from mail_trigger_items')).toHaveLength(1);
});
