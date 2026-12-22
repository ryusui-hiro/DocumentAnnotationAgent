import { parseRecipe, type InspectionRecipe } from './inspectionRecipe';

/**
 * Check recipes kept in this browser, apart from documents and run history, so
 * clearing either never removes a recipe. A saved version is never rewritten:
 * a changed recipe is stored as the next revision.
 */
const STORAGE_KEY = 'astra.recipes.v1';
type Store = Pick<Storage, 'getItem' | 'setItem'>;

const content = (recipe: InspectionRecipe) => JSON.stringify([recipe.name, recipe.instruction, recipe.labels, recipe.checks?.requires, recipe.checks?.steps]);

export function readRecipes(store: Store): InspectionRecipe[] {
  let items: unknown;
  try { items = JSON.parse(store.getItem(STORAGE_KEY) ?? '[]'); } catch { return []; }
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => { try { const recipe = parseRecipe(JSON.stringify(item)); return recipe.checks ? [recipe] : []; } catch { return []; } });
}

/** Newest revision of each recipe, most recently saved first. */
export function latestRecipes(recipes: InspectionRecipe[]): InspectionRecipe[] {
  const latest = new Map<string, InspectionRecipe>();
  for (const recipe of recipes) if ((latest.get(recipe.checks!.id)?.checks!.revision ?? 0) < recipe.checks!.revision) latest.set(recipe.checks!.id, recipe);
  return [...latest.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Returns the stored recipe. Saving unchanged content returns the version that already exists. */
export function saveRecipe(store: Store, recipe: InspectionRecipe): InspectionRecipe {
  if (!recipe.checks) throw new Error('This recipe has no check steps.');
  const raw = store.getItem(STORAGE_KEY);
  const recipes = readRecipes(store);
  // Don't overwrite a library this version can't read.
  if (raw && raw !== '[]' && !recipes.length) throw new Error('The saved recipes in this browser could not be read, so nothing was overwritten.');
  const versions = recipes.filter((item) => item.checks!.id === recipe.checks!.id);
  const same = versions.find((item) => content(item) === content(recipe));
  const newest = Math.max(0, ...versions.map((item) => item.checks!.revision));
  if (same && same.checks!.revision === newest) return same;
  const revision = versions.length ? newest + 1 : recipe.checks.revision;
  const saved = parseRecipe(JSON.stringify({ ...recipe, checks: { ...recipe.checks, revision } }));
  store.setItem(STORAGE_KEY, JSON.stringify([...(JSON.parse(raw ?? '[]') as unknown[]), saved]));
  return saved;
}
