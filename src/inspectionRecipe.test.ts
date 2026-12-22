import assert from 'node:assert/strict';
import test from 'node:test';
import { createRecipe, parseRecipe, recipeFileName, RECIPE_KIND } from './inspectionRecipe';

test('a recipe keeps the instruction and the label rules and reads back the same', () => {
  const recipe = createRecipe({ name: ' Invoice check ', instruction: ' Mark deadlines ', labels: [{ name: ' Deadline ', description: 'Due dates' }, { name: '', description: '' }] }, new Date('2026-12-21T00:00:00Z'));
  assert.equal(recipe.name, 'Invoice check');
  assert.equal(recipe.instruction, 'Mark deadlines');
  assert.deepEqual(recipe.labels, [{ name: 'Deadline', description: 'Due dates' }]);
  assert.deepEqual(parseRecipe(JSON.stringify(recipe)), recipe);
  assert.equal(recipeFileName(recipe), 'Invoice check.recipe.json');
  assert.equal(recipeFileName({ ...recipe, name: 'a/b:c' }), 'a b c.recipe.json');
});

test('a recipe with labels that would fail the run is not saved', () => {
  assert.throws(() => createRecipe({ instruction: 'x', labels: [{ name: 'A', description: '' }, { name: 'A', description: '' }] }), /duplicate_name/);
});

test('files that are not version 0 or 1 recipes are refused', () => {
  assert.throws(() => parseRecipe('not json'), /not valid JSON/);
  assert.throws(() => parseRecipe('[]'), /not a recipe/);
  assert.throws(() => parseRecipe(JSON.stringify({ kind: 'other', version: 0, labels: [] })), /not a recipe/);
  assert.throws(() => parseRecipe(JSON.stringify({ kind: RECIPE_KIND, version: 2, labels: [] })), /version 2/);
  assert.throws(() => parseRecipe(JSON.stringify({ kind: RECIPE_KIND, version: 0 })), /no label list/);
  assert.throws(() => parseRecipe(JSON.stringify({ kind: RECIPE_KIND, version: 0, labels: [{ name: '', description: 'only a definition' }] })), /missing_name/);
  assert.throws(() => parseRecipe(JSON.stringify({ kind: RECIPE_KIND, version: 0, labels: Array.from({ length: 25 }, (_, i) => ({ name: `L${i}`, description: '' })) })), /more than 24/);
});
