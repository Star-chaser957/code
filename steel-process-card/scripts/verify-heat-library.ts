import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AuthUser, HeatTreatmentRecipeUpdateRequest } from '../shared/types';

const directory = await mkdtemp(path.join(tmpdir(), 'heat-library-test-'));
process.env.DB_CLIENT = 'sqlite';
process.env.SQLITE_FILE_PATH = path.join(directory, 'test.sqlite');
process.env.SEED_DEFAULT_USERS = 'false';
process.env.SEED_DEMO_CARD = 'false';

try {
  const { repository } = await import('../server/db/repository');
  await repository.init();
  const actor = { id: 'test', displayName: 'Test', role: 'admin' } as AuthUser;
  const input: HeatTreatmentRecipeUpdateRequest = {
    library: { name: 'Test recipe', sourceType: 'experience', sourceReference: '', sourceRecipeId: '', sourceRevision: 0, equipment: '', revision: 1, changeReason: 'Initial entry' },
    standardNo: '', standardVersion: '', standardName: '', category: '',
    materialCode: '123', materialGrade: 'Grade A', materialAlias: 'Alias A', groupName: '',
    applicability: 'Round bar', note: '', performanceSummary: 'Reference only',
    steps: [{ stepType: '固溶', processText: '1050 C' }], isActive: true,
  };
  const first = await repository.updateHeatTreatmentRecipe('', input, actor);
  assert(first);
  assert.equal(first.library.revision, 1);
  const second = await repository.updateHeatTreatmentRecipe(first.id, {
    ...input, steps: [{ stepType: '固溶', processText: '1060 C' }],
    library: { ...input.library, changeReason: 'Adjusted temperature' },
  }, actor);
  assert(second);
  assert.equal(second.library.revision, 2);
  assert.equal(repository.getHeatTreatmentRecipeVersions(first.id)[1].item.steps[0].processText, '1050 C');
  await assert.rejects(repository.updateHeatTreatmentRecipe(first.id, input, actor), /已被其他人修改/);
  const copy = await repository.updateHeatTreatmentRecipe('', {
    ...second, library: { ...second.library, revision: 1, sourceType: 'enterprise', sourceRecipeId: second.id, sourceRevision: 2, changeReason: 'Copy reference' },
  }, actor);
  assert(copy);
  assert.equal(copy.library.sourceRevision, 2);
  await repository.updateHeatTreatmentRecipe(copy.id, { ...copy, isActive: false, library: { ...copy.library, changeReason: 'Disable recipe' } }, actor);
  assert(!repository.listHeatTreatmentRecipes().some((item) => item.id === copy.id));
  const imported = { ...input, standardNo: 'STD', sourceRow: 1 };
  assert.equal((await repository.replaceHeatTreatmentRecipes([imported, imported], actor)).importedCount, 1);
  assert.equal((await repository.replaceHeatTreatmentRecipes([imported], actor)).skippedCount, 1);
  const reference = repository.listHeatTreatmentRecipes().find((item) => item.library.sourceType === 'reference');
  assert(reference);
  await assert.rejects(repository.updateHeatTreatmentRecipe(reference.id, {
    ...reference, library: { ...reference.library, changeReason: 'Attempt edit' },
  }, actor), /不可修改/);
  await repository.setHeatTreatmentRecipeActive(reference.id, false, actor);
  const disabledReference = repository.listHeatTreatmentRecipes({ includeInactive: true }).find((item) => item.id === reference.id);
  assert.equal(disabledReference?.library.revision, reference.library.revision);
  assert.equal(disabledReference?.isActive, false);
  await repository.setHeatTreatmentRecipeActive(reference.id, true, actor);
  assert(repository.listHeatTreatmentRecipes().some((item) => item.id === first.id));
  assert.equal(repository.listHeatTreatmentRecipes({ material: 'alias a' }).length, 2);
  console.log('PASS: create, revision snapshot, stale update rejection, source copy, disable, append/deduplicate import, alias search');
} finally {
  await rm(directory, { recursive: true, force: true });
}
